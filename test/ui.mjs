// Проверка через интерфейс: невидимое окно (MEGADL_TEST=1), клики Playwright.
//   node test/ui.mjs short|options URL|section URL FROM TO|cancel URL|playlist URL|share URL
import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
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
  const card = page.locator('.item').last()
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
    log('варианты:\n  ' + (await card.locator('table.fmt').innerText()).replace(/\n/g, '\n  '))
    log('выбран по умолчанию:', await card.locator('.opt.sel').innerText())
    await shot('1-found')
    if (mode === 'options') {
      const { items } = await page.evaluate(() => window.api.call('init'))
      const { writeFileSync } = await import('node:fs')
      writeFileSync(join(out, 'opts.json'), JSON.stringify(items[0].opts, null, 1))
      log('варианты сохранены:', join(out, 'opts.json'))
      await app.close()
      process.exit(0)
    }
    // Явно выбираем H.264 (первый в «Для телевизора»).
    await card.locator('tr.opt[data-group="tv"]').first().click()
    await page.click('.pick-folder')
    log('папка:', await page.locator('.path').getAttribute('title'))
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
    await page.locator('.segbtns button', { hasText: 'RU' }).click()
    await page.waitForTimeout(400)
    await shot('4-ru')
    await page.locator('.segbtns button').filter({ hasText: '○' }).click()
    await page.waitForTimeout(400)
    await shot('5-light')
    await page.locator('.segbtns button', { hasText: 'EN' }).click()
    await page.locator('.segbtns button').filter({ hasText: '●' }).click()
  }
  if (mode === 'long') {
    const [url, from = '4:00:00', to = '4:01:00'] = args
    const card = await find(url)
    const id = await card.getAttribute('data-id')
    await page.click('.pick-folder')
    // 3. Кусок с–по, вариант по умолчанию (H.264 лучший).
    log('вариант:', (await card.locator('.opt.sel').innerText()).replace(/\n/g, ' '))
    await card.locator('.sec-on').check()
    await card.locator('.sec-from').fill(from)
    await card.locator('.sec-to').fill(to)
    await page.waitForTimeout(500)
    const t1 = Date.now()
    await card.locator('button.dl').last().click()
    await waitState(card, ['downloading'], 30000)
    await page.waitForTimeout(1500)
    await shot('3-section-progress')
    const st = await waitState(card, ['done', 'error'])
    log(`кусок: ${st} за ${((Date.now() - t1) / 1000).toFixed(1)} с`)
    if (st !== 'done') throw new Error(await card.innerText())
    const file = (await page.evaluate((id) => window.api.call('reveal', id), id)).revealed
    log('файл:', file)
    log('ffprobe:\n' + probe(file))
    log('длительности:\n' + execFileSync(join(BIN, 'ffprobe'), ['-v', 'error', '-show_entries', 'stream=codec_type,duration', '-of', 'compact', file], { encoding: 'utf8' }).trim())
    log('лог куска:\n' + (await dumpLog(id)).split('\n').filter((l) => /^(видео|звук|\[megadl\])/.test(l)).join('\n'))
    await shot('3-section-done')
    // 4. Отмена посреди обычной загрузки (360p ≈ 2 ГБ).
    await card.locator('.sec-on').uncheck()
    await card.locator('tr.opt[data-group="tv"]', { hasText: '360p' }).first().click()
    await page.waitForTimeout(400)
    await card.locator('button', { hasText: 'Download again' }).click()
    await waitState(card, ['downloading'], 30000)
    const t2 = Date.now()
    while (Date.now() - t2 < 60000) {
      const txt = await card.locator('.ptext').first().innerText().catch(() => '')
      if (/\d+%/.test(txt) && !/^0%/.test(txt)) break
      await page.waitForTimeout(500)
    }
    await page.waitForTimeout(3000)
    await shot('4-before-cancel')
    log('перед отменой:', await card.locator('.ptext').last().innerText())
    log('файлы до отмены:', readdirSync(out).filter((n) => n.includes('OVnnmofNil0')))
    await card.locator('button.cancel').click()
    const st2 = await waitState(card, ['ready', 'error', 'done'], 30000)
    await page.waitForTimeout(2500)
    await shot('4-after-cancel')
    log('после отмены: состояние', st2, '| файлы:', readdirSync(out).filter((n) => n.includes('OVnnmofNil0')))
    const ps = []
    for (const name of ['yt-dlp_macos', 'ffmpeg', 'ffprobe', 'deno']) {
      try {
        ps.push(execFileSync('pgrep', ['-lx', name], { encoding: 'utf8' }).trim())
      } catch {}
    }
    log('процессы yt-dlp/ffmpeg/deno после отмены:', ps.join('; ') || 'нет')
  }
  if (mode === 'share') {
    // Как будто в Safari дважды нажали «Поделиться» → Megarohas Downloader и один раз повторили.
    const share = (u) => app.evaluate(({ app }, u) => app.emit('open-url', { preventDefault() {} }, `megadl://add?url=${encodeURIComponent(u)}`), u)
    await share('https://www.youtube.com/watch?v=jNQXAC9IVRw&list=PLabc_123&t=42s')
    await page.waitForSelector('.toast')
    log('тост:', await page.locator('.toast').innerText())
    await share('https://youtu.be/OVnnmofNil0?si=xyz')
    await share('https://www.youtube.com/watch?v=jNQXAC9IVRw')
    await page.waitForTimeout(600)
    const cards = page.locator('.item')
    log('карточек:', await cards.count())
    for (const c of await cards.all()) log(' -', (await c.locator('.row .title').innerText()), '|', await c.getAttribute('data-state'))
    log('кнопка «весь плейлист»:', await page.locator('button', { hasText: 'Add entire playlist' }).count())
    await shot('share')
    const st = await page.evaluate(() => window.api.call('init'))
    log('в очереди:', st.items.map((i) => `${i.url} (${i.source}, list=${i.listUrl})`))
  }
  if (mode === 'update') {
    // Запуск с проверкой обновлений (MEGADL_TEST_UPDATE=1 → UPD=1), потом nightly и обратно.
    const waitIdle = async (ms = 300000) => {
      const t = Date.now()
      while (Date.now() - t < ms) {
        const y = (await page.evaluate(() => window.api.call('init'))).ytdlp
        if (!y.updating && y.version) return (await page.locator('.sbar .seg').nth(2).innerText()).replace(/\s+/g, ' ')
        await page.waitForTimeout(500)
      }
      throw new Error('обновление не закончилось')
    }
    log('после запуска:', await waitIdle())
    await page.locator('input.nightly').check()
    await page.waitForTimeout(500)
    log('nightly:', await waitIdle())
    await shot('nightly')
    await page.locator('input.nightly').uncheck()
    await page.waitForTimeout(500)
    log('обратно stable:', await waitIdle())
    await page.click('.sbar button:has-text("Update")')
    await page.waitForTimeout(500)
    log('«Обновить»:', await waitIdle())
    log('папки:', readdirSync(join(userData, 'bin')))
    log('лог:\n' + (await dumpLog(null)).split('\n').slice(-16).join('\n'))
  }
  if (mode === 'playlist') {
    const url = args[0]
    await page.click('.pick-folder')
    await page.fill('#url', url)
    await page.press('#url', 'Enter')
    await page.waitForSelector('.ghead', { timeout: 120000 })
    log('плейлист:', (await page.locator('.ghead').innerText()).replace(/\n/g, ' | '))
    const cards = page.locator('.item')
    const n = await cards.count()
    log(' первые:', (await cards.locator('.row .title').allInnerTexts()).slice(0, 3).join(' / '))
    await shot('1-playlist')
    // «Для всех» — только звук m4a; первому видео вручную выбираем 144p H.264.
    await page.locator('.ghead select').selectOption('audio-m4a')
    await page.waitForTimeout(400)
    const first = cards.first()
    await first.locator('.row').click()
    await first.locator('.opt').first().waitFor({ timeout: 120000 })
    log(' варианты первого:', (await first.locator('.opt').allInnerTexts()).map((t) => t.replace(/\n/g, ' ')).join(' / '))
    await first.locator('tr.opt[data-group="tv"]').last().click()
    await page.waitForTimeout(400)
    for (const c of (await cards.all()).slice(0, 3)) log(' выбор:', await c.locator('.row .title').innerText(), '→', await c.locator('.chosen').innerText())
    await shot('2-choices')
    if (n > 3) {
      // Лишние убираем из списка (заодно проверка «Убрать»), чтобы не долбить YouTube.
      const ids = await cards.evaluateAll((els) => els.slice(3).map((e) => e.dataset.id))
      for (const id of ids) await page.evaluate((id) => window.api.call('remove', id), id)
      await page.waitForTimeout(500)
      log('оставил 3 из', n, '→ в шапке:', (await page.locator('.ghead .meta').innerText()))
    }
    await page.locator('.ghead button', { hasText: 'Download all' }).click()
    const t = Date.now()
    while (Date.now() - t < 600000) {
      const states = await cards.evaluateAll((els) => els.map((e) => e.dataset.state))
      if (states.every((s) => s === 'done' || s === 'error')) break
      await page.waitForTimeout(1000)
    }
    await shot('3-done')
    for (const c of await cards.all()) {
      const id = await c.getAttribute('data-id')
      const st = await c.getAttribute('data-state')
      const f = st === 'done' ? (await page.evaluate((id) => window.api.call('reveal', id), id)).revealed : null
      log(' итог:', st, f ? `${f.split('/').pop()} :: ${probe(f).replace(/\n/g, ' ; ')}` : (await c.innerText()).replace(/\n/g, ' | '))
      if (st === 'error') log('   лог:\n' + (await dumpLog(id)).split('\n').filter((l) => /ERROR|WARNING|megadl/.test(l)).join('\n'))
    }
  }
  if (mode === 'bot') {
    // Поддельный yt-dlp всегда отвечает «подтвердите, что вы не бот» (UD с подготовленной папкой).
    const calls = () => (existsSync(process.env.FAKE_LOG) ? readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\n').filter(Boolean).length : 0)
    await page.fill('#url', 'https://youtu.be/aaaaaaaaaaa https://youtu.be/bbbbbbbbbbb https://youtu.be/ccccccccccc')
    await page.press('#url', 'Enter')
    await page.waitForSelector('.notice', { timeout: 30000 })
    await page.waitForTimeout(6000)
    log('баннер:', await page.locator('.notice').innerText())
    log('вызовов yt-dlp после «Найти»:', calls(), '| состояния:', await page.locator('.item').evaluateAll((e) => e.map((x) => x.dataset.state)))
    await page.click('.bar button:has-text("Download all")')
    await page.waitForTimeout(8000)
    log('после «Скачать все»: вызовов', calls(), '| состояния:', await page.locator('.item').evaluateAll((e) => e.map((x) => x.dataset.state)))
    log('баннер:', await page.locator('.notice').innerText())
    await shot('bot')
    await page.click('.notice button:has-text("Resume")')
    await page.waitForTimeout(8000)
    log('после «Продолжить»: вызовов', calls())
  }
  if (mode === 'age') {
    // 18+: сначала без кук, потом с куками из браузера args[1] (по умолчанию safari).
    const [url, browser = 'safari'] = args
    await page.click('.pick-folder')
    await page.fill('#url', url)
    await page.press('#url', 'Enter')
    const card = page.locator('.item').last()
    const st = await waitState(card, ['ready', 'error'], 120000)
    log('без кук:', st, '|', st === 'error' ? await card.locator('.errbox span').innerText() : 'варианты есть — видео не 18+')
    await page.locator('select.cookies').selectOption(browser)
    await page.waitForTimeout(500)
    log('подсказка у кук:', (await page.locator('.status .hint').innerText({ timeout: 1500 }).catch(() => '—')).replace(/\n/g, ' '))
    if (st === 'error') await card.locator('.errbox button', { hasText: 'Retry' }).click()
    else await card.locator('button', { hasText: 'Refresh' }).click()
    await page.waitForTimeout(1500)
    const st2 = await waitState(card, ['ready', 'error'], 120000)
    const id = await card.getAttribute('data-id')
    log(`с куками ${browser}:`, st2, '|', st2 === 'error' ? await card.locator('.errbox span').innerText() : (await card.locator('.opt').allInnerTexts()).length + ' вариантов')
    log('лог:\n' + (await dumpLog(id)).split('\n').filter((l) => /ERROR|WARNING|cookie|Extracting/i.test(l)).slice(-8).join('\n'))
    await shot('age')
    if (st2 === 'ready') {
      await card.locator('tr.opt[data-group="tv"]').last().click()
      await card.locator('button.dl').last().click()
      const st3 = await waitState(card, ['done', 'error'])
      log('скачивание:', st3, st3 === 'done' ? probe((await page.evaluate((id) => window.api.call('reveal', id), id)).revealed) : await card.innerText())
    }
  }
  if (mode === 'cookiehint') {
    for (const b of ['safari', 'firefox', 'none']) {
      await page.locator('select.cookies').selectOption(b)
      await page.waitForTimeout(600)
      log(`куки ${b}:`, (await page.locator('.status .hint').innerText({ timeout: 1500 }).catch(() => '— плашки нет')).replace(/\n/g, ' '))
    }
    log('проверка доступа напрямую:', await page.evaluate(() => window.api.call('safariAccess')))
  }
} finally {
  await app.close()
}
