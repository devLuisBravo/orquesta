// Solo pruebas (`ORQUESTA_FAKE_AVAILABILITY`, que lee `host/main.ts`; los e2e): la disponibilidad sale de un archivo
// JSON en vez del sistema. Nunca se ejecutan PowerShell ni `powercfg`: el plan de energía de verdad no se toca.
//
// El archivo (`FakeAvailabilityState`): la línea del PowerShell tal cual (`probe`), el plan activo con sus valores con
// corriente y con batería, y Tailscale. El `powercfg` falso lee el archivo en cada llamada y escribe en él lo que
// cambian `/setacvalueindex` y `/setdcvalueindex`, con la salida en español como la de verdad.

import { readFileSync, writeFileSync } from 'node:fs'
import { POWER_SETTINGS } from '@shared/availability'
import type { PowerSettingId, TailscaleAvailability } from '@shared/availability'
import type { PowercfgRun } from './powerActions'
import type { RunAvailabilityProbe } from './probe'

export const FAKE_AVAILABILITY_ENV = 'ORQUESTA_FAKE_AVAILABILITY'

export interface FakeAvailabilityState {
  /** Lo que daría `availabilityProbe.ps1` (sin él, la lectura del PowerShell falla). */
  probe?: Record<string, unknown>
  /** GUID del plan activo. */
  scheme: string
  ac: Record<PowerSettingId, number>
  dc: Record<PowerSettingId, number>
  /** Sin la clave, Tailscale no está. */
  tailscale?: TailscaleAvailability | null
}

export interface FakeAvailability {
  probe: RunAvailabilityProbe
  powercfg: PowercfgRun
  tailscale(): Promise<TailscaleAvailability | null>
}

const hex = (n: number): string => `0x${n.toString(16).padStart(8, '0')}`

export function createFakeAvailability(file: string): FakeAvailability {
  const read = (): FakeAvailabilityState => JSON.parse(readFileSync(file, 'utf8')) as FakeAvailabilityState
  const write = (state: FakeAvailabilityState): void => writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`)

  const powercfg: PowercfgRun = async (args) => {
    const state = read()
    const [command, scheme, subgroup, setting, value] = args
    if (command === '/getactivescheme') return `GUID de plan de energía: ${state.scheme}  (Equilibrado)\r\n`
    if (command === '/setactive') return ''
    const def = POWER_SETTINGS.find((d) => d.subgroup === subgroup && d.setting === setting)
    if (!def || (scheme !== state.scheme && scheme !== 'SCHEME_CURRENT')) {
      throw new Error('Parámetros no válidos. Pruebe "/?" para obtener ayuda')
    }
    if (command === '/qh') {
      return [
        `GUID de plan de energía: ${state.scheme}  (Equilibrado)`,
        `    Alias de GUID: ${def.setting}`,
        '      Mínima configuración posible: 0x00000000',
        '      Máxima configuración posible: 0xffffffff',
        `    Índice de configuración de corriente alterna actual: ${hex(state.ac[def.id])}`,
        `    Índice de configuración de corriente continua actual: ${hex(state.dc[def.id])}`,
        ''
      ].join('\r\n')
    }
    if (command === '/setacvalueindex' || command === '/setdcvalueindex') {
      const n = Number(value)
      if (!Number.isInteger(n) || n < 0) throw new Error('Parámetros no válidos.')
      const target = command === '/setacvalueindex' ? state.ac : state.dc
      target[def.id] = n
      write(state)
      return ''
    }
    throw new Error(`powercfg falso: orden inesperada (${args.join(' ')})`)
  }

  return {
    probe: async () => {
      const { probe } = read()
      return probe ? JSON.stringify(probe) : null
    },
    powercfg,
    tailscale: async () => read().tailscale ?? null
  }
}
