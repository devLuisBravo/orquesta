// Textos y cálculos de la sección «Disponibilidad» de la salud de cada máquina (`@shared/availability`): las
// comprobaciones con su tono, los valores de energía en español, los arranques y las esperas. Sin React.

import {
  arsoTally,
  BOOT_CAUSE_TEXT,
  cameBack,
  officeProfileApplied,
  officeProfileChanges,
  POWER_SETTINGS,
  restoreChanges
} from '@shared/availability'
import type {
  BootRecord,
  MachineAvailability,
  PowerChange,
  PowerSettingDef,
  PowerSettingId,
  StandbyDay,
  StandbyReason
} from '@shared/availability'
import { NO_VALUE } from './health'
import type { HealthTone } from './health'

/** Tono de una comprobación: como el de la salud, más «sin saber». */
export type AvailabilityTone = HealthTone | 'unknown'

export const AVAILABILITY_TONE_TEXT: Record<AvailabilityTone, string> = {
  ok: 'text-muted',
  warn: 'text-warn',
  critical: 'text-danger',
  unknown: 'text-dim'
}

// ── Energía ───────────────────────────────────────────────────────────────────────────────────────────────

export const POWER_SETTING_LABEL: Record<PowerSettingId, string> = {
  display: 'Apagar la pantalla',
  lockDisplay: 'Pantalla bloqueada',
  sleep: 'Suspender',
  unattendedSleep: 'Suspensión desatendida',
  lid: 'Al cerrar la tapa'
}

const LID_LABEL = ['No hacer nada', 'Suspender', 'Hibernar', 'Apagar'] as const

/** Un tiempo de energía: «nunca», «45 s», «30 min», «1 h», «1 h 30 min». */
export function formatPowerSeconds(seconds: number | null): string {
  if (seconds === null) return NO_VALUE
  if (seconds === 0) return 'nunca'
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m === 0 ? `${h} h` : `${h} h ${m} min`
}

/** El valor de un ajuste en español. */
export function formatPowerValue(def: Pick<PowerSettingDef, 'kind'>, value: number | null): string {
  if (value === null) return NO_VALUE
  if (def.kind === 'lid') return (LID_LABEL[value] ?? `Opción ${value}`).toLowerCase()
  return formatPowerSeconds(value)
}

function defOf(id: PowerSettingId): PowerSettingDef {
  return POWER_SETTINGS.find((d) => d.id === id) as PowerSettingDef
}

/** Una fila del antes → después: «Apagar la pantalla», «30 min», «nunca». */
export interface PowerChangeRow {
  id: PowerSettingId
  label: string
  from: string
  to: string
}

export function powerChangeRows(changes: readonly PowerChange[]): PowerChangeRow[] {
  return changes.map((c) => {
    const def = defOf(c.id)
    return { id: c.id, label: POWER_SETTING_LABEL[c.id], from: formatPowerValue(def, c.from), to: formatPowerValue(def, c.to) }
  })
}

/** Qué ofrece el botón del perfil: aplicarlo (con su plan), ya aplicado, y si hay algo que restaurar (con su plan). */
export interface PowerProfileState {
  /** null si no se pudieron leer los ajustes. */
  applied: boolean | null
  apply: PowerChange[]
  restore: PowerChange[]
}

export function powerProfileState(availability: MachineAvailability): PowerProfileState {
  const { settings, backup } = availability.power
  return {
    applied: officeProfileApplied(settings),
    apply: officeProfileChanges(settings),
    restore: restoreChanges(settings, backup)
  }
}

/** Los ajustes con corriente y con batería, para la lista del detalle. */
export function powerSettingRows(availability: MachineAvailability): { id: PowerSettingId; label: string; ac: string; dc: string }[] {
  const settings = availability.power.settings
  return POWER_SETTINGS.map((def) => ({
    id: def.id,
    label: POWER_SETTING_LABEL[def.id],
    ac: formatPowerValue(def, settings?.[def.id].ac ?? null),
    dc: formatPowerValue(def, settings?.[def.id].dc ?? null)
  }))
}

// ── Horas y días ──────────────────────────────────────────────────────────────────────────────────────────

