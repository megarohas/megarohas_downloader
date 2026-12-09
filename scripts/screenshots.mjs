// Скриншоты для README: настоящий интерфейс с демо-очередью (придуманные
// названия, абстрактные градиентные превью — без чужих кадров и брендов).
// Окно невидимое (MEGADL_TEST=1), очередь из файла без сети (MEGADL_DEMO=1).
//   node scripts/screenshots.mjs   → docs/screenshots/*.png, затем docs/banner.png
import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const out = join(root, 'docs/screenshots')
const ud = join(tmpdir(), 'megadl-demo-userdata') // переиспользуется: копия yt-dlp не прогревается заново
mkdirSync(out, { recursive: true })
mkdirSync(ud, { recursive: true })

// ---------- абстрактные превью ----------
const svg = (body, h1, h2) =>
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 320 180'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='hsl(${h1} 62% 46%)'/><stop offset='1' stop-color='hsl(${h2} 58% 14%)'/></linearGradient></defs><rect width='320' height='180' fill='url(#g)'/>${body}</svg>`,
  )
const THUMBS = {
  coast: svg(`<path d='M0 120 C60 100 110 135 170 118 S270 95 320 110 V180 H0Z' fill='rgba(0,0,0,.35)'/><path d='M0 140 C80 125 140 155 220 138 S300 128 320 134 V180 H0Z' fill='rgba(255,255,255,.12)'/><circle cx='232' cy='62' r='22' fill='rgba(255,236,200,.75)'/>`, 198, 222),
  rain: svg(`${Array.from({ length: 26 }, (_, i) => `<line x1='${(i * 13) % 320}' y1='${(i * 37) % 180}' x2='${((i * 13) % 320) - 8}' y2='${((i * 37) % 180) + 26}' stroke='rgba(255,255,255,.28)' stroke-width='2'/>`).join('')}`, 214, 236),
  harbor: svg(`<rect y='112' width='320' height='68' fill='rgba(0,0,0,.3)'/><circle cx='96' cy='92' r='30' fill='rgba(255,170,120,.7)'/><path d='M180 112 l18 -46 l18 46z M210 112 l12 -30 l12 30z' fill='rgba(0,0,0,.45)'/>`, 18, 268),
  train: svg(`${Array.from({ length: 9 }, (_, i) => `<rect x='${i * 38 - 10}' y='60' width='26' height='40' rx='4' fill='rgba(255,220,150,${0.15 + (i % 3) * 0.12})'/>`).join('')}<rect y='100' width='320' height='6' fill='rgba(255,255,255,.15)'/>`, 248, 262),
  synth: svg(`${Array.from({ length: 6 }, (_, r) => Array.from({ length: 10 }, (_, c) => `<circle cx='${22 + c * 31}' cy='${28 + r * 26}' r='${5 + ((r + c) % 3) * 3}' fill='rgba(255,255,255,${0.1 + ((r * c) % 4) * 0.1})'/>`).join('')).join('')}`, 330, 290),
  mountain: svg(`<path d='M0 150 L70 70 L120 120 L180 40 L250 115 L320 75 V180 H0Z' fill='rgba(255,255,255,.18)'/><path d='M168 55 L180 40 L192 55 L184 52 L180 58 L176 52Z' fill='rgba(255,255,255,.7)'/>`, 205, 230),
  talk: svg(`<rect x='40' y='40' width='150' height='90' rx='6' fill='rgba(255,255,255,.16)'/><rect x='56' y='58' width='90' height='8' rx='3' fill='rgba(255,255,255,.55)'/><rect x='56' y='76' width='118' height='6' rx='3' fill='rgba(255,255,255,.3)'/><rect x='56' y='90' width='70' height='6' rx='3' fill='rgba(255,255,255,.3)'/><circle cx='250' cy='110' r='26' fill='rgba(0,0,0,.3)'/>`, 158, 196),
}

