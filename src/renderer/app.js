import { html, render, useState, useEffect, useRef, useMemo, useCallback } from '../../node_modules/htm/preact/standalone.module.js'
import { getDict, errorText, phaseText } from './i18n.js'

const api = window.api

// ---------- форматирование ----------

function fmtBytes(t, b) {
  if (b == null || !Number.isFinite(b)) return '?'
  const nf = (d) => new Intl.NumberFormat(t.numLocale, { minimumFractionDigits: d, maximumFractionDigits: d })
  if (b >= 2 ** 30) return `${nf(2).format(b / 2 ** 30)} ${t.units.GB}`
  if (b >= 10 * 2 ** 20) return `${Math.round(b / 2 ** 20)} ${t.units.MB}`
  return `${nf(1).format(b / 2 ** 20)} ${t.units.MB}`
}

function fmtDur(s) {
  if (s == null || !Number.isFinite(s)) return ''
  s = Math.round(s)
  const h = Math.floor(s / 3600)
  const m = Math.floor(s / 60) % 60
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

const fmtSpeed = (t, b) => (b ? `${new Intl.NumberFormat(t.numLocale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(b / 2 ** 20)} ${t.units.speed}` : '')

const acodecName = (a) => (!a ? '' : /^mp4a/.test(a) ? 'AAC' : a === 'opus' ? 'Opus' : a.split('.')[0])

function sizeLabel(t, o) {
  if (o.bytes == null || o.bytes === 0) return t.sizeUnknown
  return `${o.exact ? '' : '≈ '}${fmtBytes(t, o.bytes)}`
}

// Ячейки строки таблицы форматов.
function cells(t, o) {
  if (o.kind === 'audio') {
    const codec = o.audioFormat === 'mp3' ? t.mp3Codec : o.audioFormat === 'best' ? t.originalAudio : `AAC${o.abr ? ` · ${Math.round(o.abr)} ${t.units.kbps}` : ''}`
    return { res: t.audio, fps: '', codec, container: o.audioFormat === 'best' ? '—' : o.container.toUpperCase() }
  }
  if (o.best) return { res: t.best, fps: '', codec: '—', container: o.container.toUpperCase() }
  const a = acodecName(o.audio?.acodec)
  return { res: o.dims ?? `${o.height}p`, fps: o.fps ?? '', codec: [o.codec, a].filter(Boolean).join(' / '), container: o.container.toUpperCase() }
}

function summary(t, o) {
  const c = cells(t, o)
  const head = o.kind === 'audio' ? `${t.audio} ${c.codec}` : `${c.res}${c.fps ? ` ${c.fps}fps` : ''} ${c.codec}`
  return `${head} ${c.container} · ${sizeLabel(t, o)}`
}

const fastSection = (it, o) =>
  !!o && /youtube/i.test(it.extractor ?? '') && !o.hls && ((o.kind === 'video' && o.video?.ext === 'mp4' && o.audio?.ext === 'm4a') || (o.kind === 'audio' && o.audioFormat === 'm4a'))

const RULE_KEYS = ['tv-best', 'tv-1080', 'tv-720', 'tv-480', 'small-1080', 'audio-m4a', 'audio-mp3']
const CAN_DOWNLOAD = ['new', 'ready', 'error']

// ---------- приложение ----------

function App() {
  const [order, setOrder] = useState([])
  const [items, setItems] = useState(() => new Map())
  const [settings, setSettings] = useState(null)
  const [yt, setYt] = useState(null)
  const [env, setEnv] = useState({ platform: 'darwin', browsers: {} })
  const [openId, setOpenId] = useState(null)
  const [collapsed, setCollapsed] = useState(() => new Set())
  const [log, setLog] = useState(null)
  const [toast, setToast] = useState(null)
  const [notice, setNotice] = useState(null)
  const orderRef = useRef(order)
  orderRef.current = order
  const t = getDict(settings?.lang)

  const applySettings = (s) => {
    setSettings(s)
    document.documentElement.dataset.theme = s.theme
    document.documentElement.lang = s.lang ?? 'en'
  }

  useEffect(() => {
    api.call('init').then((s) => {
      setOrder(s.order)
      setItems(new Map(s.items.map((it) => [it.id, it])))
      applySettings(s.settings)
      setYt(s.ytdlp)
      setEnv({ platform: s.platform, browsers: s.browsers, home: s.home })
    })
    const offs = [
      api.on('item', (it) => setItems((m) => new Map(m).set(it.id, it))),
      api.on('order', (o) => {
        setOrder(o)
        setItems((m) => {
          const n = new Map()
          for (const id of o) if (m.has(id)) n.set(id, m.get(id))
          return n
        })
      }),
      api.on('ytdlp', setYt),
      api.on('notice', setNotice),
      api.on('shared', (ids) => {
        if (orderRef.current.length <= ids.length) setOpenId(ids[0])
        setToast({ shared: ids.length })
      }),
    ]
    return () => offs.forEach((f) => f())
  }, [])

  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => setToast(null), 2600)
    return () => clearTimeout(id)
  }, [toast])

  const toggle = useCallback((id) => {
    setOpenId((cur) => {
      const next = cur === id ? null : id
      if (next) api.call('open', next)
      return next
    })
  }, [])

  if (!settings) return html`<div class="app"></div>`

  const list = order.map((id) => items.get(id)).filter(Boolean)
  const can = list.filter((it) => CAN_DOWNLOAD.includes(it.state)).length
  const done = list.filter((it) => it.state === 'done').length

  const rows = []
  let lastGroup = null
  for (const it of list) {
    const g = it.group
    if (g && g.id !== lastGroup) {
      const kids = list.filter((x) => x.group?.id === g.id)
      const isCollapsed = collapsed.has(g.id)
      rows.push(html`<${GroupHead} key=${`g-${g.id}`} t=${t} group=${g} kids=${kids} collapsed=${isCollapsed}
        onToggle=${() => setCollapsed((s) => { const n = new Set(s); n.has(g.id) ? n.delete(g.id) : n.add(g.id); return n })} />`)
    }
    lastGroup = g?.id ?? null
    if (g && collapsed.has(g.id)) continue
    rows.push(html`<${Item} key=${it.id} t=${t} env=${env} it=${it} open=${openId === it.id} onToggle=${toggle} onLog=${(id) => setLog({ id })} />`)
  }

  return html`<div class="app">
    <${Top} t=${t} onAdded=${(ids) => ids.length === 1 && setOpenId(ids[0])} />
    ${list.length > 0 && html`<div class="bar">
      <span class="count mono">${t.items(list.length)}${done ? ` · ${t.doneCount(done)}` : ''}</span>
      <span class="spacer"></span>
      <label class="field"><span class="label">${t.defaultRule}</span>
        <select class="sel" value=${settings.rule} onChange=${(e) => { api.call('setRule', '*', e.target.value); setSettings({ ...settings, rule: e.target.value }) }}>
          ${RULE_KEYS.map((k) => html`<option value=${k}>${t.rules[k]}</option>`)}
        </select>
      </label>
      ${can > 1 && html`<button class="btn sm primary" onClick=${() => api.call('downloadAll', null)}>${t.downloadAll(can)}</button>`}
      ${done > 0 && html`<button class="btn sm" onClick=${() => api.call('clearDone')}>${t.clearDone}</button>`}
    </div>`}
    ${notice && html`<div class="notice"><span>${notice.kind === 'bot' ? t.botNotice(notice.held) : notice.text}</span>
      ${notice.resume && html`<button class="btn sm" onClick=${() => { api.call('resume'); setNotice(null) }}>${t.resume}</button>`}
      <button class="btn sm" onClick=${() => setNotice(null)}>${t.dismiss}</button></div>`}
    <div class="list">${list.length === 0 ? html`<div class="empty">${t.empty}</div>` : rows}</div>
    <${StatusBar} t=${t} settings=${settings} setSettings=${applySettings} yt=${yt} env=${env} logOpen=${!!log}
      onLog=${() => setLog((l) => (l ? null : { id: null }))} />
    ${log && html`<${LogPanel} t=${t} id=${log.id} item=${log.id ? items.get(log.id) : null} onClose=${() => setLog(null)} onAll=${() => setLog({ id: null })} />`}
    ${toast && html`<div class="toast mono">${t.shared(toast.shared)}</div>`}
  </div>`
}

