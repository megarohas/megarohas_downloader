'use strict'
// Быстрый «кусок с–по» с YouTube — перенос yt_section.py на Node.
//
// yt-dlp --download-sections отдаёт ffmpeg весь DASH-файл, и на длинных
// стримах тот часами ползёт до начала куска. Здесь читаем индекс сегментов
// (бокс sidx), качаем только байты нужных сегментов и склеиваем ffmpeg без
// перекодирования. Кусок ложится на границы сегментов (лишние секунды — норма).
//
// Запросы идут через net.fetch (сетевой стек Chromium): он, как и yt-dlp,
// ходит через системный прокси. Ссылки googlevideo привязаны к IP, и если
// Node пошёл бы мимо прокси, сервер ответил бы 403.

const { net } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const { run } = require('./proc')
const bins = require('./bins')

const CHUNK = 10 * 1024 * 1024
const WORKERS = 4
const HEAD = 512 * 1024

// Те же замены, что делает yt-dlp в именах файлов.
const FS_TABLE = { '"': '＂', '*': '＊', ':': '：', '<': '＜', '>': '＞', '?': '？', '|': '｜', '/': '⧸', '\\': '⧹' }

function safeName(title, maxBytes = 150) {
  let s = String(title ?? 'video').replace(/["*:<>?|/\\]/g, (c) => FS_TABLE[c]).replace(/[\u0000-\u001f\u007f]/g, '').trim()
  // %(title).150B: не больше 150 байт UTF-8, не разрывая символ.
  while (Buffer.byteLength(s, 'utf8') > maxBytes) s = Array.from(s).slice(0, -1).join('')
  s = s.replace(/[. ]+$/, '')
  return s || 'video'
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

class Canceled extends Error {
  constructor() {
    super('Отменено')
    this.canceled = true
  }
}

async function fetchRange(url, headers, a, b, ctx) {
  const sep = url.includes('?') ? '&' : '?'
  for (let attempt = 0; ; attempt++) {
    if (ctx.canceled) throw new Canceled()
    try {
      const res = await net.fetch(`${url}${sep}range=${a}-${b}`, { headers, signal: ctx.abort.signal, cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length !== b - a + 1) throw new Error(`short read ${buf.length} of ${b - a + 1}`)
      return buf
    } catch (e) {
      if (ctx.canceled) throw new Canceled()
      if (attempt === 5) throw e
      ctx.log(`  retry ${attempt + 1}: ${e.message}`)
      await sleep(2000 * (attempt + 1))
    }
  }
}

function* iterBoxes(data, pos = 0) {
  while (pos + 8 <= data.length) {
    let size = data.readUInt32BE(pos)
    const typ = data.toString('latin1', pos + 4, pos + 8)
    let hdr = 8
    if (size === 1) {
      size = Number(data.readBigUInt64BE(pos + 8))
      hdr = 16
    } else if (size === 0) size = data.length - pos
    if (size < hdr) return
    yield { typ, pos, size, hdr }
    pos += size
  }
}

// Индекс сегментов: init (всё до sidx) и [t0, t1, byteA, byteB] на сегмент.
async function readIndex(url, headers, filesize, ctx) {
  let head = await fetchRange(url, headers, 0, Math.min(HEAD, filesize || HEAD) - 1, ctx)
  for (const { typ, pos, size, hdr } of iterBoxes(head)) {
    if (typ !== 'sidx') continue
    if (pos + size > head.length) head = await fetchRange(url, headers, 0, pos + size - 1, ctx)
    const init = head.subarray(0, pos)
    let p = pos + hdr
    const version = head[p]
    p += 4
    const timescale = head.readUInt32BE(p + 4)
    p += 8
    let ept
    let firstOff
    if (version === 0) {
      ept = head.readUInt32BE(p)
      firstOff = head.readUInt32BE(p + 4)
      p += 8
    } else {
      ept = Number(head.readBigUInt64BE(p))
      firstOff = Number(head.readBigUInt64BE(p + 8))
      p += 16
    }
    const count = head.readUInt16BE(p + 2)
    p += 4
    let off = pos + size + firstOff
    let t = ept
    const segs = []
    for (let i = 0; i < count; i++) {
      const ref = head.readUInt32BE(p)
      const dur = head.readUInt32BE(p + 4)
      p += 12
      if (ref >>> 31) throw new Error('вложенный sidx не поддерживается')
      const rsize = ref & 0x7fffffff
      segs.push([t / timescale, (t + dur) / timescale, off, off + rsize - 1])
      t += dur
      off += rsize
    }
    return { init: Buffer.from(init), segs }
  }
  throw new Error('в файле нет sidx: это не DASH-формат?')
}

async function planRange(fmt, start, end, label, ctx) {
  const headers = { ...(fmt.http_headers ?? {}) }
  const url = fmt.url
  let filesize = fmt.filesize
  if (!filesize) {
    try {
      filesize = Number(new URL(url).searchParams.get('clen')) || 0
    } catch {
      filesize = 0
    }
  }
  const { init, segs } = await readIndex(url, headers, filesize, ctx)
  const picked = segs.filter((s) => s[1] > start && s[0] < end)
  if (!picked.length) throw new Error(`${label}: в этом отрезке ничего нет`)
  const a = picked[0][2]
  const b = picked.at(-1)[3]
  const plan = { fmt, url, headers, init, a, b, total: b - a + 1, t0: picked[0][0], t1: picked.at(-1)[1], label }
  ctx.log(`${label}: ${fmt.format_id} ${fmt.vcodec && fmt.vcodec !== 'none' ? fmt.vcodec : fmt.acodec} | ${hms(plan.t0)}-${hms(plan.t1)} | ${(plan.total / 2 ** 20).toFixed(0)} MB`)
  return plan
}

async function fetchPlan(plan, file, ctx, onBytes) {
  const fh = await fs.open(file, 'w')
  try {
    await fh.write(plan.init, 0, plan.init.length, 0)
    await fh.truncate(plan.init.length + plan.total)
    const starts = []
    for (let ca = plan.a; ca <= plan.b; ca += CHUNK) starts.push(ca)
    let next = 0
    let done = 0
    const worker = async () => {
      while (next < starts.length) {
        const ca = starts[next++]
        const cb = Math.min(ca + CHUNK - 1, plan.b)
        const data = await fetchRange(plan.url, plan.headers, ca, cb, ctx)
        await fh.write(data, 0, data.length, plan.init.length + ca - plan.a)
        done += data.length
        onBytes(done)
      }
    }
    await Promise.all(Array.from({ length: Math.min(WORKERS, starts.length) }, worker))
  } finally {
    await fh.close()
  }
}

async function tool(file, args, ctx, raw) {
  if (ctx.canceled) throw new Canceled()
  const job = run(file, args, { env: bins.env, raw: raw ? 'stdout' : undefined, onLine: (l) => ctx.log(l) })
  ctx.kill = job.kill
  const r = await job.done
  ctx.kill = null
  if (ctx.canceled) throw new Canceled()
  return r
}

async function streamStart(file, stream, ctx) {
  const r = await tool(bins.FFPROBE, ['-v', 'error', '-select_streams', stream, '-show_entries', 'stream=start_time', '-of', 'csv=p=0', file], ctx, true)
  const s = r.stdout.trim().replace(/,+$/, '')
  return s && s !== 'N/A' ? Number(s) : 0
}

async function firstVideoDts(file, ctx) {
  const r = await tool(bins.FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=dts_time', '-read_intervals', '%+#1', '-of', 'csv=p=0', file], ctx, true)
  const vals = r.stdout.replace(/,/g, ' ').split(/\s+/).filter((v) => v && v !== 'N/A')
  return vals.length ? Number(vals[0]) : 0
}

// Звук должен начинаться с первым кадром видео. Иначе mp4 хранит сдвиг
// в edit list, многие плееры его игнорируют — и рассинхрон 0,8–5 с.
async function alignStart(src, dst, ctx) {
  if ((await streamStart(src, 'v:0', ctx)) - (await streamStart(src, 'a:0', ctx)) < 0.1) return false
  const x = Math.max(0, await firstVideoDts(src, ctx))
  const r = await tool(bins.FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-copyts', '-i', src, '-ss', x.toFixed(6), '-i', src, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-shortest', '-avoid_negative_ts', 'make_zero', '-movflags', '+faststart', '-f', 'mp4', dst], ctx)
  if (r.code !== 0) throw new Error('ffmpeg не смог выровнять звук')
  return true
}

function hms(t, sep = ':') {
  t = Math.max(0, Math.floor(t))
  return `${Math.floor(t / 3600)}${sep}${String(Math.floor(t / 60) % 60).padStart(2, '0')}${sep}${String(t % 60).padStart(2, '0')}`
}

// Подходит ли вариант для быстрого способа: DASH mp4 (видео) + m4a (звук).
function canFastSection(info, opt) {
  if (!info || !/youtube/i.test(info.extractor_key ?? info.extractor ?? '')) return false
  const find = (id) => info.formats?.find((f) => String(f.format_id) === String(id))
  const ok = (f, exts) => f && f.protocol === 'https' && f.url && exts.includes(f.ext)
  if (opt.kind === 'audio') return opt.audioFormat === 'm4a' && ok(find(opt.audio?.id), ['m4a'])
  return !!(opt.video && opt.audio && ok(find(opt.video.id), ['mp4']) && ok(find(opt.audio.id), ['m4a']))
}

function sectionName(info, from, to, ext) {
  const tail = ` (${hms(from, '-')}–${Number.isFinite(to) ? hms(to, '-') : 'конец'})`
  return `${safeName(info.title)} [${info.id}]${tail}.${ext}`
}

function downloadSection({ info, opt, folder, from, to, onProgress, onLine }) {
  const ctx = { canceled: false, abort: new AbortController(), kill: null, log: (l) => onLine?.(l) }
  let tmp = null
  const started = Date.now()
  const promise = (async () => {
    const find = (id) => info.formats.find((f) => String(f.format_id) === String(id))
    const audioOnly = opt.kind === 'audio'
    const end = Number.isFinite(to) ? to : Infinity
    const ext = audioOnly ? 'm4a' : 'mp4'
    const out = path.join(folder, sectionName(info, from, to, ext))
    onLine?.(`[megadl] кусок ${hms(from)}–${Number.isFinite(to) ? hms(to) : 'конец'} → ${out}`)
    await fs.mkdir(folder, { recursive: true })
    tmp = await fs.mkdtemp(path.join(folder, '.megadl-'))
    try {
      onProgress({ label: 'чтение индекса', busy: true })
      let plans
      if (audioOnly) {
        plans = [await planRange(find(opt.audio.id), from, end, 'звук', ctx)]
      } else {
        const v = await planRange(find(opt.video.id), from, end, 'видео', ctx)
        // Звук должен покрыть первый кадр видео — берём его по диапазону видео.
        const a = await planRange(find(opt.audio.id), v.t0, v.t1, 'звук', ctx)
        plans = [v, a]
      }
      const total = plans.reduce((s, p) => s + p.total, 0)
      let base = 0
      let last = 0
      const t0 = Date.now()
      const files = []
      for (let i = 0; i < plans.length; i++) {
        const p = plans[i]
        const file = path.join(tmp, i === 0 && !audioOnly ? 'v.mp4' : 'a.m4a')
        files.push(file)
        await fetchPlan(p, file, ctx, (done) => {
          const now = Date.now()
          if (now - last < 200 && done < p.total) return
          last = now
          const all = base + done
          const speed = all / Math.max((now - t0) / 1000, 0.1)
          onProgress({ label: plans.length > 1 ? `${p.label} ${i + 1}/${plans.length}` : p.label, done: all, total, approx: false, speed, eta: (total - all) / speed })
        })
        base += p.total
      }
      onProgress({ label: 'склейка', busy: true })
      const mux = path.join(tmp, `mux.${ext}`)
      const args = ['-y', '-hide_banner', '-loglevel', 'error', '-copyts']
      for (const f of files) args.push('-i', f)
      if (audioOnly) args.push('-map', '0:a:0')
      else args.push('-map', '0:v:0', '-map', '1:a:0')
      // -shortest: звук берётся сегментами по ~10 с и заходит за конец видео —
      // без него в конце куска висит стоп-кадр.
      args.push('-c', 'copy', ...(audioOnly ? [] : ['-shortest']), '-avoid_negative_ts', 'make_zero', '-movflags', '+faststart', mux)
      const r = await tool(bins.FFMPEG, args, ctx)
      if (r.code !== 0) throw new Error('ffmpeg не смог склеить файл')
      const part = path.join(tmp, `part.${ext}`)
      if (!audioOnly) {
        onProgress({ label: 'выравнивание звука', busy: true })
        if (!(await alignStart(mux, part, ctx))) await fs.rename(mux, part)
      } else await fs.rename(mux, part)
      await fs.rm(out, { force: true })
      await fs.rename(part, out)
      return { file: out, seconds: (Date.now() - started) / 1000, range: plans[0] && [plans[0].t0, plans[0].t1] }
    } catch (e) {
      if (ctx.canceled || e.canceled || e.name === 'AbortError') throw new Canceled()
      throw e
    } finally {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
    }
  })()
  const cancel = () => {
    ctx.canceled = true
    ctx.abort.abort()
    ctx.kill?.()
  }
  return { promise, cancel }
}

module.exports = { downloadSection, canFastSection, safeName, hms, alignStart, readIndex, Canceled }
