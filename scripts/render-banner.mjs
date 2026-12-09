// docs/banner.png — шапка README: заголовок + окно приложения (docs/screenshots/formats.png).
// Рендер в невидимом offscreen-окне Electron в 2×, затем сжатие до 1600 px.
//   npx electron scripts/render-banner.mjs
import { app, BrowserWindow } from 'electron'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const shot = `data:image/png;base64,${readFileSync(join(root, 'docs/screenshots/formats.png')).toString('base64')}`
const icon = `data:image/png;base64,${readFileSync(join(root, 'docs/icon.png')).toString('base64')}`

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}
body{margin:0;width:1600px;height:820px;zoom:2;overflow:hidden;position:relative;background:#0b0b0c;color:#ececea;
  font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.grid{position:absolute;inset:0;background:
  repeating-linear-gradient(0deg,rgba(255,255,255,.035) 0 1px,transparent 1px 40px),
  repeating-linear-gradient(90deg,rgba(255,255,255,.035) 0 1px,transparent 1px 40px);
  -webkit-mask-image:radial-gradient(ellipse 70% 80% at 30% 50%,#000 30%,transparent 80%)}
.glow{position:absolute;width:900px;height:900px;right:-160px;top:-80px;border-radius:50%;
  background:radial-gradient(circle,rgba(226,59,46,.38),rgba(226,59,46,0) 62%)}
.left{position:absolute;left:84px;top:112px;width:600px}
.mark{display:flex;align-items:center;gap:14px;font:700 15px/1 'SF Mono',ui-monospace,Menlo,monospace;letter-spacing:.16em}
.mark img{width:46px;height:46px}
h1{margin:42px 0 0;font-size:68px;line-height:1.02;letter-spacing:-.025em;font-weight:800}
h1 span{color:#e23b2e}
p{margin:26px 0 0;font-size:21px;line-height:1.45;color:#a3a3a8;max-width:540px}
.chips{display:flex;flex-wrap:wrap;gap:10px;margin-top:34px;max-width:560px}
.chips b{font:600 14px/1 'SF Mono',ui-monospace,Menlo,monospace;padding:9px 12px;border:1px solid #2e2e31;border-radius:3px;color:#d8d8d6;background:rgba(255,255,255,.02)}
.chips b.r{border-color:#e23b2e;color:#fff;background:rgba(226,59,46,.16)}
.win{position:absolute;left:720px;top:96px;width:1000px;border-radius:12px;overflow:hidden;
  border:1px solid #2c2c2f;box-shadow:0 40px 120px rgba(0,0,0,.65),0 0 0 1px rgba(0,0,0,.4);
  transform:perspective(2400px) rotateY(-9deg) rotateX(2deg);transform-origin:left center;background:#0d0d0e}
.bar{height:34px;display:flex;align-items:center;gap:8px;padding:0 14px;background:#161617;border-bottom:1px solid #242426}
.bar i{width:12px;height:12px;border-radius:50%;display:block}
.win img{display:block;width:100%}
</style></head><body>
<div class="grid"></div><div class="glow"></div>
<div class="left">
  <div class="mark"><img src="${icon}">MEGAROHAS DOWNLOADER</div>
  <h1>Any video.<br><span>Your format.</span></h1>
  <p>A fast desktop app for yt-dlp on macOS and Windows. Queues, whole playlists, minute-long clips from hours-long streams — no terminal required.</p>
  <div class="chips">
    <b class="r">H.264 / AAC</b><b>VP9</b><b>AV1</b><b>4K60</b><b>M4A</b><b>MP3</b>
    <b>Playlists</b><b>Fast trim</b><b>Safari Share</b><b>Auto-updating yt-dlp</b>
  </div>
</div>
<div class="win"><div class="bar"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></div><img src="${shot}"></div>
</body></html>`

app.dock?.hide()
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 3200, height: 1640, show: false, frame: false, webPreferences: { offscreen: true } })
  let frame
  win.webContents.on('paint', (_e, _d, image) => (frame = image))
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  await new Promise((r) => setTimeout(r, 1200))
  win.webContents.invalidate()
  await new Promise((r) => setTimeout(r, 600))
  const file = join(root, 'docs/banner.png')
  writeFileSync(file, frame.toPNG())
  execFileSync('sips', ['--resampleWidth', '1600', file], { stdio: 'ignore' })
  console.log('✓ banner', frame.getSize())
  app.exit(0)
})
