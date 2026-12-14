// Subagentes de un agente: `SubagentStart`/`SubagentStop`, herramientas con `agent_id` y los archivos
// `<sesión>/subagents/agent-<id>.meta.json` y `.jsonl` junto al transcript. Esos archivos son formato
// interno de Claude Code: se leen de forma defensiva y solo dentro de `projects`.

import { promises as fs } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { SubagentAction, SubagentSummary } from '@shared/types'
import type { AgentToolInput } from '../hooks/payload'
import { MAX_SUBAGENT_MESSAGE, truncate } from '../hooks/payload'
import { resolveProjectFile, resolveTranscript } from '../stats/transcriptUsage'
import type { HookEventName } from './activity'

export const MAX_SUBAGENTS = 50
export const MAX_SUBAGENT_ACTIONS = 20
/** Lecturas del `.meta.json` en los primeros eventos (al empezar puede no existir aún). */
export const META_ATTEMPTS = 5
const MAX_PENDING_LAUNCHES = 20
const MAX_META_BYTES = 64 * 1024
export const TAIL_BYTES = 256 * 1024
const DEFAULT_SUBAGENT_TYPE = 'general-purpose'

/** Mismo criterio que `SubagentIdSchema`: el id acaba en nombres de archivo. */
const SUBAGENT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/

/** Herramientas de lanzamiento de subagentes (`Task` es el nombre antiguo de `Agent`). */
const AGENT_TOOLS = new Set(['Agent', 'Task'])

/** Eventos de herramienta que, con un `agent_id` desconocido, dan de alta un subagente. */
const TOOL_EVENTS = new Set<HookEventName>(['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest'])

export interface SubagentMeta {
  agentType: string | null
  description: string | null
  model: string | null
}

/** Lectura de los archivos de un subagente (inyectable en tests). Rutas candidatas, en orden. */
export interface SubagentFiles {
  readMeta(paths: string[]): Promise<SubagentMeta | null>
  readLastMessage(paths: string[]): Promise<string | null>
  /**
   * Ruta real de un transcript (el del agente principal) si existe y está dentro de los mismos `projects`; si no,
   * null. Omitido = no se vigilan las interrupciones (ver `interruptWatcher.ts`).
   */
  resolveTranscript?(path: string): Promise<string | null>
}

/** Lo que el tracker usa de un hook (ver `hooks/payload.ts`). */
export interface SubagentHookInput {
  event: HookEventName
  agentId: string | null
  agentType: string | null
  transcriptPath: string | null
  agentTranscriptPath: string | null
  lastAssistantMessage: string | null
  toolName: string | null
  toolUseId: string | null
  toolSummary: string | null
  agentToolInput: AgentToolInput | null
  agentToolResponseId: string | null
}

export interface SubagentTrackerDeps {
  /** `--agent` de la sesión: sus subagentes internos llegan con ese `agent_type` y se ocultan. */
  agentName: string | null
  files: SubagentFiles | null
  now(): Date
  /** Cambio que llega fuera de `apply` (lectura del `.meta.json`). */
  onAsyncChange(): void
  maxSubagents?: number
  maxActions?: number
  metaAttempts?: number
}

interface PendingLaunch {
  toolUseId: string | null
  type: string
  description: string | null
  model: string | null
  /** `tool_response.agentId` si el `PostToolUse` llegó antes que el subagente. */
  agentId: string | null
}

interface Entry {
  summary: SubagentSummary
  actions: SubagentAction[]
  lastMessage: string | null
  /** Transcript principal al darlo de alta (cambia tras `/clear`). */
  transcriptPath: string | null
  agentTranscriptPath: string | null
  metaFound: boolean
  metaAttempts: number
  metaReading: boolean
  metaRetry: boolean
}

function str(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const t = value.trim()
  return t === '' ? null : truncate(t, max)
}