// ---------- шапка ----------

function Top({ t, onAdded }) {
  const [text, setText] = useState('')
  const [err, setErr] = useState(false)
  const submit = async () => {
    if (!text.trim()) return
    const r = await api.call('add', text)
    if (r.bad) return setErr(true)
    setErr(false)
    setText('')
    onAdded(r.ids)
  }
  return html`<div>
    <div class="top">
      <div class="mark"><i></i><b>${t.brand}</b></div>
      <div class="urlbar">
        <input id="url" type="text" spellcheck="false" placeholder=${t.urlPlaceholder} value=${text} autofocus
          onInput=${(e) => { setText(e.target.value); setErr(false) }} onKeyDown=${(e) => e.key === 'Enter' && submit()} />
        <button id="find" class="btn primary" onClick=${submit}>${t.fetch}</button>
      </div>
    </div>
    ${err && html`<div class="url-err">${t.badUrl}</div>`}
  </div>`
}

// ---------- плейлист ----------

function GroupHead({ t, group, kids, collapsed, onToggle }) {
  const can = kids.filter((it) => CAN_DOWNLOAD.includes(it.state)).length
  const done = kids.filter((it) => it.state === 'done').length
  const rule = kids[0]?.rule ?? 'tv-best'
  return html`<div class="ghead">
    <div class="gt" onClick=${onToggle}>
      <span class=${`tw${collapsed ? '' : ' open'}`}>▸</span>
      <span class="label">${t.playlist}</span>
      <b title=${group.title ?? ''}>${group.title ?? t.playlist}</b>
    </div>
    <span class="meta mono">${t.items(kids.length)}${done ? ` · ${t.doneCount(done)}` : ''}${group.channel ? ` · ${group.channel}` : ''}</span>
    <span class="spacer"></span>
    <label class="field"><span class="label">${t.applyToAll}</span>
      <select class="sel" value=${rule} onChange=${(e) => api.call('setRule', group.id, e.target.value)}>
        ${RULE_KEYS.map((k) => html`<option value=${k}>${t.rules[k]}</option>`)}
      </select>
    </label>
    ${can > 0 && html`<button class="btn sm primary" onClick=${() => api.call('downloadAll', group.id)}>${t.downloadAll(can)}</button>`}
    <button class="btn sm" onClick=${() => api.call('removeGroup', group.id)}>${t.remove}</button>
  </div>`
}

