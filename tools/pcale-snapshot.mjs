import { createHash, randomBytes } from 'node:crypto'
import { request } from 'node:http'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'

const reads = ['scanner_status', 'ale_calls', 'word_feed', 'heard_stations',
  'station_health', 'settings_list']
const limit = 256 * 1024
const oversized = new Error('snapshot exceeds 256 KB')
const guid = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
let sequence = 0

// Requests and control frames always fit the short length form.
function send(socket, opcode, data) {
  const mask = randomBytes(4)
  const frame = Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | data.length]), mask, data])
  for (let i = 0; i < data.length; i++) frame[6 + i] ^= mask[i % 4]
  socket.write(frame)
}

async function receive(socket, head, pending) {
  let buffer = head
  let fragments = []
  let size = 0
  const replies = {}
  const raw = {}
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for await (const chunk of socket) {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 2) {
      const [flags, length] = buffer
      const opcode = flags & 15
      const final = flags & 128
      if (flags & 112 || length & 128) throw Error('invalid frame')
      const offset = length === 127 ? 10 : length === 126 ? 4 : 2
      if (buffer.length < offset) break
      if (length === 127 && buffer.readUInt32BE(2)) throw oversized
      const n = length === 127 ? buffer.readUInt32BE(6)
        : length === 126 ? buffer.readUInt16BE(2) : length
      if (opcode >= 8 && (!final || n > 125)) throw Error('invalid control frame')
      if (n > limit) throw oversized
      if (buffer.length < offset + n) break
      const data = buffer.subarray(offset, offset + n)
      buffer = buffer.subarray(offset + n)
      if (opcode === 9) {
        send(socket, 10, data)
        continue
      }
      if (opcode === 10) continue
      if (opcode === 8) throw Error('host closed')
      if (opcode !== (fragments.length ? 0 : 1)) throw Error('expected text')
      size += n
      if (size > limit) throw oversized
      fragments.push(data)
      if (!final) continue
      const json = decoder.decode(Buffer.concat(fragments))
      fragments = []
      size = 0
      const { rid, ...fields } = JSON.parse(json)
      const cmd = pending.get(rid)
      if (!cmd) continue
      pending.delete(rid)
      replies[cmd] = fields
      raw[cmd] = json
      if (!pending.size) {
        send(socket, 8, Buffer.alloc(0))
        return { replies, raw }
      }
    }
  }
  throw Error('incomplete replies')
}

function readHost(port, timeout) {
  const key = randomBytes(16).toString('base64')
  const accept = createHash('sha1').update(key + guid).digest('base64')
  const authority = '127.0.0.1:' + port
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, path: '/ws', agent: false,
      headers: {
        Host: authority, Origin: 'http://' + authority, Connection: 'Upgrade',
        Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key
      }
    })
    let connection = req
    const timer = setTimeout(() => connection.destroy(Error('host timeout')), timeout)
    req.on('error', error => {
      clearTimeout(timer)
      reject(error)
    })
    req.on('response', response => {
      clearTimeout(timer)
      response.destroy()
      reject(Error('upgrade refused'))
    })
    req.on('upgrade', async (response, socket, head) => {
      connection = socket
      try {
        if (response.statusCode !== 101 || response.headers.upgrade?.toLowerCase() !== 'websocket'
          || response.headers['sec-websocket-accept'] !== accept) throw Error('invalid upgrade')
        const pending = new Map()
        for (const cmd of reads) {
          const rid = ++sequence
          pending.set(rid, cmd)
          send(socket, 1, Buffer.from(JSON.stringify({ cmd, rid })))
        }
        resolve(await receive(socket, head, pending))
      } catch (error) {
        reject(error)
      } finally {
        clearTimeout(timer)
        socket.destroy()
      }
    })
    req.end()
  })
}

export function snapshot({ port = 4101, url, interval = 2000, fullEvery = 30000 },
  now = Date.now, log = console.error) {
  let previous, lastSent, inFlight
  let nextAttempt = 0
  let delay = interval
  const states = new Map()
  function state(name, value, reason = '') {
    if (states.get(name) === value) return
    states.set(name, value)
    log([name, value, reason].filter(Boolean).join(' '))
  }

  async function post(body, replies, time) {
    let failure
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
        redirect: 'manual', signal: AbortSignal.timeout(10000)
      })
      await response.body?.cancel()
      if (!response.ok) failure = 'HTTP ' + response.status
    } catch (error) {
      failure = error.cause?.code || error.name
    }
    if (!failure) {
      state('posting', 'ok')
      previous = replies
      lastSent = time
      delay = interval
      nextAttempt = 0
    } else {
      state('posting', 'failing', failure)
      delay = Math.min(60000, delay * 2)
      nextAttempt = time + delay
    }
  }

  async function poll(time = now()) {
    let result
    try {
      result = await readHost(port, interval)
      state('host', 'connected')
    } catch (error) {
      if (error === oversized) state('body', 'refused', error.message)
      else state('host', 'failing', error.code || (error.constructor === Error ? error.message : error.name))
      return
    }
    const { replies, raw } = result
    // Embed the original JSON to preserve even integers beyond JS precision.
    const entries = reads.map(cmd => JSON.stringify(cmd) + ':' + raw[cmd])
    const body = '{"v":1,"t":' + now() / 1000 + ',"replies":{' + entries.join(',') + '}}'
    if (Buffer.byteLength(body) > limit) {
      state('body', 'refused', oversized.message)
      return
    }
    if (states.has('body')) state('body', 'within limit')
    if (inFlight || time < nextAttempt) return
    if (time - lastSent < fullEvery && isDeepStrictEqual(replies, previous)) return
    inFlight = post(body, replies, time).finally(() => { inFlight = undefined })
  }

  // A slow receiver never stalls local reads. Keep at most one POST outstanding.
  // Compare scheduled ticks so read latency cannot push a refresh one tick late.
  async function run(tick = performance.now()) {
    await poll(tick)
    const next = Math.max(tick + interval, performance.now())
    setTimeout(run, Math.max(0, next - performance.now()), next)
  }
  return { run, poll, settled: () => inFlight }
}

function options() {
  const { values } = parseArgs({ options: {
    'host-port': { type: 'string', default: '4101' },
    url: { type: 'string' },
    interval: { type: 'string', default: '2' },
    'full-every': { type: 'string', default: '30' }
  } })
  const url = new URL(values.url)
  const port = Number(values['host-port'])
  const interval = Number(values.interval) * 1000
  const fullEvery = Number(values['full-every']) * 1000
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      !Number.isInteger(port) || port < 1 || port > 65535 ||
      !(interval >= 1 && interval <= 2147483647) ||
      !(fullEvery > 0 && Number.isFinite(fullEvery))) throw Error('invalid options')
  return { port, url, interval, fullEvery }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    snapshot(options()).run()
  } catch {
    console.error('Usage: node pcale-snapshot.mjs --url URL [--host-port N] [--interval S] [--full-every S]')
    process.exitCode = 1
  }
}
