import { describe, expect, it } from 'vitest'
import { isSelectable, pickerRows, stepPicker, type PickerAgent, type PickerInput, type PickerRepo } from './focusPicker'

const repo = (machineId: string, name: string, space: string | null = 'self'): PickerRepo => ({
  machineId,
  path: `C:\\src\\${name}`,
  name,
  space
})
const agent = (key: string, machineId: string, repoName: string, patch: Partial<PickerAgent> = {}): PickerAgent => ({
  key,
  machineId,
  projectPath: `C:\\src\\${repoName}`,
  title: key,
  shape: 'working',
  what: '',
  ...patch
})

function input(patch: Partial<PickerInput> = {}): PickerInput {
  return {
    query: '',
    agents: [
      agent('m1|b', 'm1', 'web'),
      agent('m1|a', 'm1', 'web', { shape: 'needs' }),
      agent('m2|c', 'm2', 'panel', { title: 'mapa-ndvi' })
    ],
    repos: [repo('m1', 'web'), repo('m2', 'panel', 'agro'), repo('m1', 'notas')],
    machines: [
      { machineId: 'm1', name: 'portátil', isLocal: true },
      { machineId: 'm2', name: 'torre', isLocal: false }
    ],
    windowsOf: () => true,
    ...patch
  }
}

describe('pickerRows', () => {
  it('Assist arriba; máquina › repo › agentes (urgentes primero) › nuevo', () => {
    const rows = pickerRows(input())
    expect(rows.map((r) => (r.type === 'agent' ? r.agent.key : r.type === 'repo' || r.type === 'new' ? `${r.type}:${r.repo.name}` : r.type === 'machine' ? `m:${r.machine.name}` : r.type))).toEqual([
      'assist',
      'm:portátil',
      'repo:notas',
      'new:notas',
      'repo:web',
      'm1|a',
      'm1|b',
      'new:web',
      'm:torre',
      'repo:panel',
      'm2|c',
      'new:panel'
    ])
  })

  it('con una sola máquina también sale su cabecera', () => {
    const rows = pickerRows(input({ machines: [{ machineId: 'm1', name: 'portátil', isLocal: true }] }))
    expect(rows.filter((r) => r.type === 'machine').map((r) => (r.type === 'machine' ? r.machine.name : ''))).toEqual([
      'portátil'
    ])
    expect(rows.some((r) => r.type === 'agent' && r.agent.key === 'm2|c')).toBe(false)
  })

  it('buscar un repo trae todos sus agentes; un agente, solo él', () => {
    const byRepo = pickerRows(input({ query: 'agro' }))
    expect(byRepo.filter(isSelectable).map((r) => (r.type === 'agent' ? r.agent.key : r.type))).toEqual(['m2|c', 'new'])
    const byAgent = pickerRows(input({ query: 'NDVI' }))
    expect(byAgent.filter((r) => r.type === 'agent').map((r) => (r.type === 'agent' ? r.agent.key : ''))).toEqual(['m2|c'])
    expect(byAgent.some((r) => r.type === 'assist')).toBe(false)
  })

  it('Assist sale al buscarlo; sin coincidencias, nada', () => {
    expect(pickerRows(input({ query: 'asis' }))[0]).toEqual({ type: 'assist' })
    expect(pickerRows(input({ query: 'zzz' }))).toEqual([])
  })

  it('los repos se deduplican por ruta normalizada', () => {
    const rows = pickerRows(input({ repos: [repo('m1', 'web'), { ...repo('m1', 'web'), path: 'c:/src/web' }] }))
    expect(rows.filter((r) => r.type === 'repo' && r.repo.name === 'web')).toHaveLength(1)
  })
})

describe('stepPicker', () => {
  it('no da la vuelta', () => {
    expect(stepPicker(3, 2, 1)).toBe(2)
    expect(stepPicker(3, 0, -1)).toBe(0)
    expect(stepPicker(0, 0, 1)).toBe(0)
  })
})