// ---------- форматы (как их строит src/main/formats.js) ----------
const MiB = 2 ** 20
function opts({ tv = [], small = [], audioMiB = 140 }) {
  const a = { id: '140', ext: 'm4a', acodec: 'mp4a.40.2', bytes: audioMiB * MiB }
  const o = []
  for (const [h, fps, mib, id] of tv) o.push({ group: 'tv', kind: 'video', codec: 'H.264', height: h, fps, format: `${id}+140`, container: 'mp4', bytes: (mib + audioMiB) * MiB, exact: true, video: { id, ext: 'mp4', vcodec: 'avc1.640028', bytes: mib * MiB }, audio: a })
  const opus = { id: '251', ext: 'webm', acodec: 'opus', bytes: audioMiB * 0.9 * MiB }
  for (const [h, fps, mib, id, codec] of small) o.push({ group: 'small', kind: 'video', codec, height: h, fps, format: `${id}+251`, container: 'mkv', bytes: (mib + audioMiB * 0.9) * MiB, exact: true, video: { id, ext: codec === 'AV1' ? 'mp4' : 'webm', vcodec: codec === 'AV1' ? 'av01.0.08M.08' : 'vp9', bytes: mib * MiB }, audio: opus })
  o.push({ group: 'audio', kind: 'audio', audioFormat: 'm4a', format: '140', container: 'm4a', bytes: audioMiB * MiB, exact: true, abr: 129.5, audio: a })
  o.push({ group: 'audio', kind: 'audio', audioFormat: 'mp3', format: 'bestaudio/best', container: 'mp3', bytes: null, exact: false, convert: true })
  for (const x of o) x.key = `${x.group}:${x.format}:${x.audioFormat ?? ''}`
  return o
}
const coastOpts = opts({
  tv: [[1080, 60, 2310, '299'], [720, 60, 1240, '298'], [720, 30, 860, '136'], [480, 30, 420, '135'], [360, 30, 260, '134']],
  small: [[2160, 60, 6890, '401', 'AV1'], [1440, 60, 3120, '400', 'AV1'], [1080, 60, 1580, '399', 'AV1'], [720, 60, 710, '398', 'AV1'], [480, 30, 240, '244', 'VP9']],
  audioMiB: 96,
})
const shortOpts = (scale) => opts({ tv: [[1080, 30, 410 * scale, '137'], [720, 30, 230 * scale, '136']], small: [[1080, 30, 260 * scale, '248', 'VP9']], audioMiB: 40 * scale })

const base = { source: 'paste', live: false, choice: null, section: { on: false, from: '', to: '' }, error: null, note: null, file: null, listUrl: null, extractor: 'Youtube', addedAt: Date.now() }
const group = { id: 'g1', title: 'Field Recordings — Vol. 3', url: 'https://example.com/playlist', channel: 'Low Tide Audio', count: 3 }

function fixture(variant) {
  const items = [
    { ...base, id: 'i1', url: 'https://example.com/v/coast', vid: 'demo0000001', title: 'Aerial Coastline — 4K Timelapse', channel: 'Northbound Films', duration: 4325, thumbnail: THUMBS.coast, opts: coastOpts, state: 'ready', progress: null },
    { ...base, id: 'i2', url: 'https://example.com/v/rain', vid: 'demo0000002', title: 'Rain on a Tin Roof — 3 Hours', channel: 'Low Tide Audio', duration: 10802, thumbnail: THUMBS.rain, opts: shortOpts(3), state: 'done', file: '/Users/me/Downloads/Rain on a Tin Roof — 3 Hours [demo0000002].m4a', group, choice: null },
    { ...base, id: 'i3', url: 'https://example.com/v/harbor', vid: 'demo0000003', title: 'Harbor at Dawn', channel: 'Low Tide Audio', duration: 2711, thumbnail: THUMBS.harbor, opts: shortOpts(1.4), state: 'downloading', group, choice: 'tv:137+140:', progress: { phase: 'video', part: 1, of: 2, done: 255 * MiB, total: 630 * MiB, approx: false, speed: 11.6 * MiB, eta: 32 } },
    { ...base, id: 'i4', url: 'https://example.com/v/train', vid: 'demo0000004', title: 'Night Train, Window Seat', channel: 'Low Tide Audio', duration: 3940, thumbnail: THUMBS.train, opts: null, state: 'new', group },
    { ...base, id: 'i5', url: 'https://example.com/v/synth', vid: 'demo0000005', title: 'Modular Synth Session #12', channel: 'Studio Nine', duration: 1834, thumbnail: THUMBS.synth, opts: shortOpts(0.8), state: 'done', file: '/Users/me/Downloads/Modular Synth Session #12 [demo0000005].mp4' },
    { ...base, id: 'i6', url: 'https://example.com/v/pass', vid: 'demo0000006', title: 'Mountain Pass in Winter (60 fps)', channel: 'Northbound Films', duration: 1290, thumbnail: THUMBS.mountain, opts: shortOpts(0.6), state: 'queued' },
    { ...base, id: 'i7', url: 'https://example.com/v/talk', vid: 'demo0000007', title: 'Talk: Building Fast Desktop Tools', channel: 'Open Systems Conf', duration: 2580, thumbnail: THUMBS.talk, opts: shortOpts(0.9), state: 'ready' },
  ]
  if (variant === 'trim') {
    // Фрагмент из середины длинного видео в процессе.
    items[0] = { ...items[0], state: 'downloading', section: { on: true, from: '0:41:30', to: '0:43:00' }, progress: { phase: 'video', part: 1, of: 2, done: 61 * MiB, total: 112 * MiB, approx: false, speed: 14.2 * MiB, eta: 4 } }
    items[2] = { ...items[2], state: 'done', progress: null, file: '/Users/me/Downloads/Harbor at Dawn [demo0000003].mp4' }
  }
  writeFileSync(join(ud, 'queue.json'), JSON.stringify({ seq: 100, rules: { g1: 'audio-m4a' }, items }))
}

