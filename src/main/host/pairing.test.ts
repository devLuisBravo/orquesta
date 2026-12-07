import { randomInt, timingSafeEqual } from 'node:crypto'
import type * as Crypto from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { AuditEvent, AuditSink } from './audit'
import {
  formatPairCode,
  generatePairCode,
  normalizeOrigin,
  normalizePairCode,
  PAIR_CODE_ALPHABET,
  PAIR_CODE_LENGTH,
  PAIR_CODE_MAX_FAILURES,
  PAIR_CODE_TTL_MS,
  PAIR_MAX_ORIGINS,
  PAIR_RATE_PER_HOUR,
  PAIR_RATE_PER_MINUTE,
  Pairing
} from './pairing'

// Los mismos `randomInt` y `timingSafeEqual`, pero espiables.
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof Crypto>()
  return { ...actual, randomInt: vi.fn(actual.randomInt), timingSafeEqual: vi.fn(actual.timingSafeEqual) }
})

const MINUTE = 60_000
const HOUR = 60 * MINUTE

function clock(start = 1_800_000_000_000): { now: () => number; advance(ms: number): void } {
  let t = start
  return { now: () => t, advance: (ms) => (t += ms) }
}

function sink(): AuditSink & { events: AuditEvent[] } {
  const events: AuditEvent[] = []
  return { events, record: (event) => events.push(event) }
}

/** Un código distinto de `code` con el mismo formato. */
function wrong(code: string): string {
  const first = code[0] === '0' ? '1' : '0'
  return first + code.slice(1)
}

describe('códigos', () => {
  it('6 símbolos de Crockford base32 (sin I, L, O ni U) y se muestran como ABC-DEF', () => {
    expect(PAIR_CODE_ALPHABET).toHaveLength(32)
    expect(PAIR_CODE_ALPHABET).not.toMatch(/[ILOU]/)
    for (let i = 0; i < 200; i++) {
      const code = generatePairCode()
      expect(code).toMatch(new RegExp(`^[${PAIR_CODE_ALPHABET}]{${PAIR_CODE_LENGTH}}$`))
    }
    expect(formatPairCode('7KD9QX')).toBe('7KD-9QX')
  })

  it('usa randomInt con el tamaño del alfabeto (uniforme, sin sesgo de módulo)', () => {
    vi.mocked(randomInt).mockClear()
    generatePairCode()
    expect(vi.mocked(randomInt).mock.calls).toEqual(Array.from({ length: PAIR_CODE_LENGTH }, () => [32]))
    // Todos los símbolos salen y ninguno domina.
    const counts = new Map<string, number>()
    for (let i = 0; i < 3000; i++) for (const ch of generatePairCode()) counts.set(ch, (counts.get(ch) ?? 0) + 1)
    expect(counts.size).toBe(32)
    for (const n of counts.values()) expect(n).toBeGreaterThan(300)
  })

  it('normaliza la entrada: mayúsculas, sin espacios ni guiones, O→0 e I/L→1', () => {
    expect(normalizePairCode(' ab c-d ef ')).toBe('ABCDEF')
    expect(normalizePairCode('o0-il1L')).toBe('001111')
    expect(normalizePairCode('7kd-9qx')).toBe('7KD9QX')
  })

  it('normaliza el origen: IPv4 mapeada en IPv6 y mayúsculas', () => {
    expect(normalizeOrigin('::ffff:100.64.1.2')).toBe('100.64.1.2')
    expect(normalizeOrigin('FD7A:115C:A1E0::1')).toBe('fd7a:115c:a1e0::1')
    expect(normalizeOrigin('100.64.1.2')).toBe('100.64.1.2')
  })
})

