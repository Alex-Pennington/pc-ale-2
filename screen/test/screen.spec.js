import { test, expect } from '@playwright/test'
import { start } from './stub.js'

test.use({ launchOptions: { executablePath: process.env.CHROMIUM_PATH } })
let stub
test.beforeEach(async ({ page }) => {
  stub = await start()
  await page.goto('http://127.0.0.1:' + stub.port + '/')
  await expect(page.getByTestId('state')).toHaveText('Idle')
})
test.afterEach(() => stub?.close())

test('Idle → Scanning → Incoming → Linked → End Call → Idle', async ({ page }) => {
  const ui = id => page.getByTestId(id)
  const key = value => page.keyboard.press(value)
  const frames = cmd => stub.frames.filter(frame => frame.cmd === cmd)
  await expect(ui('caller')).toHaveText('Waiting for calls')
  await expect(ui('messages')).toHaveText('No messages received')
  await expect(ui('contacts')).toContainText('★ K1ABC')
  await expect(ui('peer')).toHaveText('K1ABC')
  await expect(ui('end')).toBeHidden()
  stub.state = 'Scanning'
  await expect(ui('state')).toHaveText('Scanning')
  await expect(ui('answer')).toBeDisabled()
  await expect(ui('messages')).toHaveText('01:00:00K1ABCCHECK IN')
  await expect(ui('signal')).toContainText('Waterfall')
  await expect(ui('snr')).toContainText('SINAD 17 dB')
  await expect(ui('sync')).toHaveText('WWV')
  await expect(ui('health')).toContainText('GPS Fix')
  stub.state = 'Incoming'
  await expect(ui('state')).toHaveText('Incoming')
  await expect(ui('caller')).toContainText('K1ABC')
  await expect(ui('decline')).toBeEnabled()
  await key('a')
  await expect(ui('confirm')).toBeVisible()
  expect(frames('ale_call_prepare')[0]).toMatchObject({ service: 'TEST', to: 'K1ABC', channel: 'CH1' })
  expect(frames('ale_call_confirm')).toHaveLength(0)
  await key('y')
  await expect(ui('state')).toHaveText('Linked')
  await expect(ui('alerts')).toContainText('Linked')
  expect(frames('ale_call_confirm')).toMatchObject([{ prepare_id: 'AC-1', confirm: 'Y' }])
  await expect(ui('answer')).toBeDisabled()
  await expect(ui('title')).toHaveText('Active Call')
  await expect(ui('peer')).toHaveText('K1ABC')
  await expect(ui('quality')).toHaveText(/\d+:\d\d · RX SINAD 15 dB/)
  await expect(ui('end')).toBeEnabled()
  await key('e')
  await expect(ui('state')).toHaveText('Idle')
  expect(frames('ale_call_release')).toMatchObject([{ claim: 'C-1' }])
  await expect(ui('end')).toBeHidden()
  await expect(ui('dial')).toBeEnabled()
  await expect(ui('caller')).toHaveText('Waiting for calls')
})

test('keyboard selection, cancelled call, AMD confirmation and outgoing call', async ({ page }) => {
  const key = value => page.keyboard.press(value)
  const ui = id => page.getByTestId(id)
  const frames = cmd => stub.frames.filter(frame => frame.cmd === cmd)
  await key('ArrowDown')
  await expect(ui('peer')).toHaveText('K2DEF')
  await key('c')
  await expect(ui('confirm')).toBeVisible()
  await key('x')
  await expect.poll(() => frames('ale_call_cancel')).toMatchObject([{ prepare_id: 'AC-1' }])
  expect(frames('ale_call_confirm')).toHaveLength(0)
  await key('m')
  await page.keyboard.type('Ready')
  await key('Enter')
  await expect(ui('confirm')).toBeVisible()
  await key('Escape')
  await expect(ui('confirm')).toBeHidden()
  await expect.poll(() => frames('ale_call_cancel').at(-1)?.prepare_id).toBe('AC-2')
  expect(frames('ale_call_confirm')).toHaveLength(0)
  await expect(ui('text')).toHaveValue('Ready')
  await key('Enter')
  await expect(ui('confirm')).toBeVisible()
  await expect(ui('summary')).toContainText('Ready')
  expect(frames('ale_call_prepare').at(-1)).toMatchObject({ service: 'TEST', to: 'K2DEF', amd: 'Ready' })
  expect(frames('ale_call_confirm')).toHaveLength(0)
  await key('y')
  await expect.poll(() => frames('ale_call_confirm')).toMatchObject([{ prepare_id: 'AC-3', confirm: 'Y' }])
  await expect(ui('state')).toHaveText('Linked')
  await expect(ui('alerts')).toContainText('Linked')
  await key('e')
  await expect(ui('state')).toHaveText('Idle')
  await expect(ui('text')).toHaveValue('')
  await key('Escape')
  await key('ArrowUp')
  await key('c')
  await expect(ui('confirm')).toBeVisible()
  expect(frames('ale_call_confirm')).toHaveLength(1)
  await key('y')
  await expect(ui('state')).toHaveText('Linked')
  await expect(ui('alerts')).toContainText('Linked')
})

