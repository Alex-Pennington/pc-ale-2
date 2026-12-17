import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { WebSocketServer } from 'ws'

export async function start() {
  const server = createServer((req, res) => {
    const path = req.url === '/' ? '/index.html' : req.url
    const type = { '/index.html': 'text/html', '/screen.js': 'text/javascript',
      '/screen.css': 'text/css', '/core.js': 'text/javascript' }[path]
    if (!type) return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' })
    res.end(readFileSync('.' + path))
  })
  const ws = new WebSocketServer({ server, path: '/ws' })
  const frames = []
  const station = { address: 'K1ABC', service: 'TEST', favourite: true, name: 'Base' }
  const incoming = { service: 'TEST', channel: 'CH1', caller: station.address, end: 1234 }
  const link = { service: 'TEST', channel: 'CH1', to: station.address, role: 'caller',
    since: new Date().toISOString() }
  const stub = {
    state: 'Idle', frames,
    ale: { service: 'TEST', lqa_poll: true, lqa_select: false, lqa: [
      { to: 'K2DEF', service: 'TEST', channel: 'CH2', failed: true, lqa: null },
      { to: 'K1ABC', service: 'TEST', channel: 'CH2', failed: false,
        lqa: { rx_sinad: 12, rx_ber: 0, tx_sinad: null } },
      { to: 'K1ABC', service: 'TEST', channel: 'CH1', failed: false,
        lqa: { rx_sinad: 18, rx_ber: 2, tx_sinad: 15, tx_ber: 4 } }
    ] },
    heard: { source: 'lqa', stations: [
      { ...station, last_heard: 3600, best_signal_sinad_score: 31 },
      { address: 'K2DEF', service: 'TEST', favourite: false, name: null, last_heard: 7263,
        last_channel: 'CH2', heard_24h: 0, heard: 12, channels: ['CH1', 'CH2'],
        best_sinad: 17, best_signal_sinad_score: 30 }
    ] },
    help: { status: 'answered', thread: 'topic-1', lines: ['Ready [Guide p. 1]'] },
    close() {
      for (const client of ws.clients) client.terminate()
      ws.close()
      server.close()
    }
  }
  let prepared, sequence = 0
  function reply(req) {
    const linked = stub.state === 'Linked'
    switch (req.cmd) {
      case 'spectrum_latest': return stub.feed || { status: 'No link-socket configured' }
      case 'scanner_status': return stub.scanner || { view: stub.state.toLowerCase(), scanner: { state: stub.state.toLowerCase() } }
      case 'heard_stations': return stub.heard
      case 'word_feed': return stub.words || {
        incoming: stub.state === 'Incoming' ? incoming : null,
        transmissions: stub.state === 'Idle' ? [] : [{ ...incoming, start: 3600, amd: ['CHECK IN'] }],
        last_word: { sinad: 17, channel: 'CH1' }
      }
      case 'station_health': return { clock: { wwv: { fix: true }, gps: { fresh: true, fix: true } }, health: { state: 'OK' } }
      case 'ale_calls':
        if (stub.callsError) return { ok: false, error: stub.callsError }
        return { ale: stub.ale, linked: linked ? [link] : [],
          calls: stub.failures || (linked ? [{ ...link, claim: 'C-1', state: 'linked', lqa: { rx_sinad: 15 } }] : []) }
      case 'ale_call_prepare':
        prepared = { ...req, id: 'AC-' + ++sequence }
        return { prepare_id: prepared.id, confirm: { to: req.to, channel: 'CH1' } }
      case 'ale_call_confirm':
        if (req.confirm !== 'Y' || req.prepare_id !== prepared?.id) return { ok: false }
        link.to = prepared.to
        prepared = null
        stub.state = 'Linked'
        return {}
      case 'ale_call_release':
        stub.state = 'Idle'
        return { released: true }
      case 'settings_list': return { settings: [{ label: 'Mode', value: 'Test' }] }
      case 'help_ask': return stub.help
      case 'ale_call_cancel':
        if (req.prepare_id !== prepared?.id) return { ok: false }
        prepared = null
        return { dropped: true }
      default: return { ok: false, error: 'Unexpected command' }
    }
  }
  ws.on('connection', socket => socket.on('message', data => {
    const req = JSON.parse(data)
    frames.push(req)
    socket.send(JSON.stringify({ rid: req.rid, ok: true, ...reply(req) }))
  }))
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  stub.port = server.address().port
  return stub
}
