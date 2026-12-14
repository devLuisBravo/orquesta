// El PowerShell de corta vida que lee la disponibilidad en Windows (`availabilityProbe.ps1`): una lectura cada vez
// (cada 15 min con visores, bajo demanda y tras aplicar el perfil de energía), así que no merece uno de larga vida como
// el de la salud. Arrancar PowerShell y leer los eventos cuesta 2–3 s.
//
// El script se escribe en `<userData>/availability-probe.ps1` (con BOM: PowerShell 5.1 lee sin él en la página de
// códigos del sistema, y el nombre del valor de la clave Run lleva tilde) y se ejecuta con `-ExecutionPolicy Bypass`,
// solo para ese proceso. Nunca lanza: si falla, null (y una sola línea en el log).

import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { BOOT_HISTORY_DAYS, STANDBY_DAYS } from '@shared/availability'
import { writeFileAtomic } from '../../store/appStore'
import { powershellPath } from '../health/windowsProbe'
import probeSource from './availabilityProbe.ps1?raw'

export const AVAILABILITY_SCRIPT_FILE = 'availability-probe.ps1'
export const AVAILABILITY_PROBE_TIMEOUT_MS = 45_000
const MAX_OUTPUT = 4 * 1024 * 1024

/** Lo que ejecuta el script y da su salida (los tests lo sustituyen); null si no se pudo. */
export type RunAvailabilityProbe = () => Promise<string | null>

export interface AvailabilityProbeOptions {
  userDataDir: string
  writeScript?: (path: string, content: string) => Promise<void>
}

/** El script tal como se escribe en disco: con BOM. */
export function probeScriptContent(): string {
  return `\uFEFF${probeSource.replace(/^\uFEFF/, '')}`
}

export function createAvailabilityProbe(options: AvailabilityProbeOptions): RunAvailabilityProbe {
  let script: Promise<string> | null = null
  let warned = false
  const warnOnce = (message: string): void => {
    if (warned) return
    warned = true
    console.warn(`[disponibilidad] ${message}`)
  }

  return async () => {
    try {
      script ??= (async () => {
        const path = join(options.userDataDir, AVAILABILITY_SCRIPT_FILE)
        await (options.writeScript ?? writeFileAtomic)(path, probeScriptContent())
        return path
      })()
      const path = await script
      return await new Promise<string | null>((resolve) => {
        execFile(
          powershellPath(),
          [
            '-NoProfile',
            '-NonInteractive',
            '-NoLogo',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            path,
            '-BootDays',
            String(BOOT_HISTORY_DAYS),
            '-StandbyDays',
            String(STANDBY_DAYS)
          ],
          { windowsHide: true, timeout: AVAILABILITY_PROBE_TIMEOUT_MS, maxBuffer: MAX_OUTPUT, encoding: 'utf8' },
          (error, stdout) => {
            if (error) {
              // La próxima vez se vuelve a escribir (por si alguien borró el archivo).
              script = null
              warnOnce(`No se pudo leer la disponibilidad de este equipo: ${error.message.split(/\r?\n/)[0]}`)
              resolve(null)
            } else {
              resolve(String(stdout))
            }
          }
        )
      })
    } catch (error) {
      script = null
      warnOnce(`No se pudo escribir el script de la disponibilidad: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }
}
