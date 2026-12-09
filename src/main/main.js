'use strict'
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme } = require('electron')
const { execFile } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')

// Тесты: отдельная папка данных и невидимое окно (MEGADL_TEST=1).
if (process.env.MEGADL_USERDATA) app.setPath('userData', process.env.MEGADL_USERDATA)
const TEST = process.env.MEGADL_TEST === '1'
const SCHEME = 'megadl'
const SHARE_ID = 'com.megarohas.downloader.share'

// --register: запуск без окна и без Dock — macOS регистрирует вложенное
// расширение «Поделиться» только при запуске самого приложения.
if (process.argv.includes('--register')) {
  app.dock?.hide()
  app.whenReady().then(() => setTimeout(() => app.quit(), 4000))
  return
}

const bins = require('./bins')
const settings = require('./settings')
const { Queue } = require('./queue')
const { BROWSERS } = require('./ytdlp')

const queue = new Queue()

// Системные диалоги — на языке интерфейса (по умолчанию английский).
const DIALOG = {
  en: { closeButtons: ['Close and cancel', 'Keep open'], closeMessage: 'Download in progress', closeDetail: 'Closing the window stops the download.', folder: 'Download folder', cookies: 'cookies.txt file', allFiles: 'All files' },
  ru: { closeButtons: ['Закрыть и отменить', 'Не закрывать'], closeMessage: 'Идёт загрузка', closeDetail: 'Если закрыть окно, загрузка остановится.', folder: 'Папка для загрузок', cookies: 'Файл cookies.txt', allFiles: 'Все файлы' },
}
const tr = () => DIALOG[settings.get().lang] ?? DIALOG.en
let win = null
let ready = false
const pending = [] // ссылки, пришедшие до готовности
let launchedByUrl = false

// ---------- приём ссылок: megadl://add?url=… (расширение «Поделиться») ----------

function takeUrl(raw) {
  try {
    const u = new URL(raw)
    if (u.protocol !== `${SCHEME}:`) return null
    const target = u.searchParams.get('url')
    return target && /^https?:\/\//i.test(target) ? target : null
  } catch {
    return null
  }
}

function receive(raw, { activate } = {}) {
  const url = takeUrl(raw) ?? (/^https?:\/\//i.test(raw) ? raw : null)
  if (!url) return
  if (!ready) {
    pending.push(url)
    return
  }
  const r = queue.add(url, { source: 'share' })
  win?.webContents.send('shared', r.ids)
  if (activate) focusWindow()
}

app.on('will-finish-launching', () => {
  app.on('open-url', (e, url) => {
    e.preventDefault()
    if (!ready) launchedByUrl = true
    // Из Safari присылают несколько видео подряд — окно не выдёргиваем.
    receive(url)
  })
})

if (!TEST && !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_e, argv) => {
    // Windows: ссылка megadl:// приходит аргументом второго экземпляра.
    const link = argv.find((a) => a.startsWith(`${SCHEME}://`))
    if (link) receive(link, { activate: true })
    else focusWindow()
  })
}

if (!TEST) {
  if (process.defaultApp && process.argv.length >= 2) app.setAsDefaultProtocolClient(SCHEME, process.execPath, [path.resolve(process.argv[1])])
  else app.setAsDefaultProtocolClient(SCHEME)
}

