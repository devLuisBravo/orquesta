// Resumen del turno de un agente («Pediste / Hizo / Ahora / Falló», `docs/rediseno/02-linea-de-tiempo.md` §4).
// Función pura como `activity.ts`: `reduceTurn(state, event, ctx)` → estado nuevo. La alimentan los hooks que ya llegan
// (traducidos a `TurnEvent` por cada adaptador) sin leer archivos; el lector del transcript la reutiliza para
// reconstruir un turno. Solo cuenta lo del agente principal: lo de un subagente llega como su resumen (`subagent`).

import { parseAgentMessage } from '@shared/agentLinks'
import {
  emptyTurnDigest,
  MAX_ASKED,
  MAX_COMMAND_TEXT,
  MAX_CURRENT,
  MAX_DIGEST_BYTES,
  MAX_DIGEST_FILES,
  MAX_DIGEST_SUBAGENTS,
  MAX_FAILURE_TEXT,
  MAX_FILE_PATH,
  MAX_FOLLOW_UP,
  MAX_FOLLOW_UPS,
  MAX_RECENT_COMMANDS,
  TURN_FIELDS
} from '@shared/turn'
import type {
  CommandKind,
  FileChange,
  StepOutcome,
  TurnCommand,
  TurnDigest,
  TurnFailure,
  TurnField,
  TurnFile,
  TurnSubagent
} from '@shared/turn'
import type { ProviderId } from '@shared/providers'
import type { SubagentStatus } from '@shared/types'
import { classifyCommand, commandLine, deletedPaths, gitEffect, outputTail, parseTestSummary } from './turnCommands'

// ── Eventos ──

/** Herramienta en un formato común (el mapa de cada proveedor está en su adaptador). */
export type NormalizedTool =
  | { kind: 'edit' | 'write'; path: string }
  | { kind: 'command'; command: string }
  | {
      kind: 'read' | 'search' | 'web' | 'mcp' | 'skill' | 'subagent' | 'ask' | 'plan' | 'other'
      target: string | null
    }

export type TurnEvent =
  | { type: 'prompt'; promptId: string | null; text: string }
  | { type: 'tool-start'; toolUseId: string | null; tool: NormalizedTool; summary: string }
  | {
      type: 'tool-end'
      toolUseId: string | null
      tool: NormalizedTool
      outcome: StepOutcome
      exitCode: number | null
      /** Final de la salida (solo comandos), sin sanear: ≤ `TEST_OUTPUT_TAIL` caracteres. */
      output: string | null
      fileChange: FileChange | null
      lines: { added: number; removed: number } | null
    }
  /** Subagentes del agente (del `SubagentTracker`), con su inicio para quedarse con los del turno. */
  | { type: 'subagents'; subagents: (TurnSubagent & { startedAt: string })[] }
  /** Te necesita. `permission`: el permiso deducido en los proveedores que no lo dejan responder en la app. */
  | { type: 'needs-input'; permission?: string | null }
  | { type: 'stop' }
  | { type: 'failure'; failure: TurnFailure }
  | { type: 'interrupted' }
  /** Tokens acumulados de la sesión (los del turno salen de restar los del principio). */
  | { type: 'tokens'; total: { input: number; output: number } | null }

/** Lo que el reductor necesita saber del agente. */
export interface TurnContext {
  provider: ProviderId
  /** Carpeta de trabajo del agente (rutas relativas a ella). */
  cwd: string | null
  /** Windows: las rutas se comparan sin mayúsculas. */
  caseInsensitive: boolean
  /** Lo que este proveedor no da (además de lo que falte en sus capacidades). */
  unavailable: readonly TurnField[]
  /** ISO */
  now: string
}

// ── Estado ──

const MAX_TRACKED_FILES = 500
const MAX_OPEN_TOOLS = 500

interface FileSlot extends TurnFile {
  key: string
  /** Orden de primera aparición (desempate estable). */
  order: number
}

interface OpenTool {
  id: string
  summary: string
  /** Índice del comando en `commands` (solo comandos). */
  command: number | null
}

interface CommandSlot extends TurnCommand {
  toolUseId: string | null
}

interface CommandFailure {
  text: string
  kind: CommandKind
  exitCode: number | null
  detail: string | null
}

export interface TurnState {
  digest: TurnDigest
  files: FileSlot[]
  /** Todos los comandos del turno (para casar su resultado); en el digest solo van los últimos. */
  commands: CommandSlot[]
  open: OpenTool[]
  commandFailure: CommandFailure | null
  apiOrProcess: TurnFailure | null
  tokensAtStart: { input: number; output: number } | null
  tokensNow: { input: number; output: number } | null
  nextOrder: number
}