test('settings, help and local decline', async ({ page }) => {
  await page.keyboard.press('s')
  await expect(page.getByTestId('details')).toContainText('Mode · Test')
  await page.keyboard.press('Escape')
  await page.keyboard.press('h')
  await page.getByTestId('question').fill('Status?')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('reply')).toHaveText('Ready [Guide p. 1]')
  await page.keyboard.press('Escape')
  stub.state = 'Incoming'
  await expect(page.getByTestId('state')).toHaveText('Incoming')
  await page.keyboard.press('d')
  await expect(page.getByTestId('state')).toHaveText('Idle')
  expect(stub.frames.some(frame => frame.cmd.startsWith('ale_call_'))).toBe(false)
})

test('Ask sends a safe snapshot, continues a thread and shows cited lines', async ({ page }) => {
  const ui = id => page.getByTestId(id)
  const asks = () => stub.frames.filter(frame => frame.cmd === 'help_ask')
  stub.state = 'Incoming'
  await expect(ui('state')).toHaveText('Incoming')
  stub.help = { status: 'answered', lines: ['Which control?'], thread: 'topic-1',
    choices: [{ n: 1, label: 'Answer' }, { n: 2, label: 'Decline' }] }
  await ui('help').click()
  await ui('question').fill('What does it do?')
  await ui('submit').click()
  await expect(ui('reply')).toHaveText('Which control?')
  const base = { cmd: 'help_ask', rid: expect.any(Number),
    screen: JSON.stringify({ id: 'main', lines: ['Incoming'], elements: [] }) }
  expect(asks()).toEqual([{ ...base, question: 'What does it do?' }])

  stub.help = { status: 'answered', thread: 'topic-2',
    lines: ['Dismisses the alert. [Guide p. 2]', 'Local only. [Guide p. 3]'] }
  await ui('choices').getByRole('button', { name: '2. Decline' }).click()
  await expect(ui('reply')).toHaveText(stub.help.lines.join('\n'))
  await expect(ui('choices')).toBeEmpty()
  expect(asks()[1]).toEqual({ ...base, question: 'Decline', thread: 'topic-1', choice: 2 })

  stub.help = { status: 'not-reachable', lines: [] }
  await ui('question').fill('Why?')
  await page.keyboard.press('Enter')
  await expect(ui('reply')).toHaveText('Help runner not reachable.')
  expect(asks()[2]).toEqual({ ...base, question: 'Why?', thread: 'topic-2' })
  stub.help = { status: 'refused', lines: [] }
  await ui('submit').click()
  await expect(ui('reply')).toHaveText('Question refused.')
  expect(stub.frames.some(frame => frame.cmd.startsWith('ale_call_'))).toBe(false)
})

test('station settings stop waterfall requests until the next session', async ({ page }) => {
  stub.feed = { disabled: true, status: 'Waterfall off in station settings' }
  await expect(page.getByTestId('visit')).toHaveText('Waterfall off')
  const requests = () => stub.frames.filter(frame => frame.cmd === 'spectrum_latest').length
  const count = requests()
  stub.feed = null
  stub.state = 'Scanning'
  await expect(page.getByTestId('state')).toHaveText('Scanning')
  expect(requests()).toBe(count)
  await page.reload()
  await expect(page.getByTestId('visit')).toContainText('No link-socket')
})

