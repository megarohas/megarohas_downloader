import { html, render, useState, useEffect, useRef, useMemo, useCallback } from '../../node_modules/htm/preact/standalone.module.js'

const api = window.api

// ---------- форматирование ----------

const nf1 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1, minimumFractionDigits: 1 })
const nf2 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2, minimumFractionDigits: 2 })

function fmtBytes(b) {
  if (b == null || !Number.isFinite(b)) return '?'
  if (b >= 2 ** 30) return `${nf2.format(b / 2 ** 30)} ГБ`
  if (b >= 10 * 2 ** 20) return `${Math.round(b / 2 ** 20)} МБ`
  return `${nf1.format(b / 2 ** 20)} МБ`
}

function fmtDur(s) {
  if (s == null || !Number.isFinite(s)) return ''
  s = Math.round(s)
  const h = Math.floor(s / 3600)
  const m = Math.floor(s / 60) % 60
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

const fmtSpeed = (b) => (b ? `${nf1.format(b / 2 ** 20)} МБ/с` : '')

function sizeLabel(o) {
  if (o.bytes == null || o.bytes === 0) {
    if (o.kind === 'audio' && o.audioFormat !== 'm4a') return null
    return 'размер неизвестен'
  }
  return `${o.exact ? '' : '≈ '}${fmtBytes(o.bytes)}`
}

function optLabel(o) {
  if (o.kind === 'audio') {
    if (o.audioFormat === 'mp3') return 'mp3 · конвертация, лучшее качество'
    if (o.audioFormat === 'best') return 'как есть · лучшее качество'
    return ['m4a', o.abr ? `${Math.round(o.abr)} кбит/с` : null].filter(Boolean).join(' · ')
  }
  if (o.best) return `Лучшее качество (авто) · ${o.container}`
  return [`${o.dims ?? `${o.height}p`}${o.fps ? ` ${o.fps} fps` : ''}`, o.codec, o.container].filter(Boolean).join(' · ')
}

const fullLabel = (o) => [o.kind === 'audio' ? `Только звук · ${optLabel(o)}` : optLabel(o), sizeLabel(o)].filter(Boolean).join(' · ')

const GROUPS = {
  tv: ['Для телевизора', 'H.264 + AAC в mp4 — играет везде, в том числе в Plex'],
  small: ['Меньше размер', 'VP9 или AV1 + Opus в mkv'],
  any: ['Варианты', 'что отдал сайт'],
  audio: ['Только звук', ''],
}

const RULES = [
  ['tv-best', 'Для ТВ — лучшее'],
  ['tv-1080', 'Для ТВ — не выше 1080p'],
  ['tv-720', 'Для ТВ — не выше 720p'],
  ['tv-480', 'Для ТВ — не выше 480p'],
  ['small-1080', 'Меньше размер — не выше 1080p'],
  ['audio-m4a', 'Только звук — m4a'],
  ['audio-mp3', 'Только звук — mp3'],
]

const fastSection = (it, o) =>
  !!o && /youtube/i.test(it.extractor ?? '') && !o.hls && ((o.kind === 'video' && o.video?.ext === 'mp4' && o.audio?.ext === 'm4a') || (o.kind === 'audio' && o.audioFormat === 'm4a'))

// ---------- приложение ----------

function App() {
  const [order, setOrder] = useState([])
  const [items, setItems] = useState(() => new Map())
  const [settings, setSettings] = useState(null)
  const [yt, setYt] = useState(null)
  const [info, setInfo] = useState({ platform: 'darwin', browsers: {} })
  const [openId, setOpenId] = useState(null)
  const [collapsed, setCollapsed] = useState(() => new Set())
  const [log, setLog] = useState(null) // { id } когда открыт
  const [toast, setToast] = useState(null)
  const [notice, setNotice] = useState(null)
  const orderRef = useRef(order)
  orderRef.current = order

  useEffect(() => {
    api.call('init').then((s) => {
      setOrder(s.order)
      setItems(new Map(s.items.map((it) => [it.id, it])))
      setSettings(s.settings)
      setYt(s.ytdlp)
      setInfo({ platform: s.platform, browsers: s.browsers, home: s.home })
      document.documentElement.dataset.theme = s.settings.theme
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
      api.on('notice', (n) => setNotice(n)),
      api.on('shared', (ids) => {
        if (orderRef.current.length <= ids.length) setOpenId(ids[0])
        flash(ids.length > 1 ? `Добавлено из «Поделиться»: ${ids.length}` : 'Видео добавлено из «Поделиться»')
      }),
    ]
    return () => offs.forEach((f) => f())
  }, [])

  const flashTimer = useRef(null)
  const flash = useCallback((text) => {
    setToast(text)
    clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setToast(null), 2600)
  }, [])

  const toggle = useCallback((id) => {
    setOpenId((cur) => {
      const next = cur === id ? null : id
      if (next) api.call('open', next)
      return next
    })
  }, [])

  const onAdded = useCallback((ids) => {
    if (ids.length === 1) setOpenId(ids[0])
  }, [])

  const updateSettings = (s) => {
    setSettings(s)
    document.documentElement.dataset.theme = s.theme
  }

  if (!settings) return html`<div class="app"></div>`

  const list = order.map((id) => items.get(id)).filter(Boolean)
  const counts = {
    all: list.length,
    can: list.filter((it) => ['new', 'ready', 'error'].includes(it.state)).length,
    done: list.filter((it) => it.state === 'done').length,
  }

  const rows = []
  let lastGroup = null
  for (const it of list) {
    const g = it.group
    if (g && g.id !== lastGroup) {
      const kids = list.filter((x) => x.group?.id === g.id)
      rows.push(html`<${GroupHeader} key=${`g-${g.id}`} group=${g} kids=${kids} collapsed=${collapsed.has(g.id)}
        onToggle=${() => setCollapsed((s) => { const n = new Set(s); n.has(g.id) ? n.delete(g.id) : n.add(g.id); return n })} />`)
    }
    lastGroup = g?.id ?? null
    if (g && collapsed.has(g.id)) continue
    rows.push(html`<${Card} key=${it.id} it=${it} open=${openId === it.id} onToggle=${toggle} onLog=${(id) => setLog({ id })} />`)
  }

  return html`<div class="app">
    <${AddBar} onAdded=${onAdded} />
    ${list.length > 0 && html`<div class="toolbar">
      <span>${counts.all} ${plural(counts.all, 'видео', 'видео', 'видео')}${counts.done ? ` · готово ${counts.done}` : ''}</span>
      <span class="spacer"></span>
      <label class="chk-inline" title="Какой вариант брать у видео, где вы не выбрали его сами">По умолчанию:
        <select class="sel small" value=${settings.rule} onChange=${(e) => { api.call('setRule', '*', e.target.value); setSettings({ ...settings, rule: e.target.value }) }}>
          ${RULES.map(([k, l]) => html`<option value=${k}>${l}</option>`)}
        </select>
      </label>
      ${counts.can > 1 && html`<button class="btn small primary" onClick=${() => api.call('downloadAll', null)}>Скачать все (${counts.can})</button>`}
      ${counts.done > 0 && html`<button class="btn small" onClick=${() => api.call('clearDone')}>Убрать готовые</button>`}
    </div>`}
    ${notice && html`<div class="notice"><span>${notice.text}</span>
      ${notice.resume && html`<button class="btn small" onClick=${() => { api.call('resume'); setNotice(null) }}>Продолжить</button>`}
      <button class="btn small ghost" onClick=${() => setNotice(null)}>Скрыть</button></div>`}
    <div class="list">
      ${list.length === 0
        ? html`<div class="empty">
            <h2>Вставьте ссылку и нажмите «Найти»</h2>
            <p>Видео, плейлист или канал — всё, что умеет yt-dlp. Можно несколько ссылок сразу.</p>
            ${info.platform === 'darwin' && html`<p>Из Safari: «Поделиться» → <b>Mega Downloader</b> — видео встанет сюда в очередь.</p>`}
          </div>`
        : rows}
    </div>
    <${Footer} settings=${settings} setSettings=${updateSettings} yt=${yt} info=${info} logOpen=${!!log}
      onLog=${() => setLog((l) => (l ? null : { id: null }))} />
    ${log && html`<${LogPanel} id=${log.id} item=${log.id ? items.get(log.id) : null} onClose=${() => setLog(null)} onAll=${() => setLog({ id: null })} />`}
    ${toast && html`<div class="toast">${toast}</div>`}
  </div>`
}

function plural(n, one, few, many) {
  const m10 = n % 10
  const m100 = n % 100
  if (m10 === 1 && m100 !== 11) return one
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few
  return many
}

// ---------- поле ссылки ----------

function AddBar({ onAdded }) {
  const [text, setText] = useState('')
  const [err, setErr] = useState(null)
  const submit = async () => {
    if (!text.trim()) return
    const r = await api.call('add', text)
    if (r.bad) {
      setErr('Это не похоже на ссылку')
      return
    }
    setErr(null)
    setText('')
    onAdded(r.ids)
  }
  return html`<div>
    <div class="addbar">
      <input id="url" type="text" placeholder="Ссылка на видео или плейлист" value=${text} autofocus
        onInput=${(e) => { setText(e.target.value); setErr(null) }}
        onKeyDown=${(e) => e.key === 'Enter' && submit()} />
      <button id="find" class="btn primary big" onClick=${submit}>Найти</button>
    </div>
    ${err && html`<div class="addbar hint-err">${err}</div>`}
  </div>`
}

// ---------- плейлист ----------

function GroupHeader({ group, kids, collapsed, onToggle }) {
  const can = kids.filter((it) => ['new', 'ready', 'error'].includes(it.state)).length
  const done = kids.filter((it) => it.state === 'done').length
  const rule = kids[0]?.rule ?? 'tv-best'
  return html`<div class="group">
    <div class="gtitle" onClick=${onToggle} title=${group.title}>
      <span class="chev" style=${{ transform: collapsed ? 'none' : 'rotate(90deg)' }}>▸</span>
      <span class="t">${group.title}</span>
    </div>
    <span class="gmeta">${kids.length} ${plural(kids.length, 'видео', 'видео', 'видео')}${done ? ` · готово ${done}` : ''}${group.channel ? ` · ${group.channel}` : ''}</span>
    <span class="spacer"></span>
    <label class="chk-inline" title="Для видео, где вариант не выбран вручную">Для всех:
      <select class="sel small" value=${rule} onChange=${(e) => api.call('setRule', group.id, e.target.value)}>
        ${RULES.map(([k, l]) => html`<option value=${k}>${l}</option>`)}
      </select>
    </label>
    ${can > 0 && html`<button class="btn small primary" onClick=${() => api.call('downloadAll', group.id)}>Скачать все (${can})</button>`}
    <button class="btn small ghost" title="Убрать плейлист из списка" onClick=${() => api.call('removeGroup', group.id)}>Убрать</button>
  </div>`
}

// ---------- карточка видео ----------

function Card({ it, open, onToggle, onLog }) {
  const chosen = it.opts?.find((o) => o.key === it.chosen)
  const sub = [it.channel, fmtDur(it.duration), it.live ? 'идёт эфир' : null].filter(Boolean).join(' · ')
  return html`<div class=${`card${open ? ' open' : ''}${it.group ? ' ingroup' : ''}`} data-id=${it.id} data-state=${it.state}>
    <div class="row" onClick=${() => onToggle(it.id)}>
      <span class="chev">▸</span>
      ${it.thumbnail ? html`<img class="thumb" src=${it.thumbnail} loading="lazy" alt="" />` : html`<div class="thumb"></div>`}
      <div class="meta">
        <div class="title">${it.title ?? it.url}</div>
        ${sub && html`<div class="sub">${sub}</div>`}
        <div class="chosen">${chosen ? fullLabel(chosen) : it.state === 'new' ? `${it.ruleLabel ?? ''} · ${it.group ? 'варианты — когда откроете' : 'варианты ещё не получены'}` : ''}</div>
      </div>
      <div class="status" onClick=${(e) => e.stopPropagation()}>${(!open || ['loading', 'done', 'error'].includes(it.state)) && html`<${Status} it=${it} onLog=${onLog} />`}</div>
    </div>
    ${open && html`<${Details} it=${it} onLog=${onLog} />`}
  </div>`
}

function Status({ it, onLog }) {
  switch (it.state) {
    case 'loading':
      return html`<div class="spin"></div><span class="msg">Получаю сведения…</span>`
    case 'queued':
      return html`<span class="msg">В очереди</span><button class="btn small" onClick=${() => api.call('cancel', it.id)}>Отмена</button>`
    case 'downloading': {
      const p = it.progress ?? {}
      const pct = p.total ? Math.min(100, (p.done / p.total) * 100) : null
      return html`<div class="mini-prog"><div class=${`bar${p.busy || pct == null ? ' busy' : ''}`}><i style=${{ width: `${pct ?? 0}%` }}></i></div>
        <div class="progtext">${p.busy || pct == null ? p.label : `${Math.floor(pct)}% · ${p.label}`}</div></div>
        <button class="btn small" onClick=${() => api.call('cancel', it.id)}>Отмена</button>`
    }
    case 'done':
      return html`<span class="msg ok">✓ Готово</span><button class="btn small" onClick=${() => api.call('reveal', it.id)}>Показать в папке</button>`
    case 'error':
      return html`<span class="msg err">${short(it.error?.text)}</span><button class="btn small" onClick=${() => onLog(it.id)}>Лог</button>`
    default:
      return html`${it.note && html`<span class="msg">${it.note}</span>`}<button class="btn small primary dl" onClick=${() => api.call('download', it.id)}>Скачать</button>`
  }
}

const short = (t = '') => (t.length > 70 ? `${t.slice(0, 68)}…` : t)

function Details({ it, onLog }) {
  const groups = useMemo(() => {
    const g = new Map()
    for (const o of it.opts ?? []) {
      if (!g.has(o.group)) g.set(o.group, [])
      g.get(o.group).push(o)
    }
    return [...g.entries()]
  }, [it.opts])
  const busy = it.state === 'downloading' || it.state === 'queued'
  const chosen = it.opts?.find((o) => o.key === it.chosen)
  return html`<div class="body">
    <div class="infoline links">
      <button class="btn small ghost" onClick=${() => api.call('openExternal', it.webpage ?? it.url)}>Открыть страницу</button>
      ${it.opts && !busy && html`<button class="btn small ghost" onClick=${() => api.call('refresh', it.id)}>Обновить сведения</button>`}
      <button class="btn small ghost" onClick=${() => onLog(it.id)}>Лог</button>
      <button class="btn small ghost danger" onClick=${() => api.call('remove', it.id)}>Убрать из списка</button>
    </div>

    ${it.listUrl && !it.group && html`<div class="infoline">Это видео из плейлиста.
      <button class="btn small" onClick=${() => api.call('addPlaylist', it.id)}>Добавить весь плейлист</button></div>`}

    ${it.error && html`<div class="errline"><span class="t">${it.error.text}</span>
      <button class="btn small" onClick=${() => onLog(it.id)}>Лог</button>
      <button class="btn small" onClick=${() => (it.opts ? api.call('download', it.id) : api.call('refresh', it.id))}>Повторить</button></div>`}

    ${it.state === 'loading' && html`<div class="infoline"><div class="spin"></div>Получаю сведения…</div>`}
    ${!it.opts && it.state === 'new' && html`<div class="infoline"><div class="spin"></div>Жду очереди на запрос к сайту…</div>`}

    ${it.opts && html`<div class="opts">
      ${groups.map(([g, opts]) => html`<div class="ogroup">
        <h4>${GROUPS[g]?.[0] ?? g}${GROUPS[g]?.[1] && html`<small>${GROUPS[g][1]}</small>`}</h4>
        <div class="olist">
          ${opts.map((o) => html`<label class=${`opt${o.key === it.chosen ? ' sel' : ''}`}>
            <input type="radio" name=${`o-${it.id}`} checked=${o.key === it.chosen} disabled=${busy} onChange=${() => api.call('choose', it.id, o.key)} />
            <span>${optLabel(o)}</span><span class="size">${sizeLabel(o) ?? ''}</span>
          </label>`)}
        </div>
      </div>`)}
    </div>`}

    ${it.opts && !it.live && html`<${SectionRow} it=${it} chosen=${chosen} busy=${busy} />`}

    <${Actions} it=${it} />
  </div>`
}

function SectionRow({ it, chosen, busy }) {
  const [from, setFrom] = useState(it.section?.from ?? '')
  const [to, setTo] = useState(it.section?.to ?? '')
  const timer = useRef(null)
  const push = (patch) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => api.call('section', it.id, patch), 250)
  }
  const on = !!it.section?.on
  return html`<div>
    <div class="section">
      <label class="chk"><input type="checkbox" class="sec-on" checked=${on} disabled=${busy} onChange=${(e) => api.call('section', it.id, { on: e.target.checked, from, to })} />Только кусок</label>
      <span>с</span>
      <input type="text" class="sec-from" placeholder="0:00:00" value=${from} disabled=${!on || busy} onInput=${(e) => { setFrom(e.target.value); push({ from: e.target.value, to }) }} />
      <span>по</span>
      <input type="text" class="sec-to" placeholder="до конца" value=${to} disabled=${!on || busy} onInput=${(e) => { setTo(e.target.value); push({ from, to: e.target.value }) }} />
      <span class="note">ч:мм:сс, конец можно оставить пустым</span>
    </div>
    ${on && chosen && !fastSection(it, chosen) && html`<div class="warnline">Для этого варианта кусок пойдёт через yt-dlp — на длинных видео это медленно. Быстро — с вариантами «Для телевизора» и звуком m4a.</div>`}
  </div>`
}

