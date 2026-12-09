'use strict'
// Очередь: видео (по одному, из «Поделиться», из плейлиста), сведения о них
// (yt-dlp -J по одному, с паузой — иначе YouTube отвечает 429) и загрузки
// (тоже по одной). Всё состояние живёт здесь, окно только показывает его.

const { EventEmitter } = require('node:events')
const { app } = require('electron')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { buildOptions, pickByRule, RULES } = require('./formats')
const yt = require('./ytdlp')
const sec = require('./section')
const settings = require('./settings')
const { parseUrl, extractUrls } = require('./urls')

const GAP_MS = 2500 // минимум между запросами к YouTube
const FRESH_MS = 60 * 60 * 1000 // ответ -J годится для скачивания без повторного запроса
const KEEP_JSON_MS = 2 * 60 * 60 * 1000
const QUEUE_FILE = () => path.join(app.getPath('userData'), 'queue.json')
const INFO_DIR = () => path.join(app.getPath('userData'), 'info')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ACTIVE = new Set(['loading', 'queued', 'downloading'])

function parseTime(s) {
  s = String(s ?? '').trim().replace(',', '.')
  if (!s) return null
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(s)) return NaN
  return s.split(':').reduce((t, p) => t * 60 + Number(p), 0)
}

function thumbOf(e) {
  if (e.thumbnail) return e.thumbnail
  const th = Array.isArray(e.thumbnails) ? e.thumbnails.filter((t) => t.url) : []
  const mid = th.find((t) => (t.width ?? 0) >= 300 && (t.width ?? 0) <= 700) ?? th.at(-1)
  if (mid) return mid.url
  if (e.id && /^[\w-]{11}$/.test(e.id) && /youtube/i.test(e.ie_key ?? e.extractor_key ?? 'youtube')) return `https://i.ytimg.com/vi/${e.id}/mqdefault.jpg`
  return null
}

class Queue extends EventEmitter {
  constructor() {
    super()
    this.items = new Map()
    this.order = []
    this.rules = {} // groupId -> ключ правила
    this.infos = new Map() // id -> { json, at }
    this.logs = new Map() // id -> строки
    this.global = [] // общий лог
    this.infoQueue = []
    this.infoBusy = false
    this.loading = new Map() // id -> { promise, cancel }
    this.dlQueue = []
    this.dlBusy = null
    this.jobs = new Map() // id -> { cancel }
    this.lastRequest = 0
    this.seq = 0
    this.saveTimer = null
  }

  // ---------- состояние и события ----------

  load() {
    try {
      const data = JSON.parse(fs.readFileSync(QUEUE_FILE(), 'utf8'))
      this.seq = data.seq ?? 0
      this.rules = data.rules ?? {}
      for (const it of data.items ?? []) {
        it.progress = null
        if (ACTIVE.has(it.state)) it.state = it.opts ? 'ready' : 'new'
        this.items.set(it.id, it)
        this.order.push(it.id)
      }
    } catch {}
    // Одиночные видео без сведений (например, присланные из Safari, пока
    // приложение было закрыто) — подгружаем по очереди.
    for (const id of this.order) {
      const it = this.items.get(id)
      if (it.state === 'new' && !it.group) this.enqueueInfo(id)
    }
  }

