// Archivos y argumentos del `claude` oculto del dictado local (`dictation.ts`). Puro salvo `writeDictationFiles`.
//
// Su `--settings` lleva el dictado en modo `tap`, el idioma y un único hook: `UserPromptSubmit` por http a la ruta del
// dictado (`dictationHook.ts`), que siempre bloquea el prompt. Con `onFailure: 'block'`, si el servidor no responde o
// falla, Claude Code también lo bloquea: lo dictado nunca llega al modelo. Sin status line ni los hooks de los agentes.

import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { DICTATION_MIN_CLAUDE } from '@shared/dictation'
import { writeFileAtomic } from '../store/appStore'
import { HOOK_HOST } from '../hooks/hookServer'

/** Carpeta del dictado dentro de la de datos: su `--settings` y su carpeta de trabajo (vacía). */
export const DICTATION_DIR = 'dictation'
export const DICTATION_SETTINGS_FILE = 'settings.json'
export const DICTATION_CWD = 'cwd'
/** Variable con el token del hook (solo en el entorno de la sesión oculta; nunca en el archivo). */
export const DICTATION_TOKEN_ENV = 'ORQUESTA_DICTATION_TOKEN'
/** Ruta del hook en el servidor del dictado. */
export const DICTATION_HOOK_PATH = '/dictation/UserPromptSubmit'
/** `timeout` del hook (s): el servidor responde al momento; si no, `onFailure` bloquea. */
export const DICTATION_HOOK_TIMEOUT_S = 10
/** Red de seguridad si algo llegara al modelo: el más barato y sin herramientas. */
export const DICTATION_MODEL = 'haiku'

export interface DictationSettingsInput {
  port: number
  /** Ajuste `language` de Claude Code (idioma del dictado). null = el suyo (inglés si no hay). */
  voiceLanguage: string | null
}

/** Objeto del `--settings` de la sesión oculta. */
export function buildDictationSettings(input: DictationSettingsInput): Record<string, unknown> {
  const settings: Record<string, unknown> = {
    voice: { enabled: true, mode: 'tap' },
    hooks: {
      UserPromptSubmit: [
        {
          hooks: [
            {
              type: 'http',
              url: `http://${HOOK_HOST}:${input.port}${DICTATION_HOOK_PATH}`,
              timeout: DICTATION_HOOK_TIMEOUT_S,
              headers: { Authorization: `Bearer $${DICTATION_TOKEN_ENV}` },
              allowedEnvVars: [DICTATION_TOKEN_ENV],
              onFailure: 'block'
            }
          ]
        }
      ]
    }
  }
  if (input.voiceLanguage) settings['language'] = input.voiceLanguage
  return settings
}

/**
 * Argumentos de `claude`: el `--settings` del dictado, el modelo más barato, sin herramientas, sin servidores MCP y sin
 * comandos (nada de lo del usuario se carga en la sesión oculta).
 */
export function buildDictationArgs(settingsPath: string): string[] {
  return [
    '--settings',
    settingsPath,
    '--model',
    DICTATION_MODEL,
    '--tools',
    '',
    '--strict-mcp-config',
    '--disable-slash-commands'
  ]
}

/** `2.1.346 (Claude Code)` → [2, 1, 346]; null si no se entiende. */
export function parseClaudeVersion(version: string | null): [number, number, number] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(version ?? '')
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/**
 * ¿Sirve esta versión de `claude` para el dictado (`onFailure`, desde `DICTATION_MIN_CLAUDE`)? Una versión que no se
 * entiende se da por buena: las de hoy lo son, y sin `onFailure` el hook sigue bloqueando cuando responde.
 */
export function supportsDictation(version: string | null): boolean {
  const v = parseClaudeVersion(version)
  const min = parseClaudeVersion(DICTATION_MIN_CLAUDE) as [number, number, number]
  if (!v) return true
  for (let i = 0; i < 3; i++) {
    if ((v[i] as number) !== min[i]) return (v[i] as number) > min[i]
  }
  return true
}

export interface DictationFiles {
  settingsPath: string
  cwd: string
}

/** Escribe el `--settings` (atómico) y crea la carpeta de trabajo. */
export async function writeDictationFiles(userDataDir: string, input: DictationSettingsInput): Promise<DictationFiles> {
  const dir = join(userDataDir, DICTATION_DIR)
  const cwd = join(dir, DICTATION_CWD)
  await fs.mkdir(cwd, { recursive: true })
  const settingsPath = join(dir, DICTATION_SETTINGS_FILE)
  await writeFileAtomic(settingsPath, `${JSON.stringify(buildDictationSettings(input), null, 2)}\n`)
  return { settingsPath, cwd }
}