function Actions({ it }) {
  const p = it.progress ?? {}
  if (it.state === 'downloading') {
    const pct = p.total ? Math.min(100, (p.done / p.total) * 100) : null
    const parts = []
    if (!p.busy && p.done != null) parts.push(`${fmtBytes(p.done)} / ${p.total ? `${p.approx ? '≈ ' : ''}${fmtBytes(p.total)}` : '?'}`)
    if (!p.busy && p.speed) parts.push(fmtSpeed(p.speed))
    if (!p.busy && p.eta != null && Number.isFinite(p.eta)) parts.push(`осталось ${fmtDur(p.eta)}`)
    return html`<div class="actions">
      <div class="prog">
        <div class=${`bar${p.busy || pct == null ? ' busy' : ''}`}><i style=${{ width: `${pct ?? 0}%` }}></i></div>
        <div class="progtext"><b>${p.label}</b>${pct != null && !p.busy ? ` · ${Math.floor(pct)}%` : ''}${parts.length ? ` · ${parts.join(' · ')}` : ''}</div>
      </div>
      <button class="btn cancel" onClick=${() => api.call('cancel', it.id)}>Отмена</button>
    </div>`
  }
  if (it.state === 'queued') {
    return html`<div class="actions"><span class="infoline">В очереди — начнётся после текущей загрузки</span><button class="btn" onClick=${() => api.call('cancel', it.id)}>Отмена</button></div>`
  }
  if (it.state === 'done') {
    const name = it.file?.split(/[\\/]/).pop()
    return html`<div class="actions">
      <div class="done-line">✓ Готово <span class="fname" title=${it.file}>${name}</span></div>
      <span class="spacer" style=${{ flex: 1 }}></span>
      <button class="btn reveal" onClick=${() => api.call('reveal', it.id)}>Показать в папке</button>
      <button class="btn" onClick=${() => api.call('download', it.id)}>Скачать ещё раз</button>
    </div>`
  }
  return html`<div class="actions">
    <button class="btn primary big dl" disabled=${it.state === 'loading'} onClick=${() => api.call('download', it.id)}>Скачать</button>
    ${it.note && html`<span class="infoline">${it.note}</span>`}
  </div>`
}