function focusWindow() {
  if (!win) return createWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

// ---------- окно ----------

function createWindow() {
  const s = settings.get()
  nativeTheme.themeSource = s.theme === 'light' ? 'light' : 'dark'
  win = new BrowserWindow({
    width: 1000,
    height: 780,
    minWidth: 720,
    minHeight: 520,
    show: false,
    title: 'Megarohas Downloader',
    backgroundColor: s.theme === 'light' ? '#f5f6f8' : '#141518',
    webPreferences: {
      preload: path.join(__dirname, '../preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: !TEST,
      offscreen: TEST && process.env.MEGADL_OFFSCREEN === '1',
    },
  })
  win.removeMenu?.()
  win.loadFile(path.join(__dirname, '../renderer/index.html'))
  win.once('ready-to-show', () => {
    if (TEST) return
    // Запустили ссылкой из «Поделиться» — показываем окно, но не выдёргиваем на передний план.
    if (launchedByUrl) win.showInactive()
    else win.show()
  })
  // Ссылки из окна — во внешний браузер.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.on('close', (e) => {
    if (TEST || quitting || queue.activeCount() === 0 || process.platform === 'darwin') return
    const r = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: tr().closeButtons,
      defaultId: 1,
      cancelId: 1,
      message: tr().closeMessage,
      detail: tr().closeDetail,
    })
    if (r === 1) e.preventDefault()
  })
  win.on('closed', () => (win = null))
}

const send = (ch, data) => {
  if (win && !win.isDestroyed()) win.webContents.send(ch, data)
}

// Лог шлём пачками, чтобы не забивать IPC.
let logBuf = []
let logTimer = null
queue.on('log', (entry) => {
  logBuf.push(entry)
  if (!logTimer) {
    logTimer = setTimeout(() => {
      send('log', logBuf)
      logBuf = []
      logTimer = null
    }, 250)
  }
})
queue.on('item', (it) => send('item', it))
queue.on('order', (order) => send('order', order))
queue.on('notice', (n) => send('notice', n))

function ytState() {
  return { ...bins.state, nightly: !!settings.get().nightly }
}

function startUpdate(target) {
  const p = bins.update(target, (l) => queue.log(null, l))
  send('ytdlp', ytState())
  p.then(() => send('ytdlp', ytState())).catch((e) => {
    bins.state.updating = false
    bins.state.error = true
    bins.state.msg = { code: 'failed', text: e.message }
    send('ytdlp', ytState())
  })
  return p
}

// ---------- IPC ----------

const h = (ch, fn) => ipcMain.handle(ch, (_e, ...a) => fn(...a))

