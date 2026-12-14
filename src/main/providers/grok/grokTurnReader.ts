// Línea de tiempo de un turno de Grok leída de `updates.jsonl` de su sesión (`docs/rediseno/02-linea-de-tiempo.md`
// §1.3 y §5.3): notificaciones ACP `{ method, params: { sessionId, update: { sessionUpdate, … }, _meta: { promptId } } }`.
// Sin documentar: lectura defensiva. Solo `<GROK_HOME de la cuenta>/sessions/*/<sesión>/updates.jsonl`, confinado con
// `realpath`. Nunca `chat_history.jsonl`, `config.toml`, `auth.json` ni nada fuera de `sessions`; los pensamientos
// (`agent_thought_chunk`) y los `hook_*` se descartan sin parsear.

import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { StepOutcome } from '@shared/turn'
import type { NormalizedTool } from '../../agents/turnDigest'
import {
  actionOf,
  detailOf,
  firstLineOf,
  MAX_PARSE_LINE_BYTES,
  newSegment,
  toolTarget,
  TurnFileReader
} from '../../agents/turnTimeline'
import type { TurnLineParser, TurnSegment } from '../../agents/turnTimeline'
import type { TimelineEntry } from '@shared/turn'
import { TEST_OUTPUT_TAIL } from '../../agents/turnCommands'
import { grokTool, textDiffLines } from '../../agents/turnTools'
import { isInside } from '../../stats/transcriptUsage'
import { grokToolSummary } from './grokHooks'

const SKIP_MARKERS = ['"sessionUpdate":"agent_thought_chunk"', '"sessionUpdate":"hook_'].map((m) => Buffer.from(m))
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const MAX_SAY = 600

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function chunkText(update: Record<string, unknown>): string {
  const c = update['content']
  if (isRecord(c) && typeof c['text'] === 'string') return c['text']
  if (Array.isArray(c)) return c.filter(isRecord).map((b) => (typeof b['text'] === 'string' ? b['text'] : '')).join('')
  return ''
}

function num(o: Record<string, unknown>, ...keys: string[]): number {
  for (const k of keys) {
    const v = o[k]
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v
  }
  return 0
}

interface OpenCall {
  tool: NormalizedTool
}

/** Parser de `updates.jsonl` en turnos. */
export class GrokTurnParser implements TurnLineParser {
  readonly segments: TurnSegment[] = []
  private counter: number
  private readonly open = new Map<string, OpenCall>()
  /** Mensaje del usuario o del agente que se está juntando por trozos. */
  private user: { promptId: string | null; text: string; entry: TimelineEntry; seg: TurnSegment } | null = null
  private say: { text: string; entry: TimelineEntry } | null = null

  constructor(
    start: number,
    private readonly cwd: string | null,
    private readonly caseInsensitive: boolean
  ) {
    this.counter = start
  }

  private get current(): TurnSegment | null {
    return this.segments[this.segments.length - 1] ?? null
  }

  private segment(promptId: string | null): TurnSegment {
    const cur = this.current
    if (cur && !cur.ended) return cur
    const seg = newSegment(++this.counter, promptId, false)
    this.segments.push(seg)
    return seg
  }

  /** Cierra el mensaje del usuario que se estaba juntando (su evento de prompt, entero). */
  private flushUser(): void {
    const u = this.user
    if (!u) return
    this.user = null
    u.seg.events.push({ type: 'prompt', promptId: u.promptId, text: u.text })
  }

  line(line: Buffer): void {
    if (line.length === 0 || line.length > MAX_PARSE_LINE_BYTES) return
    if (SKIP_MARKERS.some((m) => line.indexOf(m) !== -1)) return
    let o: unknown
    try {
      o = JSON.parse(line.toString('utf8'))
    } catch {
      return
    }
    if (!isRecord(o) || !isRecord(o['params'])) return
    const params = o['params']
    const update = params['update']
    if (!isRecord(update)) return
    const meta = isRecord(params['_meta']) ? params['_meta'] : {}
    const promptId = str(meta['promptId']) ?? str(update['prompt_id'])
    const at = str(o['timestamp']) ?? (typeof o['timestamp'] === 'number' ? new Date(o['timestamp']).toISOString() : null)
    const kind = update['sessionUpdate']
    if (kind !== 'user_message_chunk') this.flushUser()
    if (kind !== 'agent_message_chunk') this.say = null
    switch (kind) {
      case 'user_message_chunk':
        return this.userChunk(promptId, chunkText(update), at)
      case 'agent_message_chunk':
        return this.agentChunk(promptId, chunkText(update), at)
      case 'tool_call':
        return this.toolCall(promptId, update, at)
      case 'tool_call_update':
        return this.toolUpdate(update)
      case 'turn_completed':
        return this.turnCompleted(update, at)
      default:
        return
    }
  }

