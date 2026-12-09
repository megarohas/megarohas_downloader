// Скачивает yt-dlp, ffmpeg + ffprobe и Deno для каждой целевой платформы
// в build/bin/<platform>-<arch>/ и проверяет контрольные суммы.
//
//   node scripts/fetch-binaries.mjs                 # все платформы
//   node scripts/fetch-binaries.mjs darwin-arm64    # только нужные
//
// Источники:
//   yt-dlp  — github.com/yt-dlp/yt-dlp, последний релиз (SHA2-256SUMS):
//             macOS — onedir-сборка yt-dlp_macos.zip (папка build/bin/darwin-*/yt-dlp/):
//             onefile yt-dlp_macos распаковывается при каждом запуске, и macOS
//             проверяет распакованное заново — 14 с на вызов против 0,2 с;
//             Windows — yt-dlp.exe. Версия пишется в yt-dlp.version.
//   Deno    — github.com/denoland/deno, последний релиз (*.sha256sum)
//   ffmpeg  — macOS: ffmpeg.martin-riedl.de (статическая сборка, .sha256);
//             Windows: github.com/yt-dlp/FFmpeg-Builds (checksums.sha256)

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const root = join(import.meta.dirname, '..')
const BIN = join(root, 'build/bin')

const YTDLP_REPO = 'https://github.com/yt-dlp/yt-dlp'
const DENO = 'https://github.com/denoland/deno/releases/latest/download'
const WIN_FFMPEG = 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest'
const RIEDL = 'https://ffmpeg.martin-riedl.de'

const TARGETS = {
  'darwin-arm64': { os: 'mac', deno: 'deno-aarch64-apple-darwin.zip', riedl: 'arm64' },
  'darwin-x64': { os: 'mac', deno: 'deno-x86_64-apple-darwin.zip', riedl: 'amd64' },
  'win32-x64': { os: 'win', deno: 'deno-x86_64-pc-windows-msvc.zip' },
}

let ytTag = null // тег последнего релиза yt-dlp: все файлы берём из одного релиза
const cache = new Map() // url -> { file, sha256 }: universal yt-dlp_macos и т.п. качаем один раз
const work = await mkdtemp(join(tmpdir(), 'megadl-bin-'))
const manifest = {}

async function retry(fn, label) {
  for (let i = 1; ; i++) {
    try {
      return await fn()
    } catch (e) {
      if (i >= 4) throw e
      console.log(`  повтор ${i} (${label}): ${e.cause?.code ?? e.message}`)
      await new Promise((r) => setTimeout(r, 2000 * i))
    }
  }
}

async function download(url) {
  if (cache.has(url)) return cache.get(url)
  const out = await retry(() => downloadOnce(url), url.split('/').pop())
  cache.set(url, out)
  return out
}

async function downloadOnce(url) {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  // Каждый файл — в своей новой пустой папке.
  const dir = await mkdtemp(join(work, 'dl-'))
  const file = join(dir, decodeURIComponent(new URL(url).pathname.split('/').pop()))
  const hash = createHash('sha256')
  let bytes = 0
  const tap = new Transform({
    transform(chunk, _enc, cb) {
      hash.update(chunk)
      bytes += chunk.length
      cb(null, chunk)
    },
  })
  await pipeline(Readable.fromWeb(res.body), tap, createWriteStream(file))
  const out = { file, sha256: hash.digest('hex'), bytes, url: res.url }
  console.log(`  ↓ ${url.split('/').pop()}  ${(bytes / 2 ** 20).toFixed(1)} МБ`)
  return out
}

async function text(url) {
  return retry(async () => {
    const res = await fetch(url, { redirect: 'follow' })
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
    return res.text()
  }, url.split('/').pop())
}

// Форматы: «<hex>  name» (sha256sum), одиночный «<hex>», а у Deno для Windows —
// вывод PowerShell Get-FileHash («Hash : <HEX>»).
function expectSum(dl, sums, name, single = false) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = sums.match(new RegExp(`\\b([0-9a-f]{64})\\s+\\*?${esc}\\s*$`, 'im')) ?? (single ? sums.match(/\b([0-9a-f]{64})\b/i) : null)
  const want = m?.[1]?.toLowerCase()
  if (!want) throw new Error(`нет контрольной суммы для ${name}`)
  if (want !== dl.sha256) throw new Error(`контрольная сумма не совпала: ${name}`)
}

async function unzip(zipFile) {
  const dir = await mkdtemp(join(work, 'unz-'))
  execFileSync('tar', ['-xf', zipFile, '-C', dir]) // bsdtar читает zip на macOS и Windows 10+
  return dir
}

async function walk(dir) {
  const out = []
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    out.push(...(e.isDirectory() ? await walk(p) : [p]))
  }
  return out
}

async function pick(dir, name) {
  const f = (await walk(dir)).find((p) => p.split(/[\\/]/).pop().toLowerCase() === name.toLowerCase())
  if (!f) throw new Error(`в архиве нет ${name}`)
  return f
}

// У martin-riedl редирект «latest release» для arm64 бывает сломан (404),
// тогда берём самую свежую релизную сборку со страницы загрузок.
async function riedlBase(arch) {
  const probe = await fetch(`${RIEDL}/redirect/latest/macos/${arch}/release/ffmpeg.zip`, { method: 'HEAD', redirect: 'follow' })
  if (probe.ok) return probe.url.replace(/\/ffmpeg\.zip$/, '')
  const page = await text(`${RIEDL}/`)
  const re = new RegExp(`download/macos/${arch}/(\\d+)_(\\d+(?:\\.\\d+)*)/ffmpeg\\.zip`, 'g')
  const found = [...page.matchAll(re)].sort((a, b) => Number(b[1]) - Number(a[1]))
  if (!found.length) throw new Error(`martin-riedl: не нашёл релизную сборку для ${arch}`)
  return `${RIEDL}/download/macos/${arch}/${found[0][1]}_${found[0][2]}`
}

