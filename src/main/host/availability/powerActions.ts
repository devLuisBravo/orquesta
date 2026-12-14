// El perfil de energía «oficina» (`@shared/availability`): leer el plan activo con `powercfg`, aplicarlo y restaurarlo.
// Solo con corriente (`/setacvalueindex`): con batería no se toca nada. Sin administrador: son los mismos valores que
// cambia la app Configuración.
//
// - Nunca sin confirmación: la interfaz enseña el antes → después y manda ese plan; si al aplicarlo ya no es el mismo
//   (cambió algo entretanto), falla sin tocar nada.
// - Antes de cambiar nada guarda los valores de antes en `host.json` (`powerBackup`, en la misma cola que lo demás y
//   conservando lo desconocido). Si ya había copia, se queda con los valores más antiguos: «Restaurar» vuelve a como
//   estaba antes del primer «Aplicar».
// - `powercfg` sin shell y con argumentos fijos (alias de los ajustes y valores numéricos); después,
//   `/setactive SCHEME_CURRENT` para que el plan activo los use ya, y vuelve a leer para comprobarlo.
// - «Restaurar» también exige el plan que se enseñó (de qué valor a cuál); los valores salen de la copia, nunca del
//   visor. Un ajuste de la copia que hoy no se puede leer se queda en la copia para la próxima vez.
// - Lo anota en `logs/audit.log` (si hay registro), con el dispositivo que lo pidió (`requestOrigin`), y en el log del
//   anfitrión, también si solo cambió una parte.
// - De uno en uno.

import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { officeProfileChanges, POWER_SETTINGS, POWER_VALUE_MAX, restoreChanges, samePowerPlan } from '@shared/availability'
import type { PowerChange, PowerSettingId, PowerSettings } from '@shared/availability'
import type { AuditEvent } from '../audit'
import { readPowerBackup, updatePowerBackup } from '../hostLock'
import type { PowerBackup } from '../hostLock'
import { requestOrigin } from '../requestOrigin'
import { emptyPowerSettings, parseActiveScheme, parsePowercfgSetting } from './parse'

/** Ejecuta `powercfg` con esos argumentos y da su salida; lanza si sale con error. Los tests lo sustituyen. */
export type PowercfgRun = (args: string[]) => Promise<string>

export const POWERCFG_TIMEOUT_MS = 15_000

export const POWER_PLAN_STALE_MESSAGE = 'Los ajustes de energía cambiaron desde que los viste. Vuelve a mirarlos.'
export const POWER_SCHEME_UNKNOWN_MESSAGE = 'No se pudo leer el plan de energía de este equipo.'
export const POWER_NOTHING_TO_RESTORE_MESSAGE = 'No hay ajustes guardados que restaurar.'

/** `powercfg.exe` de Windows por su ruta (no el primero del PATH). */
export function powercfgPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env['SystemRoot'] ?? env['SYSTEMROOT'] ?? 'C:\\Windows', 'System32', 'powercfg.exe')
}

/** `powercfg` de verdad. La salida va en la página de códigos OEM; solo se leen GUID y números, así que da igual. */
export function createPowercfgRunner(env: NodeJS.ProcessEnv = process.env): PowercfgRun {
  const file = powercfgPath(env)
  return (args) =>
    new Promise((resolve, reject) => {
      execFile(
        file,
        args,
        { windowsHide: true, timeout: POWERCFG_TIMEOUT_MS, encoding: 'latin1', shell: false },
        (error, stdout) => (error ? reject(error) : resolve(String(stdout)))
      )
    })
}

/** GUID del plan activo; null si no se pudo. */
export async function readActiveScheme(run: PowercfgRun): Promise<string | null> {
  try {
    return parseActiveScheme(await run(['/getactivescheme']))
  } catch {
    return null
  }
}

/** Los ajustes del perfil en ese plan (con `/qh`, que enseña también los ocultos). Lo que falle, en null. */
export async function readPowerSettings(run: PowercfgRun, scheme = 'SCHEME_CURRENT'): Promise<PowerSettings> {
  const settings = emptyPowerSettings()
  for (const def of POWER_SETTINGS) {
    try {
      settings[def.id] = parsePowercfgSetting(await run(['/qh', scheme, def.subgroup, def.setting]))
    } catch {
      // Ese ajuste no existe en esta máquina (o `powercfg` no está): queda sin leer.
    }
  }
  return settings
}

function describe(changes: readonly PowerChange[]): Record<string, string> {
  return Object.fromEntries(changes.map((c) => [c.id, `${c.from}→${c.to}`]))
}

/** Lo que quedó al escribir: los ajustes releídos y los cambios que no se quedaron. */
interface WriteResult {
  after: PowerSettings
  failed: PowerChange[]
}

/** Quién lo pidió, para el log del anfitrión. */
function who(deviceId: string | null): string {
  return deviceId === null ? 'desde este equipo' : `desde el dispositivo ${deviceId}`
}

function failedMessage(failed: readonly PowerChange[]): string {
  return `No se pudieron cambiar todos los ajustes de energía (${failed.map((c) => c.id).join(', ')}).`
}

