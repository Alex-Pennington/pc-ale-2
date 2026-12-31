import { connect, request } from './core.js'

const ui = Object.fromEntries([...document.querySelectorAll('[data-testid]')]
  .map(node => [node.dataset.testid, node]))
const utc = date => date.toISOString().slice(11, 19)
const db = value => Number.isFinite(value) ? value + ' dB' : '—'
const eventId = call => call && JSON.stringify([call.service, call.channel, call.caller, call.end])
let stations = [], active, incoming, dismissed, service, polling, busy = false
let clockSet = false
let callsError
// Call types (#4). Group calls the marked contacts in mark order; AllCall and AnyCall are global
// unless the selective field names characters (MIL-STD-188-141B Appendix A; the core checks again).
const CALL_TYPES = ['individual', 'group', 'allcall', 'anycall']
const CALL_LABELS = { individual: 'Individual', group: 'Group', allcall: 'AllCall', anycall: 'AnyCall' }
let callType = 'individual', marks = [], caps = {}, scan
let previousMessages, previousStations, reading = false

const canvas = ui.waterfall
const ctx = canvas.getContext('2d')
const pixels = ctx.createImageData(canvas.width, 1)
let pendingLabel, visit, sequence, spectrumTimer, floor, peak

// Live TONE BAR above the waterfall, after Steve Hajducek's MARS-ALE display: one bar per 125 Hz
// FFT bin 1..27 (125-3375 Hz), black background; bins 6..20 (750-2500 Hz, the ALE band) green,
// the even ones (6,8..20) are the 8 ALE tones and turn orange while a word is being decoded on
// this channel; other bins yellow. The bars are built from the waterfall's own spectrum row: the
// bins within +-62.5 Hz of k*125 Hz are summed as power (the band power a 125 Hz FFT bin would
// show). Bar x is bin * 32 px, the waterfall's x for the same frequency (1025 px = 0-4000 Hz).
//
// Scale: fixed 80 dB full scale, TONE_FLOOR..TONE_FLOOR+80 dBFS of band power, over the canvas
// height (Steve's 40*log10(magnitude) is 2 px/dB; this keeps his absolute, non-adaptive feel).
// Hold: fast attack, slow decay as in Steve's per-bin follow, but his per-block constants assume
// many FFT blocks a second. At about 10 rows/s each row keeps TONE_DECAY of the held power and
// adds (1 - TONE_DECAY) of the new: 0.75 per row falls 40 dB in about 3 s.
const tones = ui.tones
const tctx = tones.getContext('2d')
const TONE_FLOOR = -100, TONE_SPAN = 80, TONE_DECAY = 0.75, SYNC_MS = 2000
const TONE_COLOURS = { band: '#28dc3c', sync: '#ff6e14', out: '#f0dc28' }
let held = [], wordKey, wordAt, wordChannel

function drawTones(row, channel) {
  const power = row.bins.map(bin => 10 ** (bin / 10))
  const synced = wordAt !== undefined && performance.now() - wordAt < SYNC_MS && wordChannel === channel
  tctx.fillStyle = '#000'
  tctx.fillRect(0, 0, tones.width, tones.height)
  const per = 125 / row.hz_per_bin
  for (let k = 1; k <= 27; k++) {
    let sum = 0
    for (let i = Math.ceil((k * 125 - 62.5) / row.hz_per_bin); i < (k * 125 + 62.5) / row.hz_per_bin; i++)
      sum += power[i] || 0
    held[k] = held[k] === undefined || sum > held[k] ? sum : TONE_DECAY * held[k] + (1 - TONE_DECAY) * sum
    const db = 10 * Math.log10(Math.max(held[k], 1e-12))
    const height = Math.round(Math.max(0, Math.min(1, (db - TONE_FLOOR) / TONE_SPAN)) * tones.height)
    tctx.fillStyle = k < 6 || k > 20 ? TONE_COLOURS.out
      : synced && k % 2 === 0 ? TONE_COLOURS.sync : TONE_COLOURS.band
    tctx.fillRect(Math.round(k * per) - 15, tones.height - height, 30, height)
  }
}

function clearTones() {
  held = []
  tctx.clearRect(0, 0, tones.width, tones.height)
}

