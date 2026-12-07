// Tipo de máquina (portátil, sobremesa o servidor) para el icono y el texto de la interfaz con varias máquinas. Lo
// detecta el anfitrión una vez al arrancar y lo cuenta en `host:info` (`HostInfo.kind`). Nunca lanza: si no se sabe,
// null (la interfaz pone el de sobremesa).
//
// - Windows: el tipo de chasis de SMBIOS (`Win32_SystemEnclosure.ChassisTypes`), si el sistema es un Windows Server
//   (`Win32_OperatingSystem.ProductType` 2 o 3) y, si el chasis no lo dice, si tiene batería (`Win32_Battery`). Una
//   sola llamada a PowerShell, con límite de tiempo.
// - Linux: `/sys/class/dmi/id/chassis_type` (el mismo número de SMBIOS).
// - macOS: el modelo (`sysctl -n hw.model`): «MacBook…» es portátil; «Xserve…», servidor; el resto, sobremesa.

import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import type { MachineKind } from '@shared/types'

/** Tipos de chasis de SMBIOS (DMTF DSP0134, 7.4.1) de un portátil: portable, laptop, notebook, hand held, sub notebook, tablet, convertible, detachable. */
const LAPTOP_CHASSIS = new Set([8, 9, 10, 11, 14, 30, 31, 32])
/** De un servidor: main server chassis, rack mount, blade. */
const SERVER_CHASSIS = new Set([17, 23, 28])
/** De un sobremesa: desktop, low profile, pizza box, mini tower, tower, all in one, space-saving, lunch box, sealed-case PC, mini PC, stick PC. */
const DESKTOP_CHASSIS = new Set([3, 4, 5, 6, 7, 13, 15, 16, 24, 35, 36])

/** El tipo según los chasis de SMBIOS; null si ninguno lo dice (p. ej. «Other»/«Unknown» de una máquina virtual). */
export function kindFromChassis(types: readonly number[]): MachineKind | null {
  if (types.some((t) => LAPTOP_CHASSIS.has(t))) return 'laptop'
  if (types.some((t) => SERVER_CHASSIS.has(t))) return 'server'
  if (types.some((t) => DESKTOP_CHASSIS.has(t))) return 'desktop'
  return null
}

function numbers(value: unknown): number[] {
  const list = Array.isArray(value) ? value : [value]
  return list.filter((n): n is number => typeof n === 'number' && Number.isInteger(n))
}

/**
 * La salida (JSON) de `WINDOWS_SCRIPT`: `{ chassis, productType, batteries }`. Un Windows Server es servidor; si no,
 * manda el chasis; sin chasis conocido, con batería es portátil y sin ella, sobremesa. null si no se puede leer.
 */
export function kindFromWindows(output: string): MachineKind | null {
  let data: unknown
  try {
    data = JSON.parse(output.trim())
  } catch {
    return null
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null
  const { chassis, productType, batteries } = data as Record<string, unknown>
  if (productType === 2 || productType === 3) return 'server'
  const byChassis = kindFromChassis(numbers(chassis))
  if (byChassis) return byChassis
  return typeof batteries === 'number' && batteries > 0 ? 'laptop' : 'desktop'
}

/** El contenido de `/sys/class/dmi/id/chassis_type`. */
export function kindFromLinuxChassis(content: string): MachineKind | null {
  const type = Number.parseInt(content.trim(), 10)
  return Number.isNaN(type) ? null : kindFromChassis([type])
}

/** El modelo de un Mac (`hw.model`, p. ej. «MacBookPro18,1», «Mac14,3», «Xserve3,1»). */
export function kindFromMacModel(model: string): MachineKind | null {
  const name = model.trim()
  if (name === '') return null
  if (/^macbook/i.test(name)) return 'laptop'
  if (/^xserve/i.test(name)) return 'server'
  return 'desktop'
}

/** Una línea de PowerShell: chasis, tipo de sistema y baterías, en JSON compacto. */
export const WINDOWS_SCRIPT = [
  '$ErrorActionPreference = "SilentlyContinue"',
  '$c = @(Get-CimInstance Win32_SystemEnclosure | ForEach-Object { $_.ChassisTypes })',
  '$o = (Get-CimInstance Win32_OperatingSystem).ProductType',
  '$b = @(Get-CimInstance Win32_Battery).Count',
  'ConvertTo-Json -Compress @{ chassis = $c; productType = $o; batteries = $b }'
].join('; ')

/** Límite de la detección: va en paralelo con la búsqueda de `claude` y no debe retrasar `host:info`. */
const DETECT_TIMEOUT_MS = 4_000

export type RunCommand = (file: string, args: readonly string[]) => Promise<string>

function runCommand(file: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, [...args], { timeout: DETECT_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
      if (error) reject(error)
      else resolve(String(stdout))
    })
  })
}

/** Detecta el tipo de esta máquina. Nunca lanza. */
export async function detectMachineKind(
  platform: NodeJS.Platform,
  deps: { run?: RunCommand; readText?: (path: string) => Promise<string> } = {}
): Promise<MachineKind | null> {
  const run = deps.run ?? runCommand
  const readText = deps.readText ?? ((path: string) => readFile(path, 'utf8'))
  try {
    switch (platform) {
      case 'win32':
        return kindFromWindows(
          await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_SCRIPT])
        )
      case 'linux':
        return kindFromLinuxChassis(await readText('/sys/class/dmi/id/chassis_type'))
      case 'darwin':
        return kindFromMacModel(await run('sysctl', ['-n', 'hw.model']))
      default:
        return null
    }
  } catch {
    return null
  }
}