export interface PowerActionsOptions {
  userDataDir: string
  run: PowercfgRun
  audit?(event: AuditEvent): void
  now?: () => number
}

export class PowerActions {
  private queue: Promise<unknown> = Promise.resolve()
  private readonly now: () => number

  constructor(private readonly options: PowerActionsOptions) {
    this.now = options.now ?? Date.now
  }

  /** La copia para «Restaurar»; null si no hay. */
  backup(): Promise<PowerBackup | null> {
    return readPowerBackup(this.options.userDataDir).catch(() => null)
  }

  /** Aplica el perfil oficina si lo que hay que cambiar es justo `expected` (lo que se enseñó). */
  applyOffice(expected: readonly PowerChange[]): Promise<void> {
    const deviceId = requestOrigin()?.deviceId ?? null
    return this.enqueue(async () => {
      const { run, userDataDir } = this.options
      const scheme = await readActiveScheme(run)
      if (!scheme) throw new Error(POWER_SCHEME_UNKNOWN_MESSAGE)
      const plan = officeProfileChanges(await readPowerSettings(run, scheme))
      if (!samePowerPlan(plan, expected)) throw new Error(POWER_PLAN_STALE_MESSAGE)
      if (plan.length === 0) return

      // Primero la copia: si algo se corta a medias, «Restaurar» sigue pudiendo.
      const previous = await readPowerBackup(userDataDir).catch(() => null)
      const ac: Partial<Record<PowerSettingId, number>> = previous?.scheme === scheme ? { ...previous.ac } : {}
      for (const change of plan) if (ac[change.id] === undefined) ac[change.id] = change.from
      await updatePowerBackup(userDataDir, {
        at: previous?.scheme === scheme ? previous.at : this.now(),
        scheme,
        ac
      })

      const { failed } = await this.write(scheme, plan, 'apply', deviceId)
      if (failed.length > 0) throw new Error(failedMessage(failed))
      const ids = plan.map((c) => c.id).join(', ')
      console.info(`[disponibilidad] Perfil de energía «oficina» aplicado (con corriente, ${who(deviceId)}): ${ids}.`)
    })
  }

  /** Vuelve a los valores de la copia si lo que hay que cambiar es justo `expected`; después quita la copia. */
  restore(expected: readonly PowerChange[]): Promise<void> {
    const deviceId = requestOrigin()?.deviceId ?? null
    return this.enqueue(async () => {
      const { run, userDataDir } = this.options
      const backup = await readPowerBackup(userDataDir).catch(() => null)
      if (!backup) throw new Error(POWER_NOTHING_TO_RESTORE_MESSAGE)
      const current = await readPowerSettings(run, backup.scheme)
      const plan = restoreChanges(current, backup.ac)
      // Igual que al aplicar: de qué valor a cuál, tal como se enseñó.
      if (!samePowerPlan(plan, expected)) throw new Error(POWER_PLAN_STALE_MESSAGE)
      const result =
        plan.length > 0 ? await this.write(backup.scheme, plan, 'restore', deviceId) : { after: current, failed: [] }
      if (result.failed.length > 0) throw new Error(failedMessage(result.failed))
      // Lo que hoy no se pudo leer (y por eso no se restauró) se queda en la copia; si no queda nada, fuera la copia.
      const pending: Partial<Record<PowerSettingId, number>> = {}
      for (const [id, value] of Object.entries(backup.ac) as [PowerSettingId, number][]) {
        if (result.after[id].ac === null) pending[id] = value
      }
      await updatePowerBackup(userDataDir, Object.keys(pending).length > 0 ? { ...backup, ac: pending } : null)
      console.info(`[disponibilidad] Energía restaurada a como estaba antes del perfil «oficina» (${who(deviceId)}).`)
    })
  }

  /**
   * Escribe los valores con corriente, activa el plan, comprueba qué quedó y anota en `audit.log` lo que cambió de
   * verdad (aunque sea una parte), con quién lo pidió. Solo valores enteros de `powercfg` y ajustes de la tabla.
   */
  private async write(
    scheme: string,
    plan: readonly PowerChange[],
    action: 'apply' | 'restore',
    deviceId: string | null
  ): Promise<WriteResult> {
    const { run } = this.options
    for (const change of plan) {
      const def = POWER_SETTINGS.find((d) => d.id === change.id)
      if (!def || !Number.isInteger(change.to) || change.to < 0 || change.to > POWER_VALUE_MAX) continue
      try {
        await run(['/setacvalueindex', scheme, def.subgroup, def.setting, String(change.to)])
      } catch {
        // Se ve al comprobar.
      }
    }
    try {
      await run(['/setactive', 'SCHEME_CURRENT'])
    } catch {
      // Ídem.
    }
    const after = await readPowerSettings(run, scheme)
    const failed = plan.filter((c) => after[c.id].ac !== c.to)
    const done = plan.filter((c) => after[c.id].ac === c.to)
    if (done.length > 0) this.options.audit?.({ event: 'power-profile', action, changes: describe(done), deviceId })
    return { after, failed }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task)
    this.queue = run.catch(() => undefined)
    return run
  }
}