test('waterfall, quality, soundings and event alerts', async ({ page }) => {
  const ui = id => page.getByTestId(id)
  await expect(ui('visit')).toContainText('No link-socket')
  await expect(ui('score')).toHaveText('31 (unknown)')
  const spectrum = { channel: 'TEST', channel_hz: 0, window: 1, count: 1025, hz_per_bin: 3.90625,
    bins: Array(1025).fill(-100), unit: 'dBFS', at: 1 }
  spectrum.bins[192] = -30
  stub.feed = { sequence: 1, spectrum }
  await expect(ui('visit')).toContainText('TEST · 0 Hz')
  const pixel = (x, y) => ui('waterfall').evaluate((c, [x, y]) =>
    [...c.getContext('2d').getImageData(x, y, 1, 1).data], [x, y])
  // The first row of a visit is tinted gold: the separator that carries signal.
  const tinted = [255, 226, 93, 255]
  expect(await pixel(192, 0)).toEqual(tinted)
  stub.feed = { sequence: 2, spectrum: { ...spectrum, bins: Array(1025).fill(-110) } }
  await expect.poll(() => pixel(192, 1)).toEqual(tinted)
  stub.feed = { sequence: 3, spectrum: { ...spectrum, window: 2, channel: 'NEXT' } }
  await expect(ui('visit')).toContainText('NEXT')
  // History survives the channel change and nothing is inserted: the new row is the separator
  // (tinted gold), and the earlier rows sit one row down each, exactly as without a change.
  await expect.poll(() => pixel(600, 0).then(p => p[0] > 140 && p[1] > 120)).toBe(true)
  expect(await pixel(600, 1)).toEqual((await pixel(600, 1)).map((v, i) => i === 3 ? 255 : Math.min(v, 90)))
  expect(await pixel(192, 2)).toEqual(tinted)
  expect(await ui('waterfall').evaluate(c => c.height)).toBeGreaterThanOrEqual(200)
  stub.feed = { status: 'Scanner not answering spectrum request' }
  await expect(ui('visit')).toContainText('Scanner not answering')
  // A transient status keeps the waterfall history.
  expect(await pixel(192, 2)).toEqual(tinted)
  const text = '  <TEST>   OK  '
  stub.words = { last_word: { sinad: 12, signal_sinad_valid: true, signal_sinad_score: 30 },
    transmissions: [{ kind: 'sounding', caller: 'TEST', channel: 'CH', start: 1, amd: [text] }] }
  await expect(ui('messages')).toContainText('TESTReceived sound')
  expect(await ui('messages').evaluate(el => el.textContent.endsWith('  <TEST>   OK  '))).toBe(true)
  await expect(ui('score')).toHaveText('30/30')
  await expect(ui('alerts')).toContainText('AMD received')
  stub.failures = [{ state: 'failed', to: 'TEST', claim: 'fake' }]
  await expect(ui('alerts')).toHaveText('Call failed · TEST')
  stub.scanner = { reachable: true, scanner: { links: [{ state: 'linked', station: 'TEST' }] } }
  await expect(ui('alerts')).toHaveText('Linked · TEST')
})

test('rapid channel changes leave the waterfall mostly signal rows, with sparse labels', async ({ page }) => {
  const ui = id => page.getByTestId(id)
  const spectrum = { channel: 'C0', channel_hz: 0, window: 0, count: 1025, hz_per_bin: 3.90625,
    bins: Array(1025).fill(-100), unit: 'dBFS', at: 1 }
  spectrum.bins[600] = -30
  let sequence = 0
  for (let change = 0; change < 5; change++) {
    for (let n = 0; n < 2; n++) {
      stub.feed = { sequence: ++sequence, spectrum: { ...spectrum, window: change, channel: 'C' + change } }
      await expect(ui('visit')).toContainText('C' + change)
      await page.waitForTimeout(300)
    }
  }
  // 10 rows, 5 of them separators that still carry signal; a label overlays at most one 16-row span.
  const stats = await ui('waterfall').evaluate(c => {
    const data = c.getContext('2d').getImageData(0, 0, c.width, 40).data
    const at = (x, y) => [...data.slice(4 * (y * c.width + x), 4 * (y * c.width + x) + 3)]
    let signal = 0, other = 0, labelRows = 0, separators = 0
    for (let y = 0; y < 10; y++) {
      if (at(600, y)[1] > 200) signal++
      else other++
      if (at(900, y)[0] > 140 && at(900, y)[1] > 120) separators++
    }
    for (let y = 0; y < 40; y++)
      if (Array.from({ length: 80 }, (_, x) => at(x, y).join()).includes('255,207,139')) labelRows++
    const below = Array.from({ length: 4 }, (_, i) => at(600, 10 + i)[1]).every(v => v === 0)
    return { signal, other, separators, labelRows, below }
  })
  expect(stats.signal).toBe(10)
  expect(stats.separators).toBe(5)
  expect(stats.below).toBe(true)
  expect(stats.labelRows).toBeGreaterThan(0)
  expect(stats.labelRows).toBeLessThanOrEqual(11) // one 10 px label, none stacked
})

