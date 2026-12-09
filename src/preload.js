'use strict'
const { contextBridge, ipcRenderer } = require('electron')

const CALLS = new Set(['init', 'add', 'addPlaylist', 'open', 'refresh', 'choose', 'section', 'download', 'downloadAll', 'cancel', 'remove', 'removeGroup', 'clearDone', 'setRule', 'getLog', 'reveal', 'openFolder', 'pickFolder', 'setCookies', 'pickCookieFile', 'setTheme', 'updateYtdlp', 'setNightly', 'openPrivacy', 'openExternal', 'resume', 'safariAccess', 'setLang'])
const EVENTS = new Set(['item', 'order', 'log', 'ytdlp', 'shared', 'notice'])

contextBridge.exposeInMainWorld('api', {
  call: (name, ...args) => (CALLS.has(name) ? ipcRenderer.invoke(name, ...args) : Promise.reject(new Error(`unknown call ${name}`))),
  on: (name, cb) => {
    if (!EVENTS.has(name)) return () => {}
    const fn = (_e, data) => cb(data)
    ipcRenderer.on(name, fn)
    return () => ipcRenderer.removeListener(name, fn)
  },
})