/** `{agentType, description, model, …}`; el resto se ignora. null si no es un objeto. */
export function parseSubagentMeta(text: string): SubagentMeta | null {
  let obj: unknown
  try {
    obj = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return null
  const o = obj as Record<string, unknown>
  return { agentType: str(o['agentType'], 200), description: str(o['description'], 200), model: str(o['model'], 100) }
}

/** Texto del último bloque `text` de una línea del asistente del transcript; null si no lo hay. */
export function assistantText(line: string): string | null {
  let obj: unknown
  try {
    obj = JSON.parse(line)
  } catch {
    return null
  }
  if (typeof obj !== 'object' || obj === null) return null
  const o = obj as Record<string, unknown>
  const message = o['message']
  if (typeof message !== 'object' || message === null) return null
  const m = message as Record<string, unknown>
  if (o['type'] !== 'assistant' && m['role'] !== 'assistant') return null
  const content = m['content']
  if (typeof content === 'string') return str(content, MAX_SUBAGENT_MESSAGE)
  if (!Array.isArray(content)) return null
  for (let i = content.length - 1; i >= 0; i--) {
    const block = content[i] as unknown
    if (typeof block !== 'object' || block === null) continue
    const b = block as Record<string, unknown>
    if (b['type'] === 'text') {
      const text = str(b['text'], MAX_SUBAGENT_MESSAGE)
      if (text) return text
    }
  }
  return null
}

/** Último texto del asistente leyendo solo los últimos `maxBytes` del archivo. */
export async function lastAssistantText(file: string, maxBytes: number = TAIL_BYTES): Promise<string | null> {
  const handle = await fs.open(file, 'r')
  let text: string
  let start: number
  try {
    const { size } = await handle.stat()
    start = Math.max(0, size - maxBytes)
    const length = size - start
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, start)
    text = buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
  const lines = text.split('\n')
  // Si no se empezó por el principio, la primera línea está cortada.
  if (start > 0) lines.shift()
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = (lines[i] as string).trim()
    if (line === '' || !line.includes('"assistant"')) continue
    const found = assistantText(line)
    if (found) return found
  }
  return null
}

/** Lector real: solo archivos dentro de `projects` (con realpath), nunca nada más de `~/.claude`. */
export function createSubagentFiles(
  projectsDir: () => string,
  platform: NodeJS.Platform = process.platform
): SubagentFiles {
  return {
    async readMeta(paths) {
      for (const path of paths) {
        const real = await resolveProjectFile(path, projectsDir(), /\.meta\.json$/i, platform)
        if (!real) continue
        try {
          const { size } = await fs.stat(real)
          if (size > MAX_META_BYTES) continue
          const meta = parseSubagentMeta(await fs.readFile(real, 'utf8'))
          if (meta) return meta
        } catch {
          // Siguiente candidato.
        }
      }
      return null
    },
    async readLastMessage(paths) {
      for (const path of paths) {
        const real = await resolveTranscript(path, projectsDir(), platform)
        if (!real) continue
        try {
          return await lastAssistantText(real)
        } catch {
          // Siguiente candidato.
        }
      }
      return null
    },
    resolveTranscript: (path) => resolveTranscript(path, projectsDir(), platform)
  }
}

/**
 * Rutas candidatas de un archivo del subagente (`.jsonl` o `.meta.json`). No está confirmado si el
 * `agent_id` del hook trae el prefijo `agent-`: se prueban los dos nombres.
 */
export function subagentFilePaths(
  transcriptPath: string | null,
  agentTranscriptPath: string | null,
  subagentId: string,
  extension: '.jsonl' | '.meta.json'
): string[] {
  const out: string[] = []
  if (agentTranscriptPath && /\.jsonl$/i.test(agentTranscriptPath)) {
    out.push(extension === '.jsonl' ? agentTranscriptPath : agentTranscriptPath.replace(/\.jsonl$/i, '.meta.json'))
  }
  if (transcriptPath && /\.jsonl$/i.test(transcriptPath) && SUBAGENT_ID_RE.test(subagentId)) {
    const dir = join(dirname(transcriptPath), basename(transcriptPath).replace(/\.jsonl$/i, ''), 'subagents')
    const names = subagentId.startsWith('agent-')
      ? [subagentId, `agent-${subagentId}`]
      : [`agent-${subagentId}`, subagentId]
    for (const name of names) out.push(join(dir, `${name}${extension}`))
  }
  return [...new Set(out)]
}

export interface SubagentPeekData {
  subagent: SubagentSummary
  actions: SubagentAction[]
  lastMessage: string | null
}

