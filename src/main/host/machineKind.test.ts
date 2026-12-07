import { describe, expect, it } from 'vitest'
import {
  detectMachineKind,
  kindFromChassis,
  kindFromLinuxChassis,
  kindFromMacModel,
  kindFromWindows,
  WINDOWS_SCRIPT
} from './machineKind'

describe('kindFromChassis', () => {
  it('portátil, servidor o sobremesa por el tipo de chasis de SMBIOS', () => {
    expect(kindFromChassis([10])).toBe('laptop')
    expect(kindFromChassis([31])).toBe('laptop')
    expect(kindFromChassis([23])).toBe('server')
    expect(kindFromChassis([3])).toBe('desktop')
    expect(kindFromChassis([35])).toBe('desktop')
  })

  it('con varios, portátil antes que servidor y que sobremesa; sin ninguno conocido, null', () => {
    expect(kindFromChassis([3, 9])).toBe('laptop')
    expect(kindFromChassis([3, 17])).toBe('server')
    expect(kindFromChassis([1, 2])).toBeNull()
    expect(kindFromChassis([])).toBeNull()
  })
})

describe('kindFromWindows', () => {
  it('un Windows Server es servidor aunque el chasis diga otra cosa', () => {
    expect(kindFromWindows('{"chassis":[3],"productType":3,"batteries":0}')).toBe('server')
    expect(kindFromWindows('{"chassis":[10],"productType":2,"batteries":1}')).toBe('server')
  })

  it('si no, manda el chasis (en lista o suelto)', () => {
    expect(kindFromWindows('{"chassis":[10],"productType":1,"batteries":1}')).toBe('laptop')
    expect(kindFromWindows('{"chassis":3,"productType":1,"batteries":0}')).toBe('desktop')
    expect(kindFromWindows('{"chassis":[35],"productType":1,"batteries":0}')).toBe('desktop')
  })

  it('sin chasis conocido (máquina virtual): con batería, portátil; sin ella, sobremesa', () => {
    expect(kindFromWindows('{"chassis":[1],"productType":1,"batteries":1}')).toBe('laptop')
    expect(kindFromWindows('{"chassis":[],"productType":1,"batteries":0}')).toBe('desktop')
    expect(kindFromWindows('{"chassis":null,"productType":null,"batteries":0}\r\n')).toBe('desktop')
  })

  it('lo que no es JSON (o no tiene forma) no se sabe', () => {
    expect(kindFromWindows('')).toBeNull()
    expect(kindFromWindows('error')).toBeNull()
    expect(kindFromWindows('[1]')).toBeNull()
  })
})

describe('Linux y macOS', () => {
  it('chassis_type de DMI', () => {
    expect(kindFromLinuxChassis('9\n')).toBe('laptop')
    expect(kindFromLinuxChassis('23')).toBe('server')
    expect(kindFromLinuxChassis('1')).toBeNull()
    expect(kindFromLinuxChassis('')).toBeNull()
  })

  it('modelo del Mac', () => {
    expect(kindFromMacModel('MacBookPro18,1\n')).toBe('laptop')
    expect(kindFromMacModel('MacBookAir10,1')).toBe('laptop')
    expect(kindFromMacModel('Xserve3,1')).toBe('server')
    expect(kindFromMacModel('Mac14,3')).toBe('desktop')
    expect(kindFromMacModel('')).toBeNull()
  })
})

describe('detectMachineKind', () => {
  it('en Windows llama a PowerShell con el script y lee su JSON', async () => {
    const calls: [string, readonly string[]][] = []
    const kind = await detectMachineKind('win32', {
      run: async (file, args) => {
        calls.push([file, args])
        return '{"chassis":[10],"productType":1,"batteries":1}'
      }
    })
    expect(kind).toBe('laptop')
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toBe('powershell.exe')
    expect(calls[0][1].at(-1)).toBe(WINDOWS_SCRIPT)
  })

  it('en Linux lee DMI y en macOS el modelo', async () => {
    expect(await detectMachineKind('linux', { readText: async () => '10' })).toBe('laptop')
    expect(await detectMachineKind('darwin', { run: async () => 'Macmini9,1' })).toBe('desktop')
  })

  it('nunca lanza: si falla, null', async () => {
    const fail = async (): Promise<string> => {
      throw new Error('no')
    }
    expect(await detectMachineKind('win32', { run: fail })).toBeNull()
    expect(await detectMachineKind('linux', { readText: fail })).toBeNull()
    expect(await detectMachineKind('aix')).toBeNull()
  })
})
