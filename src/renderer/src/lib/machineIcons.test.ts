import { describe, expect, it } from 'vitest'
import { MACHINE_ICONS } from '@shared/machineIcons'
import type { MachineInfo, MachineLinkStatus } from '@shared/types'
import { MACHINE_ICON_LABELS, MACHINE_TONE_LABEL, machineStatusText, machineTone } from './machineIcons'

const NOW = Date.parse('2026-12-12T10:00:00Z')

function machine(extra: Partial<MachineInfo> = {}): MachineInfo {
  return {
    machineId: 'torre',
    name: 'Torre',
    kind: null,
    icon: 'desktop',
    hostIcon: null,
    platform: 'win32',
    isLocal: false,
    status: 'online',
    lastSeenAt: null,
    hostVersion: null,
    claudeVersion: null,
    collapsed: false,
    remote: {
      address: 'torre.tail1234.ts.net',
      deviceId: 'visor',
      hiddenSpaces: [],
      icon: null,
      disconnectedAt: null,
      message: null
    },
    ...extra
  }
}

describe('MACHINE_ICON_LABELS', () => {
  it('nombra en español cada icono del catálogo', () => {
    expect(Object.keys(MACHINE_ICON_LABELS).sort()).toEqual([...MACHINE_ICONS].sort())
    expect(MACHINE_ICON_LABELS.laptop).toBe('Portátil')
    expect(MACHINE_ICON_LABELS['mini-pc']).toBe('Mini PC')
    expect(MACHINE_ICON_LABELS.macos).toBe('macOS')
    for (const id of MACHINE_ICONS) expect(MACHINE_ICON_LABELS[id]).not.toBe('')
  })
})

describe('machineTone', () => {
  it('este equipo siempre va conectada', () => {
    expect(machineTone(machine({ isLocal: true, status: 'offline', remote: null }))).toBe('online')
  })

  it('de la conexión de una remota al tono', () => {
    const cases: [MachineLinkStatus, string][] = [
      ['online', 'online'],
      ['connecting', 'connecting'],
      ['offline', 'offline'],
      ['disconnected', 'offline'],
      ['auth-failed', 'error'],
      ['incompatible', 'error'],
      ['mismatch', 'error']
    ]
    for (const [status, tone] of cases) expect(machineTone(machine({ status }))).toBe(tone)
  })
})

describe('MACHINE_TONE_LABEL y machineStatusText', () => {
  it('textos cortos de cada tono', () => {
    expect(MACHINE_TONE_LABEL.online).toBe('Conectada')
    expect(MACHINE_TONE_LABEL.connecting).toBe('Conectando…')
    expect(MACHINE_TONE_LABEL.offline).toBe('Sin conexión')
  })

  it('este equipo: «Conectada»', () => {
    expect(machineStatusText(machine({ isLocal: true, remote: null }), NOW)).toBe('Conectada')
  })

  it('una remota: el estado de «Tus máquinas» con su detalle', () => {
    expect(machineStatusText(machine(), NOW)).toBe('Conectada · por Tailscale')
    expect(machineStatusText(machine({ status: 'offline', lastSeenAt: NOW - 5 * 60_000 }), NOW)).toBe(
      'Sin conexión · visto hace 5 min'
    )
    expect(machineStatusText(machine({ status: 'auth-failed' }), NOW)).toBe('Sin acceso · hay que volver a emparejarla')
  })
})
