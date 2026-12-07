import { describe, expect, it } from 'vitest'
import {
  WINDOWS_RUN_NAME,
  findOwnLaunchItem,
  hostLaunchArgs,
  isHostLaunch,
  quoteWindowsArg,
  windowsLoginItem,
  windowsRunCommand
} from './windows'

/** `CommandLineToArgvW` para los argumentos tras el ejecutable (las reglas de después de 2008). */
function parseWindowsArgs(line: string): string[] {
  const args: string[] = []
  let i = 0
  while (i < line.length) {
    while (line[i] === ' ' || line[i] === '\t') i++
    if (i >= line.length) break
    let arg = ''
    let quoted = false
    for (; i < line.length; i++) {
      const ch = line[i]!
      if (ch === '\\') {
        let n = 0
        while (line[i] === '\\') {
          n++
          i++
        }
        if (line[i] === '"') {
          arg += '\\'.repeat(Math.floor(n / 2))
          if (n % 2 === 1) arg += '"'
          else quoted = !quoted
        } else {
          arg += '\\'.repeat(n)
          i--
        }
        continue
      }
      if (ch === '"') {
        if (quoted && line[i + 1] === '"') {
          arg += '"'
          i++
        } else quoted = !quoted
        continue
      }
      if (!quoted && (ch === ' ' || ch === '\t')) break
      arg += ch
    }
    args.push(arg)
  }
  return args
}

describe('quoteWindowsArg', () => {
  it('sin espacios ni comillas: tal cual', () => {
    expect(quoteWindowsArg('--host')).toBe('--host')
    expect(quoteWindowsArg('--user-data-dir=C:\\Users\\yo\\AppData\\Roaming\\Orquesta')).toBe(
      '--user-data-dir=C:\\Users\\yo\\AppData\\Roaming\\Orquesta'
    )
  })
  it('con espacios, vacío o comillas: entre comillas y sin perder nada al volver a partirlo', () => {
    const cases = [
      '--user-data-dir=C:\\Users\\José Pérez\\AppData\\Roaming\\Orquesta',
      'C:\\con espacio\\',
      'C:\\con espacio\\\\',
      'dice "hola"',
      'barras \\" y comillas',
      '\t',
      ''
    ]
    for (const arg of cases) {
      const quoted = quoteWindowsArg(arg)
      expect(quoted.startsWith('"') && quoted.endsWith('"')).toBe(true)
      expect(parseWindowsArgs(quoted)).toEqual([arg])
    }
    expect(quoteWindowsArg('C:\\con espacio\\')).toBe('"C:\\con espacio\\\\"')
  })
})

describe('windowsLoginItem y windowsRunCommand', () => {
  it('Orquesta.exe con --host y la carpeta de datos explícita, entrecomillada si hace falta', () => {
    const item = windowsLoginItem({
      openAtLogin: true,
      execPath: 'C:\\Programas\\Orquesta portátil\\Orquesta.exe',
      userDataDir: 'C:\\Users\\José Pérez\\AppData\\Roaming\\Orquesta'
    })
    expect(item).toEqual({
      openAtLogin: true,
      path: 'C:\\Programas\\Orquesta portátil\\Orquesta.exe',
      args: ['--host', '"--user-data-dir=C:\\Users\\José Pérez\\AppData\\Roaming\\Orquesta"'],
      name: WINDOWS_RUN_NAME,
      enabled: true
    })
    const command = windowsRunCommand(item)
    expect(command).toBe(
      '"C:\\Programas\\Orquesta portátil\\Orquesta.exe" --host "--user-data-dir=C:\\Users\\José Pérez\\AppData\\Roaming\\Orquesta"'
    )
    // Lo que verá el proceso al arrancar: `--host` y la carpeta entera.
    const afterExe = command.slice(command.indexOf('" ') + 2)
    expect(parseWindowsArgs(afterExe)).toEqual(hostLaunchArgs('C:\\Users\\José Pérez\\AppData\\Roaming\\Orquesta'))
  })
  it('quitarlo y respetar lo desactivado en «Aplicaciones de arranque»', () => {
    const off = windowsLoginItem({ openAtLogin: false, execPath: 'C:\\o\\Orquesta.exe', userDataDir: 'C:\\d' })
    expect(off.openAtLogin).toBe(false)
    expect(off.name).toBe(WINDOWS_RUN_NAME)
    expect(
      windowsLoginItem({ openAtLogin: true, execPath: 'C:\\o\\Orquesta.exe', userDataDir: 'C:\\d', enabled: false })
        .enabled
    ).toBe(false)
  })
})

describe('isHostLaunch', () => {
  it('--host en cualquier posición tras el ejecutable', () => {
    expect(isHostLaunch(['C:\\o\\Orquesta.exe', '--host', '--user-data-dir=C:\\d'])).toBe(true)
    expect(isHostLaunch(['C:\\o\\Orquesta.exe', '--user-data-dir=C:\\d', '--host'])).toBe(true)
  })
  it('sin él, o solo como ejecutable o parte de otro argumento: no', () => {
    expect(isHostLaunch(['C:\\o\\Orquesta.exe'])).toBe(false)
    expect(isHostLaunch(['--host'])).toBe(false)
    expect(isHostLaunch(['C:\\o\\Orquesta.exe', '--hostname=x', '--user-data-dir=C:\\--host'])).toBe(false)
  })
})

describe('findOwnLaunchItem', () => {
  const item = (name: string, scope?: string): { name: string; path: string; args: string[]; scope?: string; enabled: boolean } => ({
    name,
    path: 'C:\\o\\Orquesta.exe',
    args: [],
    enabled: true,
    ...(scope === undefined ? {} : { scope })
  })
  it('la nuestra por nombre, en la clave del usuario', () => {
    expect(findOwnLaunchItem([item('Otra'), item(WINDOWS_RUN_NAME, 'user')])?.name).toBe(WINDOWS_RUN_NAME)
    expect(findOwnLaunchItem([item(WINDOWS_RUN_NAME)])?.name).toBe(WINDOWS_RUN_NAME)
  })
  it('ni la de la máquina, ni otras, ni sin lista', () => {
    expect(findOwnLaunchItem([item(WINDOWS_RUN_NAME, 'machine')])).toBeNull()
    expect(findOwnLaunchItem([item('Orquesta')])).toBeNull()
    expect(findOwnLaunchItem(undefined)).toBeNull()
  })
})
