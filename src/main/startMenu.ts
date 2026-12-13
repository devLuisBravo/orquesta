// Acceso de Orquesta en el menú Inicio de Windows (versión portátil, sin instalador).
// Windows solo muestra las notificaciones de una app si hay un acceso en el menú Inicio con su
// AppUserModelID. El Setup (NSIS) crea el suyo, con el mismo nombre y el mismo AppUserModelID, y lo quita al
// desinstalar; la versión en ZIP lo crea aquí al arrancar.
// Todas las rutas son de Windows: se usa `path.win32` a propósito, sea cual sea el SO que ejecuta el código.

import { win32 } from 'node:path'
import type { ShortcutDetails } from 'electron'
import { isNsisInstall } from './nsisInstall'
import { samePath } from './spaces/scanRepos'

export const SHORTCUT_NAME = 'Orquesta.lnk'

export interface ShortcutShell {
  readShortcutLink(path: string): ShortcutDetails
  writeShortcutLink(path: string, operation: 'create' | 'replace', options: ShortcutDetails): boolean
}

export interface StartMenuInput {
  platform: NodeJS.Platform
  isPackaged: boolean
  execPath: string
  /** `app.getPath('appData')` (Roaming). */
  appDataDir: string
  appUserModelId: string
  /** Icono del acceso (resources/icon.ico); si no, el del ejecutable. */
  iconPath: string | null
  shell: ShortcutShell
  exists(path: string): boolean
}

export type StartMenuResult = 'skipped' | 'installer' | 'present' | 'created' | 'replaced'

/**
 * Crea el acceso si no existe. Si existe pero apunta a un ejecutable que ya no está (se movió la
 * carpeta), lo actualiza. Si apunta a otra copia de Orquesta que sigue existiendo, no lo toca:
 * el AppUserModelID es el mismo y las notificaciones funcionan igual.
 * Instalada con el Setup, no hace nada: los accesos son del instalador. Uno propio duplicaría el suyo si el
 * usuario lo movió o lo renombró, y el desinstalador no lo quitaría.
 */
export function ensureStartMenuShortcut(input: StartMenuInput): StartMenuResult {
  if (input.platform !== 'win32' || !input.isPackaged) return 'skipped'
  if (isNsisInstall(input.execPath, input.exists)) return 'installer'
  const dir = win32.join(input.appDataDir, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
  const link = win32.join(dir, SHORTCUT_NAME)
  const details: ShortcutDetails = {
    target: input.execPath,
    cwd: win32.dirname(input.execPath),
    description: 'Orquesta: varios agentes de Claude Code a la vez',
    icon: input.iconPath ?? input.execPath,
    iconIndex: 0,
    appUserModelId: input.appUserModelId
  }

  if (!input.exists(link)) {
    return input.shell.writeShortcutLink(link, 'create', details) ? 'created' : 'skipped'
  }
  let current: ShortcutDetails | null
  try {
    current = input.shell.readShortcutLink(link)
  } catch {
    current = null
  }
  const target = current?.target ?? ''
  const pointsHere = target !== '' && samePath(target, input.execPath, input.platform)
  if (pointsHere && current?.appUserModelId === input.appUserModelId) return 'present'
  if (!pointsHere && target !== '' && input.exists(target)) return 'present'
  return input.shell.writeShortcutLink(link, 'replace', details) ? 'replaced' : 'skipped'
}
