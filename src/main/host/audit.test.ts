import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUDIT_NOISY_PER_MINUTE, AuditLog, auditLogPaths, formatAuditLine } from './audit'
import type { AuditEvent } from './audit'

let base: string
let t: number
const now = (): number => t
const T0 = Date.parse('2026-12-07T10:00:00.000Z')

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-audit-')))
  t = T0
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

const paths = (): ReturnType<typeof auditLogPaths> => auditLogPaths(base)
const lines = (file: string): Record<string, unknown>[] =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    : []

describe('formatAuditLine', () => {
  it('una línea JSON con fecha ISO, el evento y solo sus campos', () => {
    const event = {
      event: 'pair-failed',
      origin: '100.64.0.1',
      reason: 'invalid',
      // Lo que no es del evento no sale, aunque se cuele.
      code: '7KD9QX',
      token: 'secreto'
    } as unknown as AuditEvent
    const line = formatAuditLine(new Date(T0), event)
    expect(line.endsWith('\n')).toBe(true)
    expect(line.split('\n')).toHaveLength(2)
    expect(JSON.parse(line)).toEqual({ at: '2026-12-07T10:00:00.000Z', event: 'pair-failed', origin: '100.64.0.1', reason: 'invalid' })
    expect(line).not.toContain('7KD9QX')
    expect(line).not.toContain('secreto')
  })

  it('limpia caracteres de control, recorta textos y deja objetos de un nivel', () => {
    const line = formatAuditLine(new Date(T0), {
      event: 'paired',
      deviceId: 'dev-a',
      deviceName: `Mi\nportátil\u0000${'x'.repeat(500)}`,
      kind: 'desktop',
      scope: 'full',
      origin: null,
      replaced: false,
      tailscale: { node: 'n\r\n', login: 'l', extra: { hondo: 'no' } } as unknown as { node: string; login: string }
    })
    const parsed = JSON.parse(line) as Record<string, unknown>
    expect(parsed['deviceName']).toMatch(/^Mi portátil x+$/)
    expect((parsed['deviceName'] as string).length).toBe(200)
    expect(parsed['origin']).toBeNull()
    expect(parsed['replaced']).toBe(false)
    expect(parsed['tailscale']).toEqual({ node: 'n  ', login: 'l' })
  })

  it('suppressed solo si hubo líneas omitidas', () => {
    const event: AuditEvent = { event: 'auth-rejected', origin: '100.64.0.1' }
    expect(JSON.parse(formatAuditLine(new Date(T0), event))).not.toHaveProperty('suppressed')
    expect(JSON.parse(formatAuditLine(new Date(T0), event, { suppressed: 3 }))).toHaveProperty('suppressed', 3)
  })
})

describe('AuditLog', () => {
  it('crea logs/audit.log y añade una línea por evento', async () => {
    const log = await AuditLog.open(base, { now })
    log.record({ event: 'pair-code-created', expiresAt: '2026-12-07T10:05:00.000Z' })
    t += 1000
    log.record({ event: 'pair-code-cancelled', reason: 'user' })
    log.record({ event: 'device-revoked', deviceId: 'dev-a', deviceName: 'Portátil' })
    await log.close()
    expect(lines(paths().file)).toEqual([
      { at: '2026-12-07T10:00:00.000Z', event: 'pair-code-created', expiresAt: '2026-12-07T10:05:00.000Z' },
      { at: '2026-12-07T10:00:01.000Z', event: 'pair-code-cancelled', reason: 'user' },
      { at: '2026-12-07T10:00:01.000Z', event: 'device-revoked', deviceId: 'dev-a', deviceName: 'Portátil' }
    ])

    // Al volver a abrir, sigue añadiendo.
    const again = await AuditLog.open(base, { now })
    again.record({ event: 'auth-rejected', origin: '100.64.0.9' })
    await again.close()
    expect(lines(paths().file)).toHaveLength(4)
  })

  it('después de cerrar no escribe nada y cerrar dos veces no falla', async () => {
    const log = await AuditLog.open(base, { now })
    await log.close()
    log.record({ event: 'auth-rejected', origin: '100.64.0.1' })
    await log.close()
    expect(lines(paths().file)).toEqual([])
  })

  it('al abrir, un audit.log de más de 1 MB pasa a audit.1.log', async () => {
    mkdirSync(paths().dir, { recursive: true })
    writeFileSync(paths().file, 'x'.repeat(101))
    writeFileSync(paths().backup, 'respaldo viejo')
    const log = await AuditLog.open(base, { now, maxBytes: 100 })
    await log.close()
    expect(readFileSync(paths().backup, 'utf8')).toBe('x'.repeat(101))
    expect(readFileSync(paths().file, 'utf8')).toBe('')
  })

  it('rota en marcha al pasar del tope, sin perder ni desordenar líneas', async () => {
    const log = await AuditLog.open(base, { now, maxBytes: 600 })
    const total = 40
    for (let i = 0; i < total; i++) log.record({ event: 'device-revoked', deviceId: `d-${i}`, deviceName: 'x' })
    await log.close()

    const backup = lines(paths().backup)
    const current = lines(paths().file)
    expect(backup.length).toBeGreaterThan(0)
    expect(readFileSync(paths().file).length).toBeLessThanOrEqual(600 + 200)
    // Lo que queda es un tramo final seguido de la secuencia (solo hay un respaldo).
    const ids = [...backup, ...current].map((line) => Number(String(line['deviceId']).slice(2)))
    const first = ids[0] ?? 0
    expect(ids).toEqual(Array.from({ length: total - first }, (_, i) => first + i))
  })

  it('máximo 10 líneas por minuto y origen de intentos fallidos y rechazos; las omitidas se cuentan', async () => {
    const log = await AuditLog.open(base, { now })
    for (let i = 0; i < AUDIT_NOISY_PER_MINUTE + 5; i++) log.record({ event: 'auth-rejected', origin: '100.64.0.1' })
    for (let i = 0; i < 3; i++) log.record({ event: 'auth-rejected', origin: '100.64.0.2' })
    for (let i = 0; i < AUDIT_NOISY_PER_MINUTE + 2; i++) {
      log.record({ event: 'pair-failed', origin: '100.64.0.1', reason: 'rate' })
    }
    // Lo que no puede provocar cualquiera no tiene límite.
    for (let i = 0; i < AUDIT_NOISY_PER_MINUTE + 5; i++) log.record({ event: 'pair-code-cancelled', reason: 'user' })
    t += 60_000
    log.record({ event: 'auth-rejected', origin: '100.64.0.1' })
    log.record({ event: 'auth-rejected', origin: '100.64.0.1' })
    await log.close()

    const all = lines(paths().file)
    const of = (event: string, origin?: string): Record<string, unknown>[] =>
      all.filter((line) => line['event'] === event && (origin === undefined || line['origin'] === origin))
    expect(of('auth-rejected', '100.64.0.1')).toHaveLength(AUDIT_NOISY_PER_MINUTE + 2)
    expect(of('auth-rejected', '100.64.0.2')).toHaveLength(3)
    expect(of('pair-failed')).toHaveLength(AUDIT_NOISY_PER_MINUTE)
    expect(of('pair-code-cancelled')).toHaveLength(AUDIT_NOISY_PER_MINUTE + 5)
    const later = of('auth-rejected', '100.64.0.1').slice(-2)
    expect(later[0]).toHaveProperty('suppressed', 5)
    expect(later[1]).not.toHaveProperty('suppressed')
  })
})