// A channel change keeps the history and displaces nothing: the new channel's first row is the
// separator, its pixels mixed 60% with gold (MARK_MIX), so it is a gold line that still carries
// signal. A label is an overlay baked into the bitmap just below that row, so it scrolls with the
// data, and only when LABEL_GAP rows have scrolled since the previous label.
const LABEL_GAP = 16, GOLD = [255, 207, 139], MARK_MIX = 0.6
let rowsSinceLabel = Infinity, marked = false

function drawLabel(label) {
  if (rowsSinceLabel < LABEL_GAP) return
  rowsSinceLabel = 0
  ctx.font = 'bold 10px monospace'
  ctx.textBaseline = 'top'
  ctx.lineWidth = 2
  ctx.lineJoin = 'round'
  ctx.strokeStyle = '#060c09'
  ctx.strokeText(label, 4, 2)
  ctx.fillStyle = '#ffcf8b'
  ctx.fillText(label, 4, 2)
}

// A status reply keeps the history; only Waterfall off and a new session clear it.
function resetWaterfall(status, prefix = 'Waterfall · ') {
  visit = sequence = undefined
  rowsSinceLabel = Infinity
  marked = false
  clearTones()
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ui.visit.textContent = prefix + status
}

function showStatus(status) {
  sequence = undefined
  clearTones()
  ui.visit.textContent = 'Waterfall · ' + status
}

async function waterfall() {
  let delay = 80
  try {
    const reply = await request('spectrum')
    if (reply.disabled) {
      delay = null
      return resetWaterfall('Waterfall off', '')
    }
    const row = reply.spectrum
    if (!row) {
      delay = 400
      return showStatus(reply.status)
    }
    if (sequence === reply.sequence) return
    const id = JSON.stringify([row.window, row.channel, row.channel_hz])
    if (visit !== id) {
      const label = row.channel + (row.channel_hz ? ' ' + (row.channel_hz / 1e6).toFixed(3) + ' MHz' : '')
      ui.visit.textContent = row.channel + ' · ' + row.channel_hz + ' Hz · dBFS'
      pendingLabel = label
      marked = true
      visit = id
      held = []
    }
    sequence = reply.sequence
    // Adaptive contrast: the floor follows the mean slowly, the peak attacks fast and decays slowly.
    const mean = row.bins.reduce((sum, bin) => sum + bin, 0) / row.count
    const max = Math.max(...row.bins)
    floor = floor === undefined ? mean : 0.97 * floor + 0.03 * mean
    peak = peak === undefined ? max : peak + (max > peak ? 0.2 : 0.002) * (max - peak)
    const range = Math.max(20, peak - floor)
    // One pixel per bin, dark blue through green to gold.
    for (let k = 0; k < row.count; k++) {
      const level = Math.max(0, Math.min(1, (row.bins[k] - floor) / range))
      pixels.data[4 * k] = 510 * (level - 0.5)
      pixels.data[4 * k + 1] = 290 * level
      pixels.data[4 * k + 2] = 24 + 240 * Math.min(level, 1 - level)
      pixels.data[4 * k + 3] = 255
      if (marked) for (let c = 0; c < 3; c++)
        pixels.data[4 * k + c] = Math.round(MARK_MIX * GOLD[c] + (1 - MARK_MIX) * pixels.data[4 * k + c])
    }
    ctx.drawImage(canvas, 0, 1)
    rowsSinceLabel++
    ctx.putImageData(pixels, 0, 0)
    if (marked) drawLabel(pendingLabel)
    marked = false
    drawTones(row, row.channel)
  } catch (error) {
    showStatus(error.message)
    delay = 1000
  } finally {
    if (polling && delay !== null) spectrumTimer = setTimeout(waterfall, delay)
  }
}

