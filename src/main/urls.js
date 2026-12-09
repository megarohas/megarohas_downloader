'use strict'
// Разбор ссылок: YouTube-видео приводим к виду watch?v=ID, отдельно помним list=.

function parseUrl(raw) {
  let s = String(raw ?? '').trim().replace(/^<|>$/g, '')
  if (!s) return null
  if (/^[\w-]{11}$/.test(s)) s = `https://www.youtube.com/watch?v=${s}`
  else if (!/^[a-z][\w+.-]*:\/\//i.test(s) && /^[\w-]+(\.[\w-]+)+\//.test(s)) s = `https://${s}`
  let u
  try {
    u = new URL(s)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '')
  const isYt = host === 'youtube.com' || host === 'youtu.be' || host === 'youtube-nocookie.com'
  const list = isYt ? u.searchParams.get('list') : null
  let vid = null
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') vid = u.searchParams.get('v')
    else vid = u.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]{11})/)?.[1] ?? null
  } else if (host === 'youtu.be') vid = u.pathname.slice(1, 12)
  if (vid && /^[\w-]{11}$/.test(vid)) {
    return {
      url: `https://www.youtube.com/watch?v=${vid}`,
      vid,
      yt: true,
      // Автомиксы (RD…) — бесконечные, их как плейлист не предлагаем.
      listUrl: list && !/^RD/.test(list) ? `https://www.youtube.com/playlist?list=${list}` : null,
    }
  }
  if (list && host === 'youtube.com') return { url: `https://www.youtube.com/playlist?list=${list}`, yt: true, playlist: true }
  return { url: u.toString(), yt: isYt }
}

// Из вставленного текста — все ссылки (можно несколько через пробел/строку).
function extractUrls(text) {
  const parts = String(text ?? '').split(/[\s,;]+/).filter(Boolean)
  const out = []
  for (const p of parts) {
    const r = parseUrl(p)
    if (r && !out.some((x) => x.url === r.url)) out.push(r)
  }
  return out
}

module.exports = { parseUrl, extractUrls }
