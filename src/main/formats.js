'use strict'
// Варианты скачивания из ответа `yt-dlp -J`.
// Основа — buildOptions из ТЗ (проверена на 12 стримах), плюс запасные
// ветки: HLS без размера (идущий эфир) и «как есть» для сайтов кроме YouTube.

const codecOf = (vc = '') =>
  vc.startsWith('avc1') ? 'H.264'
    : vc.startsWith('vp09') || vc === 'vp9' ? 'VP9'
      : vc.startsWith('av01') ? 'AV1'
        : null

const sizeOf = (f) => f.filesize ?? f.filesize_approx ?? null
// «p» — по меньшей стороне кадра: вертикальное видео 1080×1920 — это 1080p, а не 1920p.
const resOf = (f) => (f.width && f.height ? Math.min(f.width, f.height) : f.height ?? null)
// Вертикальное видео подписываем реальными размерами: у шортсов H.264 — 608×1080,
// а AV1 — 1080×1920, и «1080p» у обоих сбивало бы с толку.
const dimsOf = (f) => (f.width && f.height && f.height > f.width ? `${f.width}×${f.height}` : null)
const has = (c) => !!c && c !== 'none'

function bestAudio(list) {
  // Оригинальная дорожка, а не автодубляж: у неё language_preference выше.
  return [...list].sort((a, b) => (b.language_preference ?? 0) - (a.language_preference ?? 0) || (b.abr ?? 0) - (a.abr ?? 0))[0]
}

function dashOptions(info) {
  // Только DASH (protocol https): у них есть точный filesize. Звук -drc пропускаем.
  const dash = info.formats.filter((f) => f.protocol === 'https' && !String(f.format_id).includes('drc'))
  const audio = dash.filter((f) => f.vcodec === 'none' && has(f.acodec))
  const m4a = bestAudio(audio.filter((f) => f.ext === 'm4a'))
  const opus = bestAudio(audio.filter((f) => f.acodec === 'opus'))
  const video = dash.filter((f) => has(f.vcodec) && !has(f.acodec) && (f.dynamic_range ?? 'SDR') === 'SDR' && codecOf(f.vcodec))
  // «Для ТВ» — один H.264 на разрешение и fps (с наибольшим битрейтом);
  // «Меньше размер» — самый лёгкий из VP9/AV1.
  const byKey = new Map()
  for (const v of video) {
    const codec = codecOf(v.vcodec)
    const tv = codec === 'H.264'
    const a = tv ? m4a : (opus ?? m4a)
    if (!a) continue
    const vs = sizeOf(v)
    const as = sizeOf(a)
    const opt = {
      group: tv ? 'tv' : 'small',
      kind: 'video',
      codec,
      height: resOf(v),
      dims: dimsOf(v),
      fps: Math.round(v.fps ?? 30),
      tbr: v.tbr ?? 0,
      format: `${v.format_id}+${a.format_id}`,
      container: tv ? 'mp4' : 'mkv',
      bytes: vs != null || as != null ? (vs ?? 0) + (as ?? 0) : null,
      exact: v.filesize != null && a.filesize != null,
      video: { id: String(v.format_id), ext: v.ext, vcodec: v.vcodec, bytes: vs },
      audio: { id: String(a.format_id), ext: a.ext, acodec: a.acodec, bytes: as },
    }
    const key = `${opt.group}/${opt.height}/${opt.fps}`
    const old = byKey.get(key)
    if (!old || (tv ? opt.tbr > old.tbr : (opt.bytes ?? Infinity) < (old.bytes ?? Infinity))) byKey.set(key, opt)
  }
  return { opts: [...byKey.values()], m4a, audio }
}

function hlsOptions(info) {
  // Идущий эфир и т.п.: только HLS, видео и звук в одном потоке, размера нет.
  const hls = info.formats.filter((f) => String(f.protocol).startsWith('m3u8') && has(f.vcodec) && f.height)
  const byKey = new Map()
  for (const f of hls) {
    const codec = codecOf(f.vcodec ?? '') ?? (f.vcodec || '').split('.')[0]
    const tv = codec === 'H.264'
    const opt = {
      group: tv ? 'tv' : 'small',
      kind: 'video',
      codec,
      height: resOf(f),
      dims: dimsOf(f),
      fps: Math.round(f.fps ?? 30),
      tbr: f.tbr ?? 0,
      format: String(f.format_id),
      container: tv ? 'mp4' : 'mkv',
      bytes: null,
      exact: false,
      hls: true,
    }
    const key = `${opt.group}/${opt.height}/${opt.fps}`
    const old = byKey.get(key)
    if (!old || opt.tbr > old.tbr) byKey.set(key, opt)
  }
  return [...byKey.values()]
}

