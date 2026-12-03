// Archivos de sesión que se pasan a cada agente con `--settings`: hooks http y status line.
// Se regeneran en cada arranque (el puerto cambia). No contienen secretos: el token va por el entorno.

import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { Env } from '../env/shellEnv'
import { pathKey } from '../env/shellEnv'
import { writeFileAtomic } from '../store/appStore'
import { HOOK_EVENTS } from '../agents/activity'
import statuslineSource from './statusline.cjs?raw'
import { HOOK_HOST } from './hookServer'

export const SESSION_SETTINGS_FILE = 'claude-session-settings.json'
export const STATUSLINE_FILE = 'statusline.cjs'
export const HOOK_TIMEOUT_S = 5
export const TOKEN_ENV = 'ORQUESTA_TOKEN'
export const PORT_ENV = 'ORQUESTA_PORT'
export const AGENT_ENV = 'ORQUESTA_AGENT_ID'

export const STATUSLINE_SOURCE: string = statuslineSource

/**
 * Ruta entrecomillada para el `command` de la status line. En Windows, barras `/` y comillas dobles
 * (funciona igual en Git Bash y en cmd). En macOS/Linux, comillas simples: nada se expande dentro.
 */
export function quoteCommandPath(path: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') return `"${path.replace(/\\/g, '/')}"`
  return `'${path.replace(/'/g, `'\\''`)}'`
}

export interface SessionSettingsInput {
  port: number
  statusLineCommand: string
}

/** Objeto de `claude-session-settings.json`. */
export function buildSessionSettings(input: SessionSettingsInput): Record<string, unknown> {
  const hooks: Record<string, unknown> = {}
  for (const event of HOOK_EVENTS) {
    hooks[event] = [
      {
        hooks: [
          {
            type: 'http',
            url: `http://${HOOK_HOST}:${input.port}/hook/${event}`,
            timeout: HOOK_TIMEOUT_S,
            headers: {
              Authorization: `Bearer $${TOKEN_ENV}`,
              'X-Orquesta-Agent': `$${AGENT_ENV}`
            },
            allowedEnvVars: [TOKEN_ENV, AGENT_ENV]
          }
        ]
      }
    ]
  }
  return {
    hooks,
    statusLine: { type: 'command', command: input.statusLineCommand }
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isFile()
  } catch {
    return false
  }
}

/** `node` absoluto en el PATH resuelto, o null. */
export async function findNode(
  env: Env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => Promise<boolean> = isFile
): Promise<string | null> {
  const raw = env[pathKey(env)] ?? ''
  const sep = platform === 'win32' ? ';' : ':'
  const names = platform === 'win32' ? ['node.exe'] : ['node']
  for (const entry of raw.split(sep)) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1')
    if (!dir) continue
    if (platform !== 'win32' && !dir.startsWith('/')) continue
    if (platform === 'win32' && !/^([a-z]:[\\/]|\\\\)/i.test(dir)) continue
    for (const name of names) {
      const candidate = platform === 'win32' ? `${dir.replace(/[\\/]+$/, '')}\\${name}` : `${dir.replace(/\/+$/, '')}/${name}`
      if (await exists(candidate)) return candidate
    }
  }
  return null
}

export interface WriteSessionFilesInput {
  userDataDir: string
  port: number
  /** `node` absoluto; si es null se usa el envoltorio con Electron. */
  nodePath: string | null
  /** Ejecutable de Electron (`process.execPath`) para el envoltorio. */
  electronPath: string
  platform: NodeJS.Platform
}

export interface SessionFiles {
  settingsPath: string
  statusLinePath: string
  statusLineCommand: string
}

/** Envoltorio que ejecuta la status line con Electron en modo Node. */
function wrapperFor(platform: NodeJS.Platform, electronPath: string, scriptPath: string): { file: string; content: string } {
  if (platform === 'win32') {
    return {
      file: 'statusline.cmd',
      content: `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${electronPath}" "${scriptPath}"\r\n`
    }
  }
  const q = (p: string): string => `'${p.replace(/'/g, `'\\''`)}'`
  return {
    file: 'statusline.sh',
    content: `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${q(electronPath)} ${q(scriptPath)}\n`
  }
}

export async function writeSessionFiles(input: WriteSessionFilesInput): Promise<SessionFiles> {
  await fs.mkdir(input.userDataDir, { recursive: true })
  const statusLinePath = join(input.userDataDir, STATUSLINE_FILE)
  await writeFileAtomic(statusLinePath, STATUSLINE_SOURCE)

  let statusLineCommand: string
  if (input.nodePath) {
    statusLineCommand = `${quoteCommandPath(input.nodePath, input.platform)} ${quoteCommandPath(statusLinePath, input.platform)}`
  } else {
    const wrapper = wrapperFor(input.platform, input.electronPath, statusLinePath)
    const wrapperPath = join(input.userDataDir, wrapper.file)
    await writeFileAtomic(wrapperPath, wrapper.content)
    if (input.platform !== 'win32') await fs.chmod(wrapperPath, 0o755)
    statusLineCommand = quoteCommandPath(wrapperPath, input.platform)
  }

  const settingsPath = join(input.userDataDir, SESSION_SETTINGS_FILE)
  const settings = buildSessionSettings({ port: input.port, statusLineCommand })
  await writeFileAtomic(settingsPath, `${JSON.stringify(settings, null, 2)}\n`)
  return { settingsPath, statusLinePath, statusLineCommand }
}
