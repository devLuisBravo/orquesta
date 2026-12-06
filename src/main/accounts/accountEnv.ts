// Entorno y carpetas de las cuentas. Puro (sin Electron): cada cuenta es una carpeta de configuración de
// Claude Code (`CLAUDE_CONFIG_DIR`); la cuenta 1 es el entorno heredado tal cual.

import { homedir } from 'node:os'
import { join } from 'node:path'
import { AUTH_OVERRIDE_VARS } from '@shared/types'
import type { AuthOverrideVar } from '@shared/types'
import type { Env } from '../env/shellEnv'

export const CONFIG_DIR_VAR = 'CLAUDE_CONFIG_DIR'

/** En Windows las variables no distinguen mayúsculas: `Claude_Config_Dir` es la misma. */
function sameVar(key: string, name: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? key.toUpperCase() === name : key === name
}

function readVar(env: Env, name: string, platform: NodeJS.Platform): string | undefined {
  const key = Object.keys(env).find((k) => sameVar(k, name, platform))
  return key === undefined ? undefined : env[key]
}

/** Carpeta de configuración de la cuenta 1: `CLAUDE_CONFIG_DIR` del entorno heredado o `~/.claude`. */
export function inheritedConfigDir(env: Env, home: string = homedir(), platform: NodeJS.Platform = process.platform): string {
  const dir = readVar(env, CONFIG_DIR_VAR, platform)?.trim()
  return dir ? dir : join(home, '.claude')
}

/**
 * Entorno de una cuenta. La 1 (`configDir: null`) recibe el heredado tal cual (con su `CLAUDE_CONFIG_DIR`, si
 * lo había). Las demás, el heredado con su propia carpeta en `CLAUDE_CONFIG_DIR` (sustituye a cualquier otro,
 * también a uno con otras mayúsculas en Windows, para no dejar dos).
 */
export function accountEnv(base: Env, configDir: string | null, platform: NodeJS.Platform = process.platform): Env {
  if (configDir === null) return { ...base }
  const env: Env = {}
  for (const [k, v] of Object.entries(base)) if (!sameVar(k, CONFIG_DIR_VAR, platform)) env[k] = v
  env[CONFIG_DIR_VAR] = configDir
  return env
}

/** Variables de la shell que ganan a cualquier inicio de sesión. Solo los nombres; vacías no cuentan. */
export function authOverrides(env: Env, platform: NodeJS.Platform = process.platform): AuthOverrideVar[] {
  return AUTH_OVERRIDE_VARS.filter((name) => (readVar(env, name, platform) ?? '').trim() !== '')
}

/** Versión mínima de Claude Code para varias cuentas en macOS (Llavero separado por carpeta). */
export const MIN_MULTI_ACCOUNT_VERSION_MAC: readonly [number, number, number] = [2, 1, 326]

/** «2.1.337 (Claude Code)» → [2, 1, 337]; null si no se entiende. */
export function parseClaudeVersion(text: string | null): [number, number, number] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text ?? '')
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

function lessThan(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x < y
  }
  return false
}

/**
 * En macOS, antes de la 2.1.326 todas las carpetas comparten la entrada del Llavero: iniciar sesión en otra
 * cuenta pisaría la de la 1. Devuelve el aviso (en español) o null. Sin versión conocida, null.
 */
export function multiAccountVersionWarning(platform: NodeJS.Platform, claudeVersion: string | null): string | null {
  if (platform !== 'darwin') return null
  const version = parseClaudeVersion(claudeVersion)
  if (!version || !lessThan(version, MIN_MULTI_ACCOUNT_VERSION_MAC)) return null
  const min = MIN_MULTI_ACCOUNT_VERSION_MAC.join('.')
  return `Para usar varias cuentas en macOS hace falta Claude Code ${min} o posterior (cada cuenta guarda su sesión aparte en el Llavero). Tienes la ${version.join('.')}: actualízalo (claude update) antes de añadir otra cuenta. La cuenta principal sigue funcionando.`
}