/** Subagentes de un agente (en memoria). Los internos de Claude Code no se dan de alta. */
export class SubagentTracker {
  private readonly entries = new Map<string, Entry>()
  private pending: PendingLaunch[] = []
  private lastTranscript: string | null = null
  private readonly maxSubagents: number
  private readonly maxActions: number
  private readonly metaAttempts: number

  constructor(private readonly deps: SubagentTrackerDeps) {
    this.maxSubagents = deps.maxSubagents ?? MAX_SUBAGENTS
    this.maxActions = deps.maxActions ?? MAX_SUBAGENT_ACTIONS
    this.metaAttempts = deps.metaAttempts ?? META_ATTEMPTS
  }

  /** Aplica un hook. Devuelve true si cambió algo visible. */
  apply(ev: SubagentHookInput): boolean {
    if (!ev.agentId) return this.applyMain(ev)
    if (!SUBAGENT_ID_RE.test(ev.agentId)) return false
    if (!this.lastTranscript && ev.transcriptPath) this.lastTranscript = ev.transcriptPath

    let e = this.entries.get(ev.agentId)
    let changed = false
    if (!e) {
      // SubagentStop sin SubagentStart: subagente interno (sugerencias, títulos…).
      if (ev.event !== 'SubagentStart' && !TOOL_EVENTS.has(ev.event)) return false
      const type = ev.agentType
      if (!type || type === this.deps.agentName) return false
      e = this.create(ev.agentId, type, ev.agentTranscriptPath)
      changed = true
    }

    if (ev.agentTranscriptPath) e.agentTranscriptPath = ev.agentTranscriptPath
    const s = e.summary
    if (ev.event === 'PreToolUse') {
      const text = ev.toolSummary ?? ev.toolName
      if (text) {
        const at = this.deps.now().toISOString()
        e.actions.push({ at, text })
        if (e.actions.length > this.maxActions) e.actions.splice(0, e.actions.length - this.maxActions)
        s.currentAction = text
        s.actionCount += 1
        changed = true
      }
    } else if (ev.event === 'SubagentStop') {
      if (ev.lastAssistantMessage) e.lastMessage = truncate(ev.lastAssistantMessage, MAX_SUBAGENT_MESSAGE)
      if (s.status === 'running') {
        s.status = 'done'
        s.endedAt = this.deps.now().toISOString()
        changed = true
      }
    }

    if (!e.metaFound && (e.metaAttempts < this.metaAttempts || ev.event === 'SubagentStop')) {
      this.loadMeta(ev.agentId, e)
    }
    return changed
  }

  /** El PTY del agente terminó: los que seguían en marcha pasan a `interrupted`. */
  interruptRunning(): boolean {
    let changed = false
    const at = this.deps.now().toISOString()
    for (const e of this.entries.values()) {
      if (e.summary.status !== 'running') continue
      e.summary.status = 'interrupted'
      e.summary.endedAt = at
      changed = true
    }
    return changed
  }

  /** Del más antiguo al más reciente. */
  list(): SubagentSummary[] {
    return Array.from(this.entries.values(), (e) => ({ ...e.summary }))
  }

  /** null si no existe. El último mensaje: el del `SubagentStop` o, si no, la cola de su `.jsonl`. */
  async peek(id: string): Promise<SubagentPeekData | null> {
    const e = this.entries.get(id)
    if (!e) return null
    let lastMessage = e.summary.status === 'done' ? e.lastMessage : null
    if (!lastMessage && this.deps.files) {
      const paths = subagentFilePaths(e.transcriptPath, e.agentTranscriptPath, id, '.jsonl')
      try {
        lastMessage = paths.length > 0 ? await this.deps.files.readLastMessage(paths) : null
      } catch {
        lastMessage = null
      }
      lastMessage ??= e.lastMessage
    }
    return { subagent: { ...e.summary }, actions: e.actions.map((a) => ({ ...a })), lastMessage }
  }

