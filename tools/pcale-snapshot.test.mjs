import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { snapshot } from './pcale-snapshot.mjs'

const commands = ['scanner_status', 'ale_calls', 'word_feed', 'heard_stations',
  'station_health', 'settings_list']

async function listen(server, port = 0) {
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}

function stop(server) {
  server.closeAllConnections()
  return new Promise(resolve => server.close(resolve))
}

function frame(reply) {
  const data = Buffer.from(JSON.stringify(reply))
  const header = Buffer.alloc(data.length < 126 ? 2 : data.length < 65536 ? 4 : 10)
  header[0] = 129
  header[1] = header.length === 2 ? data.length : header.length === 4 ? 126 : 127
  if (header.length === 4) header.writeUInt16BE(data.length, 2)
  if (header.length === 10) header.writeUInt32BE(data.length, 6)
  return Buffer.concat([header, data])
}

async function fixture(t) {
  const f = { posts: [], batches: [], logs: [], status: 200, value: 'sample' }
  const receiver = createServer(async (req, res) => {
    assert.equal(req.method, 'POST')
    assert.equal(req.url, '/snapshot')
    assert.equal(req.headers['content-type'], 'application/json')
    assert.equal(req.headers.authorization, undefined)
    let body = ''
    for await (const part of req.setEncoding('utf8')) body += part
    f.posts.push(JSON.parse(body))
    res.writeHead(f.status).end()
  })
  const host = createServer()
  t.after(() => Promise.all([stop(host), stop(receiver)]))
  const port = await listen(host)
  const target = await listen(receiver)
  host.on('upgrade', (req, socket) => {
    assert.equal(req.url, '/ws')
    assert.equal(req.headers.host, '127.0.0.1:' + port)
    assert.equal(req.headers.origin, 'http://' + req.headers.host)
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] +
      '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\n' +
      'Upgrade: websocket\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
    const batch = {}
    f.batches.push(batch)
    let buf = Buffer.alloc(0)
    socket.on('end', () => socket.end())
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk])
      while (buf.length >= 6) {
        if (buf[0] === 136) return socket.end()
        assert.equal(buf[0], 129)
        assert.ok(buf[1] & 128)
        const n = buf[1] & 127
        if (buf.length < 6 + n) return
        const data = buf.subarray(6, 6 + n)
        for (let i = 0; i < n; i++) data[i] ^= buf[2 + i % 4]
        buf = buf.subarray(6 + n)
        const read = JSON.parse(data)
        const { cmd, rid } = read
        assert.deepEqual(read, { cmd, rid })
        assert.ok(Number.isInteger(rid))
        assert.ok(commands.includes(cmd) && !Object.hasOwn(batch, cmd))
        batch[cmd] = cmd === 'settings_list' ? { rid, ok: false, error: 'unavailable' }
          : { rid, ok: true, value: cmd === 'word_feed' ? f.value : cmd }
        if (Object.keys(batch).length === 6) {
          const frames = Object.values(batch).reverse().map(frame)
          const bytes = Buffer.concat(frames)
          socket.write(bytes.subarray(0, 3))
          socket.write(bytes.subarray(3))
        }
      }
    })
  })
  let time
  const client = snapshot({ port, url: 'http://127.0.0.1:' + target + '/snapshot' },
    () => time, line => f.logs.push(line))
  f.tick = async seconds => {
    time = 1700000000123 + seconds * 1000
    await client.poll()
    await client.settled()
  }
  f.down = () => stop(receiver)
  f.up = () => listen(receiver, target)
  f.hostDown = () => stop(host)
  f.hostUp = () => listen(host, port)
  return f
}

test('six reads, unchanged replies including errors, changes and full refresh', async t => {
  const f = await fixture(t)
  await f.tick(0)
  assert.deepEqual(Object.keys(f.batches[0]), commands)
  assert.deepEqual(f.posts, [{ v: 1, t: 1700000000.123, replies: f.batches[0] }])
  await f.tick(2)
  assert.notEqual(f.batches[1].ale_calls.rid, f.batches[0].ale_calls.rid)
  assert.equal(f.posts.length, 1)
  f.value = { rid: 1 }
  await f.tick(4)
  f.value.rid++
  await f.tick(6)
  await f.tick(34)
  assert.equal(f.posts.length, 3)
  await f.tick(36)
  assert.equal(f.posts.length, 4)
  assert.deepEqual(f.posts.at(-1).replies, f.batches.at(-1))
  assert.deepEqual(f.logs, ['host connected', 'posting ok'])
})

test('500 doubles spacing up to 60 seconds, success resets it', async t => {
  const f = await fixture(t)
  f.status = 500
  for (let s = 0; s <= 180; s += 2) {
    f.value = s
    await f.tick(s)
  }
  assert.deepEqual(f.posts.map(p => p.replies.word_feed.value), [0, 4, 12, 28, 60, 120, 180])
  assert.equal(f.batches.length, 91)
  assert.deepEqual(f.logs, ['host connected', 'posting failing HTTP 500'])
  f.status = 204
  await f.tick(240)
  f.value = 242
  await f.tick(242)
  assert.equal(f.posts.length, 9)
  assert.equal(f.logs.at(-1), 'posting ok')
})

test('connection refused backs off and posts only fresh data', async t => {
  const f = await fixture(t)
  await f.down()
  await f.tick(0)
  await f.tick(4)
  assert.match(f.logs.at(-1), /posting failing ECONNREFUSED/)
  await f.up()
  await f.tick(10)
  assert.equal(f.posts.length, 0)
  f.value = 'fresh'
  await f.tick(12)
  assert.deepEqual(f.posts.map(p => p.replies.word_feed.value), ['fresh'])
})

test('refuses oversized UTF-8 body once and recovers', async t => {
  const f = await fixture(t)
  f.value = 'é'.repeat(131000)
  await f.tick(0)
  await f.tick(2)
  assert.equal(f.posts.length, 0)
  assert.equal(f.logs.filter(line => line.includes('256 KB')).length, 1)
  f.value = 'small'
  await f.tick(4)
  assert.equal(f.posts.length, 1)
})

test('host outage logs once and sends nothing until recovery', async t => {
  const f = await fixture(t)
  await f.hostDown()
  await f.tick(0)
  await f.tick(2)
  assert.deepEqual(f.logs, ['host failing ECONNREFUSED'])
  assert.equal(f.posts.length, 0)
  await f.hostUp()
  await f.tick(4)
  assert.equal(f.posts.length, 1)
  assert.equal(f.logs[1], 'host connected')
})