let previousEvents, alertTimer
function operatorAlerts(scanner, calls, rows) {
  const events = new Set()
  const fresh = []
  function record(key, label, live = false) {
    const id = JSON.stringify(key)
    if (previousEvents ? !previousEvents.has(id) : live) fresh.push(label)
    events.add(id)
  }
  for (const row of rows) {
    row.amd.forEach((text, i) => record(['amd', row.service, row.channel, row.caller, row.start, i, text],
      'AMD received from ' + row.caller))
  }
  for (const c of calls.calls) {
    if (c.state === 'failed') record(['failed', c.claim, c.at, c.to], 'Call failed · ' + c.to)
    if (c.state === 'polled') record(['polled', c.claim, c.to], 'LQA poll · ' + c.to + ' · RX SINAD ' +
      db(c.lqa?.rx_sinad) + ' · TX SINAD ' + db(c.lqa?.tx_sinad))
  }
  const scan = scanner.reachable && scanner.scanner
  const links = calls.linked.length ? calls.linked : calls.calls.filter(c => c.state === 'linked')
  for (const link of links) {
    record(['link', link.to, link.channel, link.since], 'Linked · ' + link.to, true)
  }
  if (!links.length && scan) {
    for (const link of Array.isArray(scan.links) ? scan.links : [scan.link]) {
      if (!['linked', 'active', 'up'].includes(link?.state)) continue
      const peer = link.station || link.with || link.addr || link.call
      record(['scanner', peer, link.since], peer ? 'Linked · ' + peer : 'Linked', true)
    }
  }
  previousEvents = events
  if (fresh.length) {
    clearTimeout(alertTimer)
    ui.alerts.textContent = fresh.join(' · ')
    alertTimer = setTimeout(() => { ui.alerts.textContent = '' }, 10000)
  }
}

function messages(rows) {
  const data = rows.flatMap(row => {
    const entries = row.amd.map(text => [row.caller, row.start, text])
    if (row.kind === 'sounding') entries.unshift([row.caller, row.start, 'Received sound · ' + row.channel])
    return entries
  })
  const snapshot = JSON.stringify(data)
  if (snapshot === previousMessages) return
  previousMessages = snapshot
  ui.messages.textContent = data.length ? '' : 'No messages received'
  for (const [sender, timestamp, text] of data) {
    const article = document.createElement('article')
    const time = document.createElement('time')
    const name = document.createElement('b')
    time.textContent = utc(new Date(timestamp * 1000))
    name.textContent = sender
    article.append(time, name, text)
    ui.messages.append(article)
  }
}

const stationId = s => JSON.stringify([s.service, s.address])
const validScore = score => Number.isInteger(score) && score >= 0 && score <= 30
const heardTime = value => typeof value === 'number' ? value * 1000 : Date.parse(value)

function stationRow(station, fields) {
  const row = document.createElement('tr')
  row.dataset.station = stationId(station)
  row.onclick = () => selectContact(row)
  for (const value of fields) row.insertCell().textContent = value ?? '—'
  return row
}

let previousHeard
function heardTable(rows) {
  const snapshot = JSON.stringify(rows)
  if (snapshot === previousHeard) return
  previousHeard = snapshot
  const data = rows.map(s => ({ s, time: heardTime(s.last_heard) }))
  const order = time => Number.isFinite(time) ? time : -Infinity
  data.sort((a, b) => order(b.time) - order(a.time))
  ui.heardRows.replaceChildren(...data.map(({ s, time }) => {
    const score = s.best_signal_sinad_score
    return stationRow(s, [
      s.favourite == null ? '—' : s.favourite ? '★' : '',
      s.address, s.name, Number.isFinite(time) ? utc(new Date(time)) : '—',
      s.last_channel, s.heard_24h, s.heard,
      Array.isArray(s.channels) ? s.channels.join(', ') : s.channels,
      db(s.best_sinad), validScore(score) ? score + '/30' : '—', s.service
    ])
  }))
  markContact()
}

let previousLqa, selectedLqa
function lqaTable({ ale, error }) {
  const status = flag => flag == null ? '—' : flag ? 'on' : 'off'
  ui.lqaPoll.textContent = status(ale?.lqa_poll)
  ui.lqaSelect.textContent = status(ale?.lqa_select)
  ui.lqaError.hidden = !error
  ui.lqaError.textContent = error ?? ''
  const rows = ale?.lqa ?? []
  const snapshot = JSON.stringify(rows)
  if (snapshot === previousLqa) return
  previousLqa = snapshot
  const compare = (a, b) => (a ?? '').localeCompare(b ?? '', undefined, { numeric: true })
  const data = [...rows].sort((a, b) => compare(a.to, b.to) || compare(a.channel, b.channel))
  ui.lqaRows.replaceChildren(...data.map(({ to, service, channel, lqa, failed }) => {
    const row = stationRow({ address: to, service }, [
      to, service, channel, db(lqa?.rx_sinad), lqa?.rx_ber, db(lqa?.tx_sinad), lqa?.tx_ber,
      failed == null ? '—' : failed ? 'yes' : 'no'
    ])
    row.dataset.channel = channel ?? ''
    return row
  }))
  markContact()
}