function genericOptions(info) {
  // Другие сайты: всё, что yt-dlp отдал, по одному варианту на высоту.
  const fmts = info.formats ?? []
  const audioOnly = fmts.filter((f) => f.vcodec === 'none' && has(f.acodec))
  const byH = new Map()
  for (const f of fmts) {
    if (!f.height || f.vcodec === 'none') continue
    const muxed = has(f.acodec) || f.acodec == null
    const a = muxed ? null : bestAudio(audioOnly)
    const vs = sizeOf(f)
    const as = a ? sizeOf(a) : 0
    const codec = codecOf(f.vcodec ?? '') ?? (f.vcodec && f.vcodec !== 'none' ? f.vcodec.split('.')[0] : null)
    const opt = {
      group: 'any',
      kind: 'video',
      codec,
      height: resOf(f),
      dims: dimsOf(f),
      fps: f.fps ? Math.round(f.fps) : null,
      tbr: f.tbr ?? 0,
      format: a ? `${f.format_id}+${a.format_id}` : muxed ? String(f.format_id) : `${f.format_id}+ba`,
      container: 'mp4/mkv',
      bytes: vs != null ? vs + (as ?? 0) : null,
      exact: f.filesize != null && (!a || a.filesize != null),
    }
    const old = byH.get(opt.height)
    if (!old || opt.tbr > old.tbr) byH.set(opt.height, opt)
  }
  const opts = [...byH.values()]
  opts.push({ group: 'any', kind: 'video', best: true, format: 'bv*+ba/b', container: 'mp4/mkv', bytes: null, exact: false })
  return opts
}

function buildOptions(info) {
  if (!Array.isArray(info.formats) || !info.formats.length) {
    // Бывает у прямых ссылок на файл: один формат без списка.
    return { opts: [{ group: 'any', kind: 'video', best: true, format: 'b', container: 'mp4/mkv', bytes: info.filesize ?? null, exact: info.filesize != null }, ...audioOpts(null, info)] }
  }
  const { opts: dash, m4a } = dashOptions(info)
  let opts = dash
  if (!opts.length) opts = hlsOptions(info)
  if (!opts.length) opts = genericOptions(info)
  opts.sort((x, y) => groupRank(x.group) - groupRank(y.group) || (y.height ?? 0) - (x.height ?? 0) || (y.fps ?? 0) - (x.fps ?? 0))
  return { opts: [...opts, ...audioOpts(m4a, info)] }
}

function audioOpts(m4a, info) {
  const out = []
  if (m4a) {
    out.push({ group: 'audio', kind: 'audio', audioFormat: 'm4a', format: String(m4a.format_id), container: 'm4a', bytes: sizeOf(m4a), exact: m4a.filesize != null, abr: m4a.abr, audio: { id: String(m4a.format_id), ext: 'm4a', bytes: sizeOf(m4a) } })
  } else {
    out.push({ group: 'audio', kind: 'audio', audioFormat: 'best', format: 'ba/b', container: 'как есть', bytes: null, exact: false })
  }
  out.push({ group: 'audio', kind: 'audio', audioFormat: 'mp3', format: 'bestaudio/best', container: 'mp3', bytes: null, exact: false, convert: true, duration: info.duration })
  return out
}

const groupRank = (g) => ({ tv: 0, small: 1, any: 2, audio: 3 })[g] ?? 9

// Правила «для всех» (плейлист, «Скачать все»): выбирают вариант у видео,
// для которого пользователь не выбрал вариант руками.
const RULES = {
  'tv-best': { label: 'Для ТВ — лучшее', group: 'tv', cap: Infinity },
  'tv-1080': { label: 'Для ТВ — не выше 1080p', group: 'tv', cap: 1080 },
  'tv-720': { label: 'Для ТВ — не выше 720p', group: 'tv', cap: 720 },
  'tv-480': { label: 'Для ТВ — не выше 480p', group: 'tv', cap: 480 },
  'small-1080': { label: 'Меньше размер — не выше 1080p', group: 'small', cap: 1080 },
  'audio-m4a': { label: 'Только звук — m4a', audio: 'm4a' },
  'audio-mp3': { label: 'Только звук — mp3', audio: 'mp3' },
}

function pickByRule(opts, ruleKey) {
  const rule = RULES[ruleKey] ?? RULES['tv-best']
  if (rule.audio) return opts.find((o) => o.kind === 'audio' && o.audioFormat === rule.audio) ?? opts.find((o) => o.kind === 'audio')
  const video = opts.filter((o) => o.kind === 'video')
  const fits = (o) => o.best || (o.height ?? 0) <= rule.cap
  return (
    video.find((o) => o.group === rule.group && fits(o)) ??
    video.find((o) => o.group === 'tv' && fits(o)) ??
    video.find((o) => fits(o) && !o.best) ??
    video[video.length - 1] ??
    opts[0]
  )
}

module.exports = { buildOptions, pickByRule, RULES, codecOf }