h('init', () => ({
  ...queue.snapshot(),
  settings: settings.get(),
  ytdlp: ytState(),
  platform: process.platform,
  home: app.getPath('home'),
  browsers: BROWSERS,
  test: TEST,
}))
h('add', (text) => queue.add(text, { source: 'paste' }))
h('addPlaylist', (id) => queue.addPlaylist(id))
h('open', (id) => queue.open(id))
h('refresh', (id) => queue.refresh(id))
h('choose', (id, key) => queue.choose(id, key))
h('section', (id, s) => queue.setSection(id, s))
h('download', (id) => queue.download(id))
h('downloadAll', (groupId) => queue.downloadAll(groupId))
h('cancel', (id) => queue.cancel(id))
h('remove', (id) => queue.remove(id))
h('removeGroup', (g) => queue.removeGroup(g))
h('clearDone', () => queue.clearDone())
h('resume', () => queue.resume())
h('setRule', (g, r) => queue.setRule(g, r))
h('getLog', (id) => queue.getLog(id))
h('reveal', (id) => {
  const f = queue.items.get(id)?.file
  if (f && fs.existsSync(f)) {
    if (TEST) return { revealed: f }
    shell.showItemInFolder(f)
    return { revealed: f }
  }
  return { missing: true }
})
h('openFolder', () => (TEST ? null : shell.openPath(settings.get().folder)))
h('pickFolder', async () => {
  if (TEST && process.env.MEGADL_PICK_FOLDER) return settings.set({ folder: process.env.MEGADL_PICK_FOLDER })
  const r = await dialog.showOpenDialog(win, { title: tr().folder, defaultPath: settings.get().folder, properties: ['openDirectory', 'createDirectory'] })
  if (!r.canceled && r.filePaths[0]) return settings.set({ folder: r.filePaths[0] })
  return settings.get()
})
h('setCookies', (c) => {
  if (c?.mode === 'browser' && BROWSERS[c.browser]) return settings.set({ cookies: { mode: 'browser', browser: c.browser } })
  return settings.set({ cookies: { mode: 'none' } })
})
h('pickCookieFile', async () => {
  const r = await dialog.showOpenDialog(win, { title: tr().cookies, properties: ['openFile'], filters: [{ name: 'cookies.txt', extensions: ['txt'] }, { name: tr().allFiles, extensions: ['*'] }] })
  if (!r.canceled && r.filePaths[0]) return settings.set({ cookies: { mode: 'file', file: r.filePaths[0] } })
  return settings.get()
})
h('setLang', (l) => settings.set({ lang: l === 'ru' ? 'ru' : 'en' }))
h('setTheme', (t) => {
  nativeTheme.themeSource = t === 'light' ? 'light' : 'dark'
  return settings.set({ theme: t === 'light' ? 'light' : 'dark' })
})
h('updateYtdlp', () => startUpdate(settings.get().nightly ? 'nightly' : null).then(() => ytState()))
h('setNightly', (on) => {
  settings.set({ nightly: !!on })
  return startUpdate(on ? 'nightly' : 'stable').then(() => ytState())
})
// Плашка про Safari: реально ли приложение может читать куки Safari
// (нужен «Полный доступ к диску»). 'ok' | 'denied' | 'missing' | null (не macOS).
h('safariAccess', async () => {
  if (process.platform !== 'darwin') return null
  const home = app.getPath('home')
  const files = [
    path.join(home, 'Library/Containers/com.apple.Safari/Data/Library/Cookies/Cookies.binarycookies'),
    path.join(home, 'Library/Cookies/Cookies.binarycookies'),
  ]
  let denied = false
  for (const f of files) {
    try {
      const fh = await fs.promises.open(f, 'r')
      await fh.close()
      return 'ok'
    } catch (e) {
      if (e.code === 'EPERM' || e.code === 'EACCES') denied = true
    }
  }
  return denied ? 'denied' : 'missing'
})
h('openPrivacy', () => {
  if (process.platform === 'darwin') shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles')
})
h('openExternal', (url) => {
  if (/^https?:\/\//.test(url)) shell.openExternal(url)
})

// ---------- жизненный цикл ----------

let quitting = false
app.on('before-quit', () => {
  quitting = true
  queue.shutdown()
  settings.flush()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || TEST) app.quit()
})

app.on('activate', () => {
  if (!win) createWindow()
  else win.show()
})

app.whenReady().then(async () => {
  queue.load()
  ready = true
  createWindow()
  for (const url of pending.splice(0)) receive(url)
  // Windows: первый запуск по ссылке megadl:// — она в argv.
  const link = process.argv.find((a) => a.startsWith(`${SCHEME}://`))
  if (link) receive(link)
  await bins.prepare((l) => queue.log(null, l)).catch((e) => queue.log(null, `[megadl] yt-dlp: ${e.message}`))
  send('ytdlp', ytState())
  if (!TEST || process.env.MEGADL_TEST_UPDATE === '1') startUpdate(settings.get().nightly ? 'nightly' : null)
  enableShareOnce()
})

// Один раз включаем пункт «Megarohas Downloader» в меню «Поделиться». Если потом
// пользователь выключит его в настройках — не трогаем.
function enableShareOnce() {
  if (process.platform !== 'darwin' || !app.isPackaged || TEST || settings.get().shareEnabled) return
  setTimeout(() => {
    execFile('pluginkit', ['-m', '-i', SHARE_ID], (err, out) => {
      if (err || !String(out).includes(SHARE_ID)) return
      execFile('pluginkit', ['-e', 'use', '-i', SHARE_ID], (e) => {
        if (!e) settings.set({ shareEnabled: true })
        queue.log(null, `[megadl] share extension: ${e ? `not enabled (${e.message})` : 'enabled'}`)
      })
    })
  }, 6000)
}

module.exports = { queue }
