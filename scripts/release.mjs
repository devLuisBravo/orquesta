#!/usr/bin/env node
/* global process, console */
// Lanza una versión de Orquesta: comprueba que todo está en orden, crea el tag `vX.Y.Z` y lo sube.
// El instalador, el ZIP de Windows y la Release los construye y publica GitHub Actions (.github/workflows/release.yml).
// Uso: `npm run release` (con la versión ya subida en package.json, el commit en main y la CI en verde).

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/
const isWindows = process.platform === 'win32'
// Donde el instalador deja la CLI de GitHub (las shells abiertas antes no la ven en el PATH).
const GH_WINDOWS = 'C:\\Program Files\\GitHub CLI\\gh.exe'

function fail(message) {
  console.error(`\n✖ ${message}`)
  process.exit(1)
}

/** Ejecuta un comando y devuelve stdout; con `inherit` muestra la salida en la consola. */
function run(cmd, args, { inherit = false, allowFail = false } = {}) {
  const result = spawnSync(cmd, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe']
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

// 1. Versión y repo de versiones.
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = pkg.version
const repo = pkg.orquesta?.releasesRepo
if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) fail(`La versión de package.json no es válida: ${version}`)
if (typeof repo !== 'string' || !REPO_RE.test(repo)) {
  fail('Falta «orquesta.releasesRepo» en package.json. Pon el repo público de versiones, p. ej. "owner/orquesta-releases".')
}
const tag = `v${version}`
console.log(`Lanzando Orquesta ${version} (${repo})`)

// 2. CLI de GitHub: en el PATH o, en Windows, donde la deja el instalador.
const gh = run('gh', ['--version'], { allowFail: true }) !== null ? 'gh' : isWindows && existsSync(GH_WINDOWS) ? GH_WINDOWS : null
if (!gh) {
  fail('No se encontró la CLI de GitHub (gh). Instálala con «winget install GitHub.cli», haz «gh auth login» y vuelve a ejecutar «npm run release».')
}

// 3. Árbol limpio y HEAD ya subido a main (el workflow compila lo que hay en GitHub).
if (run('git', ['status', '--porcelain']) !== '') fail('Hay cambios sin commit. Haz commit o descártalos antes de publicar.')
run('git', ['fetch', 'origin', 'main', '--quiet'])
const sha = run('git', ['rev-parse', 'HEAD'])
if (sha !== run('git', ['rev-parse', 'origin/main'])) {
  fail('HEAD no coincide con origin/main. Sube primero los cambios a main (git push origin HEAD:main).')
}

// 4. El tag no existe ni en local ni en remoto.
if (run('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { allowFail: true }) !== null) {
  fail(`El tag ${tag} ya existe en local. Sube la versión en package.json o bórralo si fue un error.`)
}
if (run('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`]) !== '') {
  fail(`El tag ${tag} ya existe en el remoto. Sube la versión en package.json.`)
}

// 5. La CI de este commit ha terminado y está en verde.
const ciRuns = JSON.parse(run(gh, ['run', 'list', '--repo', repo, '--workflow', 'ci.yml', '--commit', sha, '--json', 'status,conclusion,url']) || '[]')
if (ciRuns.length === 0) fail(`La CI de ${sha.slice(0, 7)} todavía no ha empezado (o no existe). Espera un poco y vuelve a ejecutar «npm run release».`)
const unfinished = ciRuns.find((r) => r.status !== 'completed')
if (unfinished) {
  console.log(`\nLa CI de ${sha.slice(0, 7)} aún no ha terminado: ${unfinished.url}`)
  console.log('Espera a que acabe y vuelve a ejecutar «npm run release».')
  process.exit(1)
}
if (!ciRuns.some((r) => r.conclusion === 'success')) {
  fail(`La CI de ${sha.slice(0, 7)} no está en verde (${ciRuns.map((r) => r.conclusion).join(', ')}): ${ciRuns[0].url}`)
}
console.log('CI en verde.')

// 6. Tag anotado y subido: eso dispara release.yml.
run('git', ['tag', '-a', tag, '-m', `Orquesta ${version}`])
run('git', ['push', 'origin', `refs/tags/${tag}`], { inherit: true })
console.log(`Subido el tag ${tag}.`)

// 7. Buscar el run del workflow para ese tag y seguirlo hasta el final.
let runId = null
for (let attempt = 0; attempt < 30 && !runId; attempt++) {
  await sleep(2000)
  const runs = JSON.parse(run(gh, ['run', 'list', '--repo', repo, '--workflow', 'release.yml', '--branch', tag, '--limit', '1', '--json', 'databaseId']) || '[]')
  runId = runs[0]?.databaseId ?? null
}
const releaseUrl = `https://github.com/${repo}/releases/tag/${tag}`
if (!runId) fail(`No apareció el run de release.yml para ${tag}. Míralo en https://github.com/${repo}/actions`)

run(gh, ['run', 'watch', String(runId), '--repo', repo, '--exit-status'], { inherit: true })
console.log(`\n✔ Publicada Orquesta ${version}: ${releaseUrl}`)