  private userChunk(promptId: string | null, text: string, at: string | null): void {
    const u = this.user
    if (u && u.promptId === promptId) {
      u.text += text
      u.seg.timeline.update(u.entry, { target: firstLineOf(u.text), detail: detailOf(u.text, false) ?? undefined })
      return
    }
    this.flushUser()
    if (text.trim() === '' && !promptId) return
    const cur = this.current
    let seg: TurnSegment
    if (!cur || cur.ended) {
      seg = newSegment(++this.counter, promptId, true)
      this.segments.push(seg)
    } else {
      seg = cur
      if (!seg.promptId) seg.promptId = promptId
    }
    const entry = seg.timeline.add({ at, action: 'prompt', target: firstLineOf(text), detail: detailOf(text, false) ?? undefined })
    this.user = { promptId, text, entry, seg }
  }

  private agentChunk(promptId: string | null, text: string, at: string | null): void {
    const seg = this.segment(promptId)
    if (this.say) {
      if (this.say.text.length >= MAX_SAY) return
      this.say.text = (this.say.text + text).slice(0, MAX_SAY)
      seg.timeline.update(this.say.entry, { target: firstLineOf(this.say.text), detail: detailOf(this.say.text, false) ?? undefined })
      return
    }
    const target = firstLineOf(text)
    const entry = seg.timeline.add({ at, action: 'say', target, detail: detailOf(text, false) ?? undefined })
    this.say = { text: text.slice(0, MAX_SAY), entry }
  }

  private toolCall(promptId: string | null, update: Record<string, unknown>, at: string | null): void {
    const seg = this.segment(promptId)
    const id = str(update['toolCallId'])
    const meta = isRecord(update['_meta']) ? update['_meta'] : {}
    const xtool = isRecord(meta['x.ai/tool']) ? meta['x.ai/tool'] : {}
    const name = str(xtool['name']) ?? str(update['title'])
    if (!name) return
    const input = update['rawInput']
    const tool = grokTool(name, input)
    if (id) {
      this.open.set(id, { tool })
      if (this.open.size > 500) {
        const first = this.open.keys().next().value
        if (first !== undefined) this.open.delete(first)
      }
    }
    seg.events.push({ type: 'tool-start', toolUseId: id, tool, summary: grokToolSummary(name, input) })
    const action = actionOf(tool)
    if (!action) return
    const running = tool.kind === 'command' || tool.kind === 'subagent'
    seg.timeline.add(
      { at, action, target: toolTarget(tool, this.cwd, this.caseInsensitive), ...(running ? { outcome: 'running' as const } : {}) },
      id
    )
  }

