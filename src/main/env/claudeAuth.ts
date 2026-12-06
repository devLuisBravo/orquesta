// `claude auth status`: solo datos de cuenta (sesión, método, email, plan, organización).
// Nunca se leen ni se guardan credenciales, y la salida no se registra en ningún log.

import { execFile } from 'node:child_process'
import type { ClaudeAuthStatus } from '@shared/types'
import { buildExecCommand } from '../agents/buildArgs'
import type { Env } from './shellEnv'

export const AUTH_TIMEOUT_MS = 10_000
const MAX_FIELD = 200

export const UNKNOWN_AUTH: ClaudeAuthStatus = { loggedIn: null, method: null, email: null, plan: null, orgName: null }

/** Como `RunFn`, pero devuelve el stdout aunque el código de salida no sea 0 (sin sesión sale con 1). */
export type CaptureFn = (
  file: string,
  args: string[],
  options: { env: Env; timeout: number; verbatim: boolean }
) => Promise<string>

export const execCapture: CaptureFn = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        env: options.env,
        timeout: options.timeout,
        encoding: 'utf8',
        windowsHide: true,
        windowsVerbatimArguments: options.verbatim,
        maxBuffer: 1024 * 1024
      },
      (error, stdout) => {
        // Código de salida distinto de 0 (número): el JSON sigue en stdout. Tiempo agotado o sin binario: fallo.
        if (error && (typeof error.code !== 'number' || error.killed || !stdout)) {
          reject(new Error('claude auth status falló'))
          return
        }
        resolve(stdout)
      }
    )
  })

function field(o: Record<string, unknown>, key: string): string | null {
  const v = o[key]
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t === '' || t.length > MAX_FIELD ? null : t
}

/** Interpreta la salida JSON; ignora el resto de campos. Sin JSON reconocible, todo a null. */
export function parseAuthStatus(stdout: string): ClaudeAuthStatus {
  const start = stdout.indexOf('{')
  const end = stdout.lastIndexOf('}')
  if (start === -1 || end <= start) return { ...UNKNOWN_AUTH }
  let obj: unknown
  try {
    obj = JSON.parse(stdout.slice(start, end + 1))
  } catch {
    return { ...UNKNOWN_AUTH }
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return { ...UNKNOWN_AUTH }
  const o = obj as Record<string, unknown>
  const loggedIn = typeof o['loggedIn'] === 'boolean' ? o['loggedIn'] : null
  return {
    loggedIn,
    method: field(o, 'authMethod'),
    email: field(o, 'email'),
    plan: field(o, 'subscriptionType'),
    orgName: field(o, 'orgName')
  }
}

export async function claudeAuthStatus(
  claudePath: string | null,
  env: Env,
  platform: NodeJS.Platform = process.platform,
  capture: CaptureFn = execCapture
): Promise<ClaudeAuthStatus> {
  if (!claudePath) return { ...UNKNOWN_AUTH }
  const cmd = buildExecCommand(claudePath, ['auth', 'status'], platform, env['ComSpec'] ?? env['COMSPEC'])
  try {
    const stdout = await capture(cmd.file, cmd.args, { env, timeout: AUTH_TIMEOUT_MS, verbatim: cmd.verbatim })
    return parseAuthStatus(stdout)
  } catch {
    return { ...UNKNOWN_AUTH }
  }
}

export const LOGOUT_TIMEOUT_MS = 15_000

/**
 * `claude auth logout` con el entorno de una cuenta (su `CLAUDE_CONFIG_DIR`). Claude borra su propia
 * sesión; Orquesta no toca credenciales. Lanza (en español) si no se pudo.
 */
export async function claudeAuthLogout(
  claudePath: string | null,
  env: Env,
  platform: NodeJS.Platform = process.platform,
  capture: CaptureFn = execCapture
): Promise<void> {
  if (!claudePath) throw new Error('No se encontró el ejecutable de claude.')
  const cmd = buildExecCommand(claudePath, ['auth', 'logout'], platform, env['ComSpec'] ?? env['COMSPEC'])
  try {
    await capture(cmd.file, cmd.args, { env, timeout: LOGOUT_TIMEOUT_MS, verbatim: cmd.verbatim })
  } catch {
    throw new Error('No se pudo cerrar la sesión de esa cuenta (claude auth logout falló).')
  }
}