function markContact() {
  for (const body of [ui.heardRows, ui.lqaRows]) {
    const station = ui.contacts.value || selectedLqa?.station
    const matches = [...body.rows].filter(row => row.dataset.station === station)
    const selected = matches.find(row => row.dataset.channel === selectedLqa?.channel) ?? matches[0]
    for (const row of body.rows) {
      row.setAttribute('aria-selected', row === selected)
    }
  }
}

function selectContact(row) {
  if (!row) return
  ui.contacts.value = row.dataset.station
  selectedLqa = row.parentElement === ui.lqaRows ? { ...row.dataset } : undefined
  markContact()
  row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  controls()
}

function navigateStations(event) {
  if (event.altKey || event.metaKey || event.ctrlKey) return
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  const body = event.currentTarget.querySelector('tbody')
  const selected = body.querySelector('[aria-selected=true]')
  const down = event.key === 'ArrowDown'
  if (!selected) return selectContact(down ? body.firstElementChild : body.lastElementChild)
  selectContact(down ? selected.nextElementSibling : selected.previousElementSibling)
}

const contactLabel = s => (marks.includes(stationId(s)) ? '☑ ' : '') + (s.favourite ? '★ ' : '') +
  s.address + '   ' + (s.name || '')

function contacts(rows, source) {
  ui.source.textContent = source ?? '—'
  heardTable(rows)
  const snapshot = JSON.stringify(rows.map(s => [s.address, s.service, s.name, s.favourite]))
  if (snapshot === previousStations) return
  previousStations = snapshot
  const selected = ui.contacts.value
  stations = rows
  marks = marks.filter(id => rows.some(s => stationId(s) === id))
  ui.contacts.replaceChildren(...rows.map(s => new Option(contactLabel(s), stationId(s))))
  ui.contacts.value = selected
  if (ui.contacts.selectedIndex < 0 && rows.length) ui.contacts.selectedIndex = 0
  markContact()
}

// The address the next call goes to, or why there is none.
function address() {
  if (callType === 'individual') return { to: stations[ui.contacts.selectedIndex]?.address }
  if (callType === 'group') {
    const picked = marks.map(id => stations.find(s => stationId(s) === id)).filter(Boolean)
    return picked.length >= 2 ? { to: picked.map(s => s.address).join(','), service: picked[0].service }
      : { why: 'Mark two or more contacts · Space' }
  }
  const chars = ui.selective.value.trim().toUpperCase()
  if (callType === 'allcall') return /^[A-Z0-9]?$/.test(chars) ? { to: chars ? '@' + chars + '@' : '@?@' }
    : { why: 'One of A-Z 0-9 · K to edit' }
  return /^[A-Z0-9]{0,2}$/.test(chars) ? { to: chars ? '@'.repeat(3 - chars.length) + chars : '@@?' }
    : { why: 'One or two of A-Z 0-9 · K to edit' }
}

function target() {
  return active?.to || address().to
}

function setCallType(next) {
  callType = next
  if (callType !== 'group' && marks.length) {
    marks = []
    relabelContacts()
  }
  controls()
}

function relabelContacts() {
  ;[...ui.contacts.options].forEach((option, i) => { option.text = contactLabel(stations[i]) })
}

function toggleMark() {
  const station = stations[ui.contacts.selectedIndex]
  if (callType !== 'group' || !station) return
  const id = stationId(station)
  marks = marks.includes(id) ? marks.filter(m => m !== id) : [...marks, id]
  relabelContacts()
  controls()
}

const lqaReady = () => !active && callType === 'individual'