  save() {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.flush(), 500)
  }

  flush() {
    clearTimeout(this.saveTimer)
    const items = this.order.map((id) => {
      const { progress, ...rest } = this.items.get(id)
      return rest
    })
    try {
      fs.mkdirSync(path.dirname(QUEUE_FILE()), { recursive: true })
      fs.writeFileSync(QUEUE_FILE(), JSON.stringify({ seq: this.seq, rules: this.rules, items }))
    } catch {}
  }

  ruleOf(it) {
    return (it.group && this.rules[it.group.id]) || settings.get().rule || 'tv-best'
  }

  chosenOpt(it) {
    if (!it.opts?.length) return null
    return (it.choice && it.opts.find((o) => o.key === it.choice)) || pickByRule(it.opts, this.ruleOf(it))
  }

  view(it) {
    const chosen = this.chosenOpt(it)
    return { ...it, chosen: chosen?.key ?? null, rule: this.ruleOf(it), ruleLabel: RULES[this.ruleOf(it)]?.label }
  }

  snapshot() {
    return { order: [...this.order], items: this.order.map((id) => this.view(this.items.get(id))), rules: this.rules }
  }

  touch(it, persist = true) {
    if (!this.items.has(it.id)) return
    this.emit('item', this.view(it))
    if (persist) this.save()
  }

  emitOrder() {
    this.emit('order', [...this.order])
    this.save()
  }

  log(id, line) {
    if (id) {
      let l = this.logs.get(id)
      if (!l) this.logs.set(id, (l = []))
      l.push(line)
      if (l.length > 3000) l.splice(0, l.length - 3000)
    }
    const it = id && this.items.get(id)
    const tagged = it ? `[${(it.vid ?? it.id).slice(0, 11)}] ${line}` : line
    this.global.push(tagged)
    if (this.global.length > 6000) this.global.splice(0, this.global.length - 6000)
    this.emit('log', { id, line: tagged })
  }

  getLog(id) {
    return id ? (this.logs.get(id) ?? []) : this.global
  }

  // ---------- добавление ----------

  newItem(fields) {
    const it = {
      id: `i${++this.seq}`,
      addedAt: Date.now(),
      url: null,
      source: 'paste',
      group: null,
      vid: null,
      title: null,
      channel: null,
      duration: null,
      thumbnail: null,
      live: false,
      opts: null,
      choice: null,
      section: { on: false, from: '', to: '' },
      state: 'new',
      error: null,
      note: null,
      progress: null,
      file: null,
      listUrl: null,
      ...fields,
    }
    this.items.set(it.id, it)
    return it
  }

  // Ссылки из поля ввода или из «Поделиться». Дубликаты не добавляем.
  add(text, { source = 'paste', playlist = false } = {}) {
    const found = extractUrls(text)
    const ids = []
    for (const p of found) {
      const dup = this.order.map((id) => this.items.get(id)).find((x) => x.url === p.url && !x.group && x.state !== 'done')
      if (dup) {
        ids.push(dup.id)
        if (dup.state === 'error') this.enqueueInfo(dup.id, true)
        continue
      }
      const it = this.newItem({ url: p.url, vid: p.vid ?? null, source, listUrl: p.listUrl ?? null, wantPlaylist: playlist || !!p.playlist, thumbnail: p.vid ? `https://i.ytimg.com/vi/${p.vid}/mqdefault.jpg` : null })
      this.order.push(it.id)
      ids.push(it.id)
      this.enqueueInfo(it.id)
    }
    if (found.length) this.emitOrder()
    for (const id of ids) this.touch(this.items.get(id))
    return { ids, bad: !found.length }
  }

  addPlaylist(id) {
    const it = this.items.get(id)
    if (!it?.listUrl) return { ids: [] }
    return this.add(it.listUrl, { playlist: true })
  }

  // ---------- сведения о видео (-J) ----------

  async gate() {
    const wait = this.lastRequest + GAP_MS - Date.now()
    if (wait > 0) await sleep(wait)
    this.lastRequest = Date.now()
  }

  enqueueInfo(id, front = false) {
    const it = this.items.get(id)
    if (!it || this.loading.has(id)) return
    if (process.env.MEGADL_NO_AUTOINFO === '1' && !front) return // тесты без запросов к сайту
    this.infoQueue = this.infoQueue.filter((x) => x !== id)
    if (front) this.infoQueue.unshift(id)
    else this.infoQueue.push(id)
    this.pumpInfo()
  }

  // Пользователь раскрыл видео — его сведения нужны первыми.
  open(id) {
    const it = this.items.get(id)
    if (it && !it.opts && !ACTIVE.has(it.state)) this.enqueueInfo(id, true)
  }

  async pumpInfo() {
    if (this.infoBusy) return
    const id = this.infoQueue.shift()
    if (!id) return
    this.infoBusy = true
    try {
      if (this.items.has(id)) await this.loadInfo(id).catch(() => {})
    } finally {
      this.infoBusy = false
      this.pumpInfo()
    }
  }

  loadInfo(id) {
    const running = this.loading.get(id)
    if (running) return running.promise
    const it = this.items.get(id)
    const prevState = it.state
    let job = null
    let canceled = false
    const promise = (async () => {
      if (it.state !== 'downloading' && it.state !== 'queued') it.state = 'loading'
      it.error = null
      it.note = null
      this.touch(it, false)
      await this.gate()
      if (canceled) throw new yt.JobError({ kind: 'canceled', text: 'Отменено' }, true)
      job = yt.probe(it.url, { cookies: settings.get().cookies, playlist: !!it.wantPlaylist, onLine: (l) => this.log(id, l) })
      const json = await job.promise
      if (!this.items.has(id)) return null
      if (json._type === 'playlist' || Array.isArray(json.entries)) {
        this.expandPlaylist(it, json)
        return null
      }
      this.setInfo(it, json)
      return json
    })()
      .catch((e) => {
        if (this.items.has(id)) {
          if (e.canceled) it.state = prevState === 'loading' ? (it.opts ? 'ready' : 'new') : prevState
          else {
            it.state = 'error'
            it.error = { kind: e.kind ?? 'other', text: e.message }
            this.log(id, `[megadl] ошибка: ${e.message}`)
            if (e.kind === 'bot' && prevState !== 'downloading') this.pauseForBot()
          }
          this.touch(it)
        }
        throw e
      })
      .finally(() => this.loading.delete(id))
    this.loading.set(id, { promise, cancel: () => ((canceled = true), job?.cancel()) })
    return promise
  }

  setInfo(it, json) {
    it.vid = json.id ?? it.vid
    it.title = json.title ?? it.title
    it.channel = json.channel ?? json.uploader ?? it.channel
    it.duration = json.duration ?? it.duration
    it.thumbnail = thumbOf(json) ?? it.thumbnail
    it.live = !!json.is_live
    it.extractor = json.extractor_key ?? json.extractor ?? null
    it.webpage = json.webpage_url ?? it.url
    const { opts } = buildOptions(json)
    for (const o of opts) o.key = `${o.group}:${o.format}:${o.audioFormat ?? ''}`
    it.opts = opts
    if (it.choice && !opts.some((o) => o.key === it.choice)) it.choice = null
    if (it.state === 'loading') it.state = 'ready'
    this.infos.set(it.id, { json, at: Date.now() })
    this.pruneInfos()
    this.touch(it)
  }

  pruneInfos() {
    const now = Date.now()
    for (const [id, v] of this.infos) if (now - v.at > KEEP_JSON_MS || !this.items.has(id)) this.infos.delete(id)
  }

  expandPlaylist(it, json) {
    const entries = (json.entries ?? []).filter((e) => e && (e.url || e.id))
    const pos = this.order.indexOf(it.id)
    if (!entries.length) {
      it.state = 'error'
      it.error = { kind: 'empty', text: 'В плейлисте нет видео' }
      this.touch(it)
      return
    }
    const group = { id: `g${++this.seq}`, title: json.title ?? 'Плейлист', url: it.url, channel: json.channel ?? json.uploader ?? null, count: entries.length }
    const kids = entries.map((e) => {
      const p = parseUrl(e.url ?? e.webpage_url ?? e.id)
      return this.newItem({
        url: p?.url ?? e.url,
        vid: e.id ?? p?.vid ?? null,
        title: e.title ?? null,
        channel: e.channel ?? e.uploader ?? group.channel,
        duration: e.duration ?? null,
        thumbnail: thumbOf(e),
        live: e.live_status === 'is_live',
        source: it.source,
        group,
      })
    })
    this.items.delete(it.id)
    this.order.splice(pos, 1, ...kids.map((k) => k.id))
    this.log(null, `[megadl] плейлист «${group.title}»: ${kids.length} видео`)
    this.emitOrder()
    for (const k of kids) this.touch(k, false)
    this.save()
  }

  refresh(id) {
    const it = this.items.get(id)
    if (!it || ACTIVE.has(it.state)) return
    this.infos.delete(id)
    this.enqueueInfo(id, true)
  }

  // ---------- выбор ----------

  choose(id, key) {
    const it = this.items.get(id)
    if (!it || !it.opts?.some((o) => o.key === key)) return
    it.choice = key
    this.touch(it)
  }

  setSection(id, section) {
    const it = this.items.get(id)
    if (!it) return
    it.section = { ...it.section, ...section }
    this.touch(it)
  }

  setRule(groupId, rule) {
    if (!RULES[rule]) return
    if (groupId && groupId !== '*') this.rules[groupId] = rule
    else settings.set({ rule })
    for (const id of this.order) {
      const it = this.items.get(id)
      if (groupId === '*' ? !it.group || !this.rules[it.group.id] : it.group?.id === groupId) this.touch(it, false)
    }
    this.save()
  }

  // YouTube попросил подтвердить, что мы не бот: остальные запросы только
  // усугубят. Ставим очереди на паузу и ждём решения пользователя
  // (выбрать куки или подождать и нажать «Продолжить»).
  pauseForBot() {
    const held = []
    for (const id of this.dlQueue) {
      const it = this.items.get(id)
      if (!it) continue
      it.state = it.opts ? 'ready' : 'new'
      it.note = 'Очередь на паузе'
      held.push(id)
      this.touch(it, false)
    }
    this.dlQueue = []
    this.infoQueue = []
    this.held = [...new Set([...(this.held ?? []), ...held])]
    this.save()
    this.emit('notice', {
      kind: 'bot',
      text: `YouTube просит подтвердить, что вы не бот. Очередь на паузе${held.length ? ` (${held.length} ждут)` : ''}: выберите куки внизу или подождите несколько минут и нажмите «Продолжить».`,
      resume: held.length > 0,
    })
  }

  resume() {
    const held = this.held ?? []
    this.held = []
    for (const id of held) {
      const it = this.items.get(id)
      if (it && ['new', 'ready', 'error'].includes(it.state)) this.download(id)
    }
  }

  // ---------- загрузки ----------

  download(id) {
    const it = this.items.get(id)
    if (!it || it.state === 'downloading' || it.state === 'queued') return
    const err = this.checkSection(it)
    if (err) {
      it.error = { kind: 'section', text: err }
      it.state = it.opts ? 'ready' : it.state === 'error' ? 'error' : 'new'
      this.touch(it)
      return
    }
    this.infoQueue = this.infoQueue.filter((x) => x !== id)
    it.state = 'queued'
    it.error = null
    it.note = null
    it.progress = null
    this.dlQueue.push(id)
    this.touch(it)
    this.pumpDl()
  }

  downloadAll(groupId) {
    for (const id of this.order) {
      const it = this.items.get(id)
      if (groupId && it.group?.id !== groupId) continue
      if (['new', 'ready', 'error'].includes(it.state)) this.download(id)
    }
  }

  checkSection(it) {
    if (!it.section?.on) return null
    const from = parseTime(it.section.from || '0')
    const to = parseTime(it.section.to)
    if (Number.isNaN(from) || from == null) return 'Начало куска: время в виде ч:мм:сс'
    if (Number.isNaN(to)) return 'Конец куска: время в виде ч:мм:сс или пусто'
    if (to != null && to <= from) return 'Конец куска должен быть позже начала'
    if (it.duration && from >= it.duration) return 'Начало куска позже конца видео'
    if (it.live) return 'Кусок у идущего эфира скачать нельзя'
    return null
  }

  async pumpDl() {
    if (this.dlBusy) return
    const id = this.dlQueue.shift()
    if (!id) return
    this.dlBusy = id
    try {
      if (this.items.has(id)) await this.runDownload(this.items.get(id))
    } finally {
      this.dlBusy = null
      this.pumpDl()
    }
  }

  async runDownload(it) {
    const id = it.id
    let infoFile = null
    let canceled = false
    let job = null
    this.jobs.set(id, { cancel: () => ((canceled = true), job?.cancel(), this.loading.get(id)?.cancel()) })
    it.state = 'downloading'
    it.progress = { label: 'подготовка', busy: true }
    it.file = null
    this.touch(it)
    try {
      const s = settings.get()
      const folder = s.folder || app.getPath('downloads')
      await fsp.mkdir(folder, { recursive: true })
      let entry = this.infos.get(id)
      const fresh = entry && Date.now() - entry.at < FRESH_MS
      // Для куска нужны живые ссылки (свежее часа); для сведений — хоть какие-то.
      if (!it.opts || (it.section.on && !fresh)) {
        it.progress = { label: 'получаю сведения', busy: true }
        this.touch(it, false)
        await this.loadInfo(id)
        if (canceled) throw new yt.JobError({ kind: 'canceled', text: 'Отменено' }, true)
        entry = this.infos.get(id)
      }
      if (!this.items.has(id)) return
      const opt = this.chosenOpt(it)
      if (!opt) throw new yt.JobError({ kind: 'other', text: 'Нет вариантов для скачивания' })
      const isFresh = entry && Date.now() - entry.at < FRESH_MS
      const onProgress = (p) => {
        it.progress = p
        this.touch(it, false)
      }
      const onLine = (l) => this.log(id, l)
      let result
      if (it.section.on) {
        const from = parseTime(it.section.from || '0') ?? 0
        const toRaw = parseTime(it.section.to)
        const to = toRaw == null ? Infinity : toRaw
        if (sec.canFastSection(entry?.json, opt)) {
          job = sec.downloadSection({ info: entry.json, opt, folder, from, to, onProgress, onLine })
        } else {
          this.log(id, '[megadl] этот вариант не DASH mp4/m4a — кусок через yt-dlp --download-sections (медленнее)')
          if (isFresh) infoFile = await this.writeInfo(id, entry.json)
          else await this.gate()
          job = yt.download({ url: it.url, opt, folder, cookies: s.cookies, infoJson: infoFile, section: { from, to }, vid: it.vid, onProgress, onLine })
        }
      } else {
        if (isFresh) infoFile = await this.writeInfo(id, entry.json)
        else await this.gate()
        job = yt.download({ url: it.url, opt, folder, cookies: s.cookies, infoJson: infoFile, vid: it.vid, onProgress, onLine })
      }
      if (canceled) job.cancel()
      result = await job.promise
      it.file = result.file
      it.state = 'done'
      it.progress = null
      it.doneAt = Date.now()
      it.doneOpt = opt.key
      this.log(id, `[megadl] готово за ${result.seconds.toFixed(1)} с: ${result.file}`)
    } catch (e) {
      if (!this.items.has(id)) return
      it.progress = null
      if (e.canceled || canceled) {
        it.state = it.opts ? 'ready' : 'new'
        it.note = 'Загрузка отменена'
        this.log(id, '[megadl] отменено')
      } else {
        it.state = 'error'
        it.error = { kind: e.kind ?? 'other', text: e.message }
        this.log(id, `[megadl] ошибка: ${e.message}`)
        if (e.kind === 'bot') {
          this.held = [...new Set([...(this.held ?? []), id])]
          this.pauseForBot()
        }
      }
    } finally {
      this.jobs.delete(id)
      if (infoFile) fsp.rm(infoFile, { force: true }).catch(() => {})
      if (this.items.has(id)) this.touch(it)
    }
  }

  async writeInfo(id, json) {
    await fsp.mkdir(INFO_DIR(), { recursive: true })
    const file = path.join(INFO_DIR(), `${id}-${Date.now()}.info.json`)
    await fsp.writeFile(file, JSON.stringify(json))
    return file
  }

  cancel(id) {
    const it = this.items.get(id)
    if (!it) return
    if (it.state === 'queued') {
      this.dlQueue = this.dlQueue.filter((x) => x !== id)
      it.state = it.opts ? 'ready' : 'new'
      it.progress = null
      this.touch(it)
      return
    }
    if (it.state === 'loading') {
      this.infoQueue = this.infoQueue.filter((x) => x !== id)
      this.loading.get(id)?.cancel()
      return
    }
    const job = this.jobs.get(id)
    if (job) {
      it.progress = { label: 'отмена…', busy: true }
      this.touch(it, false)
      job.cancel()
    }
  }

  remove(id) {
    const it = this.items.get(id)
    if (!it) return
    this.cancel(id)
    this.infoQueue = this.infoQueue.filter((x) => x !== id)
    this.dlQueue = this.dlQueue.filter((x) => x !== id)
    this.items.delete(id)
    this.infos.delete(id)
    this.logs.delete(id)
    this.order = this.order.filter((x) => x !== id)
    this.emitOrder()
  }

  removeGroup(groupId) {
    for (const id of [...this.order]) if (this.items.get(id)?.group?.id === groupId) this.remove(id)
    delete this.rules[groupId]
    this.save()
  }

  clearDone() {
    for (const id of [...this.order]) if (this.items.get(id)?.state === 'done') this.remove(id)
  }

  activeCount() {
    return this.jobs.size
  }

  shutdown() {
    for (const [, l] of this.loading) l.cancel()
    for (const [id] of this.jobs) this.cancel(id)
    this.flush()
  }
}

module.exports = { Queue, parseTime }
