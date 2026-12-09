'use strict'
// Запросы к yt-dlp: «Найти» (-J), скачивание с прогрессом, понятные ошибки.

const path = require('node:path')
const fs = require('node:fs/promises')
const { app } = require('electron')
const { run } = require('./proc')
const bins = require('./bins')

const BROWSERS = { firefox: 'Firefox', chrome: 'Chrome', edge: 'Edge', safari: 'Safari', brave: 'Brave' }

// Куки — только если пользователь сам выбрал источник. Файл cookies.txt
// копируем: yt-dlp с --cookies переписывает файл при выходе.
async function cookieArgs(cookies) {
  if (!cookies || cookies.mode === 'none') return []
  if (cookies.mode === 'browser' && BROWSERS[cookies.browser]) return ['--cookies-from-browser', cookies.browser]
  if (cookies.mode === 'file' && cookies.file) {
    const tmp = path.join(app.getPath('temp'), `megadl-cookies-${process.pid}-${Date.now()}.txt`)
    await fs.copyFile(cookies.file, tmp)
    return ['--cookies', tmp]
  }
  return []
}

function cookieLabel(cookies) {
  if (!cookies || cookies.mode === 'none') return null
  if (cookies.mode === 'file') return 'файла cookies.txt'
  return BROWSERS[cookies.browser] ?? cookies.browser
}

// Сырые строки stderr → одна понятная фраза.
function friendlyError(lines, cookies) {
  const text = lines.join('\n')
  const first = (lines.find((l) => /^ERROR:/.test(l)) ?? lines.filter(Boolean).at(-1) ?? 'Неизвестная ошибка').replace(/^ERROR:\s*(\[[^\]]+\]\s*)?([\w-]{6,}:\s*)?/, '')
  if (/Sign in to confirm your age|age[- ]restricted|inappropriate for some users/i.test(text)) {
    return { kind: 'age', text: cookies && cookies.mode !== 'none' ? `Видео 18+, а куки из ${cookieLabel(cookies)} не подошли — войдите в YouTube в этом браузере` : 'Видео 18+, нужны куки — выберите браузер, где вы вошли в YouTube' }
  }
  if (/confirm you.?re not a bot|HTTP Error 429|Too Many Requests/i.test(text)) {
    return { kind: 'bot', text: 'YouTube просит подтвердить, что вы не бот: выберите куки или подождите' }
  }
  if (/cookie/i.test(text) && /(could not|failed to|unable to|cannot|permission|not permitted|decrypt|locked|no such file)/i.test(text)) {
    const b = cookies?.browser
    let hint = ''
    if (b === 'safari') hint = ' Дайте приложению «Полный доступ к диску» (Настройки → Конфиденциальность и безопасность).'
    else if (b === 'chrome' && process.platform === 'darwin') hint = ' Если macOS спросит доступ к «Chrome Safe Storage» — нажмите «Разрешить».'
    else if (['chrome', 'edge', 'brave'].includes(b) && process.platform === 'win32') hint = ' Новые Chrome/Edge/Brave на Windows шифруют куки так, что yt-dlp их не читает: выберите Firefox или файл cookies.txt (расширение «Get cookies.txt LOCALLY»).'
    else if (b === 'firefox' || b === 'chrome' || b === 'edge' || b === 'brave') hint = ' Закройте браузер и попробуйте ещё раз, или выберите файл cookies.txt.'
    return { kind: 'cookies', text: `Не получилось прочитать куки из ${cookieLabel(cookies) ?? 'браузера'}.${hint}` }
  }
  if (/Unsupported URL/i.test(text)) return { kind: 'url', text: 'Эту ссылку yt-dlp не понимает' }
  if (/Video unavailable|This video is private|has been removed|not available/i.test(first)) return { kind: 'gone', text: first }
  if (/Unable to download|HTTP Error|timed out|Connection|getaddrinfo|Network/i.test(text) && !/ERROR:/.test(text)) return { kind: 'net', text: 'Нет связи с сайтом' }
  if (/No space left|ENOSPC/i.test(text)) return { kind: 'disk', text: 'На диске закончилось место' }
  return { kind: 'other', text: first.slice(0, 300) }
}

class JobError extends Error {
  constructor(info, canceled = false) {
    super(info.text)
    this.kind = info.kind
    this.canceled = canceled
  }
}

