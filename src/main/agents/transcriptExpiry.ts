// Cuándo caduca la conversación de un dormido. Claude Code borra, al arrancar, los transcripts más viejos que
// `cleanupPeriodDays` (por defecto 30, mínimo 1; la edad es la de la última modificación del archivo).
// Solo lectura: nunca se escribe en la carpeta de la cuenta.

import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'jsonc-parser'
import type { AgentExpiry, AgentRecord } from '@shared/types'

export const DEFAULT_CLEANUP_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

/** `cleanupPeriodDays` de un `settings.json` (JSONC tolerante); 30 si falta o no es un entero >= 1. */
export function parseCleanupDays(text: string): number {
  const value = (parse(text, [], { allowTrailingComma: true, disallowComments: false }) as unknown) ?? null
  const days = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['cleanupPeriodDays'] : null
  return typeof days === 'number' && Number.isInteger(days) && days >= 1 ? days : DEFAULT_CLEANUP_DAYS
}

/** Carpeta que usa Claude Code para un cwd: todo lo que no es letra o número, a `-`. */
export function encodeProjectDir(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

async function mtimeMs(file: string): Promise<number | null> {
  try {
    return (await fs.stat(file)).mtimeMs
  } catch {
    return null
  }
}

/** Fecha de modificación del transcript de la sesión, o null si no existe. */
async function transcriptMtime(projectsDir: string, record: AgentRecord): Promise<number | null> {
  const sessionId = record.currentSessionId ?? record.id
  const file = `${sessionId}.jsonl`
  const cwd = record.worktree?.path ?? record.projectPath
  const direct = await mtimeMs(join(projectsDir, encodeProjectDir(cwd), file))
  if (direct !== null) return direct
  // Rutas muy largas u otras codificaciones: se busca el archivo por su nombre (el id es único).
  let dirs: string[]
  try {
    dirs = await fs.readdir(projectsDir)
  } catch {
    return null
  }
  for (const dir of dirs) {
    const found = await mtimeMs(join(projectsDir, dir, file))
    if (found !== null) return found
  }
  return null
}

/**
 * Caducidad de un dormido. `configDir`: carpeta de configuración de su cuenta (null si la cuenta ya no
 * existe: no se sabe nada). null si no se pudo calcular.
 */
export async function expiryOf(record: AgentRecord, configDir: string | null): Promise<AgentExpiry | null> {
  if (configDir === null) return null
  const modified = await transcriptMtime(join(configDir, 'projects'), record)
  if (modified === null) return { gone: true }
  let days = DEFAULT_CLEANUP_DAYS
  try {
    days = parseCleanupDays(await fs.readFile(join(configDir, 'settings.json'), 'utf8'))
  } catch {
    // Sin settings.json (o ilegible): el valor por defecto.
  }
  return { gone: false, expiresAt: new Date(modified + days * DAY_MS).toISOString() }
}
