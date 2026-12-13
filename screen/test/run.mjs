import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const browsers = join(tmpdir(), 'browsers')
if (existsSync(browsers)) process.env.PLAYWRIGHT_BROWSERS_PATH ??= browsers
const system = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'].find(existsSync)
if (system) process.env.CHROMIUM_PATH ??= system
execFileSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test',
  'test/screen.spec.js', '--output=test/results'], { stdio: 'inherit' })