  private toolUpdate(update: Record<string, unknown>): void {
    const status = update['status']
    if (status !== 'completed' && status !== 'failed') return
    const id = str(update['toolCallId'])
    const seg = this.current
    if (!id || !seg) return
    const opened = this.open.get(id)
    this.open.delete(id)
    const tool = opened?.tool ?? null
    const raw = isRecord(update['rawOutput']) ? update['rawOutput'] : null
    let exitCode: number | null = null
    if (raw) {
      const code = raw['exit_code'] ?? raw['exitCode']
      if (typeof code === 'number' && Number.isSafeInteger(code)) exitCode = code
    }
    let outcome: StepOutcome = status === 'failed' ? 'failed' : 'ok'
    if (exitCode !== null && exitCode !== 0) outcome = 'failed'
    if (raw && raw['timed_out'] === true) outcome = 'failed'
    let output: string | null = null
    if (raw) {
      const o = raw['output_for_prompt'] ?? raw['output'] ?? raw['stdout']
      if (typeof o === 'string' && o !== '') output = o.length <= TEST_OUTPUT_TAIL ? o : o.slice(-TEST_OUTPUT_TAIL)
    }
    // Diffs: solo se cuentan sus líneas (nunca se guardan).
    let lines: { added: number; removed: number } | null = null
    let created = false
    const content = Array.isArray(update['content']) ? update['content'].filter(isRecord) : []
    for (const c of content) {
      if (c['type'] !== 'diff') continue
      const l = textDiffLines(c['oldText'], c['newText'])
      if (!l) continue
      if (c['oldText'] === null || c['oldText'] === undefined) created = true
      lines = lines ? { added: lines.added + l.added, removed: lines.removed + l.removed } : l
    }
    const entry = seg.timeline.tool(id)
    if (entry) {
      const patch: Partial<Omit<TimelineEntry, 'seq'>> = { outcome }
      if (lines) patch.lines = lines
      if (tool?.kind === 'write') patch.action = created ? 'create' : 'edit'
      if (outcome !== 'ok' && tool?.kind === 'command' && output) patch.detail = detailOf(output, true) ?? undefined
      seg.timeline.update(entry, patch, id)
    }
    if (!tool) return
    seg.events.push({
      type: 'tool-end',
      toolUseId: id,
      tool,
      outcome,
      exitCode,
      output: tool.kind === 'command' ? output : null,
      fileChange: tool.kind === 'write' ? (lines ? (created ? 'created' : 'edited') : 'unknown') : null,
      lines
    })
  }

  private turnCompleted(update: Record<string, unknown>, at: string | null): void {
    const seg = this.current
    if (!seg || seg.ended) return
    const usage = isRecord(update['usage']) ? update['usage'] : null
    if (usage) {
      seg.usage.set(`turn-${seg.start}`, {
        input: num(usage, 'input_tokens', 'inputTokens', 'prompt_tokens', 'promptTokens'),
        output: num(usage, 'output_tokens', 'outputTokens', 'completion_tokens', 'completionTokens')
      })
    }
    const cancelled = update['stop_reason'] === 'cancelled' || update['stopReason'] === 'cancelled'
    seg.timeline.settle(cancelled ? 'interrupted' : 'unknown')
    seg.timeline.add({ at, action: cancelled ? 'interrupt' : 'end', target: null })
    seg.events.push(cancelled ? { type: 'interrupted' } : { type: 'stop' })
    seg.ended = true
  }
}

/** Marcador en bytes del `promptId` en `updates.jsonl`. */
export function grokPromptMarker(promptId: string): Buffer {
  return Buffer.from(`"promptId":"${promptId}"`)
}

/**
 * `<grokHome>/sessions/<cwd codificado>/<sesión>/updates.jsonl`, con su ruta real dentro de `<grokHome>/sessions`; null
 * si no existe o sale de ahí.
 */
export async function resolveGrokUpdates(
  grokHome: string,
  sessionId: string,
  platform: NodeJS.Platform = process.platform
): Promise<string | null> {
  if (!SESSION_ID_RE.test(sessionId)) return null
  const sessions = join(grokHome, 'sessions')
  let root: string
  let dirs: string[]
  try {
    root = await fs.realpath(sessions)
    dirs = (await fs.readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch {
    return null
  }
  for (const dir of dirs) {
    const candidate = join(root, dir, sessionId, 'updates.jsonl')
    try {
      const real = await fs.realpath(candidate)
      if (isInside(root, real, platform) && (await fs.stat(real)).isFile()) return real
    } catch {
      // Otra carpeta.
    }
  }
  return null
}

/** Lector incremental de la sesión (ya confinada con `resolveGrokUpdates`). */
export function createGrokTurnReader(file: string, cwd: string | null, platform: NodeJS.Platform = process.platform): TurnFileReader {
  return new TurnFileReader({
    file,
    source: 'session',
    marker: grokPromptMarker,
    newParser: (start) => new GrokTurnParser(start, cwd, platform === 'win32')
  })
}