function checkMacBinary(file) {
  const libs = execFileSync('otool', ['-L', file], { encoding: 'utf8' })
  if (/\/opt\/homebrew|\/usr\/local/.test(libs)) throw new Error(`${file} ссылается на Homebrew:\n${libs}`)
}

function runs(file, args) {
  try {
    execFileSync(file, args, { stdio: 'pipe', timeout: 60000 })
    return true
  } catch {
    return false
  }
}

async function target(name) {
  const t = TARGETS[name]
  if (!t) throw new Error(`неизвестная платформа ${name}; есть: ${Object.keys(TARGETS).join(', ')}`)
  const out = join(BIN, name)
  console.log(`${name}:`)
  await rm(out, { recursive: true, force: true })
  await mkdir(out, { recursive: true })
  const info = (manifest[name] = {})
  const exe = t.os === 'win' ? '.exe' : ''

  // yt-dlp
  ytTag ??= await retry(async () => {
    const res = await fetch(`${YTDLP_REPO}/releases/latest`, { redirect: 'follow' })
    const tag = res.url.match(/\/tag\/([^/?#]+)/)?.[1]
    if (!tag) throw new Error(`не понял версию yt-dlp: ${res.url}`)
    return tag
  }, 'yt-dlp latest')
  const ytBase = `${YTDLP_REPO}/releases/download/${ytTag}`
  const ytName = t.os === 'win' ? 'yt-dlp.exe' : 'yt-dlp_macos.zip'
  const yt = await download(`${ytBase}/${ytName}`)
  expectSum(yt, await text(`${ytBase}/SHA2-256SUMS`), ytName)
  if (t.os === 'win') await copyFile(yt.file, join(out, 'yt-dlp.exe'))
  else execFileSync('ditto', ['-x', '-k', yt.file, join(out, 'yt-dlp')])
  await writeFile(join(out, 'yt-dlp.version'), ytTag)
  info['yt-dlp'] = { from: `${ytBase}/${ytName}`, sha256: yt.sha256, version: ytTag }

  // Deno
  const dz = await download(`${DENO}/${t.deno}`)
  expectSum(dz, await text(`${DENO}/${t.deno}.sha256sum`), t.deno, true)
  await copyFile(await pick(await unzip(dz.file), `deno${exe}`), join(out, `deno${exe}`))
  info.deno = { from: dz.url.split('?')[0], sha256: dz.sha256 }

  // ffmpeg + ffprobe
  if (t.os === 'mac') {
    const base = await riedlBase(t.riedl)
    for (const tool of ['ffmpeg', 'ffprobe']) {
      const z = await download(`${base}/${tool}.zip`)
      expectSum(z, await text(`${base}/${tool}.zip.sha256`), `${tool}.zip`, true)
      await copyFile(await pick(await unzip(z.file), tool), join(out, tool))
      info[tool] = { from: `${base}/${tool}.zip`, sha256: z.sha256 }
    }
  } else {
    const zname = 'ffmpeg-master-latest-win64-gpl.zip'
    const z = await download(`${WIN_FFMPEG}/${zname}`)
    expectSum(z, await text(`${WIN_FFMPEG}/checksums.sha256`), zname)
    const dir = await unzip(z.file)
    for (const tool of ['ffmpeg.exe', 'ffprobe.exe']) await copyFile(await pick(dir, tool), join(out, tool))
    info.ffmpeg = info.ffprobe = { from: `${WIN_FFMPEG}/${zname}`, sha256: z.sha256 }
  }

  if (t.os === 'mac') {
    const native = name === `darwin-${process.arch}` && process.platform === 'darwin'
    for (const tool of ['yt-dlp', 'deno', 'ffmpeg', 'ffprobe']) {
      const f = tool === 'yt-dlp' ? join(out, 'yt-dlp', 'yt-dlp_macos') : join(out, tool)
      await chmod(f, 0o755)
      checkMacBinary(f)
      // Если бинарник не запускается (подпись), подписываем ad-hoc.
      const args = tool === 'yt-dlp' || tool === 'deno' ? ['--version'] : ['-version']
      if (native && !runs(f, args)) {
        execFileSync('codesign', ['--force', '-s', '-', f])
        if (!runs(f, args)) throw new Error(`${tool} не запускается даже после ad-hoc подписи`)
        console.log(`  ${tool}: подписан ad-hoc`)
      }
    }
    if (native) {
      info.versions = {
        'yt-dlp': execFileSync(join(out, 'yt-dlp', 'yt-dlp_macos'), ['--version'], { encoding: 'utf8' }).trim(),
        deno: execFileSync(join(out, 'deno'), ['--version'], { encoding: 'utf8' }).split('\n')[0].trim(),
        ffmpeg: execFileSync(join(out, 'ffmpeg'), ['-version'], { encoding: 'utf8' }).split('\n')[0].trim(),
      }
      console.log('  ', info.versions)
    }
  }
}

try {
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(TARGETS)
  for (const n of names) await target(n)
  let old = {}
  try {
    old = JSON.parse(await readFile(join(BIN, 'manifest.json'), 'utf8'))
  } catch {}
  await writeFile(join(BIN, 'manifest.json'), JSON.stringify({ ...old, ...manifest, fetchedAt: new Date().toISOString() }, null, 2))
  console.log('готово:', BIN)
} finally {
  await rm(work, { recursive: true, force: true })
}
