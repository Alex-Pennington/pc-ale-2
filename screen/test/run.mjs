import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const browsers = join(tmpdir(), 'browsers')
if (existsSync(browsers)) process.env.PLAYWRIGHT_BROWSERS_PATH ??= browsers
const system = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'].find(existsSync)
if (system) process.env.CHROMIUM_PATH ??= system
const spec = process.argv.includes('--real') ? 'test/real-host.spec.js' : 'test/screen.spec.js'
const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test',
  spec, '--output=test/results'], { stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
