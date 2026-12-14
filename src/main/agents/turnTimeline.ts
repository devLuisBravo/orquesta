// Línea de tiempo de un turno («Más», `docs/rediseno/02-linea-de-tiempo.md` §5.3-5.4): lo común a los lectores de
// Claude (transcript) y de Grok (`updates.jsonl`). Un `TimelineBuilder` por turno (agrupa lecturas, casa herramientas
// con su resultado y pliega lo antiguo), los tramos del archivo y la lectura incremental: búsqueda hacia atrás del
// `promptId` sin parsear y, después, solo lo nuevo. Todo en memoria; nada se escribe ni se registra.

import { promises as fs } from 'node:fs'
import { MAX_TIMELINE_DETAIL, MAX_TIMELINE_ENTRIES, MAX_TIMELINE_TARGET } from '@shared/turn'
import type { StepOutcome, TimelineAction, TimelineEntry, TimelineSource, TurnTimeline, TurnTimelineRequest } from '@shared/turn'
import { readNewLines } from '../stats/transcriptUsage'
import { classifyCommand, sanitize } from './turnCommands'
import { initialTurnState, reduceTurn, relativePath } from './turnDigest'
import type { NormalizedTool, TurnContext, TurnEvent, TurnState } from './turnDigest'

/** Bloques de la búsqueda hacia atrás. */
export const BACK_CHUNK_BYTES = 256 * 1024
/** Hasta dónde se busca hacia atrás un turno (y la ventana si no hay `promptId`). */
export const MAX_BACK_BYTES = 4 * 1024 * 1024
/** Líneas más largas no se parsean. */
export const MAX_PARSE_LINE_BYTES = 256 * 1024
/** Herramientas abiertas por casar con su resultado. */
export const MAX_OPEN_TOOL_RESULTS = 500
/** Un lector sin peticiones se suelta a los tantos ms. */
export const TURN_READER_IDLE_MS = 60_000

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** Primera línea no vacía, saneada, ≤ `max`. */
export function firstLineOf(text: string, max = MAX_TIMELINE_TARGET): string | null {
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '')
  return line ? clip(sanitize(line), max) : null
}

/** Texto saneado ≤ `MAX_TIMELINE_DETAIL` (el final si es una salida, el principio si es un mensaje). */
export function detailOf(text: string, fromEnd: boolean): string | null {
  const clean = sanitize(text).trim()
  if (clean === '') return null
  if (clean.length <= MAX_TIMELINE_DETAIL) return clean
  return fromEnd ? `…${clean.slice(clean.length - MAX_TIMELINE_DETAIL + 1)}` : clip(clean, MAX_TIMELINE_DETAIL)
}

/** Acción de la línea de tiempo de una herramienta. */
export function actionOf(tool: NormalizedTool): TimelineAction | null {
  switch (tool.kind) {
    case 'edit':
      return 'edit'
    case 'write':
      return 'create'
    case 'command':
      return classifyCommand(tool.command) === 'test' ? 'test' : 'run'
    case 'read':
      return 'read'
    case 'search':
      return 'search'
    case 'web':
      return 'web'
    case 'mcp':
      return 'mcp'
    case 'skill':
      return 'skill'
    case 'subagent':
      return 'subagent-start'
    case 'ask':
      return 'ask'
    case 'plan':
      return 'plan'
    default:
      return null
  }
}

/** Objetivo corto de una herramienta: ruta relativa, primera línea del comando o lo que dé su tipo. */
export function toolTarget(tool: NormalizedTool, cwd: string | null, caseInsensitive: boolean): string | null {
  if ('path' in tool) return relativePath(tool.path, cwd, caseInsensitive)
  if ('command' in tool) return firstLineOf(tool.command)
  return tool.target
}

const GROUPED = new Set<TimelineAction>(['read', 'search'])

/**
 * Entradas de un turno. `seq` identifica cada entrada y no cambia; aparte, un reloj de versiones marca qué cambió (una
 * lectura agrupada que crece, un comando que acaba): `lastSeq` de la respuesta es ese reloj, y con `afterSeq` se
 * devuelven las entradas nuevas y las que cambiaron (el visor sustituye la que tenga con el mismo `seq`).
 */
