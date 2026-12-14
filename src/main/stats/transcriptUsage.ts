// Tokens de un agente leídos de sus transcripts (.jsonl) de Claude Code. Solo lectura, incremental.
// Cada mensaje del asistente se repite en varias líneas con su `usage`: vale el último de cada `message.id`.

import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, posix, win32 } from 'node:path'
import type { TokenUsage } from '@shared/types'
import type { Env } from '../env/shellEnv'

const READ_CHUNK_BYTES = 1024 * 1024
const NEWLINE = 0x0a
const USAGE_MARKER = Buffer.from('"usage"')
const AI_TITLE_PREFIX = Buffer.from('{"type":"ai-title"')
const CUSTOM_TITLE_PREFIX = Buffer.from('{"type":"custom-title"')
/** Más largo no es un título: no se parsea. */
const MAX_TITLE_LINE_BYTES = 4096

/**
 * Títulos que Claude Code escribe en el transcript (sin modelo extra): `ai-title` (`aiTitle`, el que genera si la
 * sesión no tiene nombre) y `custom-title` (`customTitle`, de `--name` o `/rename`). null = aún no hay.
 */
export interface SessionTitles {
  aiTitle: string | null
  customTitle: string | null
}

export const NO_TITLES: SessionTitles = { aiTitle: null, customTitle: null }

function startsWithBytes(line: Buffer, prefix: Buffer): boolean {
  return line.length >= prefix.length && line.subarray(0, prefix.length).equals(prefix)
}

/** Valor de `field` de una línea de título; null si no se entiende. */
export function parseTitleLine(line: string, field: 'aiTitle' | 'customTitle'): string | null {
  let obj: unknown
  try {
    obj = JSON.parse(line)
  } catch {
    return null
  }
  if (typeof obj !== 'object' || obj === null) return null
  const value = (obj as Record<string, unknown>)[field]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

export const ZERO_USAGE: TokenUsage = { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 }

/** `<CLAUDE_CONFIG_DIR o ~/.claude>/projects` */
export function claudeProjectsDir(env: Env, home: string = homedir()): string {
  const configDir = env['CLAUDE_CONFIG_DIR']?.trim()
  return join(configDir ? configDir : join(home, '.claude'), 'projects')
}

/** ¿`file` está dentro de `root`? Ambas rutas ya resueltas (realpath). Sin mayúsculas en Windows. */
export function isInside(root: string, file: string, platform: NodeJS.Platform = process.platform): boolean {
  // Las rutas se interpretan con las reglas de la plataforma indicada, no con las del SO que ejecuta esto.
  const p = platform === 'win32' ? win32 : posix
  const norm = (v: string): string => (platform === 'win32' ? v.toLowerCase() : v)
  const rel = p.relative(norm(root), norm(file))
  return rel !== '' && !rel.startsWith('..') && !p.isAbsolute(rel)
}

/** Ruta real del transcript si es un `.jsonl` dentro de `projects`; si no, null. */
export function resolveTranscript(
  file: string,
  projectsDir: string,
  platform: NodeJS.Platform = process.platform
): Promise<string | null> {
  return resolveProjectFile(file, projectsDir, /\.jsonl$/i, platform)
}

/** Ruta real de un archivo con la extensión pedida si está dentro de `projects`; si no, null. */
export async function resolveProjectFile(
  file: string,
  projectsDir: string,
  extension: RegExp,
  platform: NodeJS.Platform = process.platform
): Promise<string | null> {
  if (!isAbsolute(file) || !extension.test(file)) return null
  try {
    const [realRoot, realFile] = await Promise.all([fs.realpath(projectsDir), fs.realpath(file)])
    return isInside(realRoot, realFile, platform) ? realFile : null
  } catch {
    return null
  }
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

/** `usage` de una línea del transcript, con todos los campos opcionales. null si no aplica. */
export function parseUsageLine(line: string): { id: string; usage: TokenUsage } | null {
  let obj: unknown
  try {
    obj = JSON.parse(line)
  } catch {
    return null
  }
  if (typeof obj !== 'object' || obj === null) return null
  const message = (obj as Record<string, unknown>)['message']
  if (typeof message !== 'object' || message === null) return null
  const m = message as Record<string, unknown>
  const id = m['id']
  const usage = m['usage']
  if (typeof id !== 'string' || id === '' || typeof usage !== 'object' || usage === null) return null
  const u = usage as Record<string, unknown>
  return {
    id,
    usage: {
      input: num(u['input_tokens']),
      output: num(u['output_tokens']),
      cacheCreation: num(u['cache_creation_input_tokens']),
      cacheRead: num(u['cache_read_input_tokens'])
    }
  }
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheCreation: a.cacheCreation + b.cacheCreation,
    cacheRead: a.cacheRead + b.cacheRead
  }
}

/**
 * Lee de `file` las líneas completas escritas desde `offset` y pasa cada una a `onLine` (sin el `\n`; el `Buffer`
 * solo vale durante la llamada). Devuelve el desplazamiento tras la última línea completa: una a medias se lee
 * entera la próxima vez. Si el archivo ha encogido, sigue desde `restart(size)`. Lanza si no se puede leer.
 */
export async function readNewLines(
  file: string,
  offset: number,
  onLine: (line: Buffer) => void,
  restart: (size: number) => number = () => 0
): Promise<number> {
  const handle = await fs.open(file, 'r')
  try {
    const { size } = await handle.stat()
    let position = size < offset ? Math.min(Math.max(0, restart(size)), size) : offset
    let consumed = position
    let carry: Buffer = Buffer.alloc(0)
    // Del tamaño de lo nuevo (casi siempre poco), hasta `READ_CHUNK_BYTES`.
    const chunk = Buffer.alloc(Math.min(READ_CHUNK_BYTES, size - position))
    while (position < size) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, size - position), position)
      if (bytesRead === 0) break
      position += bytesRead
      const data: Buffer = carry.length > 0 ? Buffer.concat([carry, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead)
      let start = 0
      for (let nl = data.indexOf(NEWLINE, start); nl !== -1; nl = data.indexOf(NEWLINE, start)) {
        onLine(data.subarray(start, nl))
        start = nl + 1
      }
      carry = Buffer.from(data.subarray(start))
      consumed = position - carry.length
    }
    return consumed
  } finally {
    await handle.close()
  }
}

