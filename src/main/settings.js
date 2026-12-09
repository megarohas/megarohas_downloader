'use strict'
// Настройки в userData/settings.json: папка, куки, правило, nightly, тема.

const { app } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const FILE = () => path.join(app.getPath('userData'), 'settings.json')

const defaults = () => ({
  folder: app.getPath('downloads'),
  cookies: { mode: 'none' },
  rule: 'tv-best',
  nightly: false,
  theme: 'dark',
  lang: 'en',
})

let data = null
let timer = null

function load() {
  try {
    data = { ...defaults(), ...JSON.parse(fs.readFileSync(FILE(), 'utf8')) }
  } catch {
    data = defaults()
  }
  return data
}

function get() {
  return data ?? load()
}

function set(patch) {
  data = { ...get(), ...patch }
  clearTimeout(timer)
  timer = setTimeout(flush, 300)
  return data
}

function flush() {
  clearTimeout(timer)
  if (!data) return
  try {
    fs.mkdirSync(path.dirname(FILE()), { recursive: true })
    fs.writeFileSync(FILE(), JSON.stringify(data, null, 2))
  } catch {}
}

module.exports = { get, set, flush }
