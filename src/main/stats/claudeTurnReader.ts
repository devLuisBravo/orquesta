// Línea de tiempo de un turno leída del transcript `.jsonl` de Claude Code (`docs/rediseno/02-linea-de-tiempo.md`
// §1.2 y §5.3). El formato no está documentado: se lee de forma defensiva y lo que no se entiende se ignora. Nunca se
// leen bloques `thinking`, contenido de archivos ni diffs (solo se cuentan sus líneas); las líneas `api-request*` y
// otras que no sirven se descartan sin parsear.

import { TEST_OUTPUT_TAIL } from '../agents/turnCommands'
import { parseExitCode } from '../agents/turnCommands'
import type { NormalizedTool, TurnEvent } from '../agents/turnDigest'
import {
  actionOf,
  detailOf,
  firstLineOf,
  MAX_PARSE_LINE_BYTES,
  newSegment,
  toolTarget,
  TurnFileReader
} from '../agents/turnTimeline'
import type { TurnLineParser, TurnSegment } from '../agents/turnTimeline'
import { claudeTool, patchLines } from '../agents/turnTools'
import { summarizeTool } from '../hooks/payload'
import type { StepOutcome } from '@shared/turn'

/** Líneas que no sirven para la línea de tiempo: fuera sin parsear. */
const SKIP_PREFIXES = [
  '{"type":"api-request',
  '{"type":"queue-operation',
  '{"type":"file-history',
  '{"type":"last-prompt',
  '{"type":"custom-title',
  '{"type":"agent-name',
  '{"type":"mode"',
  '{"type":"permission-mode',
  '{"type":"session-owner',
  '{"type":"atis-latch',
  '{"type":"tools-used',
  '{"type":"cost-state',
  '{"type":"attachment'
].map((p) => Buffer.from(p))
const KEEP_MARKERS = ['"type":"user"', '"type":"assistant"', '"type":"system"'].map((m) => Buffer.from(m))
const TOOL_USE_ID = Buffer.from('"tool_use_id":"')
const IS_ERROR = Buffer.from('"is_error":true')
/** Etiquetas de mensajes del usuario que no son encargos. */
const NOT_A_PROMPT = /^\s*<(?:task-notification|system-reminder|command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|bash-input|bash-stdout|bash-stderr|user-memory-input)\b/
const INTERRUPTED = /^\[Request interrupted by user/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function startsWith(line: Buffer, prefix: Buffer): boolean {
  return line.length >= prefix.length && line.subarray(0, prefix.length).equals(prefix)
}

/** Texto de un `content` de mensaje (string o bloques `text`). */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b): b is Record<string, unknown> => isRecord(b) && b['type'] === 'text' && typeof b['text'] === 'string')
    .map((b) => b['text'] as string)
    .join('\n')
}

function tail(text: string, max = TEST_OUTPUT_TAIL): string {
  return text.length <= max ? text : text.slice(-max)
}

interface OpenTool {
  tool: NormalizedTool
}

/** Parser de las líneas del transcript de Claude en turnos. */
export class ClaudeTurnParser implements TurnLineParser {
  readonly segments: TurnSegment[] = []
  private counter: number
  private readonly open = new Map<string, OpenTool>()

  constructor(
    start: number,
    private readonly caseInsensitive: boolean
  ) {
    this.counter = start
  }

  private get current(): TurnSegment | null {
    return this.segments[this.segments.length - 1] ?? null
  }

  /** El turno en curso; si se empezó a leer a mitad de uno, uno sin prompt. */
  private segment(promptId: string | null): TurnSegment {
    const cur = this.current
    if (cur && !cur.ended) return cur
    const seg = newSegment(++this.counter, promptId, false)
    this.segments.push(seg)
    return seg
  }

  line(line: Buffer): void {
    if (line.length === 0) return
    for (const p of SKIP_PREFIXES) if (startsWith(line, p)) return
    if (!KEEP_MARKERS.some((m) => line.indexOf(m) !== -1)) return
    if (line.length > MAX_PARSE_LINE_BYTES) return this.bigLine(line)
    let o: unknown
    try {
      o = JSON.parse(line.toString('utf8'))
    } catch {
      return
    }
    if (!isRecord(o)) return
    // Los subagentes van en su propio archivo; por si acaso, fuera lo marcado como suyo.
    if (o['isSidechain'] === true) return
    const at = str(o['timestamp'])
    switch (o['type']) {
      case 'user':
        return this.user(o, at)
      case 'assistant':
        return this.assistant(o, at)
      case 'system':
        return this.system(o, at)
      default:
        return
    }
  }