export class TimelineBuilder {
  readonly entries: TimelineEntry[] = []
  private seq = 0
  private clock = 0
  private readonly versions = new WeakMap<TimelineEntry, number>()
  truncated = false
  private readonly byTool = new Map<string, TimelineEntry>()

  /** Reloj de versiones (el cursor de `afterSeq`). */
  get lastSeq(): number {
    return this.clock
  }

  /** Versión de una entrada (cuándo cambió por última vez). */
  versionOf(entry: TimelineEntry): number {
    return this.versions.get(entry) ?? 0
  }

  private touch(entry: TimelineEntry): void {
    this.versions.set(entry, ++this.clock)
  }

  add(entry: Omit<TimelineEntry, 'seq'>, toolId: string | null = null): TimelineEntry {
    const target = entry.target === null ? null : clip(entry.target, MAX_TIMELINE_TARGET)
    const last = this.entries[this.entries.length - 1]
    // Lecturas y búsquedas seguidas: una sola entrada que crece (se vuelve a mandar con su `seq`).
    if (last && GROUPED.has(entry.action) && last.action === entry.action && !entry.subagentId && !last.subagentId) {
      last.count = (last.count ?? 1) + 1
      if (target && last.target && !last.target.split(', ').includes(target)) {
        last.target = clip(`${last.target}, ${target}`, MAX_TIMELINE_TARGET)
      }
      this.touch(last)
      if (toolId) this.remember(toolId, last)
      return last
    }
    const full: TimelineEntry = { ...entry, target, seq: ++this.seq }
    this.touch(full)
    this.entries.push(full)
    if (this.entries.length > MAX_TIMELINE_ENTRIES) {
      this.entries.splice(0, this.entries.length - MAX_TIMELINE_ENTRIES)
      this.truncated = true
    }
    if (toolId) this.remember(toolId, full)
    return full
  }

  private remember(toolId: string, entry: TimelineEntry): void {
    this.byTool.set(toolId, entry)
    if (this.byTool.size > MAX_OPEN_TOOL_RESULTS) {
      const first = this.byTool.keys().next().value
      if (first !== undefined) this.byTool.delete(first)
    }
  }

  /** La entrada de una herramienta abierta (para su resultado); null si no se vio. */
  tool(toolId: string): TimelineEntry | null {
    return this.byTool.get(toolId) ?? null
  }

  /** Cambia una entrada ya creada (la vuelve a mandar con el mismo `seq`). */
  update(entry: TimelineEntry, patch: Partial<Omit<TimelineEntry, 'seq'>>, toolId?: string): void {
    Object.assign(entry, patch)
    this.touch(entry)
    if (toolId) this.byTool.delete(toolId)
  }

  /** Comandos sin resultado al acabar el turno. */
  settle(outcome: StepOutcome): void {
    for (const e of this.entries) {
      if (e.outcome !== 'running') continue
      e.outcome = outcome
      this.touch(e)
    }
  }
}

/** Un turno del archivo: desde su prompt (o desde donde se empezó a leer) hasta el siguiente. */
export interface TurnSegment {
  /** Desplazamiento de su primera línea. */
  start: number
  promptId: string | null
  /** Empezó por su prompt (si no, se empezó a leer a mitad: `partial`). */
  sawPrompt: boolean
  ended: boolean
  timeline: TimelineBuilder
  /** Para reconstruir el digest con el mismo reductor. */
  events: TurnEvent[]
  /** Tokens por mensaje (el último `usage` de cada uno). */
  usage: Map<string, { input: number; output: number }>
}

export function newSegment(start: number, promptId: string | null, sawPrompt: boolean): TurnSegment {
  return { start, promptId, sawPrompt, ended: false, timeline: new TimelineBuilder(), events: [], usage: new Map() }
}

export function segmentTokens(segment: TurnSegment): { input: number; output: number } | null {
  if (segment.usage.size === 0) return null
  let input = 0
  let output = 0
  for (const u of segment.usage.values()) {
    input += u.input
    output += u.output
  }
  return { input, output }
}

/** Lo que cada proveedor sabe hacer con sus líneas. */
export interface TurnLineParser {
  /** Una línea completa (sin `\n`) en el desplazamiento `offset`. */
  line(line: Buffer, offset: number): void
  /** Turnos vistos hasta ahora, del más antiguo al más reciente. */
  readonly segments: TurnSegment[]
}

