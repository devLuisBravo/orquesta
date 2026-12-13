// Disponibilidad de cada máquina: si vuelve sola tras un reinicio, si se dormirá, si hay un reinicio pendiente, el
// registro de arranques y de esperas, y el perfil de energía «oficina». Lo lee su anfitrión
// (`src/main/host/availability/`, solo en Windows y sin permisos de administrador) y lo manda a sus visores
// (`machine:availability`). Sin dependencias en ejecución: lo usan el anfitrión, el main del visor (avisos) y el
// renderer.
//
// Compatibilidad: un anfitrión anterior no tiene `availability:get` («Canal desconocido») ni manda el evento, y la
// interfaz no enseña la sección. Lo que llega de otra máquina se lee con `parseMachineAvailability`: lo que no se
// entiende queda en null.

// ── Energía ───────────────────────────────────────────────────────────────────────────────────────────────

/** Los ajustes de energía que se miran y que cambia el perfil «oficina». */
export const POWER_SETTING_IDS = ['display', 'lockDisplay', 'sleep', 'unattendedSleep', 'lid'] as const
export type PowerSettingId = (typeof POWER_SETTING_IDS)[number]

export interface PowerSettingDef {
  id: PowerSettingId
  /** Subgrupo y ajuste de `powercfg`: alias fijos, iguales en todos los idiomas. */
  subgroup: 'SUB_VIDEO' | 'SUB_SLEEP' | 'SUB_BUTTONS'
  setting: 'VIDEOIDLE' | 'VIDEOCONLOCK' | 'STANDBYIDLE' | 'UNATTENDSLEEP' | 'LIDACTION'
  /** `seconds`: un tiempo en segundos (0 = nunca). `lid`: 0 no hacer nada, 1 suspender, 2 hibernar, 3 apagar. */
  kind: 'seconds' | 'lid'
  /** No sale en la app Configuración (solo con `powercfg /qh`). */
  hidden: boolean
}

export const POWER_SETTINGS: readonly PowerSettingDef[] = [
  { id: 'display', subgroup: 'SUB_VIDEO', setting: 'VIDEOIDLE', kind: 'seconds', hidden: false },
  { id: 'lockDisplay', subgroup: 'SUB_VIDEO', setting: 'VIDEOCONLOCK', kind: 'seconds', hidden: true },
  { id: 'sleep', subgroup: 'SUB_SLEEP', setting: 'STANDBYIDLE', kind: 'seconds', hidden: false },
  { id: 'unattendedSleep', subgroup: 'SUB_SLEEP', setting: 'UNATTENDSLEEP', kind: 'seconds', hidden: true },
  { id: 'lid', subgroup: 'SUB_BUTTONS', setting: 'LIDACTION', kind: 'lid', hidden: true }
]

/**
 * El perfil «oficina», solo con corriente: pantalla, pantalla de bloqueo, suspensión y suspensión desatendida en
 * «nunca» y la tapa en «no hacer nada». Con batería no se toca nada: el portátil a veces sale de la oficina.
 */
export const OFFICE_PROFILE: Readonly<Record<PowerSettingId, number>> = {
  display: 0,
  lockDisplay: 0,
  sleep: 0,
  unattendedSleep: 0,
  lid: 0
}

/** Valor de un ajuste con corriente (`ac`) y con batería (`dc`); null si no se pudo leer. */
export interface PowerSettingValue {
  ac: number | null
  dc: number | null
}

export type PowerSettings = Record<PowerSettingId, PowerSettingValue>

/** Un cambio de un ajuste con corriente: lo de ahora y lo que se pondrá. */
export interface PowerChange {
  id: PowerSettingId
  from: number
  to: number
}

/** El mayor valor que acepta `powercfg` (DWORD). */
export const POWER_VALUE_MAX = 0xffffffff

/** Lo que cambiaría el perfil oficina (solo con corriente); vacío si ya está. Lo que no se pudo leer no cuenta. */
export function officeProfileChanges(settings: PowerSettings | null): PowerChange[] {
  if (!settings) return []
  const changes: PowerChange[] = []
  for (const { id } of POWER_SETTINGS) {
    const from = settings[id]?.ac ?? null
    if (from !== null && from !== OFFICE_PROFILE[id]) changes.push({ id, from, to: OFFICE_PROFILE[id] })
  }
  return changes
}

