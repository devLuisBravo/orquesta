// Path actual de Windows leído del registro. El anfitrión puede vivir días: si después se instala algo
// (p. ej. Claude Code) y el instalador toca el Path de usuario, el entorno heredado no lo ve. Lo usa el anfitrión al
// volver a buscar `claude` (`claudeRecheck`).
//
// Se lee con PowerShell (`[Environment]::GetEnvironmentVariable('Path', 'Machine' | 'User')`, que ya expande
// `REG_EXPAND_SZ`) y el valor sale en base64 de UTF-8: la salida es ASCII puro y no depende de la página de códigos
// de la consola. `reg.exe` escribe en la página OEM (850 en un Windows en español) y una ruta con tildes
// (`C:\Users\José\…`) llegaría estropeada. Si PowerShell falla (bloqueado por directiva, no responde), se lee con
// `reg.exe` como respaldo: vale para las rutas sin caracteres fuera de ASCII.

import { defaultExec, mergePaths, pathKey } from './shellEnv'
import type { Env, ExecFn } from './shellEnv'

const REG_TIMEOUT_MS = 5000
const POWERSHELL_TIMEOUT_MS = 10_000
const USER_KEY = 'HKCU\\Environment'
const SYSTEM_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'

export interface RegValue {
  type: 'REG_SZ' | 'REG_EXPAND_SZ'
  data: string
}

/** El `Path` de sistema y de usuario (ya expandidos); null si no hay valor. */
export interface RegistryPaths {
  system: string | null
  user: string | null
}

/**
 * Parsea la salida de `reg query <clave> /v <nombre>`. Formato real (separadores de 4 espacios):
 * línea en blanco, la clave, `    Path    REG_EXPAND_SZ    valor` y otra línea en blanco.
 * Devuelve null si no hay una línea de ese valor con un tipo de cadena.
 */
export function parseRegQuery(stdout: string, name: string): RegValue | null {
  for (const raw of stdout.split('\n')) {
    const line = raw.replace(/\r$/, '')
    const m = /^\s+(.+?) {4}(REG_SZ|REG_EXPAND_SZ)(?: {4}(.*))?$/.exec(line)
    if (!m || m[1]!.toLowerCase() !== name.toLowerCase()) continue
    return { type: m[2] as RegValue['type'], data: m[3] ?? '' }
  }
  return null
}

/** Expande `%VAR%` con `env` sin distinguir mayúsculas. Las variables desconocidas se dejan tal cual. */
export function expandEnvVars(value: string, env: Env): string {
  const lower = new Map<string, string>()
  for (const [k, v] of Object.entries(env)) lower.set(k.toLowerCase(), v)
  return value.replace(/%([^%]+)%/g, (whole, name: string) => lower.get(name.toLowerCase()) ?? whole)
}

function systemRoot(env: Env): string {
  const root = expandEnvVars('%SystemRoot%', env)
  return root === '%SystemRoot%' ? 'C:\\Windows' : root
}

function regExe(env: Env): string {
  return `${systemRoot(env)}\\System32\\reg.exe`
}

function powershellExe(env: Env): string {
  return `${systemRoot(env)}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
}

/**
 * Script de PowerShell: una línea por ámbito, `Machine:<base64>` y `User:<base64>` (UTF-8), o `-` si no hay valor.
 * Va con `-EncodedCommand` (UTF-16LE en base64): sin comillas que escapar en la línea de órdenes.
 */
export const POWERSHELL_PATH_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "foreach ($scope in 'Machine', 'User') {",
  "  $value = [Environment]::GetEnvironmentVariable('Path', $scope)",
  "  if ($null -eq $value) { $encoded = '-' } else { $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value)) }",
  "  [Console]::Out.WriteLine($scope + ':' + $encoded)",
  '}'
].join('\n')

/** Parsea la salida de `POWERSHELL_PATH_SCRIPT`. null si falta alguna de las dos líneas o no se entiende. */
export function parsePowerShellPaths(stdout: string): RegistryPaths | null {
  const found: Partial<Record<'Machine' | 'User', string | null>> = {}
  for (const raw of stdout.split('\n')) {
    const m = /^(Machine|User):(-|[A-Za-z0-9+/]*={0,2})$/.exec(raw.trim())
    if (!m) continue
    found[m[1] as 'Machine' | 'User'] = m[2] === '-' ? null : Buffer.from(m[2]!, 'base64').toString('utf8')
  }
  if (found.Machine === undefined || found.User === undefined) return null
  return { system: found.Machine, user: found.User }
}

/** El `Path` de sistema y de usuario con PowerShell (ya expandidos). Lanza si falla o la salida no se entiende. */
export async function readPathsWithPowerShell(env: Env, exec: ExecFn = defaultExec): Promise<RegistryPaths> {
  const encoded = Buffer.from(POWERSHELL_PATH_SCRIPT, 'utf16le').toString('base64')
  const stdout = await exec(
    powershellExe(env),
    ['-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand', encoded],
    { timeout: POWERSHELL_TIMEOUT_MS, env }
  )
  const paths = parsePowerShellPaths(stdout)
  if (!paths) throw new Error('salida de PowerShell no reconocida')
  return paths
}

/** Lee el `Path` de una clave del registro con `reg.exe`. Lanza si `reg` falla o la salida no se entiende. */
export async function readRegPath(
  key: string,
  env: Env,
  exec: ExecFn = defaultExec
): Promise<string> {
  const stdout = await exec(regExe(env), ['query', key, '/v', 'Path'], { timeout: REG_TIMEOUT_MS, env })
  const value = parseRegQuery(stdout, 'Path')
  if (!value) throw new Error(`salida de reg no reconocida para ${key}`)
  return value.type === 'REG_EXPAND_SZ' ? expandEnvVars(value.data, env) : value.data
}

/** Como `readRegPath`, pero «valor ausente» (reg sale con código 1) da null en vez de fallo. */
async function readOptional(key: string, env: Env, exec: ExecFn): Promise<string | null> {
  try {
    return await readRegPath(key, env, exec)
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 1) return null
    throw error
  }
}

/** El `Path` de sistema y de usuario con `reg.exe` (respaldo: su salida va en la página OEM). */
async function readPathsWithReg(env: Env, exec: ExecFn): Promise<RegistryPaths> {
  return { system: await readOptional(SYSTEM_KEY, env, exec), user: await readOptional(USER_KEY, env, exec) }
}

/**
 * Entorno con el Path al día: primero el del sistema y luego el del usuario (como al abrir sesión), mezclado
 * con el actual del proceso (lo del registro primero, sin repetidos). Se lee con PowerShell y, si falla, con `reg`.
 * Nunca lanza: si los dos fallan o no se entienden, devuelve `env` sin tocar. Fuera de Windows devuelve `env` tal
 * cual.
 */
export async function refreshWindowsPath(
  env: Env,
  exec: ExecFn = defaultExec,
  platform: NodeJS.Platform = process.platform
): Promise<Env> {
  if (platform !== 'win32') return env
  try {
    let paths: RegistryPaths
    try {
      paths = await readPathsWithPowerShell(env, exec)
    } catch (error) {
      console.warn('[windowsPath] No se pudo leer el Path con PowerShell; se usa reg.exe:', error)
      paths = await readPathsWithReg(env, exec)
    }
    const registry = [paths.system, paths.user].filter((p): p is string => !!p).join(';')
    if (registry === '') return env
    const key = pathKey(env)
    return { ...env, [key]: mergePaths(registry, env[key], ';') }
  } catch (error) {
    console.warn('[windowsPath] No se pudo releer el Path del registro:', error)
    return env
  }
}
