// Собирает расширение «Поделиться» (universal arm64 + x86_64) в build/share/MegarohasDownloaderShare.appex.
// Нужен только swiftc из Command Line Tools. Вкладывается в .app и подписывается в scripts/after-pack.cjs.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const NAME = 'MegarohasDownloaderShare'
const appex = join(root, 'build/share', `${NAME}.appex`)
const tmp = join(root, 'build/share/obj')
rmSync(join(root, 'build/share'), { recursive: true, force: true })
mkdirSync(join(appex, 'Contents/MacOS'), { recursive: true })
mkdirSync(join(appex, 'Contents/Resources'), { recursive: true })
mkdirSync(tmp, { recursive: true })

const slices = []
for (const arch of ['arm64', 'x86_64']) {
  const out = join(tmp, arch)
  execFileSync('swiftc', ['-O', '-target', `${arch}-apple-macos13.0`, '-parse-as-library', '-module-name', NAME,
    join(root, 'share/ShareViewController.swift'), '-framework', 'AppKit',
    '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain', '-o', out], { stdio: 'inherit' })
  slices.push(out)
}
execFileSync('lipo', ['-create', '-output', join(appex, 'Contents/MacOS', NAME), ...slices])
writeFileSync(join(appex, 'Contents/Info.plist'), readFileSync(join(root, 'share/Info.plist'), 'utf8').replaceAll('__VERSION__', version))
rmSync(tmp, { recursive: true, force: true })
console.log(appex)