function controls() {
  ui.answer.disabled = ui.decline.disabled = busy || !incoming
  ui.dial.disabled = busy || !target() || !!incoming
  ui.recipient.textContent = target() || address().why || 'select a station'
  ui.send.disabled = busy || !!active || !!incoming || !target() || !ui.text.value.trim()
  ui.end.disabled = busy || !active?.claim
  ui.end.hidden = !active
  ui.dial.hidden = !!active
  ui.title.textContent = active ? 'Active Call' : 'Call'
  ui.peer.textContent = target() || address().why || 'Select a station'
  ui.quality.textContent = ''
  ui.calltype.textContent = CALL_LABELS[callType]
  ui.selectiveRow.hidden = !['allcall', 'anycall'].includes(callType)
  ui.markHint.hidden = callType !== 'group'
  ui.lqaOptions.hidden = !lqaReady() || !(caps.lqa_poll || caps.lqa_select)
  ui.lqaPollOn.parentElement.hidden = !caps.lqa_poll
  ui.lqaBest.hidden = !caps.lqa_select
  if (!caps.lqa_poll) ui.lqaPollOn.checked = false
  if (!caps.lqa_select) ui.lqaBestOn.checked = false
  const held = !!scan?.hold
  ui.hold.replaceChildren(held ? 'Scan ' : 'Hold ', Object.assign(document.createElement('kbd'), { textContent: 'W' }))
  ui.hold.disabled = busy || (!held && !(Number.isInteger(scan?.window) && scan.window >= 1)) // 0: no visit in hand
  ui.holdInfo.textContent = held ? 'Held on window ' + scan.hold.window + ' · ' + scan.hold.left_s + ' s left' : ''
  if (active) {
    const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(active.since)) / 1000))
    const timer = Number.isFinite(seconds) ? [Math.floor(seconds / 60), seconds % 60]
      .map(n => String(n).padStart(2, '0')).join(':') : '—'
    ui.quality.textContent = timer + ' · RX SINAD ' + db(active.lqa?.rx_sinad)
      + (active.claim ? '' : ' · No local claim')
  }
}

function render(scanner, calls, words, heard, station) {
  callsError = calls.error
  const link = calls.linked[0]
  const local = calls.calls.find(c => c.state === 'linked' && (!link ||
    (link.role === 'caller' && c.to === link.to && c.service === link.service && c.channel === link.channel)))
  active = local || link || calls.calls.find(c => ['calling', 'waiting'].includes(c.state))
  service = calls.ale?.service
  caps = calls.ale ?? {}
  scan = scanner.scanner
  const alert = words.incoming || scanner.incoming
  if (active && alert) dismissed = eventId(alert)
  incoming = !active && alert && eventId(alert) !== dismissed ? alert : null
  ui.state.textContent = active ? (link || active.state === 'linked' ? 'Linked' : 'Calling')
    : incoming ? 'Incoming' : scanner.view === 'hold' || scan?.hold ? 'Held' : scanner.view === 'scanning' || scanner.scanner?.state === 'scanning' ? 'Scanning' : 'Idle'
  ui.caller.textContent = incoming ? incoming.caller + ' · ' + incoming.channel : 'Waiting for calls'
  operatorAlerts(scanner, calls, words.transmissions)
  messages(words.transmissions)
  contacts(heard.stations, heard.source)
  lqaTable(calls)
  const hz = scanner.scanner?.frequency_hz
  const channels = scanner.reachable && scanner.scanner?.channels?.join(', ')
  ui.frequency.textContent = Number.isFinite(hz) ? (hz / 1e6).toFixed(4) + ' MHz'
    : '— · ' + (active?.channel || incoming?.channel || channels || words.last_word?.channel || 'No channel')
  const word = words.last_word
  // Word sync for the tone bars: a newly seen last_word (unix time, channel, window), timed on
  // arrival here so host and browser clocks need not agree. The first word seen is not new.
  const key = word ? JSON.stringify([word.unix, word.channel, word.window]) : null
  if (key !== wordKey) {
    if (wordKey !== undefined && word) wordAt = performance.now()
    wordKey = key
    wordChannel = word?.channel
  }
  ui.snr.textContent = 'SINAD ' + db(word?.sinad) +
    (Number.isFinite(word?.snr) ? ' · SNR ' + db(word.snr) : '')
  const score = word?.signal_sinad_score
  ui.score.textContent = word?.signal_sinad_valid && validScore(score)
    ? score + '/30' : '31 (unknown)'
  const { wwv, gps } = station.clock || {}
  if (gps?.fresh && gps.fix && gps.source === 'pps' && Math.abs(gps.host_minus_utc_ms) < 1000) clockSet = true
  ui.sync.textContent = wwv?.sync_running ? 'WWV sync: ' + Math.floor(wwv.sync_min) + ' min'
    : wwv?.stale ? 'Stale' : wwv?.fix ? 'WWV' : '—'
  ui.health.textContent = 'GPS ' + (gps?.fresh && gps.fix ? 'Fix' : '—') + ' · Health ' + (station.health?.state || '—')
  controls()
}

