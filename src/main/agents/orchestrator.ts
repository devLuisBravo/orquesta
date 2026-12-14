// Modo orquestador de los agentes lanzados desde Orquesta: instrucciones y petición del resumen
// (`--append-system-prompt-file`), junto con los CLAUDE.md heredados que Claude Code no lee solo, y límites de
// subagentes en el entorno del PTY. Nunca se escribe en los repos ni en `~/.claude`.

import { createHash } from 'node:crypto'
import * as nodeFs from 'node:fs'
import { join } from 'node:path'
import { SUMMARY_INSTRUCTION } from '@shared/types'
import type { AgentDefaults, AgentKind } from '@shared/types'
import type { Env } from '../env/shellEnv'

/** Carpeta (dentro de la de datos) de los prompts añadidos sin cascada, uno por contenido (`InstructionsFile`). */
export const PROMPTS_DIR = 'prompts'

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

/** Instrucciones de encima (`CLAUDE.md` y `AGENTS.md`) que van en el prompt añadido (ver `cascade/resolve.ts`). */
export interface PromptInstructions {
  from: { kind: 'machine' } | { kind: 'space'; spaceId: string }
  /** Nombre del space; null en el equipo. */
  fromName: string | null
  text: string
}

/** Cabecera de cada bloque heredado: de dónde viene y que manda lo de abajo (es texto: no se sustituye). */
export function inheritedPromptSection(item: PromptInstructions): string {
  const title = item.from.kind === 'machine' ? 'Instrucciones del equipo' : `Instrucciones del space ${item.fromName ?? ''}`.trim()
  const note =
    item.from.kind === 'machine'
      ? 'Vienen de los ajustes del equipo en Orquesta. Si las instrucciones del repo o del space (AGENTS.md o CLAUDE.md) dicen otra cosa, mandan esas.'
      : 'Vienen de los ajustes del space en Orquesta. Si las instrucciones del repo (AGENTS.md o CLAUDE.md) dicen otra cosa, mandan esas.'
  return `# ${title}\n\n> ${note}\n\n${item.text.trim()}`
}

/**
 * Texto completo de `--append-system-prompt-file`: primero lo heredado (el CLAUDE.md del equipo y, para un repo de fuera
 * de la carpeta del space, el del space), cada uno con su cabecera; después lo de siempre (`appendedSystemPrompt`),
 * tras una línea `---`. Sin nada heredado, exactamente `own`. '' = no se pasa.
 */
export function composeSystemPrompt(inherited: readonly PromptInstructions[], own: string): string {
  const sections = inherited.filter((item) => item.text.trim() !== '').map(inheritedPromptSection)
  if (sections.length === 0) return own
  return own ? [...sections, '---', own].join('\n\n') : sections.join('\n\n')
}

/** Nombre por contenido de un prompt: los lanzamientos con el mismo texto comparten archivo y nunca se pisan. */
export function promptFileName(text: string): string {
  return `${createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)}.md`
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
 * Prompts añadidos sin cascada: `<dir>/prompts/<sha>.md`, uno por contenido, escrito de forma atómica la primera vez.
 * Como el nombre sale del texto, dos lanzamientos casi a la vez nunca se pisan (antes era un único archivo compartido) y
 * un agente vivo sigue leyendo el suyo aunque cambien las instrucciones. Son archivos pequeños y raros de cambiar, así
 * que la escritura síncrona no se nota. Con la cascada, el prompt va en `cascade/run/<sha>/` (`cascade/launchFiles.ts`).
 */
export class InstructionsFile {
  readonly dir: string
  /** Rutas que ya están en disco con su contenido. */
  private readonly written = new Set<string>()

  constructor(
    baseDir: string,
    private readonly fs: InstructionsFs = nodeFs
  ) {
    this.dir = join(baseDir, PROMPTS_DIR)
  }

  /** Deja `text` en su archivo y devuelve su ruta; null si no se pudo escribir (el agente se lanza sin él). */
  ensure(text: string): string | null {
    const path = join(this.dir, promptFileName(text))
    if (this.written.has(path)) return path
    if (this.sameContent(path, text)) {
      this.written.add(path)
      return path
    }
    try {
      this.fs.mkdirSync(this.dir, { recursive: true })
      this.writeAtomic(path, text)
      this.written.add(path)
      return path
    } catch (error) {
      console.error('[agents] No se pudieron escribir las instrucciones de orquestador:', error)
      return null
    }
  }

  private sameContent(path: string, text: string): boolean {
    try {
      return this.fs.readFileSync(path, 'utf8') === text
    } catch {
      return false
    }
  }

  private writeAtomic(path: string, text: string): void {
    const tmp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    this.fs.writeFileSync(tmp, text, 'utf8')
    for (let attempt = 0; ; attempt++) {
      try {
        this.fs.renameSync(tmp, path)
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
        // Otro lanzamiento lo dejó a la vez (y lo tiene abierto un agente): con el mismo contenido, vale.
        if (this.sameContent(path, text)) return
        throw error
      }
    }
  }
}
