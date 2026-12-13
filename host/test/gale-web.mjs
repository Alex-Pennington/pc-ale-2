// Run after scripts/build-host.sh with Node 22.18+ and greybeard-ale-public initialized.
// Use the same checker as gale-web/src/core/core-api.test.ts, with a live WebSocket.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { conform, DECLARED_REPLIES } from '../../greybeard-ale-public/apps/gale-web/src/core/contract.ts';

const probe = createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const { port } = probe.address();
await new Promise(done => probe.close(done));

const base = resolve(homedir(), '.cache/pc-ale-2-t');
await mkdir(base, { recursive: true });
const dir = await mkdtemp(base + '/');
let host, ws;
try {
    // Obviously fake station and addresses, with no controller or help runner.
    await writeFile(dir + '/station.conf',
        `station = TEST1\ndb-dir = ${dir}\ngale-dir = ${dir}\nown-address = ${dir}/own\n`);
    await writeFile(dir + '/own', 'FAKE1\nFAKE2\n');
    await writeFile(dir + '/TEST1.channels', 'PNA CHANNEL PLAN 1\nFAKE-A|||TEST|fake\n');
    host = spawn(resolve('build/host/pcale-host'),
        ['--station', dir + '/station.conf', '--port', String(port)], { cwd: dir, stdio: 'inherit' });
    await once(host, 'spawn');
    for (let i = 0; i < 50; ++i) {
        assert.equal(host.exitCode, null, 'host exited during startup');
        ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        try {
            await once(ws, 'open', { signal: AbortSignal.timeout(1000) });
            break;
        } catch {
            ws.close();
            await delay(50);
        }
    }
    assert.equal(ws.readyState, WebSocket.OPEN);
    const checked = [];
    const reads = [
        'status', 'heard_stations', 'word_feed', 'channels_list', 'channels_get_full',
        'channels_reload', 'identity_get', 'scanner_status', 'rx_log', 'rx_raw',
        'receivers_status', 'captures_list', 'station_health', 'station_log', 'setup_status',
        'settings_list', 'keying_settings', 'guide_get', 'guide_list', 'guide_page_get',
        'guide_help', 'guide_start', 'help_ask'
    ];
    for (const cmd of reads) {
        const args = {
            guide_get: { id: 'MAIN' }, guide_page_get: { id: 'MAIN' }, guide_help: { screen: 'MAIN' },
            help_ask: { question: 'Test?', screen: '{}' }
        };
        const incoming = once(ws, 'message', { signal: AbortSignal.timeout(3000) });
        ws.send(JSON.stringify({ cmd, ...args[cmd] }));
        const [event] = await incoming;
        const reply = JSON.parse(event.data);
        if (cmd === 'help_ask') {
            assert.equal(reply.ok, false);
            assert.match(reply.error, /help-unit is not set/);
            continue;
        }
        assert.equal(reply.ok, true, cmd);
        if (DECLARED_REPLIES.includes(cmd)) {
            assert.deepEqual(conform(cmd, reply), []);
            checked.push(cmd);
        }
    }
    assert.deepEqual(checked, ['status', 'heard_stations', 'word_feed']);
    console.log(`${reads.length} live reads passed, including unconfigured help_ask refusal`);
    console.log('gale-web contract passed for', checked.join(', '));
} finally {
    ws?.close();
    if (host?.pid && host.exitCode === null && host.signalCode === null) {
        host.kill();
        await once(host, 'exit');
    }
    await rm(dir, { recursive: true, force: true });
}