describe('Pairing', () => {
  it('sin código activo: none, y active() es null', () => {
    const pairing = new Pairing({ now: clock().now })
    expect(pairing.active()).toBeNull()
    expect(pairing.attempt('100.64.0.1', 'ABCDEF')).toEqual({ ok: false, reason: 'none' })
  })

  it('el código vale una sola vez, también escrito de otra forma', () => {
    const pairing = new Pairing({ now: clock().now })
    const { code, display, expiresAt } = pairing.createCode()
    expect(display).toBe(formatPairCode(code))
    expect(pairing.active()).toEqual({ display, expiresAt })
    const typed = ` ${display.toLowerCase().replace(/0/g, 'o').replace(/1/g, 'l')} `
    expect(pairing.attempt('100.64.0.1', typed)).toEqual({ ok: true })
    expect(pairing.active()).toBeNull()
    expect(pairing.attempt('100.64.0.2', code)).toEqual({ ok: false, reason: 'none' })
  })

  it('caduca a los 5 minutos', () => {
    const c = clock()
    const pairing = new Pairing({ now: c.now })
    const { code, expiresAt } = pairing.createCode()
    expect(expiresAt).toBe(c.now() + PAIR_CODE_TTL_MS)
    c.advance(PAIR_CODE_TTL_MS - 1)
    expect(pairing.active()).not.toBeNull()
    c.advance(1)
    expect(pairing.attempt('100.64.0.1', code)).toEqual({ ok: false, reason: 'expired' })
    expect(pairing.active()).toBeNull()
    expect(pairing.attempt('100.64.0.1', code)).toEqual({ ok: false, reason: 'none' })
  })

  it('active() también nota la caducidad', () => {
    const c = clock()
    const pairing = new Pairing({ now: c.now })
    pairing.createCode()
    c.advance(PAIR_CODE_TTL_MS)
    expect(pairing.active()).toBeNull()
  })

  it('se anula tras 5 fallos (aunque vengan de orígenes distintos)', () => {
    const pairing = new Pairing({ now: clock().now })
    const { code } = pairing.createCode()
    for (let i = 0; i < PAIR_CODE_MAX_FAILURES; i++) {
      expect(pairing.attempt(`100.64.0.${i + 1}`, wrong(code))).toEqual({ ok: false, reason: 'invalid' })
    }
    expect(pairing.active()).toBeNull()
    expect(pairing.attempt('100.64.0.99', code)).toEqual({ ok: false, reason: 'none' })
  })

  it('4 fallos no lo anulan', () => {
    const pairing = new Pairing({ now: clock().now })
    const { code } = pairing.createCode()
    for (let i = 0; i < PAIR_CODE_MAX_FAILURES - 1; i++) pairing.attempt(`100.64.0.${i + 1}`, wrong(code))
    expect(pairing.attempt('100.64.0.50', code)).toEqual({ ok: true })
  })

  it('entradas que no pueden ser un código cuentan como fallo', () => {
    const pairing = new Pairing({ now: clock().now })
    pairing.createCode()
    for (const input of ['', 'ABC', 'x'.repeat(10_000), '!!!!!!']) {
      expect(pairing.attempt('100.64.0.1', input)).toEqual({ ok: false, reason: 'invalid' })
    }
  })

  it('generar uno nuevo anula el anterior', () => {
    const pairing = new Pairing({ now: clock().now })
    const first = pairing.createCode()
    let second = pairing.createCode()
    while (second.code === first.code) second = pairing.createCode()
    expect(pairing.active()?.display).toBe(second.display)
    expect(pairing.attempt('100.64.0.1', first.code)).toEqual({ ok: false, reason: 'invalid' })
    expect(pairing.attempt('100.64.0.1', second.code)).toEqual({ ok: true })
  })

  it('cancel() lo anula y dice si había uno', () => {
    const pairing = new Pairing({ now: clock().now })
    expect(pairing.cancel()).toBe(false)
    const { code } = pairing.createCode()
    expect(pairing.cancel()).toBe(true)
    expect(pairing.active()).toBeNull()
    expect(pairing.attempt('100.64.0.1', code)).toEqual({ ok: false, reason: 'none' })
  })

  it('compara en tiempo constante (timingSafeEqual sobre hashes de 32 bytes, también con entradas raras)', () => {
    const pairing = new Pairing({ now: clock().now })
    const { code } = pairing.createCode()
    const spy = vi.mocked(timingSafeEqual)
    spy.mockClear()
    pairing.attempt('100.64.0.1', 'x'.repeat(5000))
    pairing.attempt('100.64.0.1', '')
    pairing.attempt('100.64.0.1', code)
    expect(spy).toHaveBeenCalledTimes(3)
    for (const [a, b] of spy.mock.calls) {
      expect((a as Buffer).length).toBe(32)
      expect((b as Buffer).length).toBe(32)
    }
  })

  describe('límites por origen', () => {
    it('5 por minuto: el sexto es rate sin mirar el código', () => {
      const c = clock()
      const pairing = new Pairing({ now: c.now })
      for (let i = 0; i < PAIR_RATE_PER_MINUTE; i++) {
        expect(pairing.attempt('100.64.0.1', 'ZZZZZZ')).toEqual({ ok: false, reason: 'none' })
      }
      const { code } = pairing.createCode()
      // Ni con el código bueno: no se mira, ni se gasta.
      expect(pairing.attempt('100.64.0.1', code)).toEqual({ ok: false, reason: 'rate' })
      expect(pairing.active()).not.toBeNull()
      // Otro origen no está afectado.
      expect(pairing.attempt('100.64.0.2', code)).toEqual({ ok: true })
    })

    it('el mismo origen escrito como IPv4 mapeada cuenta igual', () => {
      const pairing = new Pairing({ now: clock().now })
      for (let i = 0; i < PAIR_RATE_PER_MINUTE; i++) pairing.attempt('100.64.0.1', 'ZZZZZZ')
      expect(pairing.attempt('::ffff:100.64.0.1', 'ZZZZZZ')).toEqual({ ok: false, reason: 'rate' })
    })

    it('la ventana es deslizante y los intentos rechazados por rate no la alargan', () => {
      const c = clock()
      const pairing = new Pairing({ now: c.now })
      for (let i = 0; i < PAIR_RATE_PER_MINUTE; i++) pairing.attempt('100.64.0.1', 'ZZZZZZ')
      c.advance(MINUTE - 1)
      expect(pairing.attempt('100.64.0.1', 'ZZZZZZ')).toEqual({ ok: false, reason: 'rate' })
      c.advance(1)
      expect(pairing.attempt('100.64.0.1', 'ZZZZZZ')).toEqual({ ok: false, reason: 'none' })
    })

    it('20 por hora', () => {
      const c = clock()
      const pairing = new Pairing({ now: c.now })
      for (let i = 0; i < PAIR_RATE_PER_HOUR; i++) {
        expect(pairing.attempt('100.64.0.1', 'ZZZZZZ').ok).toBe(false)
        if ((i + 1) % PAIR_RATE_PER_MINUTE === 0) c.advance(MINUTE)
      }
      expect(pairing.attempt('100.64.0.1', 'ZZZZZZ')).toEqual({ ok: false, reason: 'rate' })
      // Una hora después del primero, vuelve a poder.
      c.advance(HOUR - 4 * MINUTE)
      expect(pairing.attempt('100.64.0.1', 'ZZZZZZ')).toEqual({ ok: false, reason: 'none' })
    })

    it('olvida los orígenes sin intentos en la última hora y no pasa del tope', () => {
      const c = clock()
      const pairing = new Pairing({ now: c.now })
      for (let i = 0; i < 100; i++) pairing.attempt(`100.64.1.${i}`, 'ZZZZZZ')
      expect(pairing.trackedOrigins).toBe(100)
      c.advance(HOUR)
      pairing.attempt('100.64.2.1', 'ZZZZZZ')
      expect(pairing.trackedOrigins).toBe(1)

      for (let i = 0; i < PAIR_MAX_ORIGINS + 50; i++) pairing.attempt(`o-${i}`, 'ZZZZZZ')
      expect(pairing.trackedOrigins).toBe(PAIR_MAX_ORIGINS)
    })
  })

  describe('avisos y registro de seguridad', () => {
    it('onChange avisa de creado, sustituido, usado, cancelado, anulado y caducado', () => {
      const c = clock()
      const pairing = new Pairing({ now: c.now })
      const seen: string[] = []
      const off = pairing.onChange((active, reason) => seen.push(`${reason}:${active ? 'activo' : 'nada'}`))
      pairing.createCode()
      pairing.createCode()
      let { code } = pairing.createCode()
      pairing.attempt('100.64.0.1', code)
      pairing.createCode()
      pairing.cancel()
      ;({ code } = pairing.createCode())
      for (let i = 0; i < PAIR_CODE_MAX_FAILURES; i++) pairing.attempt(`100.64.0.${i + 10}`, wrong(code))
      pairing.createCode()
      c.advance(PAIR_CODE_TTL_MS)
      pairing.active()
      off()
      pairing.createCode()
      expect(seen).toEqual([
        'created:activo',
        'replaced:nada',
        'created:activo',
        'replaced:nada',
        'created:activo',
        'used:nada',
        'created:activo',
        'user:nada',
        'created:activo',
        'exhausted:nada',
        'created:activo',
        'expired:nada'
      ])
    })

    it('un oyente que lanza no rompe el emparejamiento', () => {
      const pairing = new Pairing({ now: clock().now })
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      pairing.onChange(() => {
        throw new Error('fallo del oyente')
      })
      const { code } = pairing.createCode()
      expect(pairing.attempt('100.64.0.1', code)).toEqual({ ok: true })
      expect(error).toHaveBeenCalled()
      error.mockRestore()
    })

    it('anota creado, anulado y fallos con origen y motivo, nunca el código', () => {
      const c = clock()
      const audit = sink()
      const pairing = new Pairing({ now: c.now, audit })
      const { code, display, expiresAt } = pairing.createCode()
      pairing.attempt('::ffff:100.64.0.1', wrong(code))
      pairing.cancel()
      pairing.attempt('100.64.0.2', code)
      const { code: second } = pairing.createCode()
      for (let i = 0; i < PAIR_CODE_MAX_FAILURES; i++) pairing.attempt('100.64.0.3', wrong(second))
      pairing.attempt('100.64.0.3', second)

      expect(audit.events).toEqual([
        { event: 'pair-code-created', expiresAt: new Date(expiresAt).toISOString() },
        { event: 'pair-failed', origin: '100.64.0.1', reason: 'invalid' },
        { event: 'pair-code-cancelled', reason: 'user' },
        { event: 'pair-failed', origin: '100.64.0.2', reason: 'none' },
        { event: 'pair-code-created', expiresAt: expect.any(String) },
        ...Array.from({ length: PAIR_CODE_MAX_FAILURES - 1 }, () => ({
          event: 'pair-failed',
          origin: '100.64.0.3',
          reason: 'invalid'
        })),
        { event: 'pair-code-cancelled', reason: 'exhausted' },
        { event: 'pair-failed', origin: '100.64.0.3', reason: 'invalid' },
        { event: 'pair-failed', origin: '100.64.0.3', reason: 'rate' }
      ])
      const dump = JSON.stringify(audit.events)
      for (const secret of [code, display, second, wrong(code), wrong(second)]) expect(dump).not.toContain(secret)
    })
  })
})
