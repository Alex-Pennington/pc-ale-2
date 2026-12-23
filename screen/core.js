// Only these operations can reach the wire. The offline test checks the values.
export const commands = Object.freeze({
  spectrum: 'spectrum_latest', scanner: 'scanner_status', calls: 'ale_calls', words: 'word_feed',
  contacts: 'heard_stations', health: 'station_health', settings: 'settings_list',
  prepare: 'ale_call_prepare', confirm: 'ale_call_confirm', cancel: 'ale_call_cancel',
  release: 'ale_call_release', ask: 'help_ask',
  scanHold: 'scanner_hold', scanRelease: 'scanner_release',
  tuner: 'tuner_status', tunerBypass: 'tuner_bypass', tunerTune: 'tuner_tune'
})

let socket
let sequence = 0
const pending = new Map()

export function connect(onOpen, onClose) {
  if (location.hostname !== '127.0.0.1') throw new Error('PC-ALE requires loopback')
  socket = new WebSocket('/ws')
  socket.onopen = onOpen
  socket.onmessage = event => {
    const reply = JSON.parse(event.data)
    const request = pending.get(reply.rid)
    if (!request) return
    pending.delete(reply.rid)
    if (reply.ok) request.resolve(reply)
    else request.reject(new Error(reply.error || reply.why || 'Request refused'))
  }
  socket.onclose = () => {
    for (const request of pending.values()) request.reject(new Error('Disconnected'))
    pending.clear()
    onClose()
    setTimeout(() => connect(onOpen, onClose), 2000)
  }
}

export function request(operation, fields = {}) {
  return new Promise((resolve, reject) => {
    if (!Object.hasOwn(commands, operation)) throw new Error('Unknown command')
    if (socket.readyState !== WebSocket.OPEN) throw new Error('Disconnected')
    const rid = ++sequence
    socket.send(JSON.stringify({ ...fields, cmd: commands[operation], rid }))
    pending.set(rid, { resolve, reject })
  })
}
