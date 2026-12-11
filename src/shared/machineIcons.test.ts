import { describe, expect, it } from 'vitest'
import { CLIENT_INVOKE, HOST_LOCAL_INVOKE } from './ipc'
import {
  defaultMachineIcon,
  isMachineIconId,
  MACHINE_ICONS,
  MACHINE_KIND_ICON,
  parseMachineIcon,
  parseMachineIconChoice,
  resolveMachineIcon
} from './machineIcons'
import { clientInvokeArgSchemas, hostLocalInvokeArgSchemas, MachineIconSchema } from './schemas'
import type { MachineKind } from './types'

describe('catálogo de iconos de máquina', () => {
  it('15 ids estables, en inglés, sin repetir', () => {
    expect([...MACHINE_ICONS]).toEqual([
      'laptop',
      'desktop',
      'tower',
      'mini-pc',
      'all-in-one',
      'server',
      'nas',
      'cloud',
      'phone',
      'tablet',
      'board',
      'terminal',
      'windows',
      'macos',
      'linux'
    ])
    expect(new Set(MACHINE_ICONS).size).toBe(MACHINE_ICONS.length)
    for (const id of MACHINE_ICONS) expect(id).toMatch(/^[a-z]+(-[a-z]+)*$/)
  })

  it('cada tipo de máquina tiene el suyo, del catálogo', () => {
    const kinds: MachineKind[] = ['laptop', 'desktop', 'server']
    expect(Object.keys(MACHINE_KIND_ICON).sort()).toEqual([...kinds].sort())
    for (const kind of kinds) expect(isMachineIconId(MACHINE_KIND_ICON[kind])).toBe(true)
  })

  it('isMachineIconId / parseMachineIcon: solo ids del catálogo; lo demás, ninguno', () => {
    for (const id of MACHINE_ICONS) {
      expect(isMachineIconId(id)).toBe(true)
      expect(parseMachineIcon(id)).toBe(id)
    }
    for (const raro of ['robot', 'Laptop', ' laptop', '', 'toString', '__proto__', 42, null, undefined, {}, ['nas'], true]) {
      expect(isMachineIconId(raro)).toBe(false)
      expect(parseMachineIcon(raro)).toBeNull()
    }
  })
})

describe('icono por defecto y el que se enseña', () => {
  it('por defecto, el de su tipo; sin tipo (o uno que no se conoce), el de sobremesa', () => {
    expect(defaultMachineIcon('laptop')).toBe('laptop')
    expect(defaultMachineIcon('desktop')).toBe('desktop')
    expect(defaultMachineIcon('server')).toBe('server')
    expect(defaultMachineIcon(null)).toBe('desktop')
    // Un anfitrión más nuevo puede contar un tipo que esta versión no tiene.
    expect(defaultMachineIcon('tablet' as MachineKind)).toBe('desktop')
    expect(defaultMachineIcon('toString' as MachineKind)).toBe('desktop')
  })

  it('el elegido manda; sin elegir (o uno que no se conoce), el de su tipo', () => {
    expect(resolveMachineIcon('nas', 'laptop')).toBe('nas')
    expect(resolveMachineIcon('nas', null)).toBe('nas')
    expect(resolveMachineIcon(null, 'laptop')).toBe('laptop')
    expect(resolveMachineIcon(undefined, 'server')).toBe('server')
    expect(resolveMachineIcon(null, null)).toBe('desktop')
    expect(resolveMachineIcon('robot' as never, 'laptop')).toBe('laptop')
  })
})

describe('payload de machine:icon-changed', () => {
  it('con su máquina y el icono; uno que no se conoce (o null) cuenta como ninguno', () => {
    expect(parseMachineIconChoice({ machineId: 'm1', icon: 'nas' })).toEqual({ machineId: 'm1', icon: 'nas' })
    expect(parseMachineIconChoice({ machineId: 'm1', icon: null })).toEqual({ machineId: 'm1', icon: null })
    expect(parseMachineIconChoice({ machineId: 'm1', icon: 'robot', extra: 1 })).toEqual({ machineId: 'm1', icon: null })
  })

  it('sin la forma: null', () => {
    for (const raro of [null, 'nas', 42, [], { icon: 'nas' }, { machineId: '', icon: 'nas' }, { machineId: 7, icon: 'nas' }]) {
      expect(parseMachineIconChoice(raro)).toBeNull()
    }
  })
})

describe('esquemas de los canales del icono', () => {
  it('MachineIconSchema: solo el catálogo, con su mensaje', () => {
    for (const id of MACHINE_ICONS) expect(MachineIconSchema.safeParse(id).success).toBe(true)
    const wrong = MachineIconSchema.safeParse('robot')
    expect(wrong.success).toBe(false)
    expect(wrong.error?.issues[0]?.message).toBe('Icono no válido')
  })

  it('cambiar o restablecer (null): en el anfitrión, en «Este equipo» y en otra máquina', () => {
    const host = hostLocalInvokeArgSchemas[HOST_LOCAL_INVOKE.machineSetIcon]
    const thisMachine = clientInvokeArgSchemas[CLIENT_INVOKE.thisMachineSetIcon]
    const remote = clientInvokeArgSchemas[CLIENT_INVOKE.machinesSetIcon]
    const MACHINE = '22222222-2222-4222-8222-222222222222'
    for (const schema of [host, thisMachine]) {
      expect(schema.safeParse(['nas']).success).toBe(true)
      expect(schema.safeParse([null]).success).toBe(true)
      expect(schema.safeParse(['robot']).success).toBe(false)
      expect(schema.safeParse([]).success).toBe(false)
      expect(schema.safeParse(['nas', 'de más']).success).toBe(false)
    }
    expect(remote.safeParse([MACHINE, 'tower']).success).toBe(true)
    expect(remote.safeParse([MACHINE, null]).success).toBe(true)
    expect(remote.safeParse([MACHINE, 'robot']).success).toBe(false)
    expect(remote.safeParse(['../x', 'tower']).success).toBe(false)
    expect(remote.safeParse([MACHINE]).success).toBe(false)
  })
})
