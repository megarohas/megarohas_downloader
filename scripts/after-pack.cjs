// electron-builder afterPack (macOS): вкладывает расширение «Поделиться» в
// Contents/PlugIns и подписывает всё ad-hoc. Порядок важен: сначала всё
// приложение с --deep, потом appex со своими entitlements (песочница обязательна
// для расширений), и в конце снова внешний бандл без --deep, чтобы его печать
// учла новую подпись appex.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return
  const root = context.packager.projectDir
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  const src = path.join(root, 'build/share/MegarohasDownloaderShare.appex')
  if (!fs.existsSync(src)) throw new Error('нет build/share/MegarohasDownloaderShare.appex — сначала npm run build:share')
  const plugins = path.join(app, 'Contents/PlugIns')
  const appex = path.join(plugins, 'MegarohasDownloaderShare.appex')
  fs.mkdirSync(plugins, { recursive: true })
  fs.rmSync(appex, { recursive: true, force: true })
  execFileSync('ditto', [src, appex])
  fs.copyFileSync(path.join(app, 'Contents/Resources/icon.icns'), path.join(appex, 'Contents/Resources/icon.icns'))

  const sign = (...args) => execFileSync('codesign', ['--force', '--sign', '-', ...args], { stdio: 'inherit' })
  sign('--deep', app)
  sign('--entitlements', path.join(root, 'share/Share.entitlements'), appex)
  sign(app)
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' })
  console.log(`  • ad-hoc подпись и расширение «Поделиться»: ${path.basename(app)} (${context.arch === 1 ? 'x64' : context.arch === 3 ? 'arm64' : context.arch})`)
}
