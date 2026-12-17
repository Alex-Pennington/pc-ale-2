import { test, expect } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { resolve } from 'node:path'

const screen = resolve(import.meta.dirname, '..')
const binary = resolve(screen, '../build/host/pcale-host')
if (!existsSync(binary)) {
  console.error('Missing build/host/pcale-host — run scripts/build-host.sh first')
  process.exit(1)
}

test.use({ launchOptions: { executablePath: process.env.CHROMIUM_PATH } })

// Entirely fake station, heard addresses, scan and word data. No radio.
async function station(dir) {
  await writeFile(dir + '/station.conf', `# Fake station for Playwright
station = TEST1
db-dir = ${dir}
gale-dir = ${dir}
own-address = ${dir}/own
lqa-db = ${dir}/fake.sqlite
words = ${dir}/fake-words
scan-log = ${dir}/fake-scan.log
link-socket = ${dir}/scan.sock
link-poll-ms = 200
`)
  await writeFile(dir + '/own', 'FAKE1\n')
  execFileSync('python3', ['-c', `
import sqlite3
with sqlite3.connect("fake.sqlite") as db:
    db.executescript("""
        CREATE TABLE transmissions(caller TEXT, khz REAL, start REAL, end REAL, sinad_mean REAL);
        INSERT INTO transmissions VALUES ('FAKE2', NULL, 1800000000, 1800000001, 12),
                                         ('FAKE3', NULL, 1800000010, 1800000011, 13);
    """)
`], { cwd: dir })
  const word = { unix: Date.now() / 1000 - 10, khz: 13579.246, label: 'FAKE-RX',
    type: 'TIS', chars: 'ZZ9', word: 'a1b2c3', sinad: 17, window: 1, engine: 'local' }
  await writeFile(dir + '/fake-words.jsonl', JSON.stringify(word) + '\n')
  await writeFile(dir + '/fake-scan.log', '[ale_scan_gangleri] 2026-01-01T00:00:00Z starting ale-scan (fake)\n')
}

let host, dir, url
const scanner = createServer(socket => {
  socket.once('data', data => {
    if (data.toString() === 'spectrum on\n') {
      const spectrum = { channel: 'FAKE-A', window: 1, channel_hz: 0, at: 1,
        unit: 'dBFS', count: 1025, hz_per_bin: 3.90625, bins: Array(1025).fill(-80) }
      socket.write('{"ok":true}\n' + JSON.stringify({ spectrum }) + '\n')
      return
    }
    socket.end(JSON.stringify({
      ok: true, state: 'scan', window: 1, channel_labels: ['FAKE-A', 'FAKE-B']
    }) + '\n')
  })
})

test.beforeAll(async () => {
  const base = resolve(homedir(), '.cache/pc-ale-2-t')
  await mkdir(base, { recursive: true })
  dir = await mkdtemp(base + '/')
  await station(dir)
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address()
  await new Promise(done => probe.close(done))
  url = `http://127.0.0.1:${port}/`
  host = spawn(binary, ['--port', String(port), '--screen-dir', screen, '--station', dir + '/station.conf'],
    { cwd: dir, stdio: 'inherit' })
  await once(host, 'spawn')
  await expect.poll(async () => {
    if (host.exitCode !== null) throw new Error('pcale-host exited during startup')
    return fetch(url).then(response => response.status, () => 0)
  }).toBe(200)
})

test.afterAll(async () => {
  if (host?.pid && host.exitCode === null && host.signalCode === null) {
    host.kill()
    await once(host, 'exit')
  }
  if (scanner.listening) await new Promise(done => scanner.close(done))
  if (dir) await rm(dir, { recursive: true, force: true })
})

test('Idle → Scanning, station reads and safe command refusals', async ({ page }) => {
  const ui = id => page.getByTestId(id)
  const key = value => page.keyboard.press(value)
  const sent = []
  page.on('websocket', ws => ws.on('framesent', ({ payload }) => sent.push(JSON.parse(payload).cmd)))
  await page.goto(url)
  await expect(page).toHaveTitle('PC-ALE 2.0')
  await expect(ui('state')).toHaveText('Idle')
  await ui('state').evaluate(node => {
    window.states = [node.textContent]
    new MutationObserver(() => window.states.push(node.textContent)).observe(node, { childList: true })
  })
  await expect(ui('contacts').locator('option')).toHaveText(['FAKE3', 'FAKE2'])
  await expect(ui('frequency')).toContainText('FAKE-RX')
  await expect(ui('snr')).toContainText('SINAD 17 dB')
  await expect(ui('visit')).toContainText('Scanner not answering')
  scanner.listen(dir + '/scan.sock')
  await once(scanner, 'listening')
  await expect(ui('state')).toHaveText('Scanning')
  await expect(ui('frequency')).toContainText('FAKE-A, FAKE-B')
  await expect(ui('visit')).toContainText('FAKE-A · 0 Hz')
  await key('h')
  await expect(ui('details')).toContainText('In the lineage of PC-ALE by Charles Brain, G4GUO, and Steve Hajducek, N2CKH.')
  await key('Escape')

  await key('c')
  await expect(ui('notice')).toBeVisible()
  await expect(ui('notice')).toContainText('no station controller')
  await expect(ui('confirm')).toBeHidden()
  await key('m')
  await ui('text').fill('FAKE AMD')
  await key('Enter')
  await expect.poll(() => sent.filter(cmd => cmd === 'ale_call_prepare').length).toBe(2)
  await expect(ui('confirm')).toBeHidden()
  await expect(ui('notice')).toBeVisible()
  await expect(ui('notice')).toContainText('no station controller')
  await expect(ui('send')).toBeEnabled()
  await expect(ui('text')).toHaveValue('FAKE AMD')
  await key('Escape')

  // No local claim exists without a controller. E reports the ale_calls refusal without
  // inventing a claim. Exercise the release refusal separately over the same WS.
  await expect(ui('end')).toBeHidden()
  await key('e')
  await expect(ui('notice')).toBeVisible()
  await expect(ui('notice')).toContainText('End Call: no station controller')
  expect(sent.filter(cmd => cmd.startsWith('ale_call_')))
    .toEqual(['ale_call_prepare', 'ale_call_prepare'])
  const refusal = await page.evaluate(async () => {
    const { request } = await import('/core.js')
    return request('release', { claim: 'FAKE-CLAIM' }).catch(error => error.message)
  })
  expect(sent).toContain('ale_call_release')
  expect(refusal).toContain('no station controller')
  await expect(ui('state')).toHaveText('Scanning')
  expect(await page.evaluate(() => window.states)).not.toContain('Linked')
})

// These steps need an incoming word sequence and a controller fixture.
test.fixme('Scanning → Incoming', async () => {})
test.fixme('Incoming → Linked', async () => {})
