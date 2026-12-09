'use strict'
// Пути к бинарникам и обновляемая копия yt-dlp в userData.
// Всё вызывается по абсолютным путям: приложение из Finder не видит PATH шелла.
//
// macOS: onedir-сборка yt-dlp (папка с yt-dlp_macos и _internal). Onefile
// распаковывается при каждом запуске, и macOS заново проверяет распакованное —
// 14 с на вызов против 0,2 с. Onedir не умеет `-U`, поэтому обновление своё:
// тег релиза с GitHub → yt-dlp_macos.zip → SHA-256 из SHA2-256SUMS → распаковка
// в новую папку → «прогрев» (первый запуск свежей копии тоже ~14 с) → переключение.
// Windows: yt-dlp.exe и обычный `yt-dlp -U` / `--update-to`.

const { app, net } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')
const crypto = require('node:crypto')
const { execFile } = require('node:child_process')
const { run, isWin } = require('./proc')

const exe = (n) => (isWin ? `${n}.exe` : n)

const BIN = app.isPackaged
  ? path.join(process.resourcesPath, 'bin')
  : path.join(__dirname, '../../build/bin', `${process.platform}-${process.arch}`)

const USER_BIN = path.join(app.getPath('userData'), 'bin')
const STATE_FILE = path.join(USER_BIN, 'yt-dlp.json')
const FFMPEG = path.join(BIN, exe('ffmpeg'))
const FFPROBE = path.join(BIN, exe('ffprobe'))
const DENO = path.join(BIN, exe('deno'))
const REPOS = { stable: 'yt-dlp/yt-dlp', nightly: 'yt-dlp/yt-dlp-nightly-builds' }

const env = { ...process.env, PATH: BIN + path.delimiter + (process.env.PATH ?? ''), PYTHONIOENCODING: 'utf-8' }
const common = ['--encoding', 'utf-8', '--ffmpeg-location', BIN, '--js-runtimes', `deno:${DENO}`]

const verParts = (v) => String(v ?? '').trim().split('.').map((x) => Number(x) || 0)
function newer(a, b) {
  const x = verParts(a)
  const y = verParts(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  }
  return false
}
// «2026.12.06» — stable, «2026.12.08.233105» — nightly.
const channelOf = (v) => (verParts(v).length > 3 ? 'nightly' : 'stable')

const state = { version: null, channel: null, updating: false, message: '', error: false }
let current = null // путь к исполняемому yt-dlp
let ready = null
let busy = Promise.resolve()

const macDir = (version) => path.join(USER_BIN, `yt-dlp-${version}`)
const macExe = (dir) => path.join(dir, 'yt-dlp_macos')
const ytdlp = () => current

async function versionOf(file) {
  const r = await run(file, ['--version'], { env, raw: 'stdout' }).done
  if (r.code !== 0) return null
  return r.stdout.trim().split(/\s+/)[0] || null
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return null
  }
}

async function bundledVersion() {
  try {
    return (await fs.readFile(path.join(BIN, 'yt-dlp.version'), 'utf8')).trim()
  } catch {
    return null
  }
}

const ditto = (args) => new Promise((res, rej) => execFile('ditto', args, (e) => (e ? rej(e) : res())))

// Первый запуск: копируем yt-dlp из BIN в userData/bin. Если встроенный
// в новую версию приложения yt-dlp свежее (а пользователь на stable) — тоже.
function prepare(onLine) {
  ready ??= (async () => {
    await fs.mkdir(USER_BIN, { recursive: true })
    const theirs = await bundledVersion()
    if (isWin) {
      const file = path.join(USER_BIN, 'yt-dlp.exe')
      const saved = await readJson(STATE_FILE)
      let have = saved?.version ?? null
      try {
        await fs.access(file)
      } catch {
        have = null
      }
      if (!have || (theirs && channelOf(have) === 'stable' && newer(theirs, have))) {
        await fs.copyFile(path.join(BIN, 'yt-dlp.exe'), file)
        have = (await versionOf(file)) ?? theirs
        await fs.writeFile(STATE_FILE, JSON.stringify({ version: have }))
      }
      current = file
      state.version = have
    } else {
      const saved = await readJson(STATE_FILE)
      let ok = false
      if (saved?.version) {
        try {
          await fs.access(macExe(macDir(saved.version)))
          ok = true
        } catch {}
      }
      if (!ok || (theirs && channelOf(saved.version) === 'stable' && newer(theirs, saved.version))) {
        const version = theirs ?? 'bundled'
        const dir = macDir(version)
        onLine?.(`[megadl] копирую yt-dlp ${version} в ${USER_BIN}`)
        await fs.rm(`${dir}.tmp`, { recursive: true, force: true })
        await ditto([path.join(BIN, 'yt-dlp'), `${dir}.tmp`])
        await fs.rm(dir, { recursive: true, force: true })
        await fs.rename(`${dir}.tmp`, dir)
        onLine?.('[megadl] первый запуск новой копии yt-dlp: macOS проверяет файлы (~15 с, один раз)')
        const v = (await versionOf(macExe(dir))) ?? version
        await fs.writeFile(STATE_FILE, JSON.stringify({ version: v, dir }))
        current = macExe(dir)
        state.version = v
        await removeOld(dir)
      } else {
        current = macExe(macDir(saved.version))
        state.version = saved.version
      }
    }
    state.channel = channelOf(state.version)
  })()
  return ready
}

