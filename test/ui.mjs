// Проверка через интерфейс: невидимое окно (MEGADL_TEST=1), клики Playwright.
//   node test/ui.mjs short|options URL|section URL FROM TO|cancel URL|playlist URL|share URL
import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const BIN = join(root, 'build/bin', `${process.platform}-${process.arch}`)
const [mode = 'short', ...args] = process.argv.slice(2)
const out = join(root, 'test-out', mode)
mkdirSync(out, { recursive: true })
const userData = process.env.UD ?? mkdtempSync(join(tmpdir(), 'megadl-ud-'))
const app = await electron.launch({ args: [root], cwd: root, env: { ...process.env, MEGADL_TEST: '1', MEGADL_USERDATA: userData, MEGADL_PICK_FOLDER: out, MEGADL_TEST_UPDATE: process.env.UPD ?? '0' } })
const page = await app.firstWindow()
page.on('pageerror', (e) => console.log('[pageerror]', e.message))
page.on('console', (m) => m.type() === 'error' && console.log('[console]', m.text()))
const t0 = Date.now()
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)
const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) })
const probe = (f) => execFileSync(join(BIN, 'ffprobe'), ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,start_time:format=duration', '-of', 'compact', f], { encoding: 'utf8' }).trim()
const dumpLog = async (id) => (await page.evaluate((id) => window.api.call('getLog', id), id)).join('\n')

async function find(url) {
  await page.fill('#url', url)
  await page.press('#url', 'Enter')
  const card = page.locator('.card').last()
  await card.locator('.opt').first().waitFor({ timeout: 120000 }).catch(async (e) => {
    await shot('find-failed')
    console.log(await dumpLog(null))
    throw e
  })
  return card
}

async function waitState(card, states, ms = 600000) {
  const t = Date.now()
  while (Date.now() - t < ms) {
    const s = await card.getAttribute('data-state')
    if (states.includes(s)) return s
    await page.waitForTimeout(300)
  }
  throw new Error(`timeout waiting ${states}`)
}

try {
  await page.waitForSelector('#url')
  if (mode === 'short' || mode === 'options') {
    const url = args[0] ?? 'https://www.youtube.com/watch?v=jNQXAC9IVRw'
    const card = await find(url)
    log('варианты:\n  ' + (await card.locator('.ogroup').allInnerTexts()).join('\n  ').replace(/\n/g, '\n  '))
    log('выбран по умолчанию:', await card.locator('.opt.sel').innerText())
    await shot('1-found')
    if (mode === 'options') process.exit(0)
    // Явно выбираем H.264 (первый в «Для телевизора»).
    await card.locator('.ogroup').first().locator('.opt').first().click()
    await page.click('.pick-folder')
    log('папка:', await page.locator('.folder').getAttribute('title'))
    await card.locator('button.dl').first().click()
    await waitState(card, ['downloading'], 60000)
    await page.waitForTimeout(300)
    await shot('2-downloading')
    const st = await waitState(card, ['done', 'error'])
    await shot('3-done')
    const id = await card.getAttribute('data-id')
    if (st !== 'done') throw new Error('ошибка: ' + (await card.innerText()))
    await card.locator('button.reveal').click()
    const rev = await page.evaluate((id) => window.api.call('reveal', id), id)
    log('«Показать в папке» →', rev)
    log('ffprobe:', probe(rev.revealed))
    log('лог:\n' + (await dumpLog(id)).split('\n').filter((l) => !l.startsWith('PROG')).slice(-12).join('\n'))
  }
} finally {
  await app.close()
}