// ── Lectura del archivo ──

/**
 * Desplazamiento del principio de la línea con la primera aparición (la más antigua) de `marker` en los últimos
 * `maxBytes`, buscando hacia atrás en bloques y sin parsear. Para en cuanto un bloque entero ya no la trae. null si no
 * aparece.
 */
export async function findTurnStart(file: string, marker: Buffer, maxBytes = MAX_BACK_BYTES): Promise<number | null> {
  const handle = await fs.open(file, 'r')
  try {
    const { size } = await handle.stat()
    const floor = Math.max(0, size - maxBytes)
    let end = size
    let found: number | null = null
    const chunk = Buffer.alloc(BACK_CHUNK_BYTES + marker.length)
    while (end > floor) {
      const begin = Math.max(floor, end - BACK_CHUNK_BYTES)
      // Solapa con el bloque siguiente para no partir el marcador.
      const len = Math.min(end + marker.length, size) - begin
      const { bytesRead } = await handle.read(chunk, 0, len, begin)
      const data = chunk.subarray(0, bytesRead)
      const at = data.indexOf(marker)
      if (at === -1) {
        if (found !== null) break
      } else {
        found = begin + at
      }
      end = begin
    }
    if (found === null) return null
    return await lineStart(handle, found)
  } finally {
    await handle.close()
  }
}

/** Principio de la línea que contiene `offset`. */
async function lineStart(handle: fs.FileHandle, offset: number): Promise<number> {
  const buf = Buffer.alloc(64 * 1024)
  let end = offset
  while (end > 0) {
    const begin = Math.max(0, end - buf.length)
    const { bytesRead } = await handle.read(buf, 0, end - begin, begin)
    const nl = buf.subarray(0, bytesRead).lastIndexOf(0x0a)
    if (nl !== -1) return begin + nl + 1
    end = begin
  }
  return 0
}

/** Principio de la primera línea completa a partir de `size - maxBytes` (o 0). */
export async function tailStart(file: string, maxBytes = MAX_BACK_BYTES): Promise<number> {
  const handle = await fs.open(file, 'r')
  try {
    const { size } = await handle.stat()
    if (size <= maxBytes) return 0
    const from = size - maxBytes
    const buf = Buffer.alloc(64 * 1024)
    let pos = from
    while (pos < size) {
      const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length, size - pos), pos)
      if (bytesRead === 0) break
      const nl = buf.subarray(0, bytesRead).indexOf(0x0a)
      if (nl !== -1) return pos + nl + 1
      pos += bytesRead
    }
    return size
  } finally {
    await handle.close()
  }
}

export interface TurnFileReaderOptions {
  /** Ruta real (ya confinada) del archivo. */
  file: string
  source: TimelineSource
  /** Marcador en bytes del `promptId` de un turno (p. ej. `"promptId":"<id>"`). */
  marker(promptId: string): Buffer
  newParser(start: number): TurnLineParser
}

let epochCounter = 0

/** Lector incremental de los turnos de un archivo. */
export class TurnFileReader {
  private parser: TurnLineParser | null = null
  private offset = 0
  private start = 0
  private generation = `${Date.now().toString(36)}${(++epochCounter).toString(36)}`

  constructor(private readonly opts: TurnFileReaderOptions) {}

  get file(): string {
    return this.opts.file
  }

  private reset(start: number): void {
    this.parser = this.opts.newParser(start)
    this.offset = start
    this.start = start
    this.generation = `${Date.now().toString(36)}${(++epochCounter).toString(36)}`
  }

  /** Lee lo nuevo (la primera vez, desde el turno de `promptId` o desde la ventana final). Lanza si no se puede leer. */
  async segments(promptId: string | null, wantPrevious: boolean): Promise<TurnSegment[]> {
    if (!this.parser) await this.begin(promptId, wantPrevious)
    await this.readMore()
    const parser = this.parser as TurnLineParser
    // Se empezó por el turno actual y piden el anterior (o el turno ya no está): toda la ventana final.
    const missing = promptId !== null && !parser.segments.some((s) => s.promptId === promptId)
    if (this.start > 0 && ((wantPrevious && parser.segments.length < 2) || missing)) {
      const from = await tailStart(this.opts.file)
      if (from < this.start) {
        this.reset(from)
        await this.readMore()
      }
    }
    return (this.parser as TurnLineParser).segments
  }

