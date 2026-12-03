// Autodetección de servidores de desarrollo de un proyecto. Solo propone: nunca ejecuta nada.

import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { DevServerSuggestion } from '@shared/types'

const IGNORED_DIRS = new Set(['node_modules', 'dist', 'build'])
const MAX_SUBDIRS = 30
const MAX_FILE_BYTES = 512 * 1024
const COMPOSE_FILES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']
const MAKE_TARGETS = ['dev', 'run', 'serve']
const PACKAGE_SCRIPTS = ['dev', 'start']

type PackageManager = 'pnpm' | 'yarn' | 'bun' | 'npm'

async function isFile(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isFile()
  } catch {
    return false
  }
}

async function readSmall(path: string): Promise<string | null> {
  try {
    const stat = await fs.stat(path)
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null
    return await fs.readFile(path, 'utf8')
  } catch {
    return null
  }
}

/** Gestor según el lockfile de la carpeta; null si no hay ninguno. */
export async function lockfileManager(dir: string): Promise<PackageManager | null> {
  if (await isFile(join(dir, 'pnpm-lock.yaml'))) return 'pnpm'
  if (await isFile(join(dir, 'yarn.lock'))) return 'yarn'
  if ((await isFile(join(dir, 'bun.lockb'))) || (await isFile(join(dir, 'bun.lock')))) return 'bun'
  if (await isFile(join(dir, 'package-lock.json'))) return 'npm'
  return null
}

export function scriptCommand(manager: PackageManager, script: string): string {
  switch (manager) {
    case 'pnpm':
      return `pnpm ${script}`
    case 'yarn':
      return `yarn ${script}`
    case 'bun':
      return `bun run ${script}`
    default:
      return `npm run ${script}`
  }
}

/** Puerto solo si el script lo dice: `--port N`, `--port=N`, `-p N` o `PORT=N`. */
export function portFromScript(script: string): number | null {
  const m = /(?:--port[=\s]+|(?:^|\s)-p\s+|\bPORT=)(\d{2,5})\b/.exec(script)
  if (!m) return null
  const port = Number(m[1])
  return port >= 1 && port <= 65535 ? port : null
}

/** Primer objetivo `dev:`, `run:` o `serve:` de un Makefile. */
export function makeTarget(makefile: string): string | null {
  for (const target of MAKE_TARGETS) {
    if (new RegExp(`^${target}\\s*:(?!=)`, 'm').test(makefile)) return target
  }
  return null
}

const label = (sub: string, name: string): string => (sub ? `${sub} · ${name}` : name)

async function detectIn(dir: string, sub: string, rootManager: PackageManager | null): Promise<DevServerSuggestion[]> {
  const out: DevServerSuggestion[] = []

  const pkgText = await readSmall(join(dir, 'package.json'))
  if (pkgText) {
    let scripts: Record<string, unknown> = {}
    try {
      const pkg = JSON.parse(pkgText) as unknown
      if (typeof pkg === 'object' && pkg !== null) {
        const s = (pkg as Record<string, unknown>)['scripts']
        if (typeof s === 'object' && s !== null && !Array.isArray(s)) scripts = s as Record<string, unknown>
      }
    } catch {
      scripts = {}
    }
    const manager = (await lockfileManager(dir)) ?? rootManager ?? 'npm'
    for (const name of PACKAGE_SCRIPTS) {
      const script = scripts[name]
      if (typeof script !== 'string' || script.trim() === '') continue
      out.push({
        name: label(sub, name),
        command: scriptCommand(manager, name),
        cwd: sub,
        port: portFromScript(script),
        source: `package.json · ${manager}`
      })
    }
  }

  for (const file of COMPOSE_FILES) {
    if (!(await isFile(join(dir, file)))) continue
    out.push({ name: label(sub, 'docker compose'), command: 'docker compose up', cwd: sub, port: null, source: file })
    break
  }

  const makefile = await readSmall(join(dir, 'Makefile'))
  const target = makefile ? makeTarget(makefile) : null
  if (target) {
    out.push({ name: label(sub, `make ${target}`), command: `make ${target}`, cwd: sub, port: null, source: 'Makefile' })
  }

  if (await isFile(join(dir, 'manage.py'))) {
    out.push({
      name: label(sub, 'django'),
      command: 'python manage.py runserver',
      cwd: sub,
      port: 8000,
      source: 'manage.py'
    })
  }
  return out
}

/** Propuestas de la raíz y de las subcarpetas de primer nivel (máx. 30, sin ocultas ni de build). */
export async function detectServers(projectPath: string): Promise<DevServerSuggestion[]> {
  const rootManager = await lockfileManager(projectPath)
  const suggestions = await detectIn(projectPath, '', rootManager)

  let names: string[] = []
  try {
    const entries = await fs.readdir(projectPath, { withFileTypes: true })
    names = entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !IGNORED_DIRS.has(e.name.toLowerCase()))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }))
      .slice(0, MAX_SUBDIRS)
  } catch {
    // Carpeta ilegible: solo la raíz.
  }
  for (const name of names) suggestions.push(...(await detectIn(join(projectPath, name), name, rootManager)))
  return suggestions
}
