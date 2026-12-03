// Apps Python sin documentar: FastAPI, Flask y Streamlit, buscando en los `.py` del proyecto.
// Solo se lee el texto de los archivos; nunca se importa ni se ejecuta nada.

import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { venvPython } from './docCommands'

/** Carpetas de entornos, dependencias, tests y worktrees (`.claude`): no son la app. */
const EXCLUDED_DIRS = new Set(['.venv', 'venv', 'env', '.claude', 'node_modules', 'tests', 'site-packages', '__pycache__'])
/** Profundidad de carpetas bajo la raíz (`motor/web/app.py` está a 2). */
const MAX_DIR_DEPTH = 3
const MAX_PY_FILES = 400
const MAX_PY_BYTES = 256 * 1024
const MAX_PYTHON_APPS = 5

export interface PythonApp {
  name: string
  command: string
  port: number
  /** Archivo donde se detectó, relativo y con `/`. */
  file: string
  kind: 'fastapi' | 'flask' | 'streamlit'
}

const FASTAPI_RE = /^[ \t]*([A-Za-z_]\w*)[ \t]*(?::[^=\n]+)?=[ \t]*(?:fastapi\.)?FastAPI\(/m
const FLASK_RE = /\bFlask\(\s*__name__/
const STREAMLIT_RE = /^[ \t]*(?:import\s+streamlit\b|from\s+streamlit\b)/m

async function dirExists(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** Python del entorno virtual del proyecto (`.venv` o `venv`) o, si no hay, `python`. */
export async function projectPython(projectPath: string, platform: NodeJS.Platform): Promise<string> {
  for (const dir of ['.venv', 'venv']) {
    if (await dirExists(join(projectPath, dir))) return venvPython(dir, platform)
  }
  return 'python'
}

/** `motor/web/app.py` → `motor.web.app`; `pkg/__init__.py` → `pkg`. null si no es importable. */
export function moduleName(relFile: string): string | null {
  const parts = relFile.replace(/\.py$/i, '').split('/')
  if (parts[parts.length - 1] === '__init__') parts.pop()
  if (parts.length === 0 || parts.some((p) => !/^[A-Za-z_]\w*$/.test(p))) return null
  if (parts[parts.length - 1] === '__main__') return null
  return parts.join('.')
}

async function listPyFiles(root: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const e of entries) {
      if (out.length >= MAX_PY_FILES) return
      if (e.isFile() && /\.py$/i.test(e.name)) out.push(rel ? `${rel}/${e.name}` : e.name)
    }
    if (depth >= MAX_DIR_DEPTH) return
    for (const e of entries) {
      if (out.length >= MAX_PY_FILES) return
      if (!e.isDirectory() || e.name.startsWith('.') || EXCLUDED_DIRS.has(e.name.toLowerCase())) continue
      await walk(join(dir, e.name), rel ? `${rel}/${e.name}` : e.name, depth + 1)
    }
  }
  await walk(root, '', 0)
  return out
}

async function readPy(path: string): Promise<string | null> {
  try {
    const stat = await fs.stat(path)
    if (!stat.isFile() || stat.size > MAX_PY_BYTES) return null
    return await fs.readFile(path, 'utf8')
  } catch {
    return null
  }
}

export async function detectPythonApps(projectPath: string, platform: NodeJS.Platform): Promise<PythonApp[]> {
  const files = await listPyFiles(projectPath)
  if (files.length === 0) return []
  const python = await projectPython(projectPath, platform)
  const apps: PythonApp[] = []
  for (const file of files) {
    if (apps.length >= MAX_PYTHON_APPS) break
    const text = await readPy(join(projectPath, ...file.split('/')))
    if (!text) continue
    const module = moduleName(file)

    const fastapi = FASTAPI_RE.exec(text)
    if (fastapi && module) {
      apps.push({
        name: `uvicorn ${module}`,
        command: `${python} -m uvicorn ${module}:${fastapi[1] as string} --reload`,
        port: 8000,
        file,
        kind: 'fastapi'
      })
      continue
    }
    if (FLASK_RE.test(text) && module) {
      apps.push({ name: `flask ${module}`, command: `${python} -m flask --app ${module} run --debug`, port: 5000, file, kind: 'flask' })
      continue
    }
    if (!file.includes('/') && STREAMLIT_RE.test(text)) {
      const arg = /\s/.test(file) ? `"${file}"` : file
      apps.push({ name: `streamlit ${file}`, command: `${python} -m streamlit run ${arg}`, port: 8501, file, kind: 'streamlit' })
    }
  }
  return apps
}