// ---------- элемент очереди ----------

function Item({ t, env, it, open, onToggle, onLog }) {
  const chosen = it.opts?.find((o) => o.key === it.chosen)
  const p = it.progress ?? {}
  const pct = p.total ? Math.min(100, (p.done / p.total) * 100) : null
  const meta = [it.channel, fmtDur(it.duration), it.live ? 'LIVE' : null].filter(Boolean)
  const fmt = chosen ? summary(t, chosen) : it.state === 'new' ? `${t.rules[it.rule] ?? ''} · ${t.notLoaded}` : null
  return html`<div class=${`item${open ? ' open' : ''}${it.group ? ' ingroup' : ''}`} data-id=${it.id} data-state=${it.state}>
    <div class="row" onClick=${() => onToggle(it.id)}>
      ${it.thumbnail ? html`<img class="thumb" src=${it.thumbnail} loading="lazy" alt="" />` : html`<div class="thumb"></div>`}
      <div class="info">
        <div class="title">${it.title ?? it.url}</div>
        <div class="sub mono">${meta.join(' · ')}${meta.length && fmt ? html`<span class="sep">│</span>` : ''}<span class="chosen">${fmt ?? ''}</span></div>
      </div>
      <div class="right" onClick=${(e) => e.stopPropagation()}><${RowStatus} t=${t} env=${env} it=${it} open=${open} pct=${pct} onLog=${onLog} /></div>
    </div>
    ${it.state === 'downloading' && html`<div class=${`pline${p.busy || pct == null ? ' busy' : ''}`}><i style=${{ width: `${pct ?? 0}%` }}></i></div>`}
    ${open && html`<${Detail} t=${t} env=${env} it=${it} onLog=${onLog} />`}
  </div>`
}

function RowStatus({ t, env, it, open, pct, onLog }) {
  const p = it.progress ?? {}
  switch (it.state) {
    case 'loading':
      return html`<span class="dot"></span><span class="st mono">${t.fetching}</span>`
    case 'queued':
      return html`<span class="st mono">${t.queued}</span><button class="btn sm" onClick=${() => api.call('cancel', it.id)}>${t.cancel}</button>`
    case 'downloading':
      return html`<span class="st mono">${pct != null && !p.busy ? `${Math.floor(pct)}% · ` : ''}${phaseText(t, p)}</span>
        ${!open && html`<button class="btn sm" onClick=${() => api.call('cancel', it.id)}>${t.cancel}</button>`}`
    case 'done':
      return html`<span class="st ok mono">${t.done}</span>${!open && html`<button class="btn sm" onClick=${() => api.call('reveal', it.id)}>${t.reveal[env.platform] ?? t.reveal.other}</button>`}`
    case 'error':
      return html`<span class="st err">${short(errorText(t, it.error))}</span>${!open && html`<button class="btn sm" onClick=${() => onLog(it.id)}>${t.log}</button>`}`
    default:
      return html`${it.note && html`<span class="st mono">${t.notes[it.note] ?? it.note}</span>`}
        ${!open && html`<button class="btn sm primary dl" onClick=${() => api.call('download', it.id)}>${t.download}</button>`}`
  }
}

