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

// Сырые строки stderr → код ошибки (+ сырой текст). Переводит интерфейс.
function friendlyError(lines, cookies) {
  const text = lines.join('\n')
  const first = (lines.find((l) => /^ERROR:/.test(l)) ?? lines.filter(Boolean).at(-1) ?? 'Unknown error').replace(/^ERROR:\s*(\[[^\]]+\]\s*)?([\w-]{6,}:\s*)?/, '')
  const source = !cookies || cookies.mode === 'none' ? null : cookies.mode === 'file' ? 'file' : cookies.browser
  if (/Sign in to confirm your age|age[- ]restricted|inappropriate for some users/i.test(text)) return { kind: 'age', source, text: first }
  if (/confirm you.?re not a bot|HTTP Error 429|Too Many Requests/i.test(text)) return { kind: 'bot', text: first }
  if (/cookie/i.test(text) && /(could not|failed to|unable to|cannot|permission|not permitted|decrypt|locked|no such file)/i.test(text)) {
    return { kind: 'cookies', source, platform: process.platform, text: first }
  }
  if (/Unsupported URL/i.test(text)) return { kind: 'url', text: first }
  if (/No space left|ENOSPC/i.test(text)) return { kind: 'disk', text: first }
  return { kind: 'other', text: first.slice(0, 300) }
}

class JobError extends Error {
  constructor(info, canceled = false) {
    super(info.text ?? info.kind)
    this.kind = info.kind
    this.info = info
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
    if (canceled) throw new JobError({ kind: 'canceled' }, true)
    job = run(bins.ytdlp(), args, { env: bins.env, raw: 'stdout', onLine })
    const r = await job.done
    if (canceled) throw new JobError({ kind: 'canceled' }, true)
    if (r.error) throw new JobError({ kind: 'spawn', text: r.error.message })
    if (r.code !== 0 || !r.stdout.trim()) throw new JobError(friendlyError(r.stderr, cookies))
    try {
      return JSON.parse(r.stdout)
    } catch {
      throw new JobError({ kind: 'other', text: 'yt-dlp returned invalid JSON' })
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
          else if (/^\[Merger\]/.test(line)) tracker.phase('merge')
          else if (/^\[ExtractAudio\]/.test(line)) tracker.phase(opt.audioFormat === 'mp3' ? 'convert-mp3' : 'extract-audio')
          else if (/^\[(FixupM3u8|FixupM4a|FixupDuplicateMoov|FixupStretched|VideoRemuxer)\]/.test(line)) tracker.phase('fixup')
          onLine?.(line, stream)
        },
      })
      const r = await job.done
      return { r, file }
    }
    let { r, file } = await attempt(true)
    // Ссылки из сохранённого JSON могли протухнуть — один повтор с обычной ссылкой.
    if (!canceled && r.code !== 0 && infoJson && /HTTP Error 403|Forbidden|expired/i.test(r.stderr.join('\n'))) {
      onLine?.('[megadl] cached format URLs rejected, re-extracting')
      ;({ r, file } = await attempt(false))
    }
    if (canceled) {
      await cleanup(folder, vid, before)
      throw new JobError({ kind: 'canceled' }, true)
    }
    if (r.error) throw new JobError({ kind: 'spawn', text: r.error.message })
    if (r.code !== 0) throw new JobError(friendlyError(r.stderr, cookies))
    return { file, seconds: (Date.now() - started) / 1000 }
  })()
  return { promise, cancel: () => ((canceled = true), job?.kill()) }
}

function buildArgs({ url, opt, folder, section, useJson, infoJson }) {
  const suffix = section ? ` (${hms(section.from, '-')}–${Number.isFinite(section.to) ? hms(section.to, '-') : 'end'})` : ''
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
  if (opt.video?.id) parts.push({ id: opt.video.id, name: 'video', bytes: opt.video.bytes })
  if (opt.audio?.id && opt.kind === 'video') parts.push({ id: opt.audio.id, name: 'audio', bytes: opt.audio.bytes })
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
          phase: p.name,
          part: parts.length > 1 ? idx + 1 : null,
          of: parts.length > 1 ? parts.length : null,
          done: doneAll,
          total: totalAll || null,
          approx: parts.some((x) => x.bytes == null) || approx,
          speed: sp,
          eta: sp && totalAll ? Math.max(0, (totalAll - doneAll) / sp) : num(eta),
        }, d === t)
      } else {
        const sp = num(speed)
        emit({ phase: opt.kind === 'audio' ? 'audio' : 'download', done: d, total: t, approx, speed: sp, eta: num(eta) }, d === t)
      }
    },
    phase(name) {
      if (phase === name) return
      phase = name
      emit({ phase: name, busy: true }, true)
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
