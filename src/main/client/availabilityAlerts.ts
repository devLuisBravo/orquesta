// Avisos de disponibilidad de las otras máquinas en las notificaciones del sistema (las de este equipo, no: quien está
// delante ya lo ve). Para quien mira desde fuera:
//
// - «Se reinició y volvió»: llega una disponibilidad con un arranque más reciente que el último visto.
// - «Reinicio pendiente»: pasa de no a sí (con las horas activas, fuera de las cuales reiniciará Windows Update).
// - «Va con batería»: con el perfil oficina puesto, la salud dice que lleva `BATTERY_ALERT_AFTER_MS` sin corriente.
//   Con batería no se toca la energía, así que pronto se dormirá. Una vez por cada vez que se desenchufa.
//
// Lo primero que se ve de cada máquina se adopta sin avisar (al abrir la ventana no salta nada). Lo visto se conserva
// al reconectar: un reinicio se nota justo al volver a conectar. No usa Electron.

import { BATTERY_ALERT_AFTER_MS, BOOT_CAUSE_TEXT, cameBack, officeProfileApplied } from '@shared/availability'
import type { BootRecord, MachineAvailability } from '@shared/availability'
import type { PowerHealth } from '@shared/health'

export type AvailabilityNotice =
  | { kind: 'restarted'; boot: BootRecord }
  | { kind: 'reboot-pending'; activeHours: { start: number; end: number } | null }
  | { kind: 'battery'; percent: number | null }

interface Seen {
  lastBootAt: number | null
  rebootPending: boolean | null
  officeApplied: boolean | null
}

interface Battery {
  /** Desde cuándo (reloj de este visor) va con batería; null con corriente. */
  since: number | null
  /** Ya se avisó (o se adoptó al verla así la primera vez) en esta vez sin corriente. */
  notified: boolean
}

export class AvailabilityAlertWatch {
  private readonly seen = new Map<string, Seen>()
  private readonly battery = new Map<string, Battery>()

  constructor(private readonly now: () => number = Date.now) {}

  /** Lo que hay que avisar de esta disponibilidad (un reinicio nuevo, un reinicio pendiente nuevo). */
  updateAvailability(machineId: string, availability: MachineAvailability): AvailabilityNotice[] {
    const previous = this.seen.get(machineId)
    const latest = availability.boots[0] ?? null
    const next: Seen = {
      lastBootAt: latest?.at ?? previous?.lastBootAt ?? null,
      rebootPending: availability.rebootPending ?? previous?.rebootPending ?? null,
      officeApplied: officeProfileApplied(availability.power.settings)
    }
    this.seen.set(machineId, next)
    if (!previous) return []
    const notices: AvailabilityNotice[] = []
    if (latest && previous.lastBootAt !== null && latest.at > previous.lastBootAt) notices.push({ kind: 'restarted', boot: latest })
    if (availability.rebootPending === true && previous.rebootPending === false) {
      notices.push({ kind: 'reboot-pending', activeHours: availability.activeHours })
    }
    return notices
  }

  /** Lo que hay que avisar de una muestra de salud (corriente o batería). */
  updatePower(machineId: string, power: PowerHealth | null | undefined): AvailabilityNotice[] {
    if (!power || power.ac === null) return []
    const previous = this.battery.get(machineId)
    if (power.ac) {
      this.battery.set(machineId, { since: null, notified: false })
      return []
    }
    // La primera vez que se ve esta máquina, ya sin corriente: se adopta sin avisar.
    const state: Battery =
      previous && previous.since !== null ? previous : { since: this.now(), notified: previous === undefined }
    this.battery.set(machineId, state)
    if (state.notified || this.seen.get(machineId)?.officeApplied !== true) return []
    if (state.since === null || this.now() - state.since < BATTERY_ALERT_AFTER_MS) return []
    state.notified = true
    return [{ kind: 'battery', percent: power.battery }]
  }

  /** Una máquina que se quitó de la lista. */
  forget(machineId: string): void {
    this.seen.delete(machineId)
    this.battery.delete(machineId)
  }
}

function clock(ms: number): string {
  const d = new Date(ms)
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** Título y cuerpo de la notificación. */
export function availabilityNotificationText(notice: AvailabilityNotice, machineName: string): { title: string; body: string } {
  switch (notice.kind) {
    case 'restarted': {
      const { boot } = notice
      const session = cameBack(boot) && boot.sessionAt !== null ? ` Sesión abierta sola a las ${clock(boot.sessionAt)}.` : ''
      return {
        title: `${machineName} se reinició y volvió`,
        body: `${BOOT_CAUSE_TEXT[boot.cause]} · arrancó a las ${clock(boot.at)}.${session}`
      }
    }
    case 'reboot-pending':
      return {
        title: `Reinicio pendiente en ${machineName}`,
        body: notice.activeHours
          ? `Windows Update reiniciará fuera de las horas activas (${notice.activeHours.start}:00–${notice.activeHours.end}:00).`
          : 'Windows Update reiniciará en cuanto pueda.'
      }
    case 'battery':
      return {
        title: `${machineName} va con batería`,
        body: `${notice.percent !== null ? `${notice.percent} %. ` : ''}Con batería se suspende como siempre y dejará de responder.`
      }
  }
}