async function readCalls() {
  try {
    return await request('calls')
  } catch (error) {
    // Keep receive-only stations usable without a controller.
    if (!error.message.startsWith('no station controller is set up')) throw error
    return { calls: [], linked: [], error: error.message }
  }
}

async function poll() {
  if (reading) return
  reading = true
  try {
    const data = await Promise.all([
      request('scanner'), readCalls(), request('words'), request('contacts'), request('health')
    ])
    render(...data)
  } catch (error) {
    ui.notice.textContent = error.message
    if (polling) {
      ui.state.textContent = 'Unavailable'
      active = incoming = null
      contacts([])
      lqaTable({ error: error.message })
      controls()
    }
  } finally {
    reading = false
  }
}

function confirmTransmission(summary) {
  ui.summary.textContent = summary
  ui.confirm.showModal()
  return new Promise(resolve => {
    ui.confirm.onkeydown = event => {
      event.preventDefault()
      event.stopPropagation()
      ui.confirm.close()
      resolve(event.key === 'y' && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey)
    }
    ui.confirm.onclose = () => { if (!ui.confirm.open) resolve(false) }
  })
}

async function transmit(action) {
  busy = true
  controls()
  ui.notice.textContent = ''
  try {
    await action()
  } catch (error) {
    ui.notice.textContent = error.message
  } finally {
    busy = false
    controls()
  }
}

async function call(alert, amd) {
  const station = stations[ui.contacts.selectedIndex]
  const picked = alert ? {} : address()
  const to = alert?.caller || picked.to
  const kind = alert ? 'individual' : callType
  const id = eventId(alert)
  // LQA options go only on an individual call placed from Contacts, never with AMD (the core refuses both).
  const lqa = !alert && !amd && kind === 'individual'
  const poll = lqa && ui.lqaPollOn.checked, best = lqa && ui.lqaBestOn.checked
  const prepared = await request('prepare', {
    to, service: (alert ? alert.service : picked.service || (kind === 'individual' || kind === 'group'
      ? station?.service : undefined)) || service,
    channel: alert?.channel, amd, ...(poll && { lqa_poll: 'Y' }), ...(best && { lqa_select: 'Y' })
  })
  const prepare_id = prepared.prepare_id
  const { channel } = prepared.confirm
  if (!prepare_id || prepared.confirm.to !== to || (prepared.confirm.call ?? 'individual') !== kind)
    throw new Error('Unexpected call preparation')
  const how = { group: 'Group call ', allcall: 'AllCall ', anycall: 'AnyCall ' }[kind] ||
    (prepared.confirm.lqa_poll ? 'LQA poll ' : 'Call ')
  // The core rejects a confirmation in the first half second.
  await new Promise(resolve => setTimeout(resolve, 510))
  const valid = () => !active && id === eventId(incoming) && polling
  const summary = amd ? 'Send AMD to ' + to + ' on ' + channel + '?\n' + amd
    : (alert ? 'Answer by calling back ' : how) + to + ' on ' + channel +
      (prepared.confirm.lqa_ranked ? ' (best by LQA)' : '') + '?'
  if (!valid() || !await confirmTransmission(summary) || !valid()) {
    return request('cancel', { prepare_id })
  }
  await request('confirm', { prepare_id, confirm: 'Y' })
  if (alert) dismissed = id
  if (amd) {
    ui.text.value = ''
    ui.text.blur()
  }
  ui.notice.textContent = amd ? 'AMD call requested' : 'Call requested'
}

ui.answer.onclick = () => transmit(() => call(incoming))
ui.dial.onclick = () => transmit(() => call(null))
ui.decline.onclick = () => {
  dismissed = eventId(incoming)
  incoming = null
  controls()
  ui.notice.textContent = 'Dismissed locally'
  poll()
}
ui.end.onclick = () => transmit(async () => {
  const result = await request('release', { claim: active.claim })
  ui.notice.textContent = result.released ? 'Call ended' : result.why
})
ui.send.onclick = () => transmit(() => call(null, ui.text.value.trim()))
ui.contacts.onchange = ui.text.oninput = ui.selective.oninput = controls

ui.hold.onclick = () => transmit(async () => {
  if (scan?.hold) {
    await request('scanRelease')
    ui.notice.textContent = 'Scanning again'
  } else {
    await request('scanHold', { window: scan.window })
    ui.notice.textContent = 'Scan held on window ' + scan.window
  }
  poll()
})