/** ¿Está puesto el perfil oficina? null si no se pudieron leer los ajustes. */
export function officeProfileApplied(settings: PowerSettings | null): boolean | null {
  if (!settings || POWER_SETTINGS.every(({ id }) => settings[id]?.ac === null)) return null
  return officeProfileChanges(settings).length === 0
}

/** Lo que haría «Restaurar»: volver a los valores guardados antes del perfil (solo los que hoy son otros). */
export function restoreChanges(
  settings: PowerSettings | null,
  backup: Partial<Record<PowerSettingId, number>> | null
): PowerChange[] {
  if (!settings || !backup) return []
  const changes: PowerChange[] = []
  for (const { id } of POWER_SETTINGS) {
    const to = backup[id]
    const from = settings[id]?.ac ?? null
    if (to !== undefined && from !== null && from !== to) changes.push({ id, from, to })
  }
  return changes
}

/** ¿Son el mismo plan (mismos ajustes, de lo mismo a lo mismo)? */
export function samePowerPlan(a: readonly PowerChange[], b: readonly PowerChange[]): boolean {
  if (a.length !== b.length) return false
  const key = (c: PowerChange): string => `${c.id}:${c.from}:${c.to}`
  const left = a.map(key).sort()
  const right = b.map(key).sort()
  return left.every((value, i) => value === right[i])
}

// ── Arranques y esperas ───────────────────────────────────────────────────────────────────────────────────

/**
 * Por qué arrancó: tras un reinicio de Windows Update, uno pedido por el usuario (o por un programa suyo), uno pedido
 * por otro programa, tras un apagado inesperado (corte de luz o cuelgue) o no se sabe.
 */
export const BOOT_CAUSES = ['update', 'user', 'other', 'unexpected', 'unknown'] as const
export type BootCause = (typeof BOOT_CAUSES)[number]

export interface BootRecord {
  /** Cuándo arrancó Windows (epoch ms). */
  at: number
  cause: BootCause
  /** El programa que pidió el reinicio o el apagado de antes («MoUsoCoreWorker.exe»), si se sabe. */
  by: string | null
  /** Había una sesión abierta al apagar: ARSO solo vuelve a entrar si la había. null si no se sabe. */
  sessionOpen: boolean | null
  /** Primer inicio de sesión del usuario tras arrancar (antes del siguiente arranque); null si no hubo. */
  sessionAt: number | null
  /** Cuándo arrancó el anfitrión en ese arranque (lo apunta él al arrancar); null si no arrancó o no se sabe. */
  hostAt: number | null
}

/** Por qué arrancó, para la interfaz y los avisos («Windows Update», «Apagado inesperado»…). */
export const BOOT_CAUSE_TEXT: Readonly<Record<BootCause, string>> = {
  update: 'Windows Update',
  user: 'Reinicio pedido en el equipo',
  other: 'Reinicio pedido por un programa',
  unexpected: 'Apagado inesperado',
  unknown: 'Causa desconocida'
}

/** Una sesión que se abre hasta este tiempo después de arrancar cuenta como «volvió solo». */
export const AUTO_SESSION_MS = 15 * 60_000

/** ¿Se abrió la sesión sola tras ese arranque (poco después y sin nadie)? */
export function cameBack(boot: BootRecord): boolean {
  return boot.sessionAt !== null && boot.sessionAt >= boot.at && boot.sessionAt - boot.at <= AUTO_SESSION_MS
}

/**
 * Cómo le va a ARSO: de los reinicios de Windows Update con la sesión abierta, cuántos volvieron solos. Es lo que hay
 * que medir unas semanas antes de decidir nada más.
 */
export function arsoTally(boots: readonly BootRecord[]): { ok: number; total: number } {
  const considered = boots.filter((b) => b.cause === 'update' && b.sessionOpen === true)
  return { ok: considered.filter(cameBack).length, total: considered.length }
}

/** Motivo de una entrada en espera moderna: inactividad, tapa, botón, batería u otro. */
export const STANDBY_REASONS = ['idle', 'lid', 'button', 'battery', 'other'] as const
export type StandbyReason = (typeof STANDBY_REASONS)[number]

