import { describe, expect, it } from 'vitest'
import { PROVIDER_INFO } from './providers'
import { emptyTurnDigest, isNewerDigest, MAX_ASKED, MAX_DIGEST_FILES, TURN_FIELDS } from './turn'
import type { TurnDigest, TurnTimeline } from './turn'
import {
  parseAgentTurnEvent,
  parseTurnDigest,
  parseTurnTimeline,
  TurnTimelineRequestSchema,
  TurnWatchIdsSchema
} from './turnSchemas'

const AGENT = '00000000-0000-4000-8000-000000000001'

function digest(patch: Partial<TurnDigest> = {}): TurnDigest {
  return {
    ...emptyTurnDigest('claude'),
    promptId: 'p-1',
    turn: 1,
    rev: 3,
    phase: 'working',
    startedAt: '2026-12-14T10:00:00.000Z',
    asked: { text: 'Arregla el login', truncated: false, at: '2026-12-14T10:00:00.000Z', followUps: ['y los tests'] },
    files: [{ path: 'src/a.ts', change: 'edited', added: 3, removed: 1, touches: 2 }],
    filesTotal: 1,
    commands: {
      total: 1,
      failed: 0,
      recent: [{ text: 'npm test', kind: 'test', outcome: 'ok', exitCode: 0, at: '2026-12-14T10:01:00.000Z' }]
    },
    tests: {
      command: 'npm test',
      outcome: 'passed',
      passed: 10,
      failed: 0,
      skipped: null,
      runner: 'vitest',
      at: '2026-12-14T10:01:00.000Z'
    },
    current: 'Bash npm test',
    ...patch
  }
}

describe('modelo del turno', () => {
  it('el digest vacío y uno completo pasan el esquema', () => {
    expect(parseTurnDigest(emptyTurnDigest('grok'))).not.toBeNull()
    expect(parseTurnDigest(digest())).not.toBeNull()
    expect(parseAgentTurnEvent({ agentId: AGENT, digest: digest() })).not.toBeNull()
  })

  it('rechaza lo que pasa de los topes', () => {
    const tooLong = digest({ asked: { text: 'x'.repeat(MAX_ASKED + 10), truncated: true, at: 'x', followUps: [] } })
    expect(parseTurnDigest(tooLong)).toBeNull()
    const file = { path: 'a.ts', change: 'edited' as const, added: null, removed: null, touches: 1 }
    expect(parseTurnDigest(digest({ files: Array.from({ length: MAX_DIGEST_FILES + 1 }, () => file) }))).toBeNull()
    expect(parseTurnDigest({ ...digest(), phase: 'whatever' })).toBeNull()
    expect(parseTurnDigest({ ...digest(), unavailable: ['nope'] })).toBeNull()
    expect(parseAgentTurnEvent({ agentId: 'no-uuid', digest: digest() })).toBeNull()
  })

  it('la línea de tiempo y su petición', () => {
    const timeline: TurnTimeline = {
      agentId: AGENT,
      promptId: null,
      source: 'transcript',
      entries: [
        { seq: 1, at: null, action: 'prompt', target: 'Hola' },
        { seq: 2, at: null, action: 'read', target: 'a.ts', count: 3 },
        { seq: 3, at: null, action: 'run', target: 'npm test', outcome: 'failed', detail: 'boom' }
      ],
      truncated: false,
      lastSeq: 3,
      epoch: 'e1',
      tokens: null
    }
    expect(parseTurnTimeline(timeline)).not.toBeNull()
    expect(parseTurnTimeline({ ...timeline, entries: [{ seq: 1, at: null, action: 'dance', target: null }] })).toBeNull()
    expect(TurnTimelineRequestSchema.safeParse({ turn: 'current' }).success).toBe(true)
    expect(TurnTimelineRequestSchema.safeParse({ turn: 'current', afterSeq: 4, epoch: 'e' }).success).toBe(true)
    expect(TurnTimelineRequestSchema.safeParse({ turn: 'next' }).success).toBe(false)
    expect(TurnTimelineRequestSchema.safeParse({ turn: 'current', path: 'C:/x' }).success).toBe(false)
    expect(TurnWatchIdsSchema.safeParse([AGENT]).success).toBe(true)
    expect(TurnWatchIdsSchema.safeParse(['../x']).success).toBe(false)
  })

  it('capacidades: Claude todo; Grok sin responder en la app', () => {
    expect([...PROVIDER_INFO.claude.capabilities.turn]).toEqual([...TURN_FIELDS])
    expect(PROVIDER_INFO.grok.capabilities.turn).not.toContain('answerInApp')
    expect(PROVIDER_INFO.grok.capabilities.turn).toContain('timeline')
    expect(PROVIDER_INFO.grok.capabilities.turn).toContain('exitCodes')
  })

  it('isNewerDigest: por turno y luego por rev', () => {
    expect(isNewerDigest(null, digest())).toBe(true)
    expect(isNewerDigest(digest({ rev: 3 }), digest({ rev: 4 }))).toBe(true)
    expect(isNewerDigest(digest({ rev: 4 }), digest({ rev: 4 }))).toBe(false)
    expect(isNewerDigest(digest({ turn: 1, rev: 9 }), digest({ turn: 2, rev: 1 }))).toBe(true)
  })
})