async function run(name, { variant, theme = 'dark', lang = 'en', open = 'i1', width = 1180, height = 820, scrollTo }) {
  fixture(variant)
  writeFileSync(join(ud, 'settings.json'), JSON.stringify({ folder: join(homedir(), 'Downloads'), cookies: { mode: 'browser', browser: 'firefox' }, rule: 'tv-best', nightly: false, theme, lang }))
  const app = await electron.launch({ args: [root], cwd: root, env: { ...process.env, MEGADL_TEST: '1', MEGADL_DEMO: '1', MEGADL_USERDATA: ud } })
  try {
    app.process().stderr?.on('data', (d) => process.env.DEBUG && process.stderr.write(d))
    const page = await app.firstWindow()
    page.on('pageerror', (e) => console.log('[pageerror]', e.message))
    page.on('crash', () => console.log('[crash]'))
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
    await page.waitForSelector('.item')
    // Версия yt-dlp появляется после подготовки копии.
    await page.waitForFunction(() => !/…/.test(document.querySelector('.ytver')?.textContent ?? '…'), null, { timeout: 90000 })
    if (open) await page.locator(`.item[data-id="${open}"] .row`).click()
    // Убираем фокус и мигающий курсор из поля ссылки.
    await page.evaluate(() => document.activeElement?.blur())
    await page.evaluate(() => {
      const s = document.createElement('style')
      s.textContent = '.dot{animation:none!important}.pline.busy>i,.track.busy>i{animation:none!important}'
      document.head.append(s)
    })
    if (scrollTo) await page.locator(scrollTo).scrollIntoViewIfNeeded()
    await page.waitForTimeout(700)
    await page.screenshot({ path: join(out, `${name}.png`) })
    console.log('✓', name)
  } finally {
    await app.close()
  }
}

const SHOTS = ['overview', 'formats', 'trim', 'light', 'ru']
await run('overview', { open: null })
await run('formats', { open: 'i1' })
await run('trim', { variant: 'trim', open: 'i1', scrollTo: '.trim' })
await run('light', { theme: 'light', open: 'i3' })
await run('ru', { lang: 'ru', open: 'i1' })

// Сжимаем до 1600 px по ширине: GitHub показывает README шириной ~830 px.
for (const n of SHOTS) execFileSync('sips', ['--resampleWidth', '1600', join(out, `${n}.png`)], { stdio: 'ignore' })
execFileSync('sips', ['-z', '256', '256', join(root, 'build/icon.png'), '--out', join(root, 'docs/icon.png')], { stdio: 'ignore' })
execFileSync(join(root, 'node_modules/.bin/electron'), [join(root, 'scripts/render-banner.mjs')], { stdio: 'inherit' })