// The tuner (#4): status, bypass, and a tune behind y. A tune keys a carrier; the core refuses it
// under EMCON, without confirm Y, above 25 W, and while transmit is pinned to a WAV file.
const tunerButtons = [ui.tunerBypass, ui.tunerTuneMemory, ui.tunerTuneFull]
async function readTuner() {
  try {
    const reply = await request('tuner')
    const t = reply.tuner
    tunerButtons.forEach(button => { button.disabled = !t })
    ui.tunerStatus.textContent = t ? ['Fitted', t.channel?.recalled_on && 'channel ' + t.channel.recalled_on,
      t.relays?.antenna != null && 'antenna ' + t.relays.antenna].filter(Boolean).join(' · ')
      : 'No tuner · ' + (reply.why || reply.note || 'not fitted')
  } catch (error) {
    tunerButtons.forEach(button => { button.disabled = true })
    ui.tunerStatus.textContent = error.message
  }
}
async function tunerOrder(action) {
  ui.tunerResult.textContent = ''
  try {
    ui.tunerResult.textContent = await action()
  } catch (error) {
    ui.tunerResult.textContent = error.message
  }
  readTuner()
}
ui.tunerOpen.onclick = () => {
  ui.tunerResult.textContent = ''
  ui.tunerStatus.textContent = 'Reading the tuner…'
  ui.tuner.showModal()
  readTuner()
}
ui.tunerBypass.onclick = () => tunerOrder(async () => {
  await request('tunerBypass')
  return 'Bypassed'
})
for (const [button, kind, name] of [[ui.tunerTuneMemory, 'memory', 'Memory'], [ui.tunerTuneFull, 'full', 'Full']]) {
  button.onclick = () => tunerOrder(async () => {
    if (!await confirmTransmission(name + ' tune: a 10 W carrier on the tuned channel?')) return 'Tune cancelled'
    const reply = await request('tunerTune', { kind, confirm: 'Y' })
    return reply.result?.ok === false ? name + ' tune failed · ' + (reply.result.reason || 'no reason') : name + ' tune done'
  })
}
ui.tuner.onkeydown = event => {
  if (event.repeat || event.altKey || event.metaKey || event.ctrlKey || ui.confirm.open) return
  const button = { b: ui.tunerBypass, m: ui.tunerTuneMemory, f: ui.tunerTuneFull }[event.key]
  if (!button) return
  event.preventDefault()
  button.click()
}

// The technician on the call card is this screen's own look, not a station setting: the choice is kept
// in this browser (localStorage) and survives a restart only if the browser keeps its storage.
const TECH_KEY = 'pcale-technician'
const showTech = on => {
  document.body.classList.toggle('plain', !on)
  ui.tech.checked = on
}
let techOn = true
try { techOn = localStorage.getItem(TECH_KEY) !== 'off' } catch { /* no storage: shown */ }
showTech(techOn)
ui.tech.onchange = () => {
  showTech(ui.tech.checked)
  try { localStorage.setItem(TECH_KEY, ui.tech.checked ? 'on' : 'off') } catch { /* this session only */ }
}

ui.settings.onclick = async () => {
  ui.heading.textContent = 'Settings · Station settings are read only'
  ui.ask.hidden = true
  ui.techRow.hidden = false
  ui.details.textContent = 'Reading settings…'
  ui.info.showModal()
  try {
    const { settings } = await request('settings')
    if (ui.ask.hidden) ui.details.textContent = settings.filter(s => s.type !== 'action')
      .map(s => s.label + ' · ' + s.value).join('\n') || 'No settings available'
  } catch (error) {
    if (ui.ask.hidden) ui.details.textContent = error.message
  }
}
ui.help.onclick = () => {
  ui.heading.textContent = 'Help'
  ui.details.textContent = 'Use ↑ ↓ to select a contact. M opens message entry. Esc leaves it. Answer calls back on the heard channel. Decline dismisses this alert locally.\nT changes the call type: Individual, Group (Space marks contacts), AllCall or AnyCall (K edits the selective characters). P asks for an LQA poll and B for the best channel by LQA, on an individual call. W holds the scan on its window and releases it. U opens the tuner.\nIn the lineage of PC-ALE by Charles Brain, G4GUO, and Steve Hajducek, N2CKH.'
  ui.ask.hidden = false
  ui.techRow.hidden = true
  ui.info.showModal()
  ui.question.focus()
}
let thread
ui.ask.onsubmit = event => {
  event.preventDefault()
  ask(ui.question.value)
}

