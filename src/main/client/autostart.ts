// «Arrancar con el sistema» desde el visor (paso 8 del plan de máquinas): la preferencia vive en el anfitrión
// (`autostart` de `host.json`, para que no se apague solo) y la clave Run de Windows la escribe este visor con
// `app.setLoginItemSettings` (`host/autostart/windows.ts`).
//
// Solo se toca la clave Run con todo esto a la vez (si no, el interruptor sale desactivado con el motivo):
// - Windows (macOS y Linux, más adelante);
// - la app empaquetada (`app.isPackaged`): nunca un Electron de desarrollo;
// - sin `ORQUESTA_AUTOSTART=off` en el entorno (lo ponen los e2e, `e2e/helpers.ts`);
// - con la carpeta de datos de siempre (sin `--user-data-dir`): un perfil secundario o de pruebas no la pisa.
// El valor se llama «Orquesta (anfitrión)» y se busca por su nombre: nunca se toca otro (p. ej. el de otra Orquesta).
//
// Por defecto (decisión 4): en una instalación nueva se activa solo; a quien actualiza desde una versión anterior se
// le ofrece una vez con un aviso («Activar» / «Ahora no»; la marca va en `client.json`). En cada arranque del visor,
// si está activado se vuelve a registrar (el ZIP se puede mover) y si está desactivado se quita. Si se desactivó en
// «Aplicaciones de arranque» de Windows, se respeta al volver a registrarlo (salvo que se active desde la app).
//
// No usa Electron (llega por dependencias, para probarlo).

import type { AutostartInfo, HostAutostart } from '@shared/types'
import {
  findOwnLaunchItem,
  hostLaunchArgs,
  quoteWindowsArg,
  windowsLoginItem
} from '../host/autostart/windows'
import type { WindowsLaunchItem, WindowsLoginItem } from '../host/autostart/windows'
import type { InstallKind } from './clientStore'

/** Variable de entorno que impide tocar la clave Run (`off`). La ponen los e2e. */
export const AUTOSTART_ENV = 'ORQUESTA_AUTOSTART'

export const UNSUPPORTED_PLATFORM_MESSAGE = 'Por ahora, solo en Windows.'
export const UNSUPPORTED_ENV_MESSAGE = `Desactivado en este entorno (${AUTOSTART_ENV}=off).`
export const UNSUPPORTED_DEV_MESSAGE = 'La copia de desarrollo no se registra en el arranque de Windows.'
export const UNSUPPORTED_PROFILE_MESSAGE =
  'Esta copia usa otra carpeta de datos (--user-data-dir): solo se registra la de siempre.'

/** `app.getLoginItemSettings` / `app.setLoginItemSettings` de Electron (lo que se usa en Windows). */
export interface LoginItemsApi {
  get(options: { path: string; args: string[] }): { openAtLogin: boolean; launchItems?: WindowsLaunchItem[] }
  set(item: WindowsLoginItem): void
}

export interface AutostartDeps {
  platform: NodeJS.Platform
  isPackaged: boolean
  env: NodeJS.ProcessEnv
  /** La app se abrió con un `--user-data-dir` propio. */
  customUserDataDir: boolean
  /** Ejecutable de la app (`process.execPath`: en el ZIP, `Orquesta.exe`). */
  execPath: string
  userDataDir: string
  loginItems: LoginItemsApi
  /** El anfitrión de esta máquina (canales de ámbito `local` `autostart:get`/`autostart:set`). */
  host: {
    get(): Promise<HostAutostart>
    set(enabled: boolean): Promise<HostAutostart>
  }
  /** Marca de `client.json`: ya contestó al aviso. */
  marks: {
    offerAnswered(): boolean
    markOfferAnswered(): void
  }
  installKind: InstallKind
}

export interface AutostartSupport {
  supported: boolean
  reason: string | null
}

/** ¿Se puede registrar el arranque con el sistema aquí? Si no, por qué. */
export function autostartSupport(
  deps: Pick<AutostartDeps, 'platform' | 'isPackaged' | 'env' | 'customUserDataDir'>
): AutostartSupport {
  if (deps.platform !== 'win32') return { supported: false, reason: UNSUPPORTED_PLATFORM_MESSAGE }
  if (deps.env[AUTOSTART_ENV]?.trim().toLowerCase() === 'off') return { supported: false, reason: UNSUPPORTED_ENV_MESSAGE }
  if (!deps.isPackaged) return { supported: false, reason: UNSUPPORTED_DEV_MESSAGE }
  if (deps.customUserDataDir) return { supported: false, reason: UNSUPPORTED_PROFILE_MESSAGE }
  return { supported: true, reason: null }
}