// ---------- низ окна ----------

function Footer({ settings, setSettings, yt, info, logOpen, onLog }) {
  const c = settings.cookies ?? { mode: 'none' }
  const cookieValue = c.mode === 'browser' ? c.browser : c.mode === 'file' ? 'file' : 'none'
  const browsers = Object.entries(info.browsers).filter(([k]) => k !== 'safari' || info.platform === 'darwin')
  // Доступ к кукам Safari проверяем по-настоящему: при выборе Safari и каждый раз,
  // когда окно снова в фокусе (вернулись из Системных настроек).
  const isSafari = c.mode === 'browser' && c.browser === 'safari'
  const [safari, setSafari] = useState(null)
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
  if (isSafari && safari === 'denied') {
    hint = html`<span>Safari: приложению нужен «Полный доступ к диску».</span><button class="btn small" onClick=${() => api.call('openPrivacy')}>Открыть настройки</button>`
  } else if (isSafari && safari === 'ok') {
    hint = html`<span class="ok-hint">✓ Куки Safari доступны</span>`
  } else if (isSafari && safari === 'missing') {
    hint = html`<span>Safari: файл с куками не найден — войдите в YouTube в Safari.</span>`
  } else if (c.mode === 'browser' && c.browser === 'chrome' && info.platform === 'darwin') {
    hint = html`<span>Chrome: если macOS спросит доступ к «Chrome Safe Storage» — нажмите «Разрешить».</span>`
  } else if (c.mode === 'browser' && ['chrome', 'edge', 'brave'].includes(c.browser) && info.platform === 'win32') {
    hint = html`<span>Chrome/Edge/Brave на Windows часто не отдают куки. Надёжнее Firefox или файл cookies.txt (расширение «Get cookies.txt LOCALLY»).</span>`
  } else if (c.mode === 'file') {
    hint = html`<span style=${{ color: 'var(--muted)' }}>Файл: ${c.file}</span>`
  }
  return html`<div class="footer">
    <div class="frow">
      <span>Папка:</span><span class="folder" title=${settings.folder}>${info.home && settings.folder.startsWith(info.home) ? `~${settings.folder.slice(info.home.length)}` : settings.folder}</span>
      <button class="btn small pick-folder" onClick=${async () => setSettings(await api.call('pickFolder'))}>Выбрать…</button>
      <button class="btn small ghost" onClick=${() => api.call('openFolder')}>Открыть</button>
    </div>
    <div class="frow">
      <select class="sel small cookies" value=${cookieValue} onChange=${onCookies} title="Куки нужны для видео 18+ и когда YouTube просит подтвердить, что вы не бот">
        <option value="none">Куки: нет</option>
        ${browsers.map(([k, l]) => html`<option value=${k}>Куки: ${l}</option>`)}
        <option value="file">${c.mode === 'file' ? 'Куки: файл cookies.txt' : 'Куки: файл cookies.txt…'}</option>
      </select>
      <span class="ver">yt-dlp <b class="ytver">${yt?.version ?? '…'}</b>${yt?.channel === 'nightly' ? ' (nightly)' : ''}
        ${yt?.updating ? html`<span class="m">· проверяю обновления…</span>` : yt?.message && html`<span class=${`m${yt.error ? ' err' : ''}`}>· ${yt.message}</span>`}</span>
      <button class="btn small" disabled=${yt?.updating} onClick=${() => api.call('updateYtdlp')}>Обновить</button>
      <label class="chk-inline" title="Ночные сборки yt-dlp: когда YouTube что-то ломает, исправление сначала приходит туда">
        <input type="checkbox" checked=${!!settings.nightly} disabled=${yt?.updating} onChange=${(e) => { setSettings({ ...settings, nightly: e.target.checked }); api.call('setNightly', e.target.checked) }} />nightly</label>
      <span class="spacer"></span>
      <button class=${`btn small${logOpen ? ' primary' : ''} log-btn`} onClick=${onLog}>Лог</button>
      <button class="btn small icon-btn" title="Тема" onClick=${async () => setSettings(await api.call('setTheme', settings.theme === 'light' ? 'dark' : 'light'))}>${settings.theme === 'light' ? '☾' : '☀'}</button>
    </div>
    ${hint && html`<div class="cookie-hint">${hint}</div>`}
  </div>`
}

// ---------- лог ----------

function LogPanel({ id, item, onClose, onAll }) {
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
    <div class="lhead">
      <b>Лог</b><span style=${{ color: 'var(--muted)' }}>${item ? `— ${item.title ?? item.url}` : '— всё'}</span>
      <span class="spacer"></span>
      ${id && html`<button class="btn small" onClick=${onAll}>Весь лог</button>`}
      <button class="btn small" onClick=${() => navigator.clipboard.writeText(lines.join('\n'))}>Копировать</button>
      <button class="btn small" onClick=${onClose}>Закрыть</button>
    </div>
    <pre ref=${pre} onScroll=${(e) => (stick.current = e.target.scrollHeight - e.target.scrollTop - e.target.clientHeight < 30)}>${lines.length ? lines.join('\n') : 'Пусто'}</pre>
  </div>`
}

render(html`<${App} />`, document.getElementById('app'))