async function removeOld(keepDir) {
  for (const name of await fs.readdir(USER_BIN).catch(() => [])) {
    const p = path.join(USER_BIN, name)
    if (name.startsWith('yt-dlp-') && p !== keepDir) await fs.rm(p, { recursive: true, force: true }).catch(() => {})
  }
}

async function latestTag(channel) {
  const repo = REPOS[channel]
  const r = await net.fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' })
  if (r.ok) {
    const j = await r.json()
    if (j.tag_name) return j.tag_name
  }
  // Запасной путь без API: редирект /releases/latest → /releases/tag/<тег>.
  const h = await net.fetch(`https://github.com/${repo}/releases/latest`, { cache: 'no-store' })
  const tag = h.url.match(/\/tag\/([^/?#]+)/)?.[1]
  if (!tag) throw new Error(`GitHub не ответил (HTTP ${r.status})`)
  return tag
}

async function macUpdate(channel, onLine) {
  const repo = REPOS[channel]
  onLine?.(`Current version: ${state.channel}@${state.version}`)
  const tag = await latestTag(channel)
  onLine?.(`Latest version: ${channel}@${tag} from ${repo}`)
  if (tag === state.version) return { changed: false }
  if (channel === state.channel && !newer(tag, state.version)) return { changed: false }
  const base = `https://github.com/${repo}/releases/download/${tag}`
  onLine?.(`Updating to ${channel}@${tag} …`)
  const sums = await (await net.fetch(`${base}/SHA2-256SUMS`, { cache: 'no-store' })).text()
  const want = sums.match(/^([0-9a-f]{64})\s+\*?yt-dlp_macos\.zip\s*$/im)?.[1]?.toLowerCase()
  if (!want) throw new Error('в SHA2-256SUMS нет yt-dlp_macos.zip')
  const res = await net.fetch(`${base}/yt-dlp_macos.zip`, { cache: 'no-store' })
  if (!res.ok) throw new Error(`yt-dlp_macos.zip: HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (crypto.createHash('sha256').update(buf).digest('hex') !== want) throw new Error('контрольная сумма yt-dlp_macos.zip не совпала')
  const tmpZip = path.join(USER_BIN, `download-${tag}.zip`)
  const dir = macDir(tag)
  try {
    await fs.writeFile(tmpZip, buf)
    await fs.rm(`${dir}.tmp`, { recursive: true, force: true })
    await ditto(['-x', '-k', tmpZip, `${dir}.tmp`])
    onLine?.('[megadl] первый запуск новой копии yt-dlp: macOS проверяет файлы (~15 с)')
    const v = await versionOf(macExe(`${dir}.tmp`))
    if (!v) throw new Error('новый yt-dlp не запускается')
    await fs.rm(dir, { recursive: true, force: true })
    await fs.rename(`${dir}.tmp`, dir)
    current = macExe(dir)
    await fs.writeFile(STATE_FILE, JSON.stringify({ version: v, dir }))
    onLine?.(`Updated yt-dlp to ${channel}@${v}`)
    await removeOld(dir)
    return { changed: true, version: v }
  } finally {
    await fs.rm(tmpZip, { force: true }).catch(() => {})
    await fs.rm(`${dir}.tmp`, { recursive: true, force: true }).catch(() => {})
  }
}

async function winUpdate(target, onLine) {
  const args = target ? ['--update-to', target] : ['-U']
  onLine?.(`$ yt-dlp ${args.join(' ')}`)
  const r = await run(current, args, { env, onLine: (l) => onLine?.(l) }).done
  if (r.code !== 0) {
    const err = r.stderr.find((l) => l.startsWith('ERROR')) ?? r.stderr.at(-1) ?? `код ${r.code}`
    throw new Error(err.replace(/^ERROR:\s*/, ''))
  }
  const v = await versionOf(current)
  if (v) await fs.writeFile(STATE_FILE, JSON.stringify({ version: v }))
  return { changed: v && v !== state.version, version: v }
}

// target: null — обновить в текущем канале; 'nightly' / 'stable' — переключить канал.
// Обновления идут строго по одному; пока идёт обновление, новые запуски
// yt-dlp ждут (waitIdle), чтобы не стартовать полузаменённый файл.
let pendingUpdates = 0
function update(target, onLine) {
  pendingUpdates++
  state.updating = true
  state.message = 'Проверяю обновления…'
  state.error = false
  const job = busy.then(async () => {
    await prepare(onLine)
    const before = state.version
    try {
      const channel = target ?? state.channel ?? 'stable'
      const r = isWin ? await winUpdate(target, onLine) : await macUpdate(channel, onLine)
      if (r.version) state.version = r.version
      state.channel = channelOf(state.version)
      state.error = false
      state.message = r.changed ? `Обновлён: ${before} → ${state.version}` : 'Последняя версия'
    } catch (e) {
      state.error = true
      state.message = `Обновить не получилось: ${String(e.message).slice(0, 160)}`
      onLine?.(`[megadl] обновление yt-dlp: ${e.message}`)
    } finally {
      if (--pendingUpdates === 0) state.updating = false
    }
    return state
  })
  busy = job.catch(() => {})
  return job
}

const waitIdle = async () => {
  await prepare()
  await busy
}

module.exports = { BIN, FFMPEG, FFPROBE, DENO, env, common, prepare, update, waitIdle, state, exe, ytdlp }
