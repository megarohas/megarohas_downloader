// Быстрый невидимый запуск: окно не показывается (MEGADL_TEST=1), скриншот в test-out/.
import { _electron as electron } from 'playwright-core'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const out = join(root, 'test-out')
mkdirSync(out, { recursive: true })
const userData = process.env.UD ?? mkdtempSync(join(tmpdir(), 'megadl-ud-'))
const app = await electron.launch({ args: [root], cwd: root, env: { ...process.env, MEGADL_TEST: '1', MEGADL_USERDATA: userData, MEGADL_PICK_FOLDER: out } })
const page = await app.firstWindow()
page.on('console', (m) => console.log('[console]', m.type(), m.text()))
page.on('pageerror', (e) => console.log('[pageerror]', e.message))
await page.waitForSelector('#url', { timeout: 15000 })
await page.waitForTimeout(800)
await page.screenshot({ path: join(out, 'smoke.png') })
console.log('ok', await page.title(), userData)
await app.close()