test('Heard sorts live readings and selects the contact for a call', async ({ page }) => {
  const ui = id => page.getByTestId(id)
  const rows = ui('heardRows').getByRole('row')
  await page.keyboard.press('r')
  await expect(ui('heard')).toBeVisible()
  await expect(ui('source')).toHaveText('lqa')
  await expect(rows).toHaveCount(2)
  await expect(rows.first().getByRole('cell')).toHaveText([
    '', 'K2DEF', '—', '02:01:03', 'CH2', '0', '12', 'CH1, CH2', '17 dB', '30/30', 'TEST'
  ])
  await expect(rows.last().getByRole('cell').first()).toHaveText('★')
  await expect(rows.last().getByRole('cell').nth(9)).toHaveText('—')
  await page.keyboard.press('ArrowUp')
  await expect(rows.first()).toHaveAttribute('aria-selected', 'true')
  stub.heard.stations[0].last_heard = 8000
  await expect(rows.first()).toContainText('K1ABC')
  await expect(rows.last()).toHaveAttribute('aria-selected', 'true')
  await rows.first().click()
  await rows.last().click()
  await page.keyboard.press('Escape')
  await expect(ui('heard')).toBeHidden()
  await expect(ui('contacts').locator('option:checked')).toContainText('K2DEF')
  await page.keyboard.press('c')
  await expect(ui('summary')).toContainText('Call K2DEF')
  await page.keyboard.press('Escape')
})

test('LQA sorts channels by station and selects a contact for a call', async ({ page }) => {
  const ui = id => page.getByTestId(id)
  const rows = ui('lqaRows').getByRole('row')
  await page.keyboard.press('l')
  await expect(ui('lqa')).toBeVisible()
  await expect(ui('lqaPoll')).toHaveText('on')
  await expect(ui('lqaSelect')).toHaveText('off')
  await expect(rows).toHaveCount(3)
  await expect(rows.first().getByRole('cell')).toHaveText([
    'K1ABC', 'TEST', 'CH1', '18 dB', '2', '15 dB', '4', 'no'
  ])
  await expect(rows.nth(1).getByRole('cell')).toHaveText([
    'K1ABC', 'TEST', 'CH2', '12 dB', '0', '—', '—', 'no'
  ])
  await expect(rows.last().getByRole('cell')).toHaveText([
    'K2DEF', 'TEST', 'CH2', '—', '—', '—', '—', 'yes'
  ])
  await page.keyboard.press('ArrowDown')
  await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true')
  stub.ale.lqa[1].lqa.rx_sinad = 19
  await expect(rows.nth(1)).toContainText('19 dB')
  await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowDown')
  await expect(rows.last()).toHaveAttribute('aria-selected', 'true')
  await rows.first().click()
  await rows.last().click()
  await page.keyboard.press('Escape')
  await expect(ui('lqa')).toBeHidden()
  await expect(ui('contacts').locator('option:checked')).toContainText('K2DEF')
  await page.keyboard.press('c')
  await expect(ui('summary')).toContainText('Call K2DEF')
  await page.keyboard.press('Escape')
})

test('LQA clears readings and shows the controller error on receive-only stations', async ({ page }) => {
  await page.locator('[data-screen=lqa]').click()
  const rows = page.getByTestId('lqaRows').getByRole('row')
  await expect(rows).toHaveCount(3)
  stub.callsError = 'no station controller is set up for this radio'
  await expect(page.getByTestId('lqaError')).toHaveText(stub.callsError)
  await expect(rows).toHaveCount(0)
  await expect(page.getByTestId('lqaPoll')).toHaveText('—')
  await expect(page.getByTestId('lqaSelect')).toHaveText('—')
})

