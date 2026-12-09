'use strict'
// Запуск внешних программ: массив аргументов, построчное чтение UTF-8,
// убийство всего дерева процессов (yt-dlp запускает ffmpeg).

const { spawn, execFile } = require('node:child_process')
const readline = require('node:readline')

const isWin = process.platform === 'win32'

// raw: 'stdout' — stdout копится целиком (JSON от -J), строками читается только stderr.
function run(file, args, { env, cwd, onLine, raw } = {}) {
  const child = spawn(file, args, {
    env,
    cwd,
    windowsHide: true,
    // На macOS — своя группа процессов, чтобы убить её целиком через kill(-pid).
    detached: !isWin,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const stderr = []
  const chunks = []
  let closed = 0
  const streamsDone = new Promise((resolve) => {
    for (const name of ['stdout', 'stderr']) {
      const s = child[name]
      s.setEncoding('utf8')
      if (raw === name) {
        s.on('data', (c) => chunks.push(c))
        s.on('end', () => ++closed === 2 && resolve())
        continue
      }
      const rl = readline.createInterface({ input: s, crlfDelay: Infinity })
      rl.on('line', (line) => {
        if (name === 'stderr') {
          stderr.push(line)
          if (stderr.length > 400) stderr.splice(0, stderr.length - 400)
        }
        onLine?.(line, name)
      })
      rl.on('close', () => ++closed === 2 && resolve())
    }
  })
  const done = new Promise((resolve) => {
    let finished = false
    const fin = async (code, signal, error) => {
      if (finished) return
      finished = true
      if (!error) await Promise.race([streamsDone, new Promise((r) => setTimeout(r, 2000))])
      resolve({ code, signal, error, stderr, stdout: chunks.join('') })
    }
    child.on('error', (e) => fin(-1, null, e))
    child.on('close', (code, signal) => fin(code, signal))
  })
  return { child, done, kill: () => killTree(child) }
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const pid = child.pid
  if (!pid) return
  if (isWin) {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {})
    return
  }
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {}
  setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {}
  }, 1500).unref()
}

module.exports = { run, killTree, isWin }