/** Lector incremental de un `.jsonl`: recuerda el desplazamiento y deja las líneas a medias para la siguiente. */
export class TranscriptFileReader {
  private offset = 0
  private readonly byId = new Map<string, TokenUsage>()
  /** El último de cada tipo (Claude los reescribe a menudo; casi siempre igual). */
  titles: SessionTitles = NO_TITLES

  constructor(
    readonly file: string,
    /** Solo el transcript principal tiene títulos; los de subagentes no se miran. */
    private readonly withTitles = false
  ) {}

  /** Lee lo nuevo. Si el archivo ha encogido, empieza de cero. Lanza si no se puede leer. */
  async read(): Promise<void> {
    this.offset = await readNewLines(
      this.file,
      this.offset,
      (line) => this.consume(line),
      () => {
        this.byId.clear()
        this.titles = NO_TITLES
        return 0
      }
    )
  }

  private consume(line: Buffer): void {
    if (this.withTitles && line.length <= MAX_TITLE_LINE_BYTES) {
      if (startsWithBytes(line, AI_TITLE_PREFIX)) {
        const aiTitle = parseTitleLine(line.toString('utf8'), 'aiTitle')
        if (aiTitle) this.titles = { ...this.titles, aiTitle }
        return
      }
      if (startsWithBytes(line, CUSTOM_TITLE_PREFIX)) {
        const customTitle = parseTitleLine(line.toString('utf8'), 'customTitle')
        if (customTitle) this.titles = { ...this.titles, customTitle }
        return
      }
    }
    if (line.indexOf(USAGE_MARKER) === -1) return
    const parsed = parseUsageLine(line.toString('utf8'))
    if (parsed) this.byId.set(parsed.id, parsed.usage)
  }

  total(): TokenUsage {
    let sum = ZERO_USAGE
    for (const u of this.byId.values()) sum = addUsage(sum, u)
    return sum
  }
}

/** `<carpeta del transcript>/<sesión>/subagents/agent-*.jsonl` */
export async function listSubagentTranscripts(transcript: string): Promise<string[]> {
  const dir = join(dirname(transcript), basename(transcript).replace(/\.jsonl$/i, ''), 'subagents')
  let names: string[]
  try {
    names = await fs.readdir(dir)
  } catch {
    return []
  }
  return names.filter((n) => /^agent-.*\.jsonl$/i.test(n)).map((n) => join(dir, n))
}

/** Tokens de un agente: todos sus transcripts (cambian tras `/clear`) y los de sus subagentes. */
export class AgentUsage {
  private readonly transcripts = new Set<string>()
  private readonly readers = new Map<string, TranscriptFileReader>()
  private lastTitles: SessionTitles = NO_TITLES

  constructor(
    /** null = no se puede leer nada (p. ej. la cuenta del agente ya no existe). */
    private readonly projectsDir: () => string | null,
    private readonly platform: NodeJS.Platform = process.platform
  ) {}

  addTranscript(path: string): void {
    this.transcripts.add(path)
  }