test('tone bars sit above the waterfall, hold and decay, and turn orange on a fresh word', async ({ page }) => {
  const ui = id => page.getByTestId(id)
  const tones = ui('tones').boundingBox()
  const wf = ui('waterfall').boundingBox()
  const plot = await tones
  expect(plot.y + plot.height).toBeLessThanOrEqual((await wf).y + 1)
  expect(plot.width).toBeCloseTo((await wf).width, 0)
  expect(plot.height).toBeGreaterThanOrEqual(60)
  expect(plot.height).toBeLessThanOrEqual(110)
  const pixel = (x, y) => ui('tones').evaluate((c, [x, y]) =>
    [...c.getContext('2d').getImageData(x, y, 1, 1).data], [x, y])
  const GREEN = [40, 220, 60, 255], ORANGE = [255, 110, 20, 255], YELLOW = [240, 220, 40, 255]
  const row = (sequence, bins) => ({ sequence, spectrum: { channel: 'TEST', channel_hz: 0, window: 1,
    count: 1025, hz_per_bin: 3.90625, bins, unit: 'dBFS', at: sequence } })
  const loud = Array(1025).fill(-100)
  loud[256] = -30 // 1000 Hz, bar 8: x = 256
  loud[64] = -30 // 250 Hz, bar 2: out of band
  stub.words = { last_word: { sinad: 12, channel: 'TEST', unix: 1 }, transmissions: [] }
  stub.feed = row(1, loud)
  await expect.poll(() => pixel(256, 95)).toEqual(GREEN)
  expect(await pixel(256, 20)).toEqual(GREEN) // strong: about 87 px of 100
  expect(await pixel(64, 95)).toEqual(YELLOW)
  expect(await pixel(224, 2)).toEqual([0, 0, 0, 255]) // bar 7 is short
  // Quiet rows keep arriving: the hold falls over several rows, not at once.
  const barHeight = () => ui('tones').evaluate(c => {
    const data = c.getContext('2d').getImageData(256, 0, 1, 100).data
    let top = 100
    while (top > 0 && data[4 * (top - 1) + 1] > 0) top--
    return 100 - top
  })
  expect(await barHeight()).toBeGreaterThan(80)
  let n = 100
  Object.defineProperty(stub, 'feed', { configurable: true, get: () => row(++n, Array(1025).fill(-100)) })
  const seen = new Set()
  for (let i = 0; i < 80 && !(seen.size > 2 && await barHeight() < 25); i++) {
    seen.add(await barHeight())
    await page.waitForTimeout(50)
  }
  expect(Math.max(...[...seen].filter(h => h < 80))).toBeGreaterThan(30) // passed through mid heights
  expect(await barHeight()).toBeLessThan(25)
  Object.defineProperty(stub, 'feed', { configurable: true, writable: true, value: row(2, Array(1025).fill(-100)) })
  // A new word on this channel turns the ALE tone bars orange; odd bins stay green.
  stub.words = { last_word: { sinad: 12, channel: 'TEST', unix: 2 }, transmissions: [] }
  await page.waitForTimeout(1300)
  stub.feed = row(3, loud)
  await expect.poll(() => pixel(256, 95)).toEqual(ORANGE)
  const odd = Array(1025).fill(-100)
  odd[224] = -30 // bar 7, 875 Hz
  stub.feed = row(4, odd)
  await expect.poll(() => pixel(224, 95)).toEqual(GREEN)
  // Word sync lapses after about two seconds.
  await page.waitForTimeout(2200)
  stub.feed = row(5, loud)
  await expect.poll(() => pixel(256, 95)).toEqual(GREEN)
  // Waterfall off clears the bars.
  stub.feed = { disabled: true, status: 'Waterfall off in station settings' }
  await expect(ui('visit')).toHaveText('Waterfall off')
  await expect.poll(() => pixel(256, 95)).toEqual([0, 0, 0, 0])
})

