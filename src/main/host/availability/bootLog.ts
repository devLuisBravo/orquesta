// Registro de arranques del anfitrión: `<userData>/logs/boots.jsonl`, una línea `{ boot, host }` (epoch ms) la primera
// vez que arranca el anfitrión tras cada arranque de Windows. Así la disponibilidad sabe si el anfitrión volvió tras
// cada reinicio y cuánto tardó. Pequeño: se queda con las últimas `BOOT_LOG_MAX` líneas. Nunca lanza.

import { promises as fs } from 'node:fs'
import { uptime } from 'node:os'
import { join } from 'node:path'
import { writeFileAtomic } from '../../store/appStore'
import { HOST_LOG_DIR } from '../hostLog'
import { parseHostStarts, SAME_BOOT_MS } from './parse'
import type { HostStart } from './parse'

export const BOOT_LOG_FILE = 'boots.jsonl'
export const BOOT_LOG_MAX = 200

export function bootLogPath(userDataDir: string): string {
  return join(userDataDir, HOST_LOG_DIR, BOOT_LOG_FILE)
}

/** Lo que hay apuntado; vacío si no hay archivo o no se entiende. */
export async function readHostStarts(userDataDir: string): Promise<HostStart[]> {
  try {
    return parseHostStarts(await fs.readFile(bootLogPath(userDataDir), 'utf8'))
  } catch {
    return []
  }
}

export interface RecordHostStartOptions {
  now?: () => number
  /** Segundos desde que arrancó el sistema (`os.uptime`). */
  uptime?: () => number
}

/** Apunta este arranque del anfitrión si es el primero desde que arrancó Windows. Da lo apuntado. */
export async function recordHostStart(userDataDir: string, options: RecordHostStartOptions = {}): Promise<HostStart | null> {
  try {
    const host = (options.now ?? Date.now)()
    const boot = Math.round(host - (options.uptime ?? uptime)() * 1000)
    const starts = await readHostStarts(userDataDir)
    if (starts.some((s) => Math.abs(s.boot - boot) <= SAME_BOOT_MS)) return null
    const entry = { boot, host }
    const kept = [...starts, entry].slice(-BOOT_LOG_MAX)
    await fs.mkdir(join(userDataDir, HOST_LOG_DIR), { recursive: true })
    await writeFileAtomic(bootLogPath(userDataDir), kept.map((s) => JSON.stringify(s)).join('\n') + '\n')
    return entry
  } catch (error) {
    console.warn('[disponibilidad] No se pudo apuntar el arranque del anfitrión:', error instanceof Error ? error.message : error)
    return null
  }
}
