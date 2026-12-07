import { describe, expect, it } from 'vitest'
import type { AgentInfo, AgentRecord } from '@shared/types'
import {
  conversationGone,
  daysUntilExpiry,
  dormantIds,
  dormantOf,
  expiryNotice,
  isConversationGone,
  lastSessionAgents
} from './history'

function rec(id: string, extra: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id,
    title: id,
    projectPath: 'C:\\repos\\a',
    kind: 'claude',
    agentName: null,
    worktree: null,
    branch: null,
    model: null,
    effort: null,
    permissionMode: null,
    createdAt: `2026-01-0${id}T10:00:00.000Z`,
    lastStatus: 'closed',
    ...extra
  }
}

const history = [
  rec('1'),
  rec('2', { archivedAt: '2026-02-01T00:00:00.000Z' }),
  rec('3', { endedWithApp: true }),
  rec('4', { projectPath: 'C:\\repos\\b', endedWithApp: true, archivedAt: '2026-02-02T00:00:00.000Z' })
]

describe('historial', () => {
  it('dormidos del proyecto, el más reciente primero y sin los archivados', () => {
    expect(dormantOf(history, 'c:/repos/a', true).map((r) => r.id)).toEqual(['3', '1'])
    expect(dormantOf(history, 'C:\\repos\\b', true)).toEqual([])
  })

  it('los de la última vez, sin archivados', () => {
    expect(lastSessionAgents(history).map((r) => r.id)).toEqual(['3'])
  })

  it('ids reservables', () => {
    expect([...dormantIds(history)]).toEqual(['1', '3'])
  })

  it('reconoce la conversación perdida', () => {
    const agent = {
      record: rec('1'),
      runtime: { status: 'error', errorMessage: 'La conversación ya no existe en este equipo.' }
    } as AgentInfo
    expect(conversationGone(agent)).toBe(true)
    expect(conversationGone({ ...agent, runtime: { ...agent.runtime, status: 'closed' } })).toBe(false)
  })
})

describe('caducidad', () => {
  const NOW = Date.parse('2026-12-01T12:00:00Z')
  const inDays = (d: number): string => new Date(NOW + d * 86_400_000).toISOString()

  it('daysUntilExpiry: redondea hacia arriba y 0 si falta un día o menos', () => {
    expect(daysUntilExpiry(inDays(3), NOW)).toBe(3)
    expect(daysUntilExpiry(inDays(2.2), NOW)).toBe(3)
    expect(daysUntilExpiry(inDays(1), NOW)).toBe(0)
    expect(daysUntilExpiry(inDays(-2), NOW)).toBe(0)
    expect(daysUntilExpiry('nope', NOW)).toBeNull()
  })

  it('expiryNotice: avisa desde 7 días antes', () => {
    expect(expiryNotice({ gone: false, expiresAt: inDays(3) }, NOW)).toMatchObject({ text: 'Caduca en 3 días', tone: 'warn' })
    expect(expiryNotice({ gone: false, expiresAt: inDays(7) }, NOW)?.text).toBe('Caduca en 7 días')
    expect(expiryNotice({ gone: false, expiresAt: inDays(1.5) }, NOW)?.text).toBe('Caduca en 2 días')
    expect(expiryNotice({ gone: false, expiresAt: inDays(0.5) }, NOW)?.text).toBe('Caduca hoy')
    expect(expiryNotice({ gone: false, expiresAt: inDays(-1) }, NOW)?.text).toBe('Caduca hoy')
    expect(expiryNotice({ gone: false, expiresAt: inDays(7.5) }, NOW)).toBeNull()
    expect(expiryNotice({ gone: false, expiresAt: inDays(20) }, NOW)).toBeNull()
    expect(expiryNotice(undefined, NOW)).toBeNull()
  })

  it('transcript borrado: «Conversación borrada» y no se puede reanudar', () => {
    expect(expiryNotice({ gone: true }, NOW)).toMatchObject({ text: 'Conversación borrada', tone: 'gone' })
    expect(isConversationGone(rec('1', { expiry: { gone: true } }))).toBe(true)
    expect(isConversationGone(rec('1', { expiry: { gone: false, expiresAt: inDays(2) } }))).toBe(false)
    expect(isConversationGone(rec('1'))).toBe(false)
  })
})