  /** Línea enorme: de un resultado, solo su `tool_use_id` y si falló, buscando bytes. */
  private bigLine(line: Buffer): void {
    const i = line.indexOf(TOOL_USE_ID)
    if (i === -1) return
    const from = i + TOOL_USE_ID.length
    const end = line.indexOf(0x22, from)
    if (end === -1 || end - from > 200) return
    const id = line.subarray(from, end).toString('utf8')
    const failed = line.indexOf(IS_ERROR) !== -1
    this.result(id, failed ? 'failed' : 'ok', null, null, null)
  }

  private user(o: Record<string, unknown>, at: string | null): void {
    const message = isRecord(o['message']) ? o['message'] : {}
    const content = message['content']
    const promptId = str(o['promptId'])
    const blocks = Array.isArray(content) ? content.filter(isRecord) : []
    const results = blocks.filter((b) => b['type'] === 'tool_result')
    if (results.length > 0) {
      const tur = o['toolUseResult']
      for (const b of results) {
        const id = str(b['tool_use_id'])
        if (!id) continue
        const text = textOf(b['content'])
        let outcome: StepOutcome = b['is_error'] === true ? 'failed' : 'ok'
        if (outcome === 'failed' && INTERRUPTED.test(text)) outcome = 'interrupted'
        this.result(id, outcome, text, results.length === 1 ? tur : null, at)
      }
      return
    }
    if (o['isMeta'] === true || o['toolUseResult'] !== undefined) return
    const text = textOf(content)
    if (INTERRUPTED.test(text)) {
      const cur = this.current
      if (!cur || cur.ended) return
      cur.timeline.add({ at, action: 'interrupt', target: null })
      cur.timeline.settle('interrupted')
      cur.events.push({ type: 'interrupted' })
      cur.ended = true
      return
    }
    if (text.trim() === '' || NOT_A_PROMPT.test(text)) return
    const cur = this.current
    let seg: TurnSegment
    if (!cur || cur.ended) {
      seg = newSegment(++this.counter, promptId, true)
      this.segments.push(seg)
    } else {
      seg = cur
      if (!seg.promptId) seg.promptId = promptId
    }
    seg.timeline.add({ at, action: 'prompt', target: firstLineOf(text), detail: detailOf(text, false) ?? undefined })
    seg.events.push({ type: 'prompt', promptId, text })
  }

  private assistant(o: Record<string, unknown>, at: string | null): void {
    const message = isRecord(o['message']) ? o['message'] : {}
    const seg = this.segment(str(o['promptId']))
    const id = str(message['id'])
    const usage = message['usage']
    if (id && isRecord(usage)) {
      const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
      seg.usage.set(id, { input: n(usage['input_tokens']) + n(usage['cache_creation_input_tokens']), output: n(usage['output_tokens']) })
    }
    if (o['isApiErrorMessage'] === true) {
      const text = textOf(message['content'])
      seg.timeline.add({ at, action: 'error', target: str(o['error']) ?? 'api', detail: detailOf(text, false) ?? undefined })
      seg.events.push({ type: 'failure', failure: { kind: 'api', text: str(o['error']) ?? 'unknown', detail: detailOf(text, true) } })
      return
    }
    const content = Array.isArray(message['content']) ? message['content'].filter(isRecord) : []
    for (const block of content) {
      if (block['type'] === 'text' && typeof block['text'] === 'string') {
        const target = firstLineOf(block['text'])
        if (target) seg.timeline.add({ at, action: 'say', target, detail: detailOf(block['text'], false) ?? undefined })
      } else if (block['type'] === 'tool_use') {
        const name = str(block['name'])
        const toolId = str(block['id'])
        if (!name) continue
        const tool = claudeTool(name, block['input'])
        if (toolId) {
          this.open.set(toolId, { tool })
          if (this.open.size > 500) {
            const first = this.open.keys().next().value
            if (first !== undefined) this.open.delete(first)
          }
        }
        seg.events.push({ type: 'tool-start', toolUseId: toolId, tool, summary: summarizeTool(name, block['input']) })
        const action = actionOf(tool)
        if (!action) continue
        const target = toolTarget(tool, str(o['cwd']), this.caseInsensitive)
        const running = tool.kind === 'command' || tool.kind === 'subagent'
        seg.timeline.add({ at, action, target, ...(running ? { outcome: 'running' as const } : {}) }, toolId)
      }
      // `thinking` y lo demás: nunca se leen.
    }
  }

