// PATH de la shell de login (mac/linux). En Windows, el entorno del proceso ya trae el PATH bueno.

import { execFile } from 'node:child_process'

export const ENV_MARKER_START = '__ORQUESTA_PATH_START__'
export const ENV_MARKER_END = '__ORQUESTA_PATH_END__'
const SHELL_TIMEOUT_MS = 5000

export type Env = Record<string, string>

/** `$SHELL -ilc` imprime cosas de los rc (banners, avisos): nos quedamos con lo que hay entre marcadores. */
export function parseShellPathOutput(stdout: string): string | null {
  const start = stdout.lastIndexOf(ENV_MARKER_START)
  if (start === -1) return null
  const from = start + ENV_MARKER_START.length
  const end = stdout.indexOf(ENV_MARKER_END, from)
  if (end === -1) return null
  const value = stdout.slice(from, end).trim()
  return value === '' ? null : value
}

/** Copia de `process.env` sin valores undefined. */
export function cleanEnv(env: NodeJS.ProcessEnv): Env {
  const out: Env = {}
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string') out[k] = v
  return out
}

/** Nombre de la clave PATH tal como viene (en Windows suele ser `Path`). */
export function pathKey(env: Env): string {
  return Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
}

/**
 * Une dos PATH: primero las entradas de `primary` en su orden y, al final, las de `inherited` que no estén ya.
 * Sin entradas vacías ni repetidas (exactas). `delimiter` es el separador de PATH de la plataforma.
 */
export function mergePaths(primary: string, inherited: string | undefined, delimiter: string): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of [...primary.split(delimiter), ...(inherited ?? '').split(delimiter)]) {
    if (entry === '' || seen.has(entry)) continue
    seen.add(entry)
    out.push(entry)
  }
  return out.join(delimiter)
}

export type ExecFn = (
  file: string,
  args: string[],
  options: { timeout: number; env: Env }
) => Promise<string>

export const defaultExec: ExecFn = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: options.timeout, env: options.env, encoding: 'utf8', windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout))
    )
  })

/**
 * Entorno para lanzar `claude` y `git`. En mac/linux pone primero el PATH de la shell de login (las apps
 * lanzadas desde el Dock heredan un PATH mínimo) y añade al final las entradas del PATH heredado que
 * falten, para no perder las del proceso que nos lanzó. Si la shell falla, se queda con el actual.
 */
export async function resolveShellEnv(
  platform: NodeJS.Platform = process.platform,
  baseEnv: NodeJS.ProcessEnv = process.env,
  exec: ExecFn = defaultExec
): Promise<Env> {
  const env = cleanEnv(baseEnv)
  if (platform === 'win32') return env

  const shell = env['SHELL'] || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash')
  const script = `printf '%s%s%s' '${ENV_MARKER_START}' "$PATH" '${ENV_MARKER_END}'`
  try {
    const stdout = await exec(shell, ['-ilc', script], { timeout: SHELL_TIMEOUT_MS, env })
    const path = parseShellPathOutput(stdout)
    if (path) {
      const key = pathKey(env)
      env[key] = mergePaths(path, env[key], ':')
    }
  } catch (error) {
    console.warn('[shellEnv] No se pudo leer el PATH de la shell de login:', error)
  }
  return env
}