// «Найти»: один запрос. --flat-playlist: у плейлиста и канала — только список,
// у одиночного видео ничего не меняет.
function probe(url, { cookies, playlist = false, onLine }) {
  let job
  let canceled = false
  const promise = (async () => {
    await bins.waitIdle()
    const args = ['-J', '--flat-playlist', playlist ? '--yes-playlist' : '--no-playlist', '--no-warnings', '--playlist-items', '1:500', ...bins.common, ...(await cookieArgs(cookies)), '--', url]
    onLine?.(`$ yt-dlp ${args.join(' ')}`)
    if (canceled) throw new JobError({ kind: 'canceled', text: 'Отменено' }, true)
    job = run(bins.ytdlp(), args, { env: bins.env, raw: 'stdout', onLine })
    const r = await job.done
    if (canceled) throw new JobError({ kind: 'canceled', text: 'Отменено' }, true)
    if (r.error) throw new JobError({ kind: 'other', text: `yt-dlp не запустился: ${r.error.message}` })
    if (r.code !== 0 || !r.stdout.trim()) throw new JobError(friendlyError(r.stderr, cookies))
    try {
      return JSON.parse(r.stdout)
    } catch {
      throw new JobError({ kind: 'other', text: 'yt-dlp вернул непонятный ответ' })
    }
  })()
  return { promise, cancel: () => ((canceled = true), job?.kill()) }
}

const PROG = 'download:PROG %(info.format_id)s %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s'
const num = (s) => (s === undefined || s === 'NA' || s === 'None' ? null : Number(s))

// Скачивание выбранного варианта. infoJson — сохранённый ответ -J (свежее часа):
// тогда yt-dlp не ходит на YouTube второй раз (меньше риск 429).
function download({ url, opt, folder, cookies, infoJson, section, vid, onProgress, onLine }) {
  let job
  let canceled = false
  const started = Date.now()
  const promise = (async () => {
    await bins.waitIdle()
    const before = new Set(await listTagged(folder, vid))
    const attempt = async (useJson) => {
      const args = buildArgs({ url, opt, folder, section, useJson: useJson && infoJson, infoJson })
      args.splice(args.indexOf('--encoding'), 0, ...(await cookieArgs(cookies)))
      onLine?.(`$ yt-dlp ${args.join(' ')}`)
      const tracker = progressTracker(opt, onProgress)
      let file = null
      job = run(bins.ytdlp(), args, {
        env: bins.env,
        onLine: (line, stream) => {
          if (line.startsWith('PROG ')) return tracker.prog(line)
          if (line.startsWith('FILE ')) file = line.slice(5).trim()
          else if (/^\[Merger\]/.test(line)) tracker.phase('склейка')
          else if (/^\[ExtractAudio\]/.test(line)) tracker.phase(opt.audioFormat === 'mp3' ? 'конвертация в mp3' : 'извлечение звука')
          else if (/^\[(FixupM3u8|FixupM4a|FixupDuplicateMoov|FixupStretched|VideoRemuxer)\]/.test(line)) tracker.phase('доводка файла')
          onLine?.(line, stream)
        },
      })
      const r = await job.done
      return { r, file }
    }
    let { r, file } = await attempt(true)
    // Ссылки из сохранённого JSON могли протухнуть — один повтор с обычной ссылкой.
    if (!canceled && r.code !== 0 && infoJson && /HTTP Error 403|Forbidden|expired/i.test(r.stderr.join('\n'))) {
      onLine?.('[megadl] ссылки из сохранённого ответа не подошли, запрашиваю заново')
      ;({ r, file } = await attempt(false))
    }
    if (canceled) {
      await cleanup(folder, vid, before)
      throw new JobError({ kind: 'canceled', text: 'Отменено' }, true)
    }
    if (r.error) throw new JobError({ kind: 'other', text: `yt-dlp не запустился: ${r.error.message}` })
    if (r.code !== 0) throw new JobError(friendlyError(r.stderr, cookies))
    return { file, seconds: (Date.now() - started) / 1000 }
  })()
  return { promise, cancel: () => ((canceled = true), job?.kill()) }
}

