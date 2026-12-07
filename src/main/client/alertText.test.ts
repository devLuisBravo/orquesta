import { describe, expect, it } from 'vitest'
import type { AgentInfo, MachineInfo } from '@shared/types'
import { alertMachine, notificationText } from './alertText'

function agent(projectPath: string, branch: string | null = 'main'): AgentInfo {
  return { record: { title: 'Agente 1', projectPath, branch } } as unknown as AgentInfo
}

function machine(machineId: string, patch: Partial<MachineInfo> = {}): MachineInfo {
  return {
    machineId,
    name: machineId,
    kind: null,
    platform: 'linux',
    isLocal: false,
    status: 'online',
    lastSeenAt: 1,
    ...patch
  } as MachineInfo
}

describe('notificationText', () => {
  it('en esta máquina: título por tipo y «repo · rama»', () => {
    expect(notificationText(agent('C:\\dev\\orquesta'), 'attention')).toEqual({
      title: '«Agente 1» te necesita',
      body: 'orquesta · main'
    })
    expect(notificationText(agent('/home/ana/web', null), 'done').body).toBe('web')
    expect(notificationText(agent('/home/ana/web'), 'error').title).toBe('«Agente 1» ha fallado')
  })

  it('de otra máquina, dice cuál (con rutas de su sistema)', () => {
    expect(notificationText(agent('/srv/api/'), 'attention', 'vps')).toEqual({
      title: '«Agente 1» te necesita',
      body: 'api · main · en vps'
    })
  })
})

describe('alertMachine', () => {
  const machines = [
    machine('local', { isLocal: true, name: 'Portátil' }),
    machine('vps', { name: 'vps' }),
    machine('caida', { status: 'offline' }),
    machine('conectando', { status: 'connecting' }),
    machine('apagada', { status: 'disconnected' })
  ]

  it('la de esta ventana sin nombre; otra conectada, con el suyo', () => {
    expect(alertMachine(machines, 'local')).toEqual({ name: null })
    expect(alertMachine(machines, 'vps')).toEqual({ name: 'vps' })
  })

  it('una desconectada, que está conectando o que no está en la lista: nunca', () => {
    expect(alertMachine(machines, 'caida')).toBeNull()
    expect(alertMachine(machines, 'conectando')).toBeNull()
    expect(alertMachine(machines, 'apagada')).toBeNull()
    expect(alertMachine(machines, 'otra')).toBeNull()
  })
})