// #4: what the pinned core already does, exposed. Each transmission still goes through the y dialog.
test('group, AllCall and AnyCall calls', async ({ page }) => {
  const ui = id => page.getByTestId(id)
  const key = value => page.keyboard.press(value)
  const prepares = () => stub.frames.filter(frame => frame.cmd === 'ale_call_prepare')
  await expect(ui('calltype')).toHaveText('Individual')
  await key('t')
  await expect(ui('calltype')).toHaveText('Group')
  await expect(ui('dial')).toBeDisabled()
  await expect(ui('peer')).toHaveText('Mark two or more contacts · Space')
  await key(' ')
  await key('ArrowDown')
  await key(' ')
  await expect(ui('contacts')).toContainText('☑ ★ K1ABC')
  await expect(ui('contacts')).toContainText('☑ K2DEF')
  await expect(ui('peer')).toHaveText('K1ABC,K2DEF')
  await expect(ui('lqaOptions')).toBeHidden()
  await key('c')
  await expect(ui('summary')).toHaveText('Group call K1ABC,K2DEF on CH1?')
  expect(prepares().at(-1)).toMatchObject({ to: 'K1ABC,K2DEF', service: 'TEST' })
  expect(prepares().at(-1)).not.toHaveProperty('lqa_poll')
  await key('n')
  await key('t')
  await expect(ui('calltype')).toHaveText('AllCall')
  await expect(ui('peer')).toHaveText('@?@')
  await key('c')
  await expect(ui('summary')).toHaveText('AllCall @?@ on CH1?')
  await key('n')
  await key('k')
  await page.keyboard.type('b')
  await key('Escape')
  await expect(ui('peer')).toHaveText('@B@')
  await key('t')
  await expect(ui('calltype')).toHaveText('AnyCall')
  await expect(ui('peer')).toHaveText('@@B')
  await key('k')
  await page.keyboard.type('7')
  await key('Escape')
  await expect(ui('peer')).toHaveText('@B7')
  await key('c')
  await expect(ui('summary')).toHaveText('AnyCall @B7 on CH1?')
  await key('y')
  await expect.poll(() => stub.frames.filter(f => f.cmd === 'ale_call_confirm').length).toBe(1)
  await expect(ui('state')).toHaveText('Linked')
  await expect(ui('peer')).toHaveText('@B7')
  await key('e')
  await expect(ui('state')).toHaveText('Idle')
  await key('k')
  await page.keyboard.type('9')
  await key('Escape')
  await expect(ui('dial')).toBeDisabled()
  await expect(ui('peer')).toHaveText('One or two of A-Z 0-9 · K to edit')
  await key('t')
  await expect(ui('calltype')).toHaveText('Individual')
  await expect(ui('peer')).toHaveText('K2DEF')
  await expect(ui('contacts')).not.toContainText('☑')
})

test('LQA poll and best channel on an individual call', async ({ page }) => {
  const ui = id => page.getByTestId(id)
  const key = value => page.keyboard.press(value)
  const prepares = () => stub.frames.filter(frame => frame.cmd === 'ale_call_prepare')
  // The stub advertises lqa_poll only.
  await expect(ui('lqaOptions')).toBeVisible()
  await expect(ui('lqaBest')).toBeHidden()
  await key('p')
  await expect(ui('lqaPollOn')).toBeChecked()
  await key('c')
  await expect(ui('summary')).toHaveText('LQA poll K1ABC on CH1?')
  expect(prepares().at(-1)).toMatchObject({ to: 'K1ABC', lqa_poll: 'Y' })
  await key('n')
  stub.ale.lqa_select = true
  await expect(ui('lqaBest')).toBeVisible()
  await key('p')
  await key('b')
  await key('c')
  await expect(ui('summary')).toHaveText('Call K1ABC on CH2 (best by LQA)?')
  expect(prepares().at(-1)).toMatchObject({ to: 'K1ABC', lqa_select: 'Y' })
  expect(prepares().at(-1)).not.toHaveProperty('lqa_poll')
  await key('n')
  // AMD is never sent with LQA options.
  await key('m')
  await page.keyboard.type('Hi')
  await key('Enter')
  await expect(ui('summary')).toContainText('Send AMD to K1ABC')
  expect(prepares().at(-1)).toEqual(expect.not.objectContaining({ lqa_select: 'Y' }))
  await key('Escape')
  await key('Escape')
  // A finished poll is shown with its measurement both ways.
  stub.failures = [{ claim: 'C-9', to: 'K1ABC', service: 'TEST', channel: 'CH1', state: 'polled',
    lqa: { rx_sinad: 18, tx_sinad: 15 } }]
  await expect(ui('alerts')).toHaveText('LQA poll · K1ABC · RX SINAD 18 dB · TX SINAD 15 dB')
})