  private async begin(promptId: string | null, wantPrevious: boolean): Promise<void> {
    let start: number | null = null
    if (promptId && !wantPrevious) start = await findTurnStart(this.opts.file, this.opts.marker(promptId))
    this.reset(start ?? (await tailStart(this.opts.file)))
  }

  private async readMore(): Promise<void> {
    let shrunk = false
    const next = await readNewLines(
      this.opts.file,
      this.offset,
      (line) => {
        ;(this.parser as TurnLineParser).line(line, -1)
      },
      () => {
        shrunk = true
        return 0
      }
    )
    if (shrunk) {
      // El archivo se rehízo: otra época, desde la ventana final.
      this.reset(await tailStart(this.opts.file))
      this.offset = await readNewLines(this.opts.file, this.offset, (line) => (this.parser as TurnLineParser).line(line, -1))
      return
    }
    this.offset = next
  }

  /** La línea de tiempo pedida. */
  async timeline(agentId: string, promptId: string | null, request: TurnTimelineRequest): Promise<TurnTimeline> {
    const segments = await this.segments(promptId, request.turn === 'previous')
    let segment: TurnSegment | undefined
    if (request.turn === 'previous') {
      const i = promptId ? segments.findIndex((s) => s.promptId === promptId) : -1
      segment = i > 0 ? segments[i - 1] : i === -1 ? segments[segments.length - 2] : undefined
    } else {
      segment = (promptId ? segments.find((s) => s.promptId === promptId) : undefined) ?? segments[segments.length - 1]
    }
    return timelineOf(agentId, this.opts.source, segment ?? null, this.generation, request)
  }
}

/** Respuesta de `agent:turn-timeline` de un tramo (o vacía). */
export function timelineOf(
  agentId: string,
  source: TimelineSource,
  segment: TurnSegment | null,
  generation: string,
  request: TurnTimelineRequest
): TurnTimeline {
  if (!segment) return { agentId, promptId: null, source, entries: [], truncated: false, lastSeq: 0, epoch: `${generation}:none`, tokens: null }
  const epoch = `${generation}:${segment.start}`
  const after = request.epoch === epoch && request.afterSeq !== undefined ? request.afterSeq : null
  const t = segment.timeline
  const entries = t.entries.filter((e) => after === null || t.versionOf(e) > after).map((e) => ({ ...e }))
  return {
    agentId,
    promptId: segment.promptId,
    source,
    entries,
    truncated: segment.timeline.truncated,
    lastSeq: segment.timeline.lastSeq,
    epoch,
    tokens: segmentTokens(segment)
  }
}

/** Timeline desde lo que hay en el digest (sin archivo que leer o sin entender su formato). */
export function hooksTimeline(agentId: string, promptId: string | null): TurnTimeline {
  return { agentId, promptId, source: 'hooks', entries: [], truncated: false, lastSeq: 0, epoch: 'hooks', tokens: null }
}

/**
 * Reconstruye el resumen de un turno con el mismo reductor (anfitrión reiniciado a mitad de turno, agente reanudado).
 * `partial` si no se llegó a su prompt. `turn` es el número que llevará.
 */
export function rebuildTurn(segment: TurnSegment, ctx: TurnContext, turn: number): TurnState {
  let s: TurnState = initialTurnState(ctx.provider)
  s = { ...s, digest: { ...s.digest, turn: Math.max(0, turn - 1) } }
  const events = [...segment.events]
  if (events[0]?.type !== 'prompt') events.unshift({ type: 'prompt', promptId: segment.promptId, text: '' })
  for (const e of events) s = reduceTurn(s, e, ctx)
  const tokens = segmentTokens(segment)
  const digest = {
    ...s.digest,
    promptId: s.digest.promptId ?? segment.promptId,
    asked: segment.sawPrompt ? s.digest.asked : null,
    partial: !segment.sawPrompt,
    tokens
  }
  digest.unavailable = digest.unavailable.filter((f) => !(f === 'turnTokens' && tokens))
  if (!segment.sawPrompt && !digest.unavailable.includes('asked')) digest.unavailable = [...digest.unavailable, 'asked']
  return { ...s, digest }
}
