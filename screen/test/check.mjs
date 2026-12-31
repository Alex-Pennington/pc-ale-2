import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { commands } from '../core.js'

function inspect(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'test'].includes(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      inspect(path)
      continue
    }
    if (/\.(woff2|png)$/.test(entry.name)) continue // a font or a picture: not text, and it can ask for nothing
    const text = readFileSync(path, 'utf8')
    assert.doesNotMatch(text, /https?:\/\//i, path)
    for (const match of text.matchAll(/(?:[a-z][\w+.-]*:)?\/\/([^;\s'"<>\\`]+)/gi)) {
      assert.equal(match[0], 'ws://127.0.0.1:4101/ws', path + ' unexpected URL')
    }
    assert.doesNotMatch(text, /\blocalhost\b|\b(?!127\.0\.0\.1\b)(?:\d{1,3}\.){3}\d{1,3}\b/i, path)
    if (path !== 'core.js') assert.doesNotMatch(text, /new\s+WebSocket|\.send\s*\(/, path)
  }
}
inspect('.')
console.log('Offline check passed')
const api = JSON.parse(readFileSync('../build/marscom/station/apps/gale-web/src/core/core-api.json'))
for (const cmd of Object.values(commands)) {
  assert.ok(Object.hasOwn(api.commands, cmd) || ['help_ask', 'spectrum_latest'].includes(cmd), cmd)
}
console.log('Contract check passed for', Object.keys(commands).length, 'commands')
