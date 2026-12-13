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
// - Lo anota en `logs/audit.log` (si hay registro) y en el log del anfitrión.
// - De uno en uno.

import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { officeProfileChanges, POWER_SETTINGS, restoreChanges, samePowerPlan } from '@shared/availability'
import type { PowerChange, PowerSettingId, PowerSettings } from '@shared/availability'
import type { AuditEvent } from '../audit'
import { readPowerBackup, updatePowerBackup } from '../hostLock'
import type { PowerBackup } from '../hostLock'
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

/** Clave de un cambio sin su valor de antes (para «Restaurar», donde manda la copia). */
function targetKey(c: PowerChange): string {
  return `${c.id}:${c.to}`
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

      await this.write(scheme, plan)
      this.options.audit?.({ event: 'power-profile', action: 'apply', changes: describe(plan) })
      console.info(`[disponibilidad] Perfil de energía «oficina» aplicado (con corriente): ${plan.map((c) => c.id).join(', ')}.`)
    })
  }

  /** Vuelve a los valores de la copia si lo que hay que cambiar es justo `expected`; después quita la copia. */
  restore(expected: readonly PowerChange[]): Promise<void> {
    return this.enqueue(async () => {
      const { run, userDataDir } = this.options
      const backup = await readPowerBackup(userDataDir).catch(() => null)
      if (!backup) throw new Error(POWER_NOTHING_TO_RESTORE_MESSAGE)
      const plan = restoreChanges(await readPowerSettings(run, backup.scheme), backup.ac)
      const wanted = new Set(expected.map(targetKey))
      if (plan.length !== expected.length || !plan.every((c) => wanted.has(targetKey(c)))) {
        throw new Error(POWER_PLAN_STALE_MESSAGE)
      }
      if (plan.length > 0) await this.write(backup.scheme, plan)
      await updatePowerBackup(userDataDir, null)
      if (plan.length > 0) this.options.audit?.({ event: 'power-profile', action: 'restore', changes: describe(plan) })
      console.info('[disponibilidad] Energía restaurada a como estaba antes del perfil «oficina».')
    })
  }

  /** Escribe los valores con corriente, activa el plan y comprueba que quedaron. Lanza con lo que no quedó. */
  private async write(scheme: string, plan: readonly PowerChange[]): Promise<void> {
    const { run } = this.options
    for (const change of plan) {
      const def = POWER_SETTINGS.find((d) => d.id === change.id)
      if (!def) continue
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
    if (failed.length > 0) {
      throw new Error(`No se pudieron cambiar todos los ajustes de energía (${failed.map((c) => c.id).join(', ')}).`)
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task)
    this.queue = run.catch(() => undefined)
    return run
  }
}
