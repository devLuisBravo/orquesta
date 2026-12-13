import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { APP_ID, isNsisInstall, NSIS_GUID, NSIS_REGISTRY, NSIS_UNINSTALLER } from './nsisInstall'
import { SHORTCUT_NAME } from './startMenu'
import { EXE_NAME } from './updates/updateInstaller'

/** UUID v5 (RFC 4122): SHA-1 del espacio de nombres y el nombre, con la versión y la variante. */
function uuidV5(name: string, namespace: string): string {
  const bytes = createHash('sha1').update(Buffer.from(namespace.replace(/-/g, ''), 'hex')).update(name, 'utf8').digest()
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.subarray(0, 16).toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

/** `ELECTRON_BUILDER_NS_UUID` de `app-builder-lib/out/targets/nsis/NsisTarget.js`. */
const ELECTRON_BUILDER_NS = '50e065bc-3134-11e6-9bab-38c9862bdaf3'

interface BuilderConfig {
  appId?: string
  productName?: string
  publish?: unknown
  afterPack?: string
  win?: { target?: unknown; artifactName?: string; signAndEditExecutable?: boolean }
  nsis?: Record<string, unknown>
}

const config = parse(
  readFileSync(fileURLToPath(new URL('../../electron-builder.yml', import.meta.url)), 'utf8')
) as BuilderConfig

describe('GUID del Setup', () => {
  it('UUID v5 de RFC 4122 (vector conocido)', () => {
    expect(uuidV5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8')).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2')
  })

  it('es el que electron-builder deriva del appId', () => {
    expect(uuidV5(APP_ID, ELECTRON_BUILDER_NS)).toBe(NSIS_GUID)
    expect(NSIS_REGISTRY.installKey).toBe(`HKCU:\\Software\\${NSIS_GUID}`)
    expect(NSIS_REGISTRY.uninstallKey).toBe(`HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${NSIS_GUID}`)
  })
})

describe('electron-builder.yml cuadra con la app', () => {
  it('appId, nombre del ejecutable y del desinstalador, sin GUID propio', () => {
    expect(config.appId).toBe(APP_ID)
    expect(`${config.productName}.exe`).toBe(EXE_NAME)
    expect(NSIS_UNINSTALLER).toBe(`Uninstall ${config.productName}.exe`)
    expect(config.nsis?.['guid']).toBeUndefined()
  })

  it('Setup de un clic y por usuario, con el mismo acceso del menú Inicio que crea la versión en ZIP', () => {
    expect(config.nsis?.['oneClick']).toBe(true)
    expect(config.nsis?.['perMachine']).toBe(false)
    expect(config.nsis?.['createStartMenuShortcut']).toBe(true)
    expect(config.nsis?.['menuCategory']).toBeUndefined()
    expect(`${String(config.nsis?.['shortcutName'])}.lnk`).toBe(SHORTCUT_NAME)
    // update.ps1 solo actualiza DisplayVersion: el nombre no lleva la versión.
    expect(config.nsis?.['uninstallDisplayName']).toBe('${productName}')
    expect(config.nsis?.['deleteAppDataOnUninstall']).toBe(false)
  })

  it('Windows: Setup y ZIP con los nombres que buscan la app y release.yml, y el electron.exe oficial', () => {
    expect(config.win?.target).toEqual(expect.arrayContaining(['nsis', 'zip']))
    // updateChecker busca «-win-x64.zip».
    expect(config.win?.artifactName).toBe('${productName}-${version}-win-${arch}.${ext}')
    expect(config.nsis?.['artifactName']).toBe('${productName}-Setup-${version}.${ext}')
    expect(config.win?.signAndEditExecutable).toBe(false)
    expect(config.afterPack).toBe('build/afterPack.cjs')
    // Sin electron-updater: nada de app-update.yml ni de subir a GitHub desde electron-builder.
    expect(config.publish).toBeNull()
  })
})

describe('isNsisInstall', () => {
  const dir = 'C:\\Users\\ana\\AppData\\Local\\Programs\\orquesta'
  const exe = `${dir}\\Orquesta.exe`

  it('con el desinstalador junto al exe, sí', () => {
    const files = [exe, `${dir}\\Uninstall Orquesta.exe`]
    expect(isNsisInstall(exe, (p) => files.includes(p))).toBe(true)
  })

  it('el ZIP portátil (sin desinstalador), no; tampoco con el desinstalador en otra carpeta', () => {
    expect(isNsisInstall(exe, (p) => p === exe)).toBe(false)
    expect(isNsisInstall('D:\\Apps\\Orquesta\\Orquesta.exe', (p) => p === `${dir}\\Uninstall Orquesta.exe`)).toBe(false)
  })
})