function buildArgs({ url, opt, folder, section, useJson, infoJson }) {
  const suffix = section ? ` (${hms(section.from, '-')}–${Number.isFinite(section.to) ? hms(section.to, '-') : 'конец'})` : ''
  const args = ['-f', opt.format]
  if (opt.kind === 'video') args.push('--merge-output-format', opt.container)
  if (opt.audioFormat === 'mp3') args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0')
  if (opt.audioFormat === 'best') args.push('-x')
  if (section) args.push('--download-sections', `*${section.from}-${Number.isFinite(section.to) ? section.to : 'inf'}`)
  args.push(
    '--no-playlist',
    '-o', path.join(folder, `%(title).150B [%(id)s]${suffix.replace(/%/g, '%%')}.%(ext)s`),
    '--newline', '--progress', '--progress-template', PROG,
    '--print', 'after_move:FILE %(filepath)s',
    '--no-quiet',
    ...bins.common,
  )
  if (useJson) args.push('--load-info-json', infoJson)
  else args.push('--', url)
  return args
}

// Общий прогресс по размерам из выбранного варианта: видео и звук качаются
// двумя файлами, по format_id в строке PROG видно, какой сейчас.
function progressTracker(opt, onProgress) {
  const parts = []
  if (opt.video?.id) parts.push({ id: opt.video.id, name: 'видео', bytes: opt.video.bytes })
  if (opt.audio?.id && opt.kind === 'video') parts.push({ id: opt.audio.id, name: 'звук', bytes: opt.audio.bytes })
  const done = new Map()
  let current = null
  let phase = null
  let last = 0
  const emit = (p, force) => {
    const now = Date.now()
    if (!force && now - last < 200) return
    last = now
    onProgress?.(p)
  }
  return {
    prog(line) {
      const [, fid, dl, total, est, speed, eta] = line.split(' ')
      const d = num(dl) ?? 0
      const t = num(total) ?? num(est)
      const approx = num(total) == null
      phase = null
      let idx = parts.findIndex((p) => p.id === fid)
      if (idx < 0 && fid !== current) {
        // Неизвестный id (HLS, mp3, другие сайты) — считаем по самой строке.
        idx = -1
      }
      current = fid
      if (idx >= 0) {
        const p = parts[idx]
        done.set(p.id, d)
        const totalAll = parts.reduce((s, x) => s + (x.bytes ?? (x.id === fid ? t ?? 0 : 0)), 0)
        const doneAll = parts.reduce((s, x) => s + Math.min(done.get(x.id) ?? 0, x.bytes ?? Infinity), 0)
        const sp = num(speed)
        emit({
          label: parts.length > 1 ? `${p.name} ${idx + 1}/${parts.length}` : p.name,
          done: doneAll,
          total: totalAll || null,
          approx: parts.some((x) => x.bytes == null) || approx,
          speed: sp,
          eta: sp && totalAll ? Math.max(0, (totalAll - doneAll) / sp) : num(eta),
        }, d === t)
      } else {
        const sp = num(speed)
        emit({ label: opt.kind === 'audio' ? 'звук' : 'загрузка', done: d, total: t, approx, speed: sp, eta: num(eta) }, d === t)
      }
    },
    phase(name) {
      if (phase === name) return
      phase = name
      emit({ label: name, busy: true }, true)
    },
  }
}

function hms(sec, sep = ':') {
  const s = Math.max(0, Math.floor(sec))
  return `${Math.floor(s / 3600)}${sep}${String(Math.floor(s / 60) % 60).padStart(2, '0')}${sep}${String(s % 60).padStart(2, '0')}`
}

async function listTagged(folder, vid) {
  if (!vid) return []
  try {
    return (await fs.readdir(folder)).filter((n) => n.includes(`[${vid}]`))
  } catch {
    return []
  }
}

// После отмены: удаляем всё, что появилось за время загрузки с [id] в имени
// (.part, .ytdl, промежуточные .f<номер>.*, .temp.*), старые файлы не трогаем.
async function cleanup(folder, vid, before) {
  // ffmpeg мог ещё держать файл — даём процессам умереть.
  await new Promise((r) => setTimeout(r, 1800))
  for (let pass = 0; pass < 2; pass++) {
    for (const name of await listTagged(folder, vid)) {
      if (before.has(name)) continue
      await fs.rm(path.join(folder, name), { force: true, recursive: true }).catch(() => {})
    }
    await new Promise((r) => setTimeout(r, 700))
  }
}

module.exports = { probe, download, friendlyError, cookieArgs, JobError, hms, BROWSERS, listTagged, cleanup }