export class AutostartController {
  private readonly support: AutostartSupport

  constructor(private readonly deps: AutostartDeps) {
    this.support = autostartSupport(deps)
  }

  get supported(): boolean {
    return this.support.supported
  }

  /** Para la interfaz: si se puede, si está activado, si hay que ofrecerlo y si Windows lo tiene desactivado. */
  async info(): Promise<AutostartInfo> {
    const { enabled } = await this.deps.host.get()
    const supported = this.support.supported
    return {
      supported,
      unsupportedReason: this.support.reason,
      enabled: enabled === true,
      offer: supported && enabled === null && !this.deps.marks.offerAnswered(),
      disabledBySystem: supported && enabled === true && this.ownItem()?.enabled === false
    }
  }

  /**
   * El interruptor de Ajustes, o la respuesta al aviso: lo guarda en el anfitrión y registra (o quita) la clave Run.
   * Activarlo desde aquí también lo activa en «Aplicaciones de arranque».
   */
  async set(enabled: boolean): Promise<AutostartInfo> {
    await this.deps.host.set(enabled)
    this.deps.marks.markOfferAnswered()
    if (this.support.supported) this.apply(enabled, true)
    return this.info()
  }

  /**
   * Al arrancar el visor (con el anfitrión ya conectado). Sin decidir: en una instalación nueva se activa; si no, se
   * deja para el aviso. Decidido: se vuelve a registrar (o se quita). Nunca lanza.
   */
  async syncOnStart(): Promise<void> {
    if (!this.support.supported) return
    try {
      const { enabled } = await this.deps.host.get()
      if (enabled === null) {
        if (this.deps.installKind !== 'new') return
        await this.deps.host.set(true)
        this.deps.marks.markOfferAnswered()
        this.apply(true, true)
        console.info('[autostart] Instalación nueva: arranque con el sistema activado.')
        return
      }
      this.apply(enabled, false)
    } catch (error) {
      console.error('[autostart] No se pudo poner al día el arranque con el sistema:', error)
    }
  }

  /** Registra (`open`) o quita la entrada. `userChoice`: la activa también en «Aplicaciones de arranque». */
  private apply(open: boolean, userChoice: boolean): void {
    const base = { execPath: this.deps.execPath, userDataDir: this.deps.userDataDir }
    try {
      if (open) {
        const enabled = userChoice ? true : (this.ownItem()?.enabled ?? true)
        this.deps.loginItems.set(windowsLoginItem({ ...base, openAtLogin: true, enabled }))
      } else {
        // Por su nombre: también quita la de una copia que estaba en otra carpeta.
        this.deps.loginItems.set(windowsLoginItem({ ...base, openAtLogin: false }))
      }
    } catch (error) {
      console.error('[autostart] No se pudo cambiar el arranque con Windows:', error)
    }
  }

  /** Nuestra entrada en la clave Run (la de este ejecutable), si la hay. */
  private ownItem(): WindowsLaunchItem | null {
    try {
      const args = hostLaunchArgs(this.deps.userDataDir).map(quoteWindowsArg)
      return findOwnLaunchItem(this.deps.loginItems.get({ path: this.deps.execPath, args }).launchItems)
    } catch {
      return null
    }
  }
}

// ── Modo `--host` (lo que ejecuta la clave Run al iniciar sesión) ────────────────────────────────────────────

export interface HostOnlyOptions {
  userDataDir: string
  execPath: string
  hostScript: string
  /** `ensureHost` del lanzador (`hostLauncher.ts`). */
  ensureHost(options: { userDataDir: string; execPath: string; hostScript: string }): Promise<{ launched: boolean }>
}

/**
 * Sin ventana: se asegura de que el anfitrión de esta carpeta de datos está en marcha (lo lanza si no) y devuelve el
 * código de salida de la app (0 si quedó escuchando). Nunca lanza; el anfitrión anota sus errores en su log.
 */
export async function runHostOnly(options: HostOnlyOptions): Promise<number> {
  try {
    const { launched } = await options.ensureHost({
      userDataDir: options.userDataDir,
      execPath: options.execPath,
      hostScript: options.hostScript
    })
    console.info(launched ? '[autostart] Anfitrión lanzado al iniciar sesión.' : '[autostart] El anfitrión ya estaba en marcha.')
    return 0
  } catch (error) {
    console.error('[autostart] No se pudo arrancar el anfitrión al iniciar sesión:', error)
    return 1
  }
}
