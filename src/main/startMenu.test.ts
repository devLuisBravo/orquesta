import { describe, expect, it } from 'vitest'
import type { ShortcutDetails } from 'electron'
import { ensureStartMenuShortcut } from './startMenu'
import type { ShortcutShell, StartMenuInput } from './startMenu'

const APPDATA = 'C:\\Users\\ana\\AppData\\Roaming'
const LINK = `${APPDATA}\\Microsoft\\Windows\\Start Menu\\Programs\\Orquesta.lnk`
const EXE = 'D:\\Apps\\Orquesta\\Orquesta.exe'

function fakeShell(initial: ShortcutDetails | null) {
  let current = initial
  const writes: { op: 'create' | 'replace'; details: ShortcutDetails }[] = []
  const shell: ShortcutShell = {
    readShortcutLink: () => {
      if (!current) throw new Error('no existe')
      return current
    },
    writeShortcutLink: (_path, op, details) => {
      writes.push({ op, details })
      current = details
      return true
    }
  }
  return { shell, writes }
}

function input(shell: ShortcutShell, files: string[], over: Partial<StartMenuInput> = {}): StartMenuInput {
  return {
    platform: 'win32',
    isPackaged: true,
    execPath: EXE,
    appDataDir: APPDATA,
    appUserModelId: 'com.orquesta.app',
    iconPath: null,
    shell,
    exists: (p) => files.some((f) => f.toLowerCase() === p.toLowerCase()),
    ...over
  }
}

describe('ensureStartMenuShortcut', () => {
  it('fuera de Windows o sin empaquetar no hace nada', () => {
    const { shell, writes } = fakeShell(null)
    expect(ensureStartMenuShortcut(input(shell, [], { platform: 'darwin' }))).toBe('skipped')
    expect(ensureStartMenuShortcut(input(shell, [], { isPackaged: false }))).toBe('skipped')
    expect(writes).toEqual([])
  })

  it('sin acceso: lo crea con el AppUserModelID y apuntando a este ejecutable', () => {
    const { shell, writes } = fakeShell(null)
    expect(ensureStartMenuShortcut(input(shell, [EXE]))).toBe('created')
    expect(writes[0]?.op).toBe('create')
    expect(writes[0]?.details).toMatchObject({ target: EXE, appUserModelId: 'com.orquesta.app' })
  })

  it('el del instalador (misma ruta y mismo id): no se toca', () => {
    const { shell, writes } = fakeShell({ target: 'd:\\apps\\orquesta\\orquesta.exe', appUserModelId: 'com.orquesta.app' })
    expect(ensureStartMenuShortcut(input(shell, [LINK, EXE]))).toBe('present')
    expect(writes).toEqual([])
  })

  it('apunta a una carpeta que ya no existe: se actualiza', () => {
    const { shell, writes } = fakeShell({ target: 'C:\\Viejo\\Orquesta.exe', appUserModelId: 'com.orquesta.app' })
    expect(ensureStartMenuShortcut(input(shell, [LINK, EXE]))).toBe('replaced')
    expect(writes[0]?.details.target).toBe(EXE)
  })

  it('apunta a otra copia que sigue existiendo: se respeta', () => {
    const other = 'C:\\Users\\ana\\AppData\\Local\\Programs\\Orquesta\\Orquesta.exe'
    const { shell, writes } = fakeShell({ target: other, appUserModelId: 'com.orquesta.app' })
    expect(ensureStartMenuShortcut(input(shell, [LINK, EXE, other]))).toBe('present')
    expect(writes).toEqual([])
  })

  it('aquí mismo pero sin AppUserModelID: se corrige', () => {
    const { shell, writes } = fakeShell({ target: EXE })
    expect(ensureStartMenuShortcut(input(shell, [LINK, EXE]))).toBe('replaced')
    expect(writes[0]?.details.appUserModelId).toBe('com.orquesta.app')
  })

  describe('instalada con el Setup (desinstalador junto al exe)', () => {
    const DIR = 'C:\\Users\\ana\\AppData\\Local\\Programs\\orquesta'
    const NSIS_EXE = `${DIR}\\Orquesta.exe`
    const UNINSTALLER = `${DIR}\\Uninstall Orquesta.exe`

    it('el acceso es del instalador: no lo crea aunque falte (lo movió o lo renombró el usuario)', () => {
      const { shell, writes } = fakeShell(null)
      expect(ensureStartMenuShortcut(input(shell, [NSIS_EXE, UNINSTALLER], { execPath: NSIS_EXE }))).toBe('installer')
      expect(writes).toEqual([])
    })

    it('ni lo cambia, apunte a donde apunte', () => {
      const { shell, writes } = fakeShell({ target: 'C:\\Viejo\\Orquesta.exe' })
      const files = [LINK, NSIS_EXE, UNINSTALLER]
      expect(ensureStartMenuShortcut(input(shell, files, { execPath: NSIS_EXE }))).toBe('installer')
      expect(writes).toEqual([])
    })

    it('una copia en ZIP junto a la instalación respeta el acceso del Setup (mismo nombre de archivo)', () => {
      const { shell, writes } = fakeShell({ target: NSIS_EXE, appUserModelId: 'com.orquesta.app' })
      expect(ensureStartMenuShortcut(input(shell, [LINK, EXE, NSIS_EXE, UNINSTALLER]))).toBe('present')
      expect(writes).toEqual([])
    })
  })
})