const short = (s = '') => (s.length > 64 ? `${s.slice(0, 62)}…` : s)

function Detail({ t, env, it, onLog }) {
  const busy = it.state === 'downloading' || it.state === 'queued'
  const chosen = it.opts?.find((o) => o.key === it.chosen)
  const rows = useMemo(() => {
    const out = []
    let g = null
    for (const o of it.opts ?? []) {
      if (o.group !== g) out.push({ head: (g = o.group) })
      out.push({ o })
    }
    return out
  }, [it.opts])
  return html`<div class="detail">
    <div class="links">
      <button class="btn link" onClick=${() => api.call('openExternal', it.webpage ?? it.url)}>${t.openPage}</button>
      ${it.opts && !busy && html`<button class="btn link" onClick=${() => api.call('refresh', it.id)}>${t.refresh}</button>`}
      <button class="btn link" onClick=${() => onLog(it.id)}>${t.log}</button>
      <button class="btn link danger" onClick=${() => api.call('remove', it.id)}>${t.remove}</button>
    </div>

    ${it.listUrl && !it.group && html`<div class="inline">${t.partOfPlaylist}
      <button class="btn sm" onClick=${() => api.call('addPlaylist', it.id)}>${t.addPlaylist}</button></div>`}

    ${it.error && html`<div class="errbox"><span>${errorText(t, it.error)}</span>
      <button class="btn sm" onClick=${() => onLog(it.id)}>${t.log}</button>
      <button class="btn sm" onClick=${() => (it.opts ? api.call('download', it.id) : api.call('refresh', it.id))}>${t.retry}</button></div>`}

    ${it.state === 'loading' && html`<div class="inline mono"><span class="dot"></span>${t.fetching}</div>`}
    ${!it.opts && it.state === 'new' && html`<div class="inline mono"><span class="dot"></span>${t.waitingMeta}</div>`}

    ${it.opts && html`<table class="fmt">
      <thead><tr>
        <th></th><th class="label">${t.cols.res}</th><th class="label">${t.cols.fps}</th><th class="label">${t.cols.codec}</th>
        <th class="label">${t.cols.container}</th><th class="label c-size">${t.cols.size}</th>
      </tr></thead>
      <tbody>
        ${rows.map((r) => r.head
          ? html`<tr class="grp"><td colspan="6" class="label">${t.groups[r.head] ?? r.head}</td></tr>`
          : html`<${FmtRow} t=${t} it=${it} o=${r.o} busy=${busy} />`)}
      </tbody>
    </table>`}

    ${it.opts && !it.live && html`<${Trim} t=${t} it=${it} chosen=${chosen} busy=${busy} />`}

    <${Actions} t=${t} env=${env} it=${it} />
  </div>`
}

function FmtRow({ t, it, o, busy }) {
  const c = cells(t, o)
  const sel = o.key === it.chosen
  const pick = () => !busy && api.call('choose', it.id, o.key)
  return html`<tr class=${`opt mono${sel ? ' sel' : ''}${busy ? ' dis' : ''}`} data-group=${o.group} onClick=${pick}>
    <td class="c-sel"><input type="radio" name=${`o-${it.id}`} checked=${sel} disabled=${busy} onChange=${pick} /></td>
    <td>${c.res}</td><td>${c.fps}</td><td>${c.codec}</td><td>${c.container}</td><td class="c-size">${sizeLabel(t, o)}</td>
  </tr>`
}