export function initialTurnState(provider: ProviderId): TurnState {
  return {
    digest: emptyTurnDigest(provider),
    files: [],
    commands: [],
    open: [],
    commandFailure: null,
    apiOrProcess: null,
    tokensAtStart: null,
    tokensNow: null,
    nextOrder: 0
  }
}

const OPEN_PHASES = new Set<TurnDigest['phase']>(['working', 'needs-input'])

/** ¿Hay un encargo abierto (el mismo criterio que `workStartedAt`)? */
export function isTurnOpen(state: TurnState): boolean {
  return state.digest.turn > 0 && OPEN_PHASES.has(state.digest.phase)
}

// ── Utilidades ──

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** Quita los envoltorios `<pasted_content …>` (lo pegado ya llega expandido dentro) y espacios de los extremos. */
export function cleanPrompt(text: string): string {
  return text
    .replace(/<\/?pasted_content(?:\s[^>]*)?>/g, '')
    .replace(/\r\n?/g, '\n')
    .trim()
}

function slash(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
}

function isAbsolutePath(path: string): boolean {
  return /^(?:[A-Za-z]:\/|\/)/.test(path)
}

function baseName(path: string): string {
  const parts = path.split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

/** Ruta relativa al cwd del agente, con `/`; si sale de él, solo el nombre. */
export function relativePath(path: string, cwd: string | null, caseInsensitive: boolean): string {
  let p = slash(path.trim())
  if (p.startsWith('./')) p = p.slice(2)
  if (!isAbsolutePath(p)) return clip(p, MAX_FILE_PATH)
  if (cwd) {
    const base = slash(cwd.trim()).replace(/\/$/, '')
    const a = caseInsensitive ? p.toLowerCase() : p
    const b = caseInsensitive ? base.toLowerCase() : base
    if (a.startsWith(`${b}/`)) return clip(p.slice(base.length + 1), MAX_FILE_PATH)
  }
  return clip(baseName(p), MAX_FILE_PATH)
}

function fileKey(path: string, caseInsensitive: boolean): string {
  return caseInsensitive ? path.toLowerCase() : path
}

/** Primero los creados y luego por nº de cambios (y por orden de aparición). */
function sortFiles(files: FileSlot[]): FileSlot[] {
  return [...files].sort((a, b) => {
    const ca = a.change === 'created' ? 0 : 1
    const cb = b.change === 'created' ? 0 : 1
    if (ca !== cb) return ca - cb
    if (a.touches !== b.touches) return b.touches - a.touches
    return a.order - b.order
  })
}

function publicFile(f: FileSlot): TurnFile {
  return { path: f.path, change: f.change, added: f.added, removed: f.removed, touches: f.touches }
}

function publicCommand(c: CommandSlot): TurnCommand {
  return { text: c.text, kind: c.kind, outcome: c.outcome, exitCode: c.exitCode, at: c.at }
}

// ── Reductor ──

/** Turno nuevo a partir de un prompt. */
function startTurn(state: TurnState, promptId: string | null, text: string, ctx: TurnContext): TurnState {
  // Un mensaje de otro agente (`agent_send`): el encargo es suyo, sin la cabecera («Le pidió api-auth»).
  const fromAgent = parseAgentMessage(cleanPrompt(text))
  const clean = fromAgent ? fromAgent.text.trim() : cleanPrompt(text)
  const base = initialTurnState(ctx.provider)
  return {
    ...base,
    tokensAtStart: state.tokensNow,
    tokensNow: state.tokensNow,
    digest: {
      ...base.digest,
      promptId,
      turn: state.digest.turn + 1,
      rev: state.digest.rev,
      phase: 'working',
      startedAt: ctx.now,
      asked: {
        text: clip(clean, MAX_ASKED),
        truncated: clean.length > MAX_ASKED,
        at: ctx.now,
        followUps: [],
        ...(fromAgent ? { from: fromAgent.from } : {})
      },
      tokens: state.tokensNow ? { input: 0, output: 0 } : null
    }
  }
}

/** Vuelve a `working` si estaba esperando o ya había acabado (trabajo del principal). */
function working(d: TurnDigest): TurnDigest {
  if (d.phase === 'working') return d
  return { ...d, phase: 'working', endedAt: null, pendingPermission: null }
}

function upsertFile(
  state: TurnState,
  path: string,
  change: FileChange,
  lines: { added: number; removed: number } | null,
  ctx: TurnContext
): TurnState {
  const rel = relativePath(path, ctx.cwd, ctx.caseInsensitive)
  if (!rel) return state
  const key = fileKey(rel, ctx.caseInsensitive)
  const files = [...state.files]
  const i = files.findIndex((f) => f.key === key)
  if (i < 0) {
    if (files.length >= MAX_TRACKED_FILES) return { ...state, digest: { ...state.digest, filesTotal: state.digest.filesTotal + 1 } }
    files.push({
      key,
      order: state.nextOrder,
      path: rel,
      change,
      added: lines ? lines.added : null,
      removed: lines ? lines.removed : null,
      touches: 1
    })
    return { ...state, files, nextOrder: state.nextOrder + 1 }
  }
  const prev = files[i] as FileSlot
  const nextChange: FileChange =
    change === 'deleted'
      ? 'deleted'
      : prev.change === 'created'
        ? 'created'
        : change === 'unknown'
          ? prev.change === 'deleted'
            ? 'unknown'
            : prev.change
          : change
  // Las líneas se suman mientras se conozcan todas; un cambio sin ellas deja el total en «no se sabe».
  const known = change === 'deleted' || (lines !== null && prev.added !== null && prev.removed !== null)
  files[i] = {
    ...prev,
    change: nextChange,
    added: change === 'deleted' ? prev.added : known && lines ? (prev.added as number) + lines.added : null,
    removed: change === 'deleted' ? prev.removed : known && lines ? (prev.removed as number) + lines.removed : null,
    touches: prev.touches + 1
  }
  return { ...state, files }
}

function withFilesDigest(state: TurnState): TurnState {
  const sorted = sortFiles(state.files)
  return {
    ...state,
    digest: {
      ...state.digest,
      files: sorted.slice(0, MAX_DIGEST_FILES).map(publicFile),
      filesTotal: Math.max(state.digest.filesTotal, state.files.length)
    }
  }
}

function withCommandsDigest(state: TurnState): TurnState {
  const failed = state.commands.filter((c) => c.outcome === 'failed').length
  return {
    ...state,
    digest: {
      ...state.digest,
      commands: {
        total: state.commands.length,
        failed,
        recent: state.commands.slice(-MAX_RECENT_COMMANDS).map(publicCommand)
      }
    }
  }
}

/** `failure`: API > proceso > interrupción > último comando fallido (si no se arregló después). */
function withFailure(state: TurnState): TurnState {
  let failure: TurnFailure | null = state.apiOrProcess
  if (!failure && state.commandFailure) {
    const f = state.commandFailure
    failure = { kind: 'command', text: f.text, detail: f.detail, exitCode: f.exitCode }
  }
  return { ...state, digest: { ...state.digest, failure } }
}

function onToolStart(state: TurnState, e: Extract<TurnEvent, { type: 'tool-start' }>, ctx: TurnContext): TurnState {
  let s: TurnState = { ...state, digest: working(state.digest) }
  const summary = clip(e.summary, MAX_CURRENT)
  let command: number | null = null
  if (e.tool.kind === 'command') {
    const slot: CommandSlot = {
      text: commandLine(e.tool.command, MAX_COMMAND_TEXT),
      kind: classifyCommand(e.tool.command),
      outcome: 'running',
      exitCode: null,
      at: ctx.now,
      toolUseId: e.toolUseId
    }
    command = s.commands.length
    s = withCommandsDigest({ ...s, commands: [...s.commands, slot] })
  } else if (e.tool.kind === 'read' || e.tool.kind === 'search') {
    s = { ...s, digest: { ...s.digest, reads: s.digest.reads + 1 } }
  }
  const open = [...s.open, { id: e.toolUseId ?? `#${s.digest.rev}`, summary, command }].slice(-MAX_OPEN_TOOLS)
  return { ...s, open, digest: { ...s.digest, current: summary } }
}

function onToolEnd(state: TurnState, e: Extract<TurnEvent, { type: 'tool-end' }>, ctx: TurnContext): TurnState {
  const idx = e.toolUseId ? state.open.findIndex((o) => o.id === e.toolUseId) : -1
  const opened = idx >= 0 ? (state.open[idx] as OpenTool) : null
  const open = idx >= 0 ? state.open.filter((_, i) => i !== idx) : state.open
  let s: TurnState = { ...state, open, digest: working(state.digest) }
  const last = open[open.length - 1]
  s = { ...s, digest: { ...s.digest, current: last ? last.summary : null } }

  const tool = e.tool
  if ((tool.kind === 'edit' || tool.kind === 'write') && e.outcome === 'ok') {
    const change: FileChange = tool.kind === 'edit' ? 'edited' : (e.fileChange ?? 'unknown')
    s = withFilesDigest(upsertFile(s, tool.path, change, e.lines, ctx))
  }

  if (tool.kind === 'command') {
    let commands = s.commands
    let index = opened?.command ?? null
    if (index === null) {
      // Sin su `tool-start` (hook perdido o anfitrión reiniciado): se añade ahora.
      commands = [
        ...commands,
        {
          text: commandLine(tool.command, MAX_COMMAND_TEXT),
          kind: classifyCommand(tool.command),
          outcome: 'running',
          exitCode: null,
          at: ctx.now,
          toolUseId: e.toolUseId
        }
      ]
      index = commands.length - 1
    }
    const prev = commands[index] as CommandSlot
    const exitCode = e.exitCode ?? (e.outcome === 'ok' && ctx.provider === 'claude' ? 0 : null)
    const slot: CommandSlot = { ...prev, outcome: e.outcome, exitCode }
    commands = commands.map((c, i) => (i === index ? slot : c))
    s = withCommandsDigest({ ...s, commands })

    if (e.outcome === 'failed') {
      s = {
        ...s,
        commandFailure: {
          text: clip(slot.text, MAX_FAILURE_TEXT),
          kind: slot.kind,
          exitCode,
          detail: outputTail(e.output)
        }
      }
    } else if (e.outcome === 'ok' && s.commandFailure) {
      // Se arregló: el mismo comando o uno del mismo tipo (tests, build, lint, typecheck) salió bien.
      const f = s.commandFailure
      const sameKind = f.kind !== 'other' && f.kind !== 'git' && f.kind !== 'install' && f.kind === slot.kind
      if (sameKind || f.text === slot.text) s = { ...s, commandFailure: null }
    }

    if (slot.kind === 'test' && (e.outcome === 'ok' || e.outcome === 'failed')) {
      const sum = parseTestSummary(e.output, exitCode ?? (e.outcome === 'ok' ? 0 : null))
      const outcome = e.outcome === 'failed' && sum.outcome === 'passed' ? 'failed' : sum.outcome
      s = {
        ...s,
        digest: {
          ...s.digest,
          tests: { command: slot.text, outcome, passed: sum.passed, failed: sum.failed, skipped: sum.skipped, runner: sum.runner, at: ctx.now }
        }
      }
    }

    if (e.outcome === 'ok') {
      const git = gitEffect(tool.command, e.output)
      if (git.commit || git.push || git.prCreate) {
        const g = s.digest.git ?? { commits: 0, pushed: false, pr: null }
        s = {
          ...s,
          digest: {
            ...s.digest,
            git: { commits: g.commits + (git.commit ? 1 : 0), pushed: g.pushed || git.push, pr: git.pr ?? g.pr }
          }
        }
      }
      const deleted = deletedPaths(tool.command)
      if (deleted.length > 0) {
        for (const path of deleted) s = upsertFile(s, path, 'deleted', null, ctx)
        s = withFilesDigest(s)
      }
    }
    s = withFailure(s)
  }
  return s
}

function onSubagents(state: TurnState, e: Extract<TurnEvent, { type: 'subagents' }>): TurnState {
  const since = state.digest.startedAt
  const mine = since ? e.subagents.filter((a) => a.startedAt >= since) : e.subagents
  const running = mine.filter((a) => a.status === ('running' satisfies SubagentStatus)).length
  const items = mine.slice(-MAX_DIGEST_SUBAGENTS).map((a) => ({ id: a.id, type: a.type, description: a.description, status: a.status }))
  const prev = state.digest.subagents
  if (prev.total === mine.length && prev.running === running && JSON.stringify(prev.items) === JSON.stringify(items)) return state
  return { ...state, digest: { ...state.digest, subagents: { total: mine.length, running, items } } }
}

function closeTurn(state: TurnState, phase: TurnDigest['phase'], ctx: TurnContext): TurnState {
  const commands = state.commands.map((c) => (c.outcome === 'running' ? { ...c, outcome: 'unknown' as const } : c))
  const s = withCommandsDigest({ ...state, commands, open: [] })
  return {
    ...s,
    digest: { ...s.digest, phase, endedAt: ctx.now, current: null, pendingPermission: null }
  }
}

/** Lo que el proveedor no da y lo que no se supo en este turno. */
function unavailableOf(state: TurnState, ctx: TurnContext): TurnField[] {
  const out = new Set<TurnField>(ctx.unavailable)
  const d = state.digest
  if (d.tokens === null) out.add('turnTokens')
  if (d.partial && d.asked === null) out.add('asked')
  return TURN_FIELDS.filter((f) => out.has(f))
}

/** Recorta `followUps`, `files`, `detail` y lo pedido hasta que el digest serializado quepa en `MAX_DIGEST_BYTES`. */
export function fitDigest(d: TurnDigest): TurnDigest {
  const size = (x: TurnDigest): number => Buffer.byteLength(JSON.stringify(x), 'utf8')
  if (size(d) <= MAX_DIGEST_BYTES) return d
  let out: TurnDigest = d
  if (out.asked && out.asked.followUps.length > 0) {
    out = { ...out, asked: { ...out.asked, followUps: out.asked.followUps.map((f) => clip(f, 120)).slice(-1) } }
  }
  while (size(out) > MAX_DIGEST_BYTES && out.files.length > 5) out = { ...out, files: out.files.slice(0, Math.floor(out.files.length / 2)) }
  if (size(out) > MAX_DIGEST_BYTES && out.failure?.detail) out = { ...out, failure: { ...out.failure, detail: clip(out.failure.detail, 300) } }
  if (size(out) > MAX_DIGEST_BYTES && out.asked) {
    // Lo pedido es lo último que se recorta: lo justo para caber.
    const over = size(out) - MAX_DIGEST_BYTES
    const keep = Math.max(200, out.asked.text.length - over - 16)
    out = { ...out, asked: { ...out.asked, text: clip(out.asked.text, keep), truncated: true, followUps: [] } }
  }
  return out
}

/** Aplica un evento. Devuelve el mismo estado si no cambió nada visible. */
export function reduceTurn(state: TurnState, event: TurnEvent, ctx: TurnContext): TurnState {
  let next: TurnState
  switch (event.type) {
    case 'prompt': {
      if (!isTurnOpen(state)) {
        next = startTurn(state, event.promptId, event.text, ctx)
        break
      }
      // Corrección dentro del mismo encargo.
      const text = clip(cleanPrompt(event.text), MAX_FOLLOW_UP)
      const asked = state.digest.asked
      if (!asked || text === '') {
        next = { ...state, digest: working(state.digest) }
        break
      }
      next = {
        ...state,
        digest: { ...working(state.digest), asked: { ...asked, followUps: [...asked.followUps, text].slice(-MAX_FOLLOW_UPS) } }
      }
      break
    }
    case 'tool-start':
      if (state.digest.turn === 0) return state
      next = onToolStart(state, event, ctx)
      break
    case 'tool-end':
      if (state.digest.turn === 0) return state
      next = onToolEnd(state, event, ctx)
      break
    case 'subagents':
      if (state.digest.turn === 0) return state
      next = onSubagents(state, event)
      if (next === state) return state
      break
    case 'needs-input':
      if (state.digest.turn === 0) return state
      next = {
        ...state,
        digest: {
          ...state.digest,
          phase: 'needs-input',
          endedAt: null,
          pendingPermission: event.permission ? clip(event.permission, MAX_CURRENT) : null
        }
      }
      break
    case 'stop':
      if (!isTurnOpen(state)) return state
      next = withFailure(closeTurn(state, 'done', ctx))
      break
    case 'failure': {
      if (state.digest.turn === 0) return state
      const failure = { ...event.failure, text: clip(event.failure.text, MAX_FAILURE_TEXT) }
      next = withFailure(closeTurn({ ...state, apiOrProcess: failure }, 'failed', ctx))
      break
    }
    case 'interrupted':
      if (!isTurnOpen(state)) return state
      next = withFailure(
        closeTurn({ ...state, apiOrProcess: state.apiOrProcess ?? { kind: 'interrupted', text: 'interrupted', detail: null } }, 'interrupted', ctx)
      )
      break
    case 'tokens': {
      const total = event.total
      if (!total) return state
      // Antes del primer prompt, el total es la base del primer turno.
      if (state.digest.turn === 0) return { ...state, tokensNow: total, tokensAtStart: total }
      const start = state.tokensAtStart
      const tokens = start
        ? { input: Math.max(0, total.input - start.input), output: Math.max(0, total.output - start.output) }
        : null
      const prev = state.digest.tokens
      if (prev && tokens && prev.input === tokens.input && prev.output === tokens.output) return { ...state, tokensNow: total }
      if (!prev && !tokens) return { ...state, tokensNow: total }
      next = { ...state, tokensNow: total, digest: { ...state.digest, tokens } }
      break
    }
    default:
      return state
  }
  const digest = fitDigest({ ...next.digest, rev: state.digest.rev + 1 })
  return { ...next, digest: { ...digest, unavailable: unavailableOf({ ...next, digest }, ctx) } }
}