test('hold and release the scan', async ({ page }) => {
  const ui = id => page.getByTestId(id)
  // Window 0 is the scanner's "no visit in hand": nothing to hold.
  stub.scanner = { view: 'scanning', scanner: { state: 'scanning', window: 0, hold: null } }
  await expect(ui('state')).toHaveText('Scanning')
  await expect(ui('hold')).toBeDisabled()
  stub.scanner = undefined
  stub.state = 'Scanning'
  await expect(ui('hold')).toBeEnabled()
  await expect(ui('hold')).toHaveText(/Hold/)
  await page.keyboard.press('w')
  await expect(ui('state')).toHaveText('Held')
  expect(stub.frames.find(frame => frame.cmd === 'scanner_hold')).toMatchObject({ window: 2 })
  await expect(ui('hold')).toHaveText(/Scan/)
  await expect(ui('holdInfo')).toHaveText('Held on window 2 · 600 s left')
  await page.keyboard.press('w')
  await expect(ui('state')).toHaveText('Scanning')
  expect(stub.frames.filter(frame => frame.cmd === 'scanner_release')).toHaveLength(1)
  await expect(ui('holdInfo')).toHaveText('')
  expect(stub.frames.some(frame => frame.cmd.startsWith('ale_call_') || frame.cmd.startsWith('tuner_'))).toBe(false)
})

test('tuner status, bypass and tune behind y', async ({ page }) => {
  const ui = id => page.getByTestId(id)
  const key = value => page.keyboard.press(value)
  const tunes = () => stub.frames.filter(frame => frame.cmd === 'tuner_tune')
  await key('u')
  await expect(ui('tuner')).toBeVisible()
  await expect(ui('tunerStatus')).toHaveText('Fitted · channel CH1 · antenna 2')
  await key('b')
  await expect.poll(() => stub.frames.filter(frame => frame.cmd === 'tuner_bypass').length).toBe(1)
  await key('m')
  await expect(ui('summary')).toHaveText('Memory tune: a 10 W carrier on the tuned channel?')
  await key('n')
  await expect(ui('confirm')).toBeHidden()
  expect(tunes()).toHaveLength(0)
  await key('f')
  await key('y')
  await expect.poll(tunes).toMatchObject([{ kind: 'full', confirm: 'Y' }])
  await expect(ui('tunerResult')).toHaveText('Full tune done')
  await key('Escape')
  await expect(ui('tuner')).toBeHidden()
  stub.tuner = { tuner: null, fitted: false, why: 'no tuner is set up on this box (tuner-socket)' }
  await key('u')
  await expect(ui('tunerStatus')).toHaveText('No tuner · no tuner is set up on this box (tuner-socket)')
  await expect(ui('tunerTuneMemory')).toBeDisabled()
})

test('the technician shows by pose, and Settings turns him off and keeps the choice', async ({ page }) => {
  const shown = pose => page.locator('.tech.' + pose)
  await expect(shown('point')).toBeVisible()
  await expect(shown('done')).toBeHidden()
  expect(await shown('point').evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true)
  expect(await page.evaluate(() => document.fonts.check('700 27px barlow'))).toBe(true)
  await page.keyboard.press('h')
  await expect(page.getByTestId('techRow')).toBeHidden()
  await page.keyboard.press('Escape')
  await page.keyboard.press('s')
  await expect(page.getByTestId('tech')).toBeChecked()
  await page.getByTestId('tech').uncheck()
  await expect(shown('point')).toBeHidden()
  await page.reload()
  await expect(page.getByTestId('state')).toHaveText('Idle')
  await expect(shown('point')).toBeHidden()
  await expect(shown('done')).toBeHidden()
  await page.keyboard.press('s')
  await expect(page.getByTestId('tech')).not.toBeChecked()
  await page.getByTestId('tech').check()
  await expect(shown('point')).toBeVisible()
})

test('the waterfall never covers the panels above it', async ({ page }) => {
  for (const [width, height] of [[1366, 640], [1600, 760], [1500, 1000], [1920, 1080]]) {
    await page.setViewportSize({ width, height })
    const boxes = await page.evaluate(() => {
      const box = e => e.getBoundingClientRect()
      const signal = box(document.querySelector('[data-testid=signal]')).top
      const inside = [...document.querySelectorAll('main section, main button, main select, main input')]
        .filter(e => e.offsetParent)
      return { signal, lowest: Math.max(...inside.map(e => box(e).bottom)),
        contacts: box(document.querySelector('select')).height, plot: box(document.querySelector('.fall')).height,
        page: document.documentElement.scrollHeight }
    })
    expect(boxes.lowest, `${width}x${height}`).toBeLessThanOrEqual(boxes.signal)
    expect(boxes.contacts, `${width}x${height}`).toBeGreaterThanOrEqual(60)
    expect(boxes.plot).toBeGreaterThanOrEqual(130)
    if (height >= 760) expect(boxes.page, `${width}x${height}`).toBeLessThanOrEqual(height)
  }
})