function Trim({ t, it, chosen, busy }) {
  const [from, setFrom] = useState(it.section?.from ?? '')
  const [to, setTo] = useState(it.section?.to ?? '')
  const timer = useRef(null)
  const push = (patch) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => api.call('section', it.id, patch), 250)
  }
  const on = !!it.section?.on
  return html`<div>
    <div class="trim mono">
      <label><input type="checkbox" class="sec-on" checked=${on} disabled=${busy} onChange=${(e) => api.call('section', it.id, { on: e.target.checked, from, to })} /><span class="label">${t.trim}</span></label>
      <span>${t.from}</span>
      <input type="text" class="sec-from mono" placeholder="0:00:00" value=${from} disabled=${!on || busy} onInput=${(e) => { setFrom(e.target.value); push({ from: e.target.value, to }) }} />
      <span>${t.to}</span>
      <input type="text" class="sec-to mono" placeholder=${t.toPlaceholder} value=${to} disabled=${!on || busy} onInput=${(e) => { setTo(e.target.value); push({ from, to: e.target.value }) }} />
    </div>
    ${on && chosen && !fastSection(it, chosen) && html`<div class="warn" style=${{ marginTop: '6px' }}>${t.trimSlow}</div>`}
  </div>`
}

function Actions({ t, env, it }) {
  const p = it.progress ?? {}
  if (it.state === 'downloading') {
    const pct = p.total ? Math.min(100, (p.done / p.total) * 100) : null
    const parts = []
    if (pct != null && !p.busy) parts.push(`${Math.floor(pct)}%`)
    if (!p.busy && p.done != null) parts.push(`${fmtBytes(t, p.done)} / ${p.total ? `${p.approx ? '≈ ' : ''}${fmtBytes(t, p.total)}` : '?'}`)
    if (!p.busy && p.speed) parts.push(fmtSpeed(t, p.speed))
    if (!p.busy && p.eta != null && Number.isFinite(p.eta)) parts.push(`${t.eta} ${fmtDur(p.eta)}`)
    return html`<div class="act">
      <div class="prog">
        <div class=${`track${p.busy || pct == null ? ' busy' : ''}`}><i style=${{ width: `${pct ?? 0}%` }}></i></div>
        <div class="ptext mono"><b>${phaseText(t, p)}</b>${parts.length ? `  ${parts.join('  ·  ')}` : ''}</div>
      </div>
      <button class="btn cancel" onClick=${() => api.call('cancel', it.id)}>${t.cancel}</button>
    </div>`
  }
  if (it.state === 'queued') {
    return html`<div class="act"><span class="inline mono">${t.queued}</span><button class="btn cancel" onClick=${() => api.call('cancel', it.id)}>${t.cancel}</button></div>`
  }
  if (it.state === 'done') {
    const name = it.file?.split(/[\\/]/).pop()
    return html`<div class="act">
      <span class="st ok mono">${t.done}</span>
      <span class="fname mono" title=${it.file}>${name}</span>
      <button class="btn reveal" onClick=${() => api.call('reveal', it.id)}>${t.reveal[env.platform] ?? t.reveal.other}</button>
      <button class="btn" onClick=${() => api.call('download', it.id)}>${t.downloadAgain}</button>
    </div>`
  }
  return html`<div class="act">
    <button class="btn primary dl" disabled=${it.state === 'loading'} onClick=${() => api.call('download', it.id)}>${t.download}</button>
    ${it.note && html`<span class="inline mono">${t.notes[it.note] ?? it.note}</span>`}
  </div>`
}

// ---------- статус-бар ----------

