// Autodetección de servidores de desarrollo de un proyecto. Solo propone: nunca ejecuta nada.

import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { DevServerSuggestion } from '@shared/types'
import { packageScriptKey, parseDocCommands } from './docCommands'
import { detectPythonApps } from './detectPython'
import type { PythonApp } from './detectPython'

const IGNORED_DIRS = new Set(['node_modules', 'dist', 'build'])
const MAX_SUBDIRS = 30
const MAX_FILE_BYTES = 512 * 1024
const COMPOSE_FILES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']
const MAKE_TARGETS = ['dev', 'run', 'serve']
const PACKAGE_SCRIPTS = ['dev', 'start']
const DOC_FILES = ['CLAUDE.md', 'README.md', 'AGENTS.md']
const MAX_DOC_BYTES = 128 * 1024
const PYTHON_SOURCES: Record<PythonApp['kind'], string> = { fastapi: 'FastAPI', flask: 'Flask', streamlit: 'Streamlit' }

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

/** Propuestas de una carpeta, por grupos (el orden final se arma en `detectServers`). */
interface FolderSuggestions {
  packages: DevServerSuggestion[]
  docs: DevServerSuggestion[]
  others: DevServerSuggestion[]
}

/** Primeros `MAX_DOC_BYTES` de un archivo (los README largos se cortan, no se descartan). */
async function readHead(path: string): Promise<string | null> {
  let handle
  try {
    handle = await fs.open(path, 'r')
  } catch {
    return null
  }
  try {
    const buffer = Buffer.alloc(MAX_DOC_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, MAX_DOC_BYTES, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } catch {
    return null
  } finally {
    await handle.close()
  }
}

/** Documentos de la carpeta (README.md, CLAUDE.md, AGENTS.md), sin distinguir mayúsculas. */
async function docFiles(dir: string): Promise<{ name: string; path: string }[]> {
  let names: string[]
  try {
    names = (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name)
  } catch {
    return []
  }
  const out: { name: string; path: string }[] = []
  for (const doc of DOC_FILES) {
    const found = names.find((n) => n.toLowerCase() === doc.toLowerCase())
    if (found) out.push({ name: doc, path: join(dir, found) })
  }
  return out
}

async function detectIn(
  dir: string,
  sub: string,
  rootManager: PackageManager | null,
  platform: NodeJS.Platform
): Promise<FolderSuggestions> {
  const packages: DevServerSuggestion[] = []
  const docs: DevServerSuggestion[] = []
  const out: DevServerSuggestion[] = []
  const proposedScripts = new Set<string>()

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
      proposedScripts.add(name)
      packages.push({
        name: label(sub, name),
        command: scriptCommand(manager, name),
        cwd: sub,
        port: portFromScript(script),
        source: `package.json · ${manager}`
      })
    }
  }

  for (const doc of await docFiles(dir)) {
    const text = await readHead(doc.path)
    if (!text) continue
    for (const found of parseDocCommands(text, platform)) {
      // `npm run dev` documentado y `pnpm dev` de package.json son el mismo servidor.
      const script = packageScriptKey(found.command)
      if (script && proposedScripts.has(script)) continue
      docs.push({ name: label(sub, found.name), command: found.command, cwd: sub, port: found.port, source: doc.name })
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
  return { packages, docs, others: out }
}

/**
 * Propuestas de la raíz y de las subcarpetas de primer nivel (máx. 30, sin ocultas ni de build), en este
 * orden: package.json, comandos documentados, compose/Makefile/manage.py y apps Python por código.
 * Solo lee archivos: nunca ejecuta nada del repo.
 */
export async function detectServers(
  projectPath: string,
  platform: NodeJS.Platform = process.platform
): Promise<DevServerSuggestion[]> {
  const rootManager = await lockfileManager(projectPath)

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
  const folders = [await detectIn(projectPath, '', rootManager, platform)]
  for (const name of names) folders.push(await detectIn(join(projectPath, name), name, rootManager, platform))

  const python: DevServerSuggestion[] = (await detectPythonApps(projectPath, platform)).map((app) => ({
    name: app.name,
    command: app.command,
    cwd: '',
    port: app.port,
    source: `${app.file} · ${PYTHON_SOURCES[app.kind]}`
  }))

  const ordered = [
    ...folders.flatMap((f) => f.packages),
    ...folders.flatMap((f) => f.docs),
    ...folders.flatMap((f) => f.others),
    ...python
  ]
  // Sin repetidos (misma carpeta y mismo comando): se queda el primero, que es el de más prioridad.
  const seen = new Set<string>()
  return ordered.filter((s) => {
    const key = `${s.cwd}\u0000${s.command}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