async function ask(question, choice) {
  if (ui.submit.disabled) return
  ui.submit.disabled = ui.question.disabled = true
  ui.choices.replaceChildren()
  ui.reply.textContent = 'Asking…'
  try {
    // Only the state label is safe to share. The core forwards snapshot text verbatim.
    const screen = JSON.stringify({ id: 'main', lines: [ui.state.textContent], elements: [] })
    const reply = await request('ask', { question, screen, thread, choice })
    if (reply.status !== 'answered') {
      ui.reply.textContent = reply.status === 'refused' ? 'Question refused.' : 'Help runner not reachable.'
      return
    }
    thread = reply.thread
    ui.question.value = ''
    ui.reply.textContent = reply.lines.join('\n')
    if (!thread || !Array.isArray(reply.choices)) return
    for (const option of reply.choices) {
      const n = option?.n
      if (!Number.isInteger(n) || n < 1 || n > 9 || typeof option.label !== 'string') continue
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = n + '. ' + option.label
      button.onclick = () => ask(option.label, n)
      ui.choices.append(button)
    }
  } catch (error) {
    ui.reply.textContent = error.message
  } finally {
    ui.submit.disabled = ui.question.disabled = false
    if (ui.info.open && !ui.ask.hidden) ui.question.focus()
  }
}
ui.close.onclick = () => ui.info.close()

const screens = new Map()
for (const button of document.querySelectorAll('[data-screen]')) {
  screens.set(button.dataset.key, button)
  const screen = ui[button.dataset.screen]
  if (screen.classList.contains('station-screen')) screen.onkeydown = navigateStations
  button.onclick = () => {
    markContact()
    screen.showModal()
  }
}

document.onkeydown = event => {
  if (event.repeat || event.altKey || event.metaKey || event.ctrlKey || document.querySelector('dialog[open]')) return
  if (event.key === 'Escape') return event.target.blur()
  if (event.target === ui.text) {
    if (event.key === 'Enter') ui.send.click()
    return
  }
  if (event.target === ui.selective) {
    if (event.key === 'Enter') ui.selective.blur()
    return
  }
  if (event.key === ' ') {
    event.preventDefault()
    return toggleMark()
  }
  if (event.key === 't') {
    event.preventDefault()
    return setCallType(CALL_TYPES[(CALL_TYPES.indexOf(callType) + 1) % CALL_TYPES.length])
  }
  if (event.key === 'k' && !ui.selectiveRow.hidden) {
    event.preventDefault()
    return ui.selective.focus()
  }
  const option = { p: ui.lqaPollOn, b: ui.lqaBestOn }[event.key]
  if (option) {
    event.preventDefault()
    if (!ui.lqaOptions.hidden && !option.parentElement.hidden) option.checked = !option.checked
    return
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    ui.contacts.focus()
    const next = ui.contacts.selectedIndex + (event.key === 'ArrowDown' ? 1 : -1)
    if (stations[next]) ui.contacts.selectedIndex = next
    controls()
    return
  }
  const screen = screens.get(event.key)
  if (screen) {
    event.preventDefault()
    return screen.click()
  }
  const action = { s: 'settings', h: 'help', a: 'answer', d: 'decline', c: 'dial', e: 'end', m: 'text',
    w: 'hold', u: 'tunerOpen' }[event.key]
  if (action) {
    event.preventDefault()
    if (action === 'text') ui.text.focus()
    else if (action === 'end' && callsError && polling) ui.notice.textContent = 'End Call: ' + callsError
    else ui[action].click()
  }
}

controls()
setInterval(() => { ui.utc.textContent = clockSet ? utc(new Date()) + ' UTC' : 'clock not set' }, 1000)
connect(() => {
  ui.notice.textContent = ''
  poll()
  polling = setInterval(poll, 1000)
  waterfall()
}, () => {
  clearInterval(polling)
  clearTimeout(spectrumTimer)
  resetWaterfall('Disconnected')
  polling = null
  ui.confirm.close()
  active = incoming = null
  contacts([])
  lqaTable({ error: 'Disconnected' })
  ui.state.textContent = 'Disconnected'
  ui.caller.textContent = 'Waiting for connection'
  controls()
})