const LOCALE = 'es-ES'
const WEEKDAY = new Intl.DateTimeFormat(LOCALE, { weekday: 'short' })
const DAY_MONTH = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short' })

/** «4:06». */
export function formatClock(ms: number): string {
  const d = new Date(ms)
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}

function startOfDay(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** «hoy 4:06», «ayer 23:10», «mié 4:06» (esta semana) o «2 dic 4:06». */
export function formatWhen(ms: number, now: number): string {
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / 86_400_000)
  const day =
    days === 0 ? 'hoy' : days === 1 ? 'ayer' : days > 1 && days < 7 ? WEEKDAY.format(ms).replace('.', '') : DAY_MONTH.format(ms).replace('.', '')
  return `${day} ${formatClock(ms)}`
}

/** «2 min», «1 h 5 min», «3 d». */
export function formatSpan(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`
  return `${Math.round(hours / 24)} d`
}

/** Horas activas: «9:00–0:00». */
export function formatActiveHours(hours: { start: number; end: number } | null): string | null {
  return hours ? `${hours.start}:00–${hours.end}:00` : null
}

// ── Arranques ─────────────────────────────────────────────────────────────────────────────────────────────

/** Un arranque en una línea: cuándo, por qué y si volvió solo. */
export interface BootLine {
  at: number
  when: string
  cause: string
  /** «Volvió solo en 2 min», «Sin volver: nadie inició sesión», «Sesión a las 18:00»… */
  result: string
  tone: AvailabilityTone
}

export function bootLine(boot: BootRecord, now: number): BootLine {
  const back = cameBack(boot)
  let result: string
  let tone: AvailabilityTone
  if (back && boot.sessionAt !== null) {
    result = `Volvió solo en ${formatSpan(boot.sessionAt - boot.at)}`
    tone = 'ok'
  } else if (boot.sessionAt !== null) {
    result = `Sesión a mano: ${formatWhen(boot.sessionAt, now)}`
    tone = boot.cause === 'update' && boot.sessionOpen === true ? 'warn' : 'unknown'
  } else {
    result = 'Sin sesión'
    tone = boot.cause === 'update' && boot.sessionOpen === true ? 'warn' : 'unknown'
  }
  if (boot.cause === 'unexpected') tone = 'warn'
  return { at: boot.at, when: formatWhen(boot.at, now), cause: BOOT_CAUSE_TEXT[boot.cause], result, tone }
}

/** «Windows Update: 2 de 3 volvieron solos» (o null sin ninguno que contar). */
export function arsoSummary(boots: readonly BootRecord[]): { text: string; tone: AvailabilityTone } | null {
  const { ok, total } = arsoTally(boots)
  if (total === 0) return null
  return {
    text: `Tras Windows Update: ${ok} de ${total} ${total === 1 ? 'volvió solo' : 'volvieron solos'}`,
    tone: ok === total ? 'ok' : 'warn'
  }
}

// ── Esperas ───────────────────────────────────────────────────────────────────────────────────────────────

export const STANDBY_REASON_LABEL: Record<StandbyReason, string> = {
  idle: 'inactividad',
  lid: 'tapa',
  button: 'botón',
  battery: 'batería',
  other: 'otros'
}

/** Inicial del día de la semana de `AAAA-MM-DD`: «L», «M», «X»… */
export function weekdayInitial(day: string): string {
  const [y, m, d] = day.split('-').map(Number)
  const date = new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1)
  return ['D', 'L', 'M', 'X', 'J', 'V', 'S'][date.getDay()] ?? ''
}

/**
 * El tooltip de un día: «3 esperas · 2 h 10 min (inactividad 2, tapa 1)». Un día sin entradas pero con tiempo es una
 * espera que venía de antes: «En espera 24 h».
 */
export function standbyDayTip(day: StandbyDay): string {
  if (day.count === 0 && day.ms === 0) return 'Sin esperas'
  if (day.count === 0) return `En espera ${formatSpan(day.ms)}`
  const reasons = (Object.entries(day.reasons) as [StandbyReason, number][])
    .filter(([, n]) => n > 0)
    .map(([reason, n]) => `${STANDBY_REASON_LABEL[reason]} ${n}`)
  const count = day.count === 1 ? '1 espera' : `${day.count} esperas`
  return `${count} · ${formatSpan(day.ms)}${reasons.length > 0 ? ` (${reasons.join(', ')})` : ''}`
}

/** Las esperas de la semana: «5 esperas · 9 h». */
export function standbySummary(days: readonly StandbyDay[]): string {
  const count = days.reduce((n, d) => n + d.count, 0)
  const ms = days.reduce((n, d) => n + d.ms, 0)
  if (count === 0 && ms === 0) return 'Sin esperas en 7 días'
  return `${count === 1 ? '1 espera' : `${count} esperas`} · ${formatSpan(ms)} en 7 días`
}

// ── Comprobaciones ────────────────────────────────────────────────────────────────────────────────────────

export type AvailabilityCheckId = 'return' | 'sleep' | 'reboot' | 'tailscale'

export interface AvailabilityCheck {
  id: AvailabilityCheckId
  tone: AvailabilityTone
  /** De 2 a 6 palabras (el tooltip del icono y la línea del detalle). */
  label: string
}

/** Días antes de que caduque la clave de Tailscale para avisar. */
const KEY_EXPIRY_WARN_MS = 14 * 86_400_000

/**
 * Lo que decide si se puede trabajar con esa máquina desde fuera: si vuelve sola tras reiniciar (ARSO, BitLocker y el
 * arranque con el sistema), si se dormirá, si hay un reinicio pendiente y Tailscale (si está).
 */
export function availabilityChecks(availability: MachineAvailability, now: number): AvailabilityCheck[] {
  const checks: AvailabilityCheck[] = []
  const { arso, autostart, boots } = availability

  const lastUpdate = boots.find((b) => b.cause === 'update' && b.sessionOpen === true) ?? null
  if (arso === 'policy-off') checks.push({ id: 'return', tone: 'warn', label: 'ARSO quitado por directiva' })
  else if (arso === 'opted-out') checks.push({ id: 'return', tone: 'warn', label: 'ARSO desactivado' })
  // Por defecto, ARSO no entra con BitLocker en pausa (p. ej. en una actualización de firmware).
  else if (availability.bitlocker === 'suspended') checks.push({ id: 'return', tone: 'warn', label: 'BitLocker en pausa' })
  else if (autostart.enabled === false || autostart.runKey === false || autostart.approved === false) {
    checks.push({ id: 'return', tone: 'warn', label: 'Orquesta no arranca con Windows' })
  } else if (lastUpdate && !cameBack(lastUpdate)) {
    checks.push({ id: 'return', tone: 'warn', label: 'El último reinicio no volvió' })
  } else if (arso === 'on') checks.push({ id: 'return', tone: 'ok', label: 'Vuelve solo tras reiniciar' })
  else checks.push({ id: 'return', tone: 'unknown', label: 'Vuelta tras reiniciar sin saber' })

  const applied = officeProfileApplied(availability.power.settings)
  const onBattery = availability.power.source === 'battery'
  if (applied === null) checks.push({ id: 'sleep', tone: 'unknown', label: 'Energía sin leer' })
  else if (onBattery) checks.push({ id: 'sleep', tone: 'warn', label: 'Con batería: se dormirá' })
  else if (applied) checks.push({ id: 'sleep', tone: 'ok', label: 'No se dormirá con corriente' })
  // Sin el perfil, lo primero que lo duerme depende del equipo (con espera moderna, apagar la pantalla ya lo hace):
  // los valores van en el detalle.
  else checks.push({ id: 'sleep', tone: 'warn', label: 'Puede dormirse con corriente' })

  const hours = formatActiveHours(availability.activeHours)
  if (availability.rebootPending === true) {
    checks.push({ id: 'reboot', tone: 'warn', label: hours ? `Reinicio pendiente (fuera de ${hours})` : 'Reinicio pendiente' })
  } else if (availability.rebootPending === false) checks.push({ id: 'reboot', tone: 'ok', label: 'Sin reinicio pendiente' })
  else checks.push({ id: 'reboot', tone: 'unknown', label: 'Reinicio pendiente sin saber' })

  const ts = availability.tailscale
  if (ts) {
    if (ts.keyExpiry !== null && ts.keyExpiry <= now) {
      checks.push({ id: 'tailscale', tone: 'critical', label: 'Clave de Tailscale caducada' })
    } else if (ts.keyExpiry !== null && ts.keyExpiry - now < KEY_EXPIRY_WARN_MS) {
      checks.push({ id: 'tailscale', tone: 'warn', label: `Tailscale caduca en ${formatSpan(ts.keyExpiry - now)}` })
    } else if (ts.unattended === false) {
      checks.push({ id: 'tailscale', tone: 'warn', label: 'Tailscale sin modo desatendido' })
    } else if (ts.unattended === true) checks.push({ id: 'tailscale', tone: 'ok', label: 'Tailscale desatendido' })
  }
  return checks
}

/** El peor tono de las comprobaciones (para el resumen). */
export function worstAvailabilityTone(checks: readonly AvailabilityCheck[]): AvailabilityTone {
  if (checks.some((c) => c.tone === 'critical')) return 'critical'
  if (checks.some((c) => c.tone === 'warn')) return 'warn'
  if (checks.every((c) => c.tone === 'unknown')) return 'unknown'
  return 'ok'
}

// ── Lo demás ──────────────────────────────────────────────────────────────────────────────────────────────

export function bitlockerText(state: MachineAvailability['bitlocker']): string {
  switch (state) {
    case 'on':
      return 'Activo'
    case 'off':
      return 'Sin activar'
    case 'suspended':
      return 'En pausa'
    case 'changing':
      return 'Cifrando o descifrando'
    default:
      return NO_VALUE
  }
}

export function arsoText(state: MachineAvailability['arso']): string {
  switch (state) {
    case 'on':
      return 'Activo'
    case 'policy-off':
      return 'Quitado por directiva'
    case 'opted-out':
      return 'Desactivado'
    default:
      return NO_VALUE
  }
}

/** «Arranca con Windows»: sí si está decidido y en la clave Run y activado en Windows. */
export function autostartText(autostart: MachineAvailability['autostart']): { text: string; tone: AvailabilityTone } {
  if (autostart.enabled === false) return { text: 'No', tone: 'warn' }
  if (autostart.runKey === false) return { text: 'Falta en Windows', tone: 'warn' }
  if (autostart.approved === false) return { text: 'Desactivado en Windows', tone: 'warn' }
  if (autostart.enabled === true && autostart.runKey === true) return { text: 'Sí', tone: 'ok' }
  return { text: NO_VALUE, tone: 'unknown' }
}

/** Tailscale: «Desatendido · la clave no caduca». */
export function tailscaleText(ts: MachineAvailability['tailscale'], now: number): string {
  if (!ts) return NO_VALUE
  const mode = ts.unattended === true ? 'Desatendido' : ts.unattended === false ? 'Sin modo desatendido' : null
  const key =
    ts.keyExpiry !== null
      ? ts.keyExpiry <= now
        ? 'clave caducada'
        : `clave hasta ${DAY_MONTH.format(ts.keyExpiry).replace('.', '')}`
      : ts.keyExpiryDisabled
        ? 'la clave no caduca'
        : null
  const parts = [mode, key].filter((p): p is string => p !== null)
  return parts.length > 0 ? parts.join(' · ') : NO_VALUE
}

/** Corriente o batería: «Corriente», «Batería 27 % · desde hace 12 min». */
export function powerSourceText(availability: MachineAvailability, now: number): string {
  const { source, batteryPercent, onBatterySince } = availability.power
  if (source === 'ac') return batteryPercent !== null ? `Corriente · ${batteryPercent} %` : 'Corriente'
  if (source === 'battery') {
    const since = onBatterySince !== null ? ` · ${formatSpan(now - onBatterySince)}` : ''
    return `Batería${batteryPercent !== null ? ` ${batteryPercent} %` : ''}${since}`
  }
  return NO_VALUE
}