function StatusBar({ t, settings, setSettings, yt, env, logOpen, onLog }) {
  const c = settings.cookies ?? { mode: 'none' }
  const cookieValue = c.mode === 'browser' ? c.browser : c.mode === 'file' ? 'file' : 'none'
  const browsers = Object.entries(env.browsers).filter(([k]) => k !== 'safari' || env.platform === 'darwin')
  const isSafari = c.mode === 'browser' && c.browser === 'safari'
  const [safari, setSafari] = useState(null)
  // Доступ к кукам Safari проверяется по-настоящему: при выборе и при возврате в окно.
  useEffect(() => {
    if (!isSafari) return setSafari(null)
    const check = () => api.call('safariAccess').then(setSafari)
    check()
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [isSafari])
  const onCookies = async (e) => {
    const v = e.target.value
    if (v === 'file') {
      setSettings(await api.call('pickCookieFile'))
      e.target.value = cookieValue
    } else setSettings(await api.call('setCookies', v === 'none' ? { mode: 'none' } : { mode: 'browser', browser: v }))
  }
  let hint = null
  if (isSafari && safari === 'denied') hint = html`<div class="hint"><span>${t.safari.denied}</span><button class="btn sm" onClick=${() => api.call('openPrivacy')}>${t.safari.openSettings}</button></div>`
  else if (isSafari && safari === 'ok') hint = html`<div class="hint ok mono">✓ ${t.safari.ok}</div>`
  else if (isSafari && safari === 'missing') hint = html`<div class="hint">${t.safari.missing}</div>`
  else if (c.mode === 'file') hint = html`<div class="hint plain mono">cookies.txt: ${c.file}</div>`
  const folder = env.home && settings.folder.startsWith(env.home) ? `~${settings.folder.slice(env.home.length)}` : settings.folder
  const m = yt?.updating ? { code: 'checking' } : yt?.msg
  return html`<div class="status">
    ${hint}
    <div class="sbar mono">
      <div class="seg"><span class="label">${t.folder}</span><span class="path" title=${settings.folder}>${folder}</span>
        <button class="btn link pick-folder" onClick=${async () => setSettings(await api.call('pickFolder'))}>${t.choose}</button>
        <button class="btn link" onClick=${() => api.call('openFolder')}>${t.open}</button></div>
      <div class="seg"><span class="label">${t.cookies}</span>
        <select class="sel cookies" value=${cookieValue} onChange=${onCookies}>
          <option value="none">${t.cookieNone}</option>
          ${browsers.map(([k, l]) => html`<option value=${k}>${l}</option>`)}
          <option value="file">${c.mode === 'file' ? t.cookieFileSet : t.cookieFile}</option>
        </select></div>
      <div class="seg"><span class="ver">yt-dlp <b class="ytver">${yt?.version ?? '…'}</b>${yt?.channel === 'nightly' ? ' nightly' : ''}</span>
        ${m && html`<span class=${`m${m.code === 'failed' ? ' err' : ''}`}>${t.ytMsg[m.code]?.(m) ?? ''}</span>`}
        <button class="btn sm" disabled=${yt?.updating} onClick=${() => api.call('updateYtdlp')}>${t.update}</button>
        <label class="chk"><input type="checkbox" class="nightly" checked=${!!settings.nightly} disabled=${yt?.updating}
          onChange=${(e) => { setSettings({ ...settings, nightly: e.target.checked }); api.call('setNightly', e.target.checked) }} />${t.nightly}</label></div>
      <div class="spacer"></div>
      <div class="seg">
        <button class=${`btn sm log-btn${logOpen ? ' primary' : ''}`} onClick=${onLog}>${t.log}</button>
        <div class="segbtns">
          ${['en', 'ru'].map((l) => html`<button class=${(settings.lang ?? 'en') === l ? 'on' : ''} onClick=${async () => setSettings(await api.call('setLang', l))}>${l.toUpperCase()}</button>`)}
        </div>
        <div class="segbtns">
          ${['dark', 'light'].map((th) => html`<button class=${settings.theme === th ? 'on' : ''} title=${t.theme} onClick=${async () => setSettings(await api.call('setTheme', th))}>${th === 'dark' ? '●' : '○'}</button>`)}
        </div>
      </div>
    </div>
  </div>`
}

// ---------- лог ----------

function LogPanel({ t, id, item, onClose, onAll }) {
  const [lines, setLines] = useState([])
  const pre = useRef(null)
  const stick = useRef(true)
  useEffect(() => {
    let alive = true
    api.call('getLog', id).then((l) => alive && setLines(l.slice(-4000)))
    const off = api.on('log', (batch) => {
      const add = batch.filter((e) => !id || e.id === id).map((e) => e.line)
      if (add.length) setLines((l) => [...l, ...add].slice(-4000))
    })
    return () => {
      alive = false
      off()
    }
  }, [id])
  useEffect(() => {
    if (stick.current && pre.current) pre.current.scrollTop = pre.current.scrollHeight
  }, [lines])
  return html`<div class="log">
    <div class="lh">
      <span class="label">${t.logTitle}</span><span class="mono" style=${{ color: 'var(--muted)' }}>${item ? item.title ?? item.url : t.logAll}</span>
      <span class="spacer"></span>
      ${id && html`<button class="btn sm" onClick=${onAll}>${t.showAll}</button>`}
      <button class="btn sm" onClick=${() => navigator.clipboard.writeText(lines.join('\n'))}>${t.copy}</button>
      <button class="btn sm" onClick=${onClose}>${t.close}</button>
    </div>
    <pre ref=${pre} onScroll=${(e) => (stick.current = e.target.scrollHeight - e.target.scrollTop - e.target.clientHeight < 30)}>${lines.length ? lines.join('\n') : t.logEmpty}</pre>
  </div>`
}

render(html`<${App} />`, document.getElementById('app'))