  /** null si aún no hay nada legible; lanza si algo falla al leer. */
  async read(): Promise<TokenUsage | null> {
    const root = this.projectsDir()
    if (root === null) return null
    let total: TokenUsage | null = null
    for (const transcript of this.transcripts) {
      const real = await resolveTranscript(transcript, root, this.platform)
      if (!real) continue
      const files = [real, ...(await listSubagentTranscripts(real))]
      for (const file of files) {
        const safe = file === real ? real : await resolveTranscript(file, root, this.platform)
        if (!safe) continue
        let reader = this.readers.get(safe)
        if (!reader) {
          reader = new TranscriptFileReader(safe, file === real)
          this.readers.set(safe, reader)
        }
        await reader.read()
        total = addUsage(total ?? ZERO_USAGE, reader.total())
        // Tras `/clear` hay otro transcript: manda el último que tenga títulos.
        if (file === real && (reader.titles.aiTitle !== null || reader.titles.customTitle !== null)) {
          this.lastTitles = reader.titles
        }
      }
    }
    return total
  }

  /** Títulos de la sesión según la última lectura. */
  titles(): SessionTitles {
    return this.lastTitles
  }
}

export interface UsageTrackerOptions {
  /** `projects` de la cuenta de ese agente (cada cuenta tiene su carpeta; la 1, la heredada); null = nada. */
  projectsDir: (agentId: string) => string | null
  onUpdate(agentId: string, tokens: TokenUsage | null): void
  /** Cambiaron los títulos de la sesión (`ai-title`, `custom-title`) leídos en la misma pasada. */
  onTitles?(agentId: string, titles: SessionTitles): void
  /** Como mucho una lectura cada `minIntervalMs` por agente. */
  minIntervalMs?: number
  platform?: NodeJS.Platform
  now?: () => number
}

interface TrackedAgent {
  usage: AgentUsage
  lastStart: number
  timer: NodeJS.Timeout | null
  running: Promise<void> | null
  rerun: boolean
  last: TokenUsage | null
  lastTitles: SessionTitles
}

const sameUsage = (a: TokenUsage | null, b: TokenUsage | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.input === b.input &&
    a.output === b.output &&
    a.cacheCreation === b.cacheCreation &&
    a.cacheRead === b.cacheRead)

/** Refresco de tokens por agente con límite de frecuencia (y una última lectura diferida). */
export class UsageTracker {
  private readonly agents = new Map<string, TrackedAgent>()
  private readonly minInterval: number
  private readonly now: () => number

  constructor(private readonly opts: UsageTrackerOptions) {
    this.minInterval = opts.minIntervalMs ?? 2000
    this.now = opts.now ?? Date.now
  }

  private entry(agentId: string): TrackedAgent {
    let e = this.agents.get(agentId)
    if (!e) {
      e = {
        usage: new AgentUsage(() => this.opts.projectsDir(agentId), this.opts.platform),
        lastStart: Number.NEGATIVE_INFINITY,
        timer: null,
        running: null,
        rerun: false,
        last: null,
        lastTitles: NO_TITLES
      }
      this.agents.set(agentId, e)
    }
    return e
  }

  track(agentId: string, transcriptPath: string): void {
    this.entry(agentId).usage.addTranscript(transcriptPath)
  }

  /** Pide un refresco; se agrupa con los demás si llega antes de `minIntervalMs`. */
  refresh(agentId: string): void {
    const e = this.agents.get(agentId)
    if (!e || e.timer) return
    const wait = Math.max(0, e.lastStart + this.minInterval - this.now())
    e.timer = setTimeout(() => {
      e.timer = null
      void this.run(agentId, e)
    }, wait)
  }

  /** Lectura inmediata (tests y depuración). */
  async refreshNow(agentId: string): Promise<void> {
    const e = this.agents.get(agentId)
    if (e) await this.run(agentId, e)
  }

  forget(agentId: string): void {
    const e = this.agents.get(agentId)
    if (e?.timer) clearTimeout(e.timer)
    this.agents.delete(agentId)
  }

  dispose(): void {
    for (const id of [...this.agents.keys()]) this.forget(id)
  }

  private async run(agentId: string, e: TrackedAgent): Promise<void> {
    if (e.running) {
      e.rerun = true
      return e.running
    }
    e.lastStart = this.now()
    e.running = (async () => {
      let tokens: TokenUsage | null
      try {
        tokens = await e.usage.read()
      } catch (error) {
        console.warn(`[usage] No se pudo leer el transcript de ${agentId}:`, error)
        tokens = null
      }
      if (this.agents.get(agentId) !== e) return
      if (!sameUsage(tokens, e.last)) {
        e.last = tokens
        try {
          this.opts.onUpdate(agentId, tokens)
        } catch (error) {
          console.error('[usage] Error al notificar los tokens:', error)
        }
      }
      const titles = e.usage.titles()
      if (titles.aiTitle !== e.lastTitles.aiTitle || titles.customTitle !== e.lastTitles.customTitle) {
        e.lastTitles = titles
        try {
          this.opts.onTitles?.(agentId, titles)
        } catch (error) {
          console.error('[usage] Error al notificar el título:', error)
        }
      }
    })()
    try {
      await e.running
    } finally {
      e.running = null
      if (e.rerun) {
        e.rerun = false
        this.refresh(agentId)
      }
    }
  }
}
