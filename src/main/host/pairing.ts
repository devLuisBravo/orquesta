// Códigos de emparejamiento de este anfitrión (paso 10 del plan de máquinas). El usuario pide un código en el visor
// local (o con `orquesta pair` por SSH) y lo teclea en el visor remoto, que lo manda en `pair`.
//
// - Código: 6 símbolos del alfabeto Crockford base32 (30 bits), con `crypto.randomInt` (sin sesgo). Se muestra
//   como `ABC-DEF`. Al comprobarlo, la entrada se normaliza: mayúsculas, sin espacios ni guiones, `O`→`0` e
//   `I`/`L`→`1`.
// - Vida: 5 min y un solo uso. Se anula tras 5 intentos fallidos. Hay como mucho uno activo: generar otro anula el
//   anterior.
// - Límites por origen (la IP): 5 intentos por minuto y 20 por hora, en ventana deslizante. Pasado el límite, el
//   resultado es `rate` sin mirar el código, y ese intento no cuenta (no alarga el bloqueo). Un intento sin código
//   activo sí cuenta. Los orígenes sin intentos en la última hora se olvidan, y hay un tope de orígenes recordados.
// - Comparación en tiempo constante (`timingSafeEqual` sobre los sha256 de la entrada y del código).
// - El código solo vive en memoria y solo sale por `createCode()`/`active()`/`onChange` (para mostrarlo en local).
//   Nunca va a logs ni a errores: el registro de seguridad recibe el motivo, no el código.

import { createHash, randomInt, timingSafeEqual } from 'node:crypto'
import type { AuditSink, PairCodeCancelReason } from './audit'

/** Crockford base32: sin `I`, `L`, `O` ni `U`. */
export const PAIR_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
export const PAIR_CODE_LENGTH = 6
export const PAIR_CODE_TTL_MS = 5 * 60_000
/** Intentos fallidos que anulan el código. */
export const PAIR_CODE_MAX_FAILURES = 5
export const PAIR_RATE_PER_MINUTE = 5
export const PAIR_RATE_PER_HOUR = 20
/** Orígenes recordados como mucho (cada uno, con 20 marcas de tiempo a lo sumo). */
export const PAIR_MAX_ORIGINS = 4096

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
/** Más largo que esto, la entrada no puede ser un código: no se normaliza. */
const MAX_INPUT_LENGTH = 64

export interface PairCode {
  /** Canónico, sin guion (p. ej. `7KD9QX`). */
  code: string
  /** Para mostrarlo: `7KD-9QX`. */
  display: string
  /** ms desde 1970 (reloj del anfitrión). */
  expiresAt: number
}

export interface ActivePairCode {
  display: string
  expiresAt: number
}

export type PairFailReason = 'rate' | 'expired' | 'invalid' | 'none'

export type PairAttemptResult = { ok: true } | { ok: false; reason: PairFailReason }

/** Por qué cambió el código activo. */
export type PairCodeChangeReason = 'created' | 'used' | PairCodeCancelReason

export type PairCodeListener = (active: ActivePairCode | null, reason: PairCodeChangeReason) => void

export interface PairingOptions {
  /** Reloj (ms desde 1970). Por defecto, `Date.now`. */
  now?: () => number
  /** Registro de seguridad (código creado o anulado, intentos fallidos). */
  audit?: AuditSink
}

interface ActiveCode {
  code: string
  display: string
  hash: Buffer
  expiresAt: number
  failures: number
}

const sha256 = (text: string): Buffer => createHash('sha256').update(text, 'utf8').digest()

/** `7KD9QX` → `7KD-9QX`. */
export function formatPairCode(code: string): string {
  const half = Math.ceil(code.length / 2)
  return `${code.slice(0, half)}-${code.slice(half)}`
}

/** Lo que teclea el usuario, en la forma canónica: mayúsculas, sin espacios ni guiones, `O`→`0`, `I`/`L`→`1`. */
export function normalizePairCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
}

/** Un código nuevo: cada símbolo con `randomInt` (uniforme, sin el sesgo del módulo). */
export function generatePairCode(): string {
  let code = ''
  for (let i = 0; i < PAIR_CODE_LENGTH; i++) code += PAIR_CODE_ALPHABET[randomInt(PAIR_CODE_ALPHABET.length)]
  return code
}

/** `::ffff:100.64.1.2` → `100.64.1.2`; IPv6 en minúsculas. Así una misma IP cuenta como un solo origen. */
export function normalizeOrigin(origin: string): string {
  const trimmed = origin.trim().toLowerCase()
  return trimmed.startsWith('::ffff:') && trimmed.includes('.') ? trimmed.slice(7) : trimmed
}