/** Las esperas de un día (hora del anfitrión). Varias seguidas con despertares breves cuentan como una. */
export interface StandbyDay {
  /** `AAAA-MM-DD`. */
  day: string
  /** Veces que entró (las empezadas ese día). */
  count: number
  /** Tiempo en espera dentro de ese día. */
  ms: number
  /** Veces por motivo. */
  reasons: Partial<Record<StandbyReason, number>>
}

// ── Lo demás ──────────────────────────────────────────────────────────────────────────────────────────────

/** ARSO («Usar mi información de inicio de sesión…»): activo, quitado por directiva o desactivado por el usuario. */
export const ARSO_STATES = ['on', 'policy-off', 'opted-out'] as const
export type ArsoState = (typeof ARSO_STATES)[number]

/** BitLocker de la unidad del sistema. `changing`: cifrando o descifrando. */
export const BITLOCKER_STATES = ['on', 'off', 'suspended', 'changing'] as const
export type BitLockerState = (typeof BITLOCKER_STATES)[number]

export interface TailscaleAvailability {
  /** Modo desatendido (conecta sin sesión iniciada); null si no se pudo leer. */
  unattended: boolean | null
  /** Cuándo caduca la clave de este nodo; null si no caduca o no se sabe. */
  keyExpiry: number | null
  /** La clave no caduca (se desactivó en la consola); null si no se sabe. */
  keyExpiryDisabled: boolean | null
}

export type PowerSource = 'ac' | 'battery'

export interface AvailabilityPower {
  /** El plan de energía activo; null si no se pudo leer. */
  settings: PowerSettings | null
  source: PowerSource | null
  /** 0–100; null sin batería o si no se sabe. */
  batteryPercent: number | null
  /** Desde cuándo va con batería, si va. */
  onBatterySince: number | null
  /** Valores con corriente de antes del perfil oficina (para «Restaurar»); null si no hay copia. */
  backup: Partial<Record<PowerSettingId, number>> | null
  /** Cuándo se guardó la copia. */
  backupAt: number | null
}

export interface AvailabilityAutostart {
  /** «Arrancar con el sistema» en el anfitrión (`host.json`); null sin decidir. */
  enabled: boolean | null
  /** Está el valor en la clave Run de Windows. */
  runKey: boolean | null
  /** Activado en «Aplicaciones de arranque» de Windows. */
  approved: boolean | null
}

export interface MachineAvailability {
  /** Cuándo se leyó (epoch ms del anfitrión). */
  at: number
  rebootPending: boolean | null
  /** Horas activas de Windows Update (0–23, hora del anfitrión): no reinicia dentro de ellas. */
  activeHours: { start: number; end: number } | null
  /** Arranques de los últimos días, del más reciente al más antiguo. */
  boots: BootRecord[]
  /** Esperas de los últimos días, de hoy hacia atrás. */
  standby: StandbyDay[]
  power: AvailabilityPower
  arso: ArsoState | null
  bitlocker: BitLockerState | null
  /** null si Tailscale no está instalado o no se pudo preguntar. */
  tailscale: TailscaleAvailability | null
  autostart: AvailabilityAutostart
}

/** Cada cuánto lo vuelve a leer el anfitrión mientras tiene visores. */
export const AVAILABILITY_READ_MS = 15 * 60_000
/** Días de arranques que se miran y cuántos se mandan como mucho. */
export const BOOT_HISTORY_DAYS = 30
export const BOOT_HISTORY_MAX = 24
/** Días de esperas que se mandan (hoy incluido). */
export const STANDBY_DAYS = 7
/** Con el perfil oficina puesto, lo que tiene que ir con batería para avisar al visor que mira desde fuera. */
export const BATTERY_ALERT_AFTER_MS = 2 * 60_000

// ── Lectura de lo que llega de otra máquina ──────────────────────────────────────────────────────────────

const MAX_TEXT = 80

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function nonNegative(value: unknown): number | null {
  const n = num(value)
  return n !== null && n >= 0 ? n : null
}

function powerValue(value: unknown): number | null {
  const n = nonNegative(value)
  return n !== null && Number.isInteger(n) && n <= POWER_VALUE_MAX ? n : null
}

function bool(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, MAX_TEXT) : null
}

