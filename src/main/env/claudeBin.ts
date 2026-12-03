// Localiza el ejecutable de `claude` y su versión.

import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { buildExecCommand } from '../agents/buildArgs'
import type { Env } from './shellEnv'

const LOOKUP_TIMEOUT_MS = 5000
const VERSION_TIMEOUT_MS = 10000

/**
 * Elige entre las líneas de `where claude`: primero `.exe`, luego `.cmd`/`.bat`.
 * Se ignoran los scripts sin extensión (son para bash y Windows no los ejecuta).
 */
export function pickWindowsClaude(whereOutput: string): string | null {
  const lines = whereOutput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  return (
    lines.find((l) => /\.exe$/i.test(l)) ??
    lines.find((l) => /\.cmd$/i.test(l)) ??
    lines.find((l) => /\.bat$/i.test(l)) ??
    null
  )
}

/** Primera línea absoluta de `which claude`. */
export function pickUnixClaude(whichOutput: string): string | null {
  const line = whichOutput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.startsWith('/'))
  return line ?? null
}

export type RunFn = (
  file: string,
  args: string[],
  options: { env: Env; timeout: number; verbatim?: boolean }
) => Promise<string>

const defaultRun: RunFn = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        env: options.env,
        timeout: options.timeout,
        encoding: 'utf8',
        windowsHide: true,
        windowsVerbatimArguments: options.verbatim ?? false
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout))
    )
  })

/** Dónde deja `claude` el instalador nativo (aunque el PATH de esta sesión aún no lo incluya). */
export function nativeInstallPath(home: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? win32.join(home, '.local', 'bin', 'claude.exe') : posix.join(home, '.local', 'bin', 'claude')
}

export interface FindClaudeFallback {
  home: string
  /** ¿Existe y es un archivo? */
  isFile(path: string): Promise<boolean>
}

const defaultFallback: FindClaudeFallback = {
  home: homedir(),
  isFile: async (path) => {
    try {
      return (await fs.stat(path)).isFile()
    } catch {
      return false
    }
  }
}

/** `where`/`which`; si falla o no da nada, `~/.local/bin/claude(.exe)`. */
export async function findClaude(
  env: Env,
  platform: NodeJS.Platform = process.platform,
  run: RunFn = defaultRun,
  fallback: FindClaudeFallback = defaultFallback
): Promise<string | null> {
  let found: string | null = null
  try {
    if (platform === 'win32') {
      found = pickWindowsClaude(await run('where.exe', ['claude'], { env, timeout: LOOKUP_TIMEOUT_MS }))
    } else {
      found = pickUnixClaude(await run('which', ['claude'], { env, timeout: LOOKUP_TIMEOUT_MS }))
    }
  } catch {
    // Sin where/which o sin resultado: se prueba la ruta del instalador nativo.
  }
  if (found) return found
  const native = nativeInstallPath(fallback.home, platform)
  return (await fallback.isFile(native)) ? native : null
}

/** `claude --version` → p. ej. "2.1.335 (Claude Code)". */
export async function claudeVersion(
  claudePath: string,
  env: Env,
  platform: NodeJS.Platform = process.platform,
  run: RunFn = defaultRun
): Promise<string | null> {
  const cmd = buildExecCommand(claudePath, ['--version'], platform, env['ComSpec'] ?? env['COMSPEC'])
  try {
    const out = await run(cmd.file, cmd.args, { env, timeout: VERSION_TIMEOUT_MS, verbatim: cmd.verbatim })
    const line = out.trim().split(/\r?\n/)[0]?.trim()
    return line ? line : null
  } catch {
    return null
  }
}
