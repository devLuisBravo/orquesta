// Modo orquestador de los agentes lanzados desde Orquesta: instrucciones y petición del resumen
// (`--append-system-prompt-file`) y límites de subagentes en el entorno del PTY. Nunca se escribe en los
// repos ni en `~/.claude`.

import * as nodeFs from 'node:fs'
import { join } from 'node:path'
import { SUMMARY_INSTRUCTION } from '@shared/types'
import type { AgentDefaults, AgentKind } from '@shared/types'
import type { Env } from '../env/shellEnv'

export const ORCHESTRATOR_INSTRUCTIONS_FILE = 'orchestrator-instructions.md'

const RENAME_RETRIES = 5
const RENAME_RETRY_DELAY_MS = 20

/** Variables de entorno del modo orquestador; las null no se ponen. Un `env` del settings del repo manda. */
export function orchestratorEnv(defaults: AgentDefaults): Env {
  const env: Env = {}
  if (defaults.maxConcurrentSubagents !== null) {
    env['CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS'] = String(defaults.maxConcurrentSubagents)
  }
  if (defaults.maxSpawnDepth !== null) env['CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH'] = String(defaults.maxSpawnDepth)
  if (defaults.subagentModel !== null) env['CLAUDE_CODE_SUBAGENT_MODEL'] = defaults.subagentModel
  return env
}

/** ¿Se pasan las instrucciones? No con `--agent` (el `orquestador.md` del repo manda) ni si están vacías. */
export function wantsInstructions(kind: AgentKind, defaults: AgentDefaults): boolean {
  return kind !== 'orchestrator' && defaults.instructions.trim() !== ''
}

/**
 * Texto de `--append-system-prompt-file`: las instrucciones de orquestador (con el modo encendido y sin
 * `--agent`) y la petición del resumen (si `summary`), separadas por una línea en blanco. '' = no se pasa.
 */
export function appendedSystemPrompt(kind: AgentKind, orchestrate: boolean, defaults: AgentDefaults): string {
  const parts: string[] = []
  if (orchestrate && wantsInstructions(kind, defaults)) parts.push(defaults.instructions.trim())
  if (defaults.summary) parts.push(SUMMARY_INSTRUCTION)
  return parts.join('\n\n')
}

/** Añade `extra` a `env`; quita antes la misma clave con otra capitalización (en Windows es la misma variable). */
export function mergeEnv(env: Env, extra: Env): Env {
  for (const [key, value] of Object.entries(extra)) {
    const upper = key.toUpperCase()
    for (const k of Object.keys(env)) if (k !== key && k.toUpperCase() === upper) delete env[k]
    env[key] = value
  }
  return env
}

/** Lo que usa `InstructionsFile` del sistema de archivos (síncrono: el lanzamiento del PTY lo es). */
export interface InstructionsFs {
  readFileSync(path: string, encoding: 'utf8'): string
  writeFileSync(path: string, data: string, encoding: 'utf8'): void
  renameSync(from: string, to: string): void
  rmSync(path: string, options: { force: boolean }): void
  mkdirSync(path: string, options: { recursive: boolean }): void
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function isRetryable(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

/**
 * `<userData>/orchestrator-instructions.md`: se escribe de forma atómica y solo si cambió. Es un archivo
 * pequeño y raro de cambiar, así que la escritura síncrona no se nota.
 */
export class InstructionsFile {
  readonly path: string
  /** Contenido que ya está en disco (null = aún no se sabe). */
  private written: string | null = null

  constructor(
    private readonly dir: string,
    private readonly fs: InstructionsFs = nodeFs
  ) {
    this.path = join(dir, ORCHESTRATOR_INSTRUCTIONS_FILE)
  }

  /** Deja `text` en el archivo y devuelve su ruta; null si no se pudo escribir (el agente se lanza sin él). */
  ensure(text: string): string | null {
    if (this.written === null) {
      try {
        this.written = this.fs.readFileSync(this.path, 'utf8')
      } catch {
        this.written = null
      }
    }
    if (this.written === text) return this.path
    try {
      this.fs.mkdirSync(this.dir, { recursive: true })
      this.writeAtomic(text)
      this.written = text
      return this.path
    } catch (error) {
      console.error('[agents] No se pudieron escribir las instrucciones de orquestador:', error)
      this.written = null
      return null
    }
  }

  private writeAtomic(text: string): void {
    const tmp = `${this.path}.tmp-${process.pid}-${Date.now()}`
    this.fs.writeFileSync(tmp, text, 'utf8')
    for (let attempt = 0; ; attempt++) {
      try {
        this.fs.renameSync(tmp, this.path)
        return
      } catch (error) {
        if (attempt < RENAME_RETRIES && isRetryable(error)) {
          sleepSync(RENAME_RETRY_DELAY_MS * (attempt + 1))
          continue
        }
        try {
          this.fs.rmSync(tmp, { force: true })
        } catch {
          // Se ignora: el error que importa es el del rename.
        }
        throw error
      }
    }
  }
}
