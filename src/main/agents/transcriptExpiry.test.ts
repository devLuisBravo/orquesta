import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentRecord } from '@shared/types'
import { DEFAULT_CLEANUP_DAYS, encodeProjectDir, expiryOf, parseCleanupDays } from './transcriptExpiry'

const DAY = 86_400_000

function rec(extra: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id: 'sess-1',
    title: 't',
    projectPath: '/dev/work/api',
    kind: 'claude',
    agentName: null,
    worktree: null,
    branch: null,
    model: null,
    effort: null,
    permissionMode: null,
    createdAt: '2026-01-01T00:00:00Z',
    lastStatus: 'closed',
    ...extra
  }
}

describe('parseCleanupDays', () => {
  it('lee el valor y tolera comentarios y comas finales', () => {
    expect(parseCleanupDays('{ "cleanupPeriodDays": 10 }')).toBe(10)
    expect(parseCleanupDays('{\n // nota\n "cleanupPeriodDays": 5,\n}')).toBe(5)
  })
  it('30 si falta o no es válido', () => {
    expect(parseCleanupDays('{}')).toBe(DEFAULT_CLEANUP_DAYS)
    expect(parseCleanupDays('')).toBe(DEFAULT_CLEANUP_DAYS)
    expect(parseCleanupDays('{ "cleanupPeriodDays": 0 }')).toBe(DEFAULT_CLEANUP_DAYS)
    expect(parseCleanupDays('{ "cleanupPeriodDays": "7" }')).toBe(DEFAULT_CLEANUP_DAYS)
    expect(parseCleanupDays('[1]')).toBe(DEFAULT_CLEANUP_DAYS)
  })
})

describe('encodeProjectDir', () => {
  it('cambia todo lo que no es letra o número por «-»', () => {
    expect(encodeProjectDir('C:\\Users\\me\\dev.x')).toBe('C--Users-me-dev-x')
    expect(encodeProjectDir('/home/me/api')).toBe('-home-me-api')
  })
})

describe('expiryOf', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orq-expiry-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  function transcript(sub: string, id: string, ageDays: number): number {
    const folder = join(dir, 'projects', sub)
    mkdirSync(folder, { recursive: true })
    const file = join(folder, `${id}.jsonl`)
    writeFileSync(file, '{}\n')
    const at = new Date(Date.now() - ageDays * DAY)
    utimesSync(file, at, at)
    return at.getTime()
  }

  it('fecha del transcript + 30 días por defecto', async () => {
    const mtime = transcript(encodeProjectDir('/dev/work/api'), 'sess-1', 25)
    const result = await expiryOf(rec(), dir)
    expect(result).toMatchObject({ gone: false })
    expect(Date.parse((result as { expiresAt: string }).expiresAt)).toBeCloseTo(mtime + 30 * DAY, -3)
  })

  it('usa cleanupPeriodDays del settings.json de la cuenta y currentSessionId', async () => {
    writeFileSync(join(dir, 'settings.json'), '{ // c\n "cleanupPeriodDays": 7 }')
    const mtime = transcript(encodeProjectDir('/dev/work/api'), 'sess-2', 2)
    const result = await expiryOf(rec({ currentSessionId: 'sess-2' }), dir)
    expect(Date.parse((result as { expiresAt: string }).expiresAt)).toBeCloseTo(mtime + 7 * DAY, -3)
  })

  it('encuentra el transcript por nombre si la carpeta no coincide', async () => {
    transcript('otra-carpeta', 'sess-1', 1)
    expect(await expiryOf(rec(), dir)).toMatchObject({ gone: false })
  })

  it('gone si no hay transcript; null si la cuenta no existe', async () => {
    expect(await expiryOf(rec(), dir)).toEqual({ gone: true })
    expect(await expiryOf(rec(), null)).toBeNull()
  })
})
