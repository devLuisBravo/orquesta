// Instalación con el Setup (el NSIS de electron-builder, de un clic y por usuario) frente al ZIP portátil.
// Lo que se usa de ella sale de `electron-builder.yml` y de las plantillas de electron-builder
// (`app-builder-lib/templates/nsis/`, con `out/targets/nsis/NsisTarget.js`):
// - El desinstalador, `Uninstall <productName>.exe`, queda junto a `Orquesta.exe`: así se reconoce la instalación.
// - Las claves de HKCU llevan el GUID que electron-builder deriva del `appId` (UUID v5 con su espacio de nombres,
//   salvo que se fije `nsis.guid`): `Software\<guid>` guarda `InstallLocation` y
//   `Software\Microsoft\Windows\CurrentVersion\Uninstall\<guid>` es la entrada de «Aplicaciones instaladas»
//   (`DisplayName`, `DisplayVersion`, `UninstallString`…).
// - Los accesos del escritorio y del menú Inicio llevan como AppUserModelID el `appId`.
// Los tests comprueban que todo esto sigue cuadrando con `electron-builder.yml`.
// Rutas de Windows con `path.win32`, sea cual sea el SO que ejecuta el código.

import { win32 } from 'node:path'

/** `appId` de `electron-builder.yml`: AppUserModelID de la app empaquetada y de los accesos del Setup. */
export const APP_ID = 'com.orquesta.app'

/** Desinstalador que deja el Setup junto a `Orquesta.exe` (`UNINSTALL_FILENAME` de la plantilla). */
export const NSIS_UNINSTALLER = 'Uninstall Orquesta.exe'

/** GUID del Setup: UUID v5 de `APP_ID` con el espacio de nombres de electron-builder. */
export const NSIS_GUID = '1f8816b2-a00b-5d62-b65f-2a6109c1e3a9'

/** Claves de HKCU que escribe el Setup, como rutas del proveedor de registro de PowerShell. */
export const NSIS_REGISTRY = {
  /** `InstallLocation`: la carpeta de la instalación. */
  installKey: `HKCU:\\Software\\${NSIS_GUID}`,
  /** Entrada de «Aplicaciones instaladas». */
  uninstallKey: `HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${NSIS_GUID}`
} as const

/** ¿Este `Orquesta.exe` es el de una instalación con el Setup? Lo es si tiene el desinstalador al lado. */
export function isNsisInstall(execPath: string, exists: (path: string) => boolean): boolean {
  return exists(win32.join(win32.dirname(execPath), NSIS_UNINSTALLER))
}
