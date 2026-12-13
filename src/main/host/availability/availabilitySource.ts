// Lo que lee la disponibilidad de esta máquina (`@shared/availability`) y lo que cambia (el perfil de energía
// «oficina»). Solo en Windows: en otros sistemas no hay lectura y las acciones fallan con un mensaje.
//
// Una lectura junta el PowerShell de corta vida (`probe.ts`: reinicio pendiente, horas activas, ARSO, BitLocker, la
// clave Run, corriente o batería y los eventos), `powercfg` (el plan activo), el registro de arranques del anfitrión
// (`bootLog.ts`), la copia para «Restaurar» (`host.json`), Tailscale y «Arrancar con el sistema».

import { BOOT_HISTORY_MAX, POWER_SETTINGS, STANDBY_DAYS } from '@shared/availability'
import type { MachineAvailability, PowerChange, PowerSettings, TailscaleAvailability } from '@shared/availability'
import type { AuditEvent } from '../audit'
import { readHostStarts, recordHostStart } from './bootLog'
import { bootHistory, onBatterySince, parseAvailabilityProbe, standbyDays } from './parse'
import { createPowercfgRunner, PowerActions, readActiveScheme, readPowerSettings } from './powerActions'
import type { PowercfgRun } from './powerActions'
import { createAvailabilityProbe } from './probe'
import type { RunAvailabilityProbe } from './probe'

export const AVAILABILITY_UNSUPPORTED_MESSAGE = 'Los ajustes de energía solo se pueden cambiar en Windows.'

export interface AvailabilitySource {
  /** Una lectura; null si este sistema no tiene (no es Windows o no se pudo leer nada). Nunca lanza. */
  read(): Promise<MachineAvailability | null>
  /** Aplica el perfil oficina si lo que cambiaría es justo `plan` (lo que se enseñó). */
  applyOffice(plan: readonly PowerChange[]): Promise<void>
  /** Vuelve a los valores guardados si lo que cambiaría es justo `plan`. */
  restore(plan: readonly PowerChange[]): Promise<void>
}

export interface AvailabilitySourceOptions {
  platform: NodeJS.Platform
  userDataDir: string
  /** Modo desatendido y caducidad de la clave de Tailscale; null sin red o sin la CLI. */
  tailscale(): Promise<TailscaleAvailability | null>
  /** «Arrancar con el sistema» de `host.json`; null sin decidir o sin saberlo. */
  autostartEnabled(): boolean | null
  audit?(event: AuditEvent): void
  // Solo tests: sustituyen el sistema.
  probe?: RunAvailabilityProbe
  powercfg?: PowercfgRun
  now?: () => number
  /** No apunta el arranque del anfitrión en `logs/boots.jsonl` (tests). */
  skipBootLog?: boolean
}

/** Sin disponibilidad (no es Windows). */
export function nullAvailabilitySource(): AvailabilitySource {
  return {
    read: async () => null,
    applyOffice: async () => {
      throw new Error(AVAILABILITY_UNSUPPORTED_MESSAGE)
    },
    restore: async () => {
      throw new Error(AVAILABILITY_UNSUPPORTED_MESSAGE)
    }
  }
}

export function createAvailabilitySource(options: AvailabilitySourceOptions): AvailabilitySource {
  if (options.platform !== 'win32') return nullAvailabilitySource()
  const now = options.now ?? Date.now
  const run = options.powercfg ?? createPowercfgRunner()
  const probe = options.probe ?? createAvailabilityProbe({ userDataDir: options.userDataDir })
  const actions = new PowerActions({ userDataDir: options.userDataDir, run, audit: options.audit, now })
  // Al crear el anfitrión: cuándo arrancó él en este arranque de Windows.
  const recorded = options.skipBootLog ? Promise.resolve() : recordHostStart(options.userDataDir, { now }).then(() => undefined)

  return {
    async read() {
      try {
        await recorded
        const [text, power, backup, tailscale, starts] = await Promise.all([
          probe(),
          readPlan(run),
          actions.backup(),
          options.tailscale().catch(() => null),
          readHostStarts(options.userDataDir)
        ])
        const sample = text === null ? null : parseAvailabilityProbe(text)
        if (!sample && !power) return null
        const at = now()
        const boots = sample ? bootHistory(sample.events, starts, BOOT_HISTORY_MAX) : []
        // La copia solo vale para el plan en el que se guardó.
        const ownBackup = backup && power && backup.scheme === power.scheme ? backup : null
        return {
          at,
          rebootPending: sample?.rebootPending ?? null,
          activeHours: sample?.activeHours ?? null,
          boots,
          standby: sample ? standbyDays(sample.events, at, STANDBY_DAYS) : [],
          power: {
            settings: power?.settings ?? null,
            source: sample?.source ?? null,
            batteryPercent: sample?.batteryPercent ?? null,
            onBatterySince: sample ? onBatterySince(sample.events, sample.source, boots[0]?.at ?? null) : null,
            backup: ownBackup ? { ...ownBackup.ac } : null,
            backupAt: ownBackup?.at ?? null
          },
          arso: sample?.arso ?? null,
          bitlocker: sample?.bitlocker ?? null,
          tailscale,
          autostart: {
            enabled: options.autostartEnabled(),
            runKey: sample?.runKey ?? null,
            approved: sample?.approved ?? null
          }
        }
      } catch (error) {
        console.warn('[disponibilidad] No se pudo leer:', error instanceof Error ? error.message : error)
        return null
      }
    },
    applyOffice: (plan) => actions.applyOffice(plan),
    restore: (plan) => actions.restore(plan)
  }
}

/** El plan activo y sus ajustes; null si `powercfg` no da nada. */
async function readPlan(run: PowercfgRun): Promise<{ scheme: string; settings: PowerSettings } | null> {
  const scheme = await readActiveScheme(run)
  if (!scheme) return null
  const settings = await readPowerSettings(run, scheme)
  return POWER_SETTINGS.some(({ id }) => settings[id].ac !== null) ? { scheme, settings } : null
}