function oneOf<T extends string>(value: unknown, options: readonly T[]): T | null {
  return typeof value === 'string' && (options as readonly string[]).includes(value) ? (value as T) : null
}

function hour(value: unknown): number | null {
  const n = num(value)
  return n !== null && Number.isInteger(n) && n >= 0 && n <= 23 ? n : null
}

function parseSettings(value: unknown): PowerSettings | null {
  const r = record(value)
  if (!r) return null
  const out = {} as PowerSettings
  for (const id of POWER_SETTING_IDS) {
    const v = record(r[id])
    out[id] = { ac: powerValue(v?.['ac']), dc: powerValue(v?.['dc']) }
  }
  return out
}

function parseBackup(value: unknown): Partial<Record<PowerSettingId, number>> | null {
  const r = record(value)
  if (!r) return null
  const out: Partial<Record<PowerSettingId, number>> = {}
  for (const id of POWER_SETTING_IDS) {
    const v = powerValue(r[id])
    if (v !== null) out[id] = v
  }
  return Object.keys(out).length > 0 ? out : null
}

function parseBoot(value: unknown): BootRecord | null {
  const r = record(value)
  const at = num(r?.['at'])
  if (!r || at === null) return null
  return {
    at,
    cause: oneOf(r['cause'], BOOT_CAUSES) ?? 'unknown',
    by: text(r['by']),
    sessionOpen: bool(r['sessionOpen']),
    sessionAt: num(r['sessionAt']),
    hostAt: num(r['hostAt'])
  }
}

function parseStandbyDay(value: unknown): StandbyDay | null {
  const r = record(value)
  const day = typeof r?.['day'] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r['day']) ? r['day'] : null
  const count = nonNegative(r?.['count'])
  const ms = nonNegative(r?.['ms'])
  if (!r || !day || count === null || ms === null) return null
  const reasons: Partial<Record<StandbyReason, number>> = {}
  const raw = record(r['reasons'])
  for (const reason of STANDBY_REASONS) {
    const n = nonNegative(raw?.[reason])
    if (n !== null && n > 0) reasons[reason] = n
  }
  return { day, count, ms, reasons }
}

function list<T>(value: unknown, max: number, parse: (item: unknown) => T | null): T[] {
  if (!Array.isArray(value)) return []
  const out: T[] = []
  for (const item of value.slice(0, max)) {
    const parsed = parse(item)
    if (parsed !== null) out.push(parsed)
  }
  return out
}

/** Lo que manda `machine:availability` (o `availability:get`); null si no se entiende. */
export function parseMachineAvailability(value: unknown): MachineAvailability | null {
  const r = record(value)
  const at = num(r?.['at'])
  if (!r || at === null) return null
  const hours = record(r['activeHours'])
  const start = hour(hours?.['start'])
  const end = hour(hours?.['end'])
  const power = record(r['power'])
  const tailscale = record(r['tailscale'])
  const autostart = record(r['autostart'])
  const percent = nonNegative(power?.['batteryPercent'])
  return {
    at,
    rebootPending: bool(r['rebootPending']),
    activeHours: start !== null && end !== null ? { start, end } : null,
    boots: list(r['boots'], BOOT_HISTORY_MAX, parseBoot),
    standby: list(r['standby'], STANDBY_DAYS, parseStandbyDay),
    power: {
      settings: parseSettings(power?.['settings']),
      source: oneOf(power?.['source'], ['ac', 'battery'] as const),
      batteryPercent: percent !== null && percent <= 100 ? percent : null,
      onBatterySince: num(power?.['onBatterySince']),
      backup: parseBackup(power?.['backup']),
      backupAt: num(power?.['backupAt'])
    },
    arso: oneOf(r['arso'], ARSO_STATES),
    bitlocker: oneOf(r['bitlocker'], BITLOCKER_STATES),
    tailscale: tailscale
      ? {
          unattended: bool(tailscale['unattended']),
          keyExpiry: num(tailscale['keyExpiry']),
          keyExpiryDisabled: bool(tailscale['keyExpiryDisabled'])
        }
      : null,
    autostart: {
      enabled: bool(autostart?.['enabled']),
      runKey: bool(autostart?.['runKey']),
      approved: bool(autostart?.['approved'])
    }
  }
}
