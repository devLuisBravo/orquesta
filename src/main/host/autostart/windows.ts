// Arranque con Windows (paso 8 del plan de máquinas): qué se escribe en la clave Run del usuario
// (`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`) y cómo se reconoce ese arranque.
//
// El visor lo registra con `app.setLoginItemSettings` (Electron escribe `"<path>" <args unidos con espacios>`, sin
// entrecomillar los argumentos: hay que hacerlo aquí) y lo vuelve a registrar en cada arranque si está activado,
// porque el ZIP portátil se puede mover. Al iniciar sesión, Windows ejecuta
//
//   "<Orquesta.exe>" --host "--user-data-dir=<carpeta de datos>"
//
// y el visor, en modo `--host`, solo se asegura de que el anfitrión está en marcha (`ensureHost`) y sale, sin
// ventana. Ni tarea programada ni servicio de Windows (sesión 0, sin la sesión de `claude` del usuario).
//
// Puro: sin Electron ni registro. Lo usan el visor (`client/autostart.ts`, `index.ts`) y sus tests.

/** Nombre del valor en la clave Run (y en «Aplicaciones de arranque»). */
export const WINDOWS_RUN_NAME = 'Orquesta (anfitrión)'

/** Argumento que pone a la app en modo «solo el anfitrión» (sin ventana). */
export const HOST_LAUNCH_FLAG = '--host'

const USER_DATA_FLAG = '--user-data-dir'

/** Lo que se pasa a `app.setLoginItemSettings` en Windows (los campos que usa). */
export interface WindowsLoginItem {
  openAtLogin: boolean
  /** Ejecutable: `process.execPath` (en el ZIP, `Orquesta.exe`). */
  path: string
  /** Argumentos ya entrecomillados para la línea de órdenes de Windows. */
  args: string[]
  name: string
  /** Activado en «Aplicaciones de arranque» (la clave `StartupApproved`). */
  enabled: boolean
}

/**
 * Un argumento para la línea de órdenes de Windows (las reglas de `CommandLineToArgvW`): entre comillas si lleva
 * espacios, tabuladores o comillas; las comillas internas con `\"` y las barras que van justo antes de unas comillas
 * (o del final), dobladas.
 */
export function quoteWindowsArg(arg: string): string {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg
  let out = '"'
  let backslashes = 0
  for (const ch of arg) {
    if (ch === '\\') {
      backslashes++
      continue
    }
    if (ch === '"') {
      out += '\\'.repeat(backslashes * 2 + 1) + '"'
    } else {
      out += '\\'.repeat(backslashes) + ch
    }
    backslashes = 0
  }
  return `${out}${'\\'.repeat(backslashes * 2)}"`
}

/** Argumentos del arranque con el sistema, sin entrecomillar: `--host` y la carpeta de datos explícita. */
export function hostLaunchArgs(userDataDir: string): string[] {
  return [HOST_LAUNCH_FLAG, `${USER_DATA_FLAG}=${userDataDir}`]
}

/** Lo que se registra (o se quita, con `openAtLogin: false`) en la clave Run. */
export function windowsLoginItem(options: {
  openAtLogin: boolean
  execPath: string
  userDataDir: string
  /** Activado en «Aplicaciones de arranque». Por defecto, sí. */
  enabled?: boolean
}): WindowsLoginItem {
  return {
    openAtLogin: options.openAtLogin,
    path: options.execPath,
    args: hostLaunchArgs(options.userDataDir).map(quoteWindowsArg),
    name: WINDOWS_RUN_NAME,
    enabled: options.enabled ?? true
  }
}

/** La orden que queda en la clave Run, como la escribe Electron (`"<path>" <args>`). */
export function windowsRunCommand(item: Pick<WindowsLoginItem, 'path' | 'args'>): string {
  return [`"${item.path}"`, ...item.args].join(' ')
}

/**
 * ¿Se lanzó la app para arrancar solo el anfitrión? `argv` es `process.argv` del visor: `--host` en cualquier
 * posición tras el ejecutable (Chromium puede añadir los suyos).
 */
export function isHostLaunch(argv: readonly string[]): boolean {
  return argv.slice(1).includes(HOST_LAUNCH_FLAG)
}

/** Una entrada de `launchItems` de `app.getLoginItemSettings` (Windows). */
export interface WindowsLaunchItem {
  name: string
  path: string
  args: string[]
  scope?: string
  enabled: boolean
}

/** Nuestra entrada en la clave Run del usuario (por su nombre), si la hay. */
export function findOwnLaunchItem(items: readonly WindowsLaunchItem[] | undefined): WindowsLaunchItem | null {
  return items?.find((item) => item.name === WINDOWS_RUN_NAME && item.scope !== 'machine') ?? null
}
