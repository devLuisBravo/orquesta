import { describe, expect, it } from 'vitest'
import { welcomeStart } from './welcome'

const local = 'local-id'

describe('welcomeStart', () => {
  it('con Claude Code y un space de este equipo, se puede empezar', () => {
    expect(welcomeStart({ claudeReady: true, spaceMachines: [local], localMachineId: local })).toEqual({
      canStart: true,
      missing: null
    })
  })

  it('dice lo que falta', () => {
    expect(welcomeStart({ claudeReady: false, spaceMachines: [], localMachineId: local })).toEqual({
      canStart: false,
      missing: 'Faltan Claude Code y tu primer space'
    })
    expect(welcomeStart({ claudeReady: true, spaceMachines: [], localMachineId: local }).missing).toBe(
      'Falta tu primer space'
    )
    expect(welcomeStart({ claudeReady: false, spaceMachines: [local], localMachineId: local }).missing).toBe(
      'Falta Claude Code'
    )
  })

  it('un space de otra máquina basta, sin Claude Code aquí', () => {
    expect(welcomeStart({ claudeReady: false, spaceMachines: ['otra'], localMachineId: local })).toEqual({
      canStart: true,
      missing: null
    })
  })
})