  private result(
    id: string,
    outcome: StepOutcome,
    text: string | null,
    tur: unknown,
    at: string | null
  ): void {
    const seg = this.current
    if (!seg) return
    const opened = this.open.get(id)
    this.open.delete(id)
    const tool = opened?.tool ?? null
    const entry = seg.timeline.tool(id)
    const r = isRecord(tur) ? tur : null
    let lines: { added: number; removed: number } | null = null
    let created = false
    if (tool && (tool.kind === 'edit' || tool.kind === 'write') && outcome === 'ok' && r) {
      lines = patchLines(r['structuredPatch'])
      created = r['type'] === 'create'
    }
    let output: string | null = null
    if (tool?.kind === 'command') {
      if (r && (typeof r['stdout'] === 'string' || typeof r['stderr'] === 'string')) {
        output = tail([r['stdout'], r['stderr']].filter((v): v is string => typeof v === 'string' && v !== '').join('\n'))
      } else if (text) {
        output = tail(text)
      } else if (typeof tur === 'string') {
        output = tail(tur)
      }
    }
    const exitCode = outcome === 'failed' && tool?.kind === 'command' ? parseExitCode(text ?? (typeof tur === 'string' ? tur : null)) : null
    if (entry) {
      const patch: Parameters<typeof seg.timeline.update>[1] = { outcome }
      if (lines) patch.lines = lines
      if (tool?.kind === 'write') patch.action = created ? 'create' : 'edit'
      if (outcome !== 'ok' && tool?.kind === 'command' && output) patch.detail = detailOf(output, true) ?? undefined
      if (tool?.kind === 'subagent' && r && typeof r['agentId'] === 'string') patch.subagentId = r['agentId'].slice(0, 128)
      seg.timeline.update(entry, patch, id)
    }
    if (tool?.kind === 'subagent' && r && r['status'] === 'completed') {
      seg.timeline.add({
        at,
        action: 'subagent-end',
        target: entry?.target ?? null,
        outcome,
        ...(typeof r['agentId'] === 'string' ? { subagentId: r['agentId'].slice(0, 128) } : {})
      })
    }
    if (!tool) return
    const event: TurnEvent = {
      type: 'tool-end',
      toolUseId: id,
      tool,
      outcome,
      exitCode,
      output,
      fileChange: tool.kind === 'write' ? (created ? 'created' : r && r['type'] === 'update' ? 'edited' : 'unknown') : null,
      lines
    }
    seg.events.push(event)
  }

  private system(o: Record<string, unknown>, at: string | null): void {
    const subtype = str(o['subtype'])
    const seg = this.current
    if (!seg) return
    if (subtype === 'turn_duration') {
      if (seg.ended) return
      seg.timeline.settle('unknown')
      seg.timeline.add({ at, action: 'end', target: null })
      seg.events.push({ type: 'stop' })
      seg.ended = true
    } else if (subtype === 'compact_boundary') {
      if (!seg.ended) seg.timeline.add({ at, action: 'compact', target: null })
    }
  }
}

/** Marcador en bytes del `promptId` de un turno en el transcript. */
export function claudePromptMarker(promptId: string): Buffer {
  return Buffer.from(`"promptId":"${promptId}"`)
}

/** Lector incremental del transcript (ya confinado con `resolveTranscript`). */
export function createClaudeTurnReader(file: string, platform: NodeJS.Platform = process.platform): TurnFileReader {
  return new TurnFileReader({
    file,
    source: 'transcript',
    marker: claudePromptMarker,
    newParser: (start) => new ClaudeTurnParser(start, platform === 'win32')
  })
}
