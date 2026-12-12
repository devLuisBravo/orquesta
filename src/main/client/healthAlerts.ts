// Alertas de salud de las máquinas en las notificaciones del sistema: cuáles se notifican y con qué texto. El anfitrión
// decide cuándo hay alerta (umbrales con histéresis, `@shared/health`); aquí solo se notifica el cruce: una alerta que
// aparece o que sube de aviso a crítico. Una vez: la misma (máquina, alerta y nivel) no se repite en
// `HEALTH_NOTIFY_COOLDOWN_MS`, aunque baje y vuelva a subir.
//
// La primera muestra de cada máquina se adopta sin notificar: al abrir la ventana con un disco ya casi lleno se ve en el
// icono, pero no salta nada. Lo visto se conserva al reconectar (un corte no repite los avisos).
//
// No usa Electron.

import { levelRank } from '@shared/health'
import type { HealthAlert, HealthLevel } from '@shared/health'

export const HEALTH_NOTIFY_COOLDOWN_MS = 30 * 60_000

export class HealthAlertWatch {
  /** Por máquina: el nivel de cada alerta en la última muestra. */
  private readonly levels = new Map<string, Map<string, HealthLevel>>()
  /** Cuándo se notificó cada (máquina, alerta, nivel). */
  private readonly notifiedAt = new Map<string, number>()

  constructor(private readonly now: () => number = Date.now) {}

  /** Las alertas de esta muestra que hay que notificar (las que aparecen o suben de nivel, sin repetir). */
  update(machineId: string, alerts: readonly HealthAlert[]): HealthAlert[] {
    const previous = this.levels.get(machineId)
    this.levels.set(machineId, new Map(alerts.map((alert) => [alert.key, alert.level])))
    if (!previous) return []
    const raised: HealthAlert[] = []
    for (const alert of alerts) {
      if (levelRank(alert.level) <= levelRank(previous.get(alert.key) ?? null)) continue
      const id = `${machineId}\n${alert.key}\n${alert.level}`
      const last = this.notifiedAt.get(id)
      if (last !== undefined && this.now() - last < HEALTH_NOTIFY_COOLDOWN_MS) continue
      this.notifiedAt.set(id, this.now())
      raised.push(alert)
    }
    return raised
  }

  /** Una máquina que se quitó de la lista. */
  forget(machineId: string): void {
    this.levels.delete(machineId)
    for (const id of [...this.notifiedAt.keys()]) if (id.startsWith(`${machineId}\n`)) this.notifiedAt.delete(id)
  }
}

const TITLES: Record<HealthAlert['metric'], Record<HealthLevel, string>> = {
  disk: { warn: 'Disco casi lleno', critical: 'Disco muy lleno' },
  ram: { warn: 'Memoria casi llena', critical: 'Memoria muy llena' },
  'cpu-temp': { warn: 'CPU muy caliente', critical: 'CPU demasiado caliente' },
  'gpu-temp': { warn: 'GPU muy caliente', critical: 'GPU demasiado caliente' }
}

/** Título y cuerpo: «Disco casi lleno en Portátil» · «C: · 8 % libre». */
export function healthNotificationText(alert: HealthAlert, machineName: string): { title: string; body: string } {
  const value = Math.round(alert.value)
  const reading =
    alert.metric === 'disk' ? `${value} % libre` : alert.metric === 'ram' ? `${value} % en uso` : `${value} °C`
  return {
    title: `${TITLES[alert.metric][alert.level]} en ${machineName}`,
    body: alert.target ? `${alert.target} · ${reading}` : reading
  }
}
