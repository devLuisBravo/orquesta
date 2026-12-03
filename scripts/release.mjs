#!/usr/bin/env node
/* global process, console */
// Publica una versión de Orquesta en GitHub Releases: build del ZIP de Windows, tag y `gh release create`.
// Uso: `npm run release` (con la versión ya subida en package.json y el árbol de git limpio).

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/
const isWindows = process.platform === 'win32'

function fail(message) {
  console.error(`\n✖ ${message}`)
  process.exit(1)
}

/** Ejecuta un comando y devuelve stdout; con `inherit` muestra la salida en la consola. */
function run(cmd, args, { inherit = false, allowFail = false } = {}) {
  const result = spawnSync(cmd, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    // npm es un .cmd en Windows: hace falta la shell.
    shell: isWindows && cmd === 'npm'
  })
  if (result.error) {
    if (allowFail) return null
    fail(`No se pudo ejecutar ${cmd}: ${result.error.message}`)
  }
  if (result.status !== 0) {
    if (allowFail) return null
    fail(`${cmd} ${args.join(' ')} terminó con código ${result.status}.${result.stderr ? `\n${result.stderr.trim()}` : ''}`)
  }
  return (result.stdout ?? '').trim()
}

function ghMissing(zipPath, repo, version) {
  console.error(`
✖ No se encontró la CLI de GitHub (gh).

Para instalarla en Windows:
  winget install GitHub.cli
  gh auth login
y vuelve a ejecutar «npm run release».

O súbela a mano:
  1. Abre https://github.com/${repo}/releases/new
  2. Tag: v${version} · Título: Orquesta ${version}
  3. Adjunta ${relative(root, zipPath)} y pulsa «Publish release».`)
  process.exit(1)
}

// 1. Versión y repo de versiones.
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = pkg.version
const repo = pkg.orquesta?.releasesRepo
if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) fail(`La versión de package.json no es válida: ${version}`)
if (typeof repo !== 'string' || !REPO_RE.test(repo)) {
  fail('Falta «orquesta.releasesRepo» en package.json. Pon el repo público de versiones, p. ej. "owner/orquesta-releases".')
}
const tag = `v${version}`
console.log(`Publicando Orquesta ${version} en ${repo}`)

// 2. Árbol de git limpio y HEAD ya subido a main (el tag y el ZIP salen de lo que hay en GitHub).
if (run('git', ['status', '--porcelain']) !== '') fail('Hay cambios sin commit. Haz commit o descártalos antes de publicar.')
run('git', ['fetch', 'origin', 'main', '--quiet'])
if (run('git', ['rev-parse', 'HEAD']) !== run('git', ['rev-parse', 'origin/main'])) {
  fail('HEAD no coincide con origin/main. Sube primero los cambios a main (git push origin HEAD:main).')
}

// CLI de GitHub: en el PATH o, en Windows, donde la deja el instalador (las shells abiertas antes no la ven).
const GH_WINDOWS = 'C:\\Program Files\\GitHub CLI\\gh.exe'
const gh = run('gh', ['--version'], { allowFail: true }) !== null ? 'gh' : isWindows && existsSync(GH_WINDOWS) ? GH_WINDOWS : null

// 3. ZIP de Windows.
run('npm', ['run', 'dist:win'], { inherit: true })

// 4. El ZIP existe.
const zipPath = join(root, 'dist', `Orquesta-${version}-win-x64.zip`)
if (!existsSync(zipPath)) fail(`No se encontró ${relative(root, zipPath)} tras el build.`)

// 4b. Orquesta.exe tiene que ser el electron.exe oficial sin tocar: si no, Smart App Control lo bloquea.
if (isWindows) {
  const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
  const official = createRequire(import.meta.url)('electron')
  const packed = join(root, 'dist', 'win-unpacked', `${pkg.productName ?? 'Orquesta'}.exe`)
  if (!existsSync(packed) || sha256(packed) !== sha256(official)) {
    fail(`${relative(root, packed)} no es el electron.exe oficial (${official}). Revisa build/afterPack.cjs antes de publicar.`)
  }
  console.log('Orquesta.exe = electron.exe oficial.')
}

// 5. Notas: commits desde el último tag (o los últimos 30).
const lastTag = run('git', ['describe', '--tags', '--abbrev=0'], { allowFail: true })
const logArgs = lastTag && lastTag !== tag ? ['log', '--oneline', `${lastTag}..HEAD`] : ['log', '--oneline', '-30']
const commits = run('git', logArgs)
const notes = [
  `Orquesta ${version}`,
  '',
  'Para actualizar: en Orquesta, «Actualizar ahora». O cierra Orquesta y descomprime el ZIP nuevo encima de la carpeta actual. No se pierde nada de lo guardado.',
  '',
  lastTag && lastTag !== tag ? `Cambios desde ${lastTag}:` : 'Últimos cambios:',
  '',
  ...(commits ? commits.split('\n').map((line) => `- ${line}`) : ['- (sin commits nuevos)'])
].join('\n')

// 6. Tag local si no existe, y subido (si no, `gh release create` lo crearía por su cuenta en otro commit).
if (!gh) ghMissing(zipPath, repo, version)
if (run('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { allowFail: true }) === null) {
  run('git', ['tag', tag])
  console.log(`Creado el tag ${tag}.`)
}
run('git', ['push', 'origin', `refs/tags/${tag}`], { inherit: true })

// 7. gh release create.
const tmp = mkdtempSync(join(tmpdir(), 'orquesta-release-'))
const notesFile = join(tmp, 'notes.md')
writeFileSync(notesFile, notes, 'utf8')
try {
  run(gh, ['release', 'create', tag, zipPath, '--repo', repo, '--title', `Orquesta ${version}`, '--notes-file', notesFile, '--verify-tag'], {
    inherit: true
  })
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
console.log(`\n✔ Publicada Orquesta ${version}: https://github.com/${repo}/releases/tag/${tag}`)