  /** Eventos del principal: transcript actual y lanzamientos con la herramienta `Agent`. */
  private applyMain(ev: SubagentHookInput): boolean {
    if (ev.transcriptPath) this.lastTranscript = ev.transcriptPath
    if (!ev.toolName || !AGENT_TOOLS.has(ev.toolName)) return false

    if (ev.event === 'PreToolUse' && ev.agentToolInput) {
      this.pending.push({
        toolUseId: ev.toolUseId,
        type: ev.agentToolInput.subagentType ?? DEFAULT_SUBAGENT_TYPE,
        description: ev.agentToolInput.description,
        model: ev.agentToolInput.model,
        agentId: null
      })
      if (this.pending.length > MAX_PENDING_LAUNCHES) this.pending.splice(0, this.pending.length - MAX_PENDING_LAUNCHES)
      return false
    }

    if (ev.event === 'PostToolUse' && ev.toolUseId) {
      const i = this.pending.findIndex((p) => p.toolUseId === ev.toolUseId)
      if (i === -1) return false
      const launch = this.pending[i] as PendingLaunch
      const id = ev.agentToolResponseId
      if (!id) {
        // Sin id de subagente: el lanzamiento falló o ya se consumió; no debe emparejarse con otro.
        this.pending.splice(i, 1)
        return false
      }
      const e = this.findEntry(id)
      if (!e) {
        launch.agentId = id
        return false
      }
      this.pending.splice(i, 1)
      let changed = false
      if (!e.summary.description && launch.description) {
        e.summary.description = launch.description
        changed = true
      }
      if (!e.summary.model && launch.model) {
        e.summary.model = launch.model
        changed = true
      }
      return changed
    }
    return false
  }

  /** Por id exacto o con/sin el prefijo `agent-`. */
  private findEntry(id: string): Entry | undefined {
    return (
      this.entries.get(id) ??
      (id.startsWith('agent-') ? this.entries.get(id.slice(6)) : this.entries.get(`agent-${id}`))
    )
  }

  private takePending(id: string, type: string): PendingLaunch | null {
    const bare = id.replace(/^agent-/, '')
    let i = this.pending.findIndex((p) => p.agentId !== null && p.agentId.replace(/^agent-/, '') === bare)
    if (i === -1) i = this.pending.findIndex((p) => p.agentId === null && p.type === type)
    if (i === -1) return null
    return this.pending.splice(i, 1)[0] ?? null
  }

  private create(id: string, type: string, agentTranscriptPath: string | null): Entry {
    const launch = this.takePending(id, type)
    const entry: Entry = {
      summary: {
        id,
        type,
        description: launch?.description ?? null,
        model: launch?.model ?? null,
        status: 'running',
        startedAt: this.deps.now().toISOString(),
        endedAt: null,
        currentAction: null,
        actionCount: 0
      },
      actions: [],
      lastMessage: null,
      transcriptPath: this.lastTranscript,
      agentTranscriptPath,
      metaFound: false,
      metaAttempts: 0,
      metaReading: false,
      metaRetry: false
    }
    this.entries.set(id, entry)
    this.trim()
    return entry
  }

  /** Tope: fuera primero los terminados más antiguos; si no hay, los más antiguos. */
  private trim(): void {
    while (this.entries.size > this.maxSubagents) {
      let victim: string | null = null
      for (const [id, e] of this.entries) {
        if (e.summary.status !== 'running') {
          victim = id
          break
        }
      }
      victim ??= this.entries.keys().next().value ?? null
      if (victim === null) return
      this.entries.delete(victim)
    }
  }

  private loadMeta(id: string, e: Entry): void {
    const files = this.deps.files
    if (!files) return
    if (e.metaReading) {
      e.metaRetry = true
      return
    }
    const paths = subagentFilePaths(e.transcriptPath ?? this.lastTranscript, e.agentTranscriptPath, id, '.meta.json')
    if (paths.length === 0) return
    e.metaAttempts += 1
    e.metaReading = true
    void files
      .readMeta(paths)
      .catch(() => null)
      .then((meta) => {
        e.metaReading = false
        if (this.entries.get(id) !== e) return
        if (meta) {
          e.metaFound = true
          let changed = false
          if (meta.description && meta.description !== e.summary.description) {
            e.summary.description = meta.description
            changed = true
          }
          if (meta.model && meta.model !== e.summary.model) {
            e.summary.model = meta.model
            changed = true
          }
          if (changed) this.deps.onAsyncChange()
        } else if (e.metaRetry) {
          e.metaRetry = false
          this.loadMeta(id, e)
        }
      })
  }
}
