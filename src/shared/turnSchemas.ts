// Esquemas zod del resumen y la línea de tiempo de los turnos (`./turn`). Los usa el anfitrión para validar las
// peticiones y el visor para validar lo que llega de otra máquina antes de guardarlo. Nunca en el preload.

import { z } from 'zod'
import { PROVIDERS } from './providers'
import {
  COMMAND_KINDS,
  FAILURE_KINDS,
  FILE_CHANGES,
  MAX_ASKED,
  MAX_COMMAND_TEXT,
  MAX_CURRENT,
  MAX_DIGEST_FILES,
  MAX_DIGEST_SUBAGENTS,
  MAX_FAILURE_DETAIL,
  MAX_FAILURE_TEXT,
  MAX_FILE_PATH,
  MAX_FOLLOW_UP,
  MAX_FOLLOW_UPS,
  MAX_RECENT_COMMANDS,
  MAX_TIMELINE_DETAIL,
  MAX_TIMELINE_ENTRIES,
  MAX_TIMELINE_TARGET,
  MAX_TURN_WATCH_IDS,
  STEP_OUTCOMES,
  TEST_OUTCOMES,
  TIMELINE_ACTIONS,
  TIMELINE_SOURCES,
  TURN_FIELDS,
  TURN_PHASES,
  type AgentTurnEvent,
  type TurnDigest,
  type TurnTimeline,
  type TurnTimelineRequest
} from './turn'
import { SUBAGENT_STATUSES } from './types'

const Iso = z.string().max(64)
const Count = z.int().min(0).max(1_000_000_000)
const Lines = z.int().min(0).max(100_000_000)
const ShortId = z.string().min(1).max(200)
const Tokens = z.object({ input: z.number().min(0), output: z.number().min(0) })

const TurnAskedSchema = z.object({
  text: z.string().max(MAX_ASKED + 1),
  truncated: z.boolean(),
  at: Iso,
  followUps: z.array(z.string().max(MAX_FOLLOW_UP + 1)).max(MAX_FOLLOW_UPS),
  from: z.string().max(80).optional()
})

const TurnFileSchema = z.object({
  path: z.string().min(1).max(MAX_FILE_PATH + 1),
  change: z.enum(FILE_CHANGES),
  added: Lines.nullable(),
  removed: Lines.nullable(),
  touches: Count
})

const TurnCommandSchema = z.object({
  text: z.string().max(MAX_COMMAND_TEXT + 1),
  kind: z.enum(COMMAND_KINDS),
  outcome: z.enum(STEP_OUTCOMES),
  exitCode: z.int().nullable(),
  at: Iso
})

const TurnTestsSchema = z.object({
  command: z.string().max(MAX_COMMAND_TEXT + 1),
  outcome: z.enum(TEST_OUTCOMES),
  passed: Count.nullable(),
  failed: Count.nullable(),
  skipped: Count.nullable(),
  runner: z.string().max(40).nullable(),
  at: Iso
})

const TurnSubagentSchema = z.object({
  id: ShortId,
  type: z.string().max(200),
  description: z.string().max(500).nullable(),
  status: z.enum(SUBAGENT_STATUSES)
})

const TurnGitSchema = z.object({
  commits: Count,
  pushed: z.boolean(),
  pr: z.object({ number: z.int().min(1), url: z.string().max(500) }).nullable()
})

const TurnFailureSchema = z.object({
  kind: z.enum(FAILURE_KINDS),
  text: z.string().max(MAX_FAILURE_TEXT + 1),
  detail: z.string().max(MAX_FAILURE_DETAIL + 1).nullable(),
  exitCode: z.int().nullable().optional()
})

export const TurnDigestSchema: z.ZodType<TurnDigest> = z.object({
  v: z.literal(1),
  provider: z.enum(PROVIDERS),
  promptId: ShortId.nullable(),
  turn: Count,
  rev: Count,
  phase: z.enum(TURN_PHASES),
  startedAt: Iso.nullable(),
  endedAt: Iso.nullable(),
  asked: TurnAskedSchema.nullable(),
  files: z.array(TurnFileSchema).max(MAX_DIGEST_FILES),
  filesTotal: Count,
  commands: z.object({
    total: Count,
    failed: Count,
    recent: z.array(TurnCommandSchema).max(MAX_RECENT_COMMANDS)
  }),
  tests: TurnTestsSchema.nullable(),
  subagents: z.object({
    total: Count,
    running: Count,
    items: z.array(TurnSubagentSchema).max(MAX_DIGEST_SUBAGENTS)
  }),
  git: TurnGitSchema.nullable(),
  reads: Count,
  current: z.string().max(MAX_CURRENT + 1).nullable(),
  pendingPermission: z.string().max(MAX_CURRENT + 1).nullable(),
  failure: TurnFailureSchema.nullable(),
  tokens: Tokens.nullable(),
  unavailable: z.array(z.enum(TURN_FIELDS)).max(TURN_FIELDS.length),
  partial: z.boolean()
})

export const AgentTurnEventSchema: z.ZodType<AgentTurnEvent> = z.object({
  agentId: z.uuid(),
  digest: TurnDigestSchema
})

const TimelineEntrySchema = z.object({
  seq: Count,
  at: Iso.nullable(),
  action: z.enum(TIMELINE_ACTIONS),
  target: z.string().max(MAX_TIMELINE_TARGET + 1).nullable(),
  count: Count.optional(),
  outcome: z.enum(STEP_OUTCOMES).optional(),
  detail: z.string().max(MAX_TIMELINE_DETAIL + 1).optional(),
  lines: z.object({ added: Lines, removed: Lines }).optional(),
  subagentId: ShortId.optional()
})

export const TurnTimelineSchema: z.ZodType<TurnTimeline> = z.object({
  agentId: z.uuid(),
  promptId: ShortId.nullable(),
  source: z.enum(TIMELINE_SOURCES),
  entries: z.array(TimelineEntrySchema).max(MAX_TIMELINE_ENTRIES),
  truncated: z.boolean(),
  lastSeq: Count,
  epoch: z.string().max(200),
  tokens: Tokens.nullable()
})

export const TurnTimelineRequestSchema: z.ZodType<TurnTimelineRequest> = z
  .object({
    turn: z.enum(['current', 'previous']),
    afterSeq: Count.optional(),
    epoch: z.string().max(200).optional()
  })
  .strict()

/** Argumento de `agent:turn-watch`. */
export const TurnWatchIdsSchema = z.array(z.uuid()).max(MAX_TURN_WATCH_IDS)

/** Digest que llega de otra máquina; null si no vale (se ignora). */
export function parseTurnDigest(value: unknown): TurnDigest | null {
  const r = TurnDigestSchema.safeParse(value)
  return r.success ? r.data : null
}

/** `agent:turn` que llega de otra máquina; null si no vale. */
export function parseAgentTurnEvent(value: unknown): AgentTurnEvent | null {
  const r = AgentTurnEventSchema.safeParse(value)
  return r.success ? r.data : null
}

/** Línea de tiempo que llega de otra máquina; null si no vale. */
export function parseTurnTimeline(value: unknown): TurnTimeline | null {
  const r = TurnTimelineSchema.safeParse(value)
  return r.success ? r.data : null
}