export class Pairing {
  private current: ActiveCode | null = null
  /** Marcas de tiempo de los intentos de cada origen en la última hora (orden de inserción = el menos reciente primero). */
  private readonly attempts = new Map<string, number[]>()
  private readonly listeners = new Set<PairCodeListener>()
  private readonly now: () => number
  private readonly audit: AuditSink | undefined
  private lastSweep = 0

  constructor(options: PairingOptions = {}) {
    this.now = options.now ?? Date.now
    this.audit = options.audit
  }

  /** Genera un código nuevo (anula el anterior, si lo había). */
  createCode(): PairCode {
    if (this.current) this.end('replaced')
    const code = generatePairCode()
    const expiresAt = this.now() + PAIR_CODE_TTL_MS
    const active: ActiveCode = { code, display: formatPairCode(code), hash: sha256(code), expiresAt, failures: 0 }
    this.current = active
    this.audit?.record({ event: 'pair-code-created', expiresAt: new Date(expiresAt).toISOString() })
    this.notify('created')
    return { code, display: active.display, expiresAt }
  }

  /** Anula el código activo. Devuelve si había uno. */
  cancel(): boolean {
    if (!this.current) return false
    this.end('user')
    return true
  }

  /** El código activo (para volver a mostrarlo); null si no hay o ya caducó. */
  active(): ActivePairCode | null {
    const current = this.current
    if (!current) return null
    if (this.now() >= current.expiresAt) {
      this.end('expired')
      return null
    }
    return { display: current.display, expiresAt: current.expiresAt }
  }

  /** Avisa de cada cambio del código activo (para la interfaz). Devuelve cómo dejar de escuchar. */
  onChange(listener: PairCodeListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /**
   * Un intento de emparejar desde `origin` (la IP de quien se conecta). Si vale, el código se gasta. Los fallos
   * se anotan en el registro de seguridad con el origen y el motivo.
   */
  attempt(origin: string, code: string): PairAttemptResult {
    const now = this.now()
    const key = normalizeOrigin(origin)
    this.sweep(now)

    const recent = (this.attempts.get(key) ?? []).filter((t) => now - t < HOUR_MS)
    const lastMinute = recent.filter((t) => now - t < MINUTE_MS).length
    if (lastMinute >= PAIR_RATE_PER_MINUTE || recent.length >= PAIR_RATE_PER_HOUR) {
      this.remember(key, recent)
      return this.fail(key, 'rate')
    }
    recent.push(now)
    this.remember(key, recent)

    const current = this.current
    if (!current) return this.fail(key, 'none')
    if (now >= current.expiresAt) {
      this.end('expired')
      return this.fail(key, 'expired')
    }

    // Siempre se hashea y se compara, también con entradas que no pueden ser un código: mismo trabajo.
    const normalized = typeof code === 'string' && code.length <= MAX_INPUT_LENGTH ? normalizePairCode(code) : ''
    if (timingSafeEqual(sha256(normalized), current.hash)) {
      this.current = null
      this.notify('used')
      return { ok: true }
    }
    current.failures++
    if (current.failures >= PAIR_CODE_MAX_FAILURES) this.end('exhausted')
    return this.fail(key, 'invalid')
  }

  private fail(origin: string, reason: PairFailReason): PairAttemptResult {
    this.audit?.record({ event: 'pair-failed', origin, reason })
    return { ok: false, reason }
  }

  private end(reason: PairCodeCancelReason): void {
    this.current = null
    this.audit?.record({ event: 'pair-code-cancelled', reason })
    this.notify(reason)
  }

  private notify(reason: PairCodeChangeReason): void {
    const active = this.current ? { display: this.current.display, expiresAt: this.current.expiresAt } : null
    for (const listener of [...this.listeners]) {
      try {
        listener(active, reason)
      } catch (error) {
        console.error('[pairing] Error al avisar del código:', error instanceof Error ? error.message : error)
      }
    }
  }

  /** Guarda los intentos de un origen y lo pasa al final (el más reciente). */
  private remember(origin: string, times: number[]): void {
    this.attempts.delete(origin)
    if (times.length === 0) return
    this.attempts.set(origin, times)
    // Tope: fuera los menos recientes (en la práctica, solo hay IPs de la propia tailnet).
    for (const oldest of this.attempts.keys()) {
      if (this.attempts.size <= PAIR_MAX_ORIGINS) break
      this.attempts.delete(oldest)
    }
  }

  /** Como mucho una vez por minuto: olvida los orígenes sin intentos en la última hora. */
  private sweep(now: number): void {
    if (now - this.lastSweep < MINUTE_MS) return
    this.lastSweep = now
    for (const [origin, times] of this.attempts) {
      const recent = times.filter((t) => now - t < HOUR_MS)
      if (recent.length === 0) this.attempts.delete(origin)
      else this.attempts.set(origin, recent)
    }
  }

  /** Solo tests: orígenes recordados. */
  get trackedOrigins(): number {
    return this.attempts.size
  }
}
