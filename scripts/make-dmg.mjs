// Упаковывает dist/mac*/Megarohas Downloader.app в DMG с ярлыком «Программы».
// dmgbuild/hdiutil из electron-builder на macOS 27 падают «Resource busy»,
// пока система сканирует вложенные бинарники, поэтому — `diskutil image create from`
// (с откатом на hdiutil). Имя: ${productName}-${version}-${arch}.dmg.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const { version, build } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const productName = build.productName
for (const [dir, arch] of [['mac-arm64', 'arm64'], ['mac', 'x64']]) {
  const app = join(root, 'dist', dir, `${productName}.app`)
  if (!existsSync(app)) continue
  const out = join(root, 'dist', `${productName}-${version}-${arch}.dmg`)
  const stage = join(mkdtempSync(join(tmpdir(), 'dmg-')), productName)
  try {
    execFileSync('ditto', [app, join(stage, `${productName}.app`)])
    symlinkSync('/Applications', join(stage, 'Applications'))
    rmSync(out, { force: true })
    try {
      execFileSync('diskutil', ['image', 'create', 'from', '--format', 'ULMO', '--volumeName', `${productName} ${version}`, stage, out], { stdio: 'ignore' })
    } catch {
      execFileSync('hdiutil', ['create', '-volname', `${productName} ${version}`, '-srcfolder', stage, '-ov', '-format', 'ULMO', out], { stdio: 'inherit' })
    }
    console.log(out)
  } finally {
    rmSync(join(stage, '..'), { recursive: true, force: true })
  }
}
