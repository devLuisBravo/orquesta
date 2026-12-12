// Rutas del anfitrión dentro de su carpeta de datos. Hoy es la misma `userData` que la ventana (el anfitrión
// corre en su proceso); al separarlo, la recibirá con `--user-data-dir`.
//
// Qué hay dentro:
// - `orquesta.json`: spaces, agentes, cuentas, servidores, límites y, hasta que el visor tenga su `client.json`,
//   también sus preferencias (`AppStore`).
// - `accounts/<id>/`: carpeta de configuración de cada cuenta añadida en Orquesta (`AccountService`).
// - `cascade/equipo/`: los ajustes del equipo, con el formato real de Claude Code (`CLAUDE.md`, `.claude/…`,
//   `.mcp.json`): el nivel más alto de la cascada (`config/levels.ts`).
// - `cascade/run/<sha>/`: lo que recibe cada lanzamiento por la línea de comandos, con nombre por contenido:
//   `--settings` (sesión + heredado), `--mcp-config`, `--add-dir` (copias de solo lectura) y
//   `--append-system-prompt-file` (instrucciones del orquestador, resumen y CLAUDE.md de encima). Se vacía al arrancar
//   (`cascade/launchFiles.ts`). El `orchestrator-instructions.md` y la carpeta `prompts/` de antes se borran entonces.
// - `claude-session-settings.json`, `statusline.cjs` y su envoltorio: hooks, status line y dictado de Orquesta
//   (`writeSessionFiles`). Se pasa tal cual con `--settings` si no hay nada heredado; si no, va dentro del de `run/`.
// - `usage-probe/`: carpeta vacía donde corre `claude -p /usage`.
// - `host.json` (identidad de la máquina), `host.lock` (quién escucha ahora) y `local-client.token` (token del visor
//   local): `hostLock.ts`. En macOS y Linux, también el socket `host.sock` (`localEndpoint.ts`).
// - `logs/host.log` (y su respaldo `host.1.log`): la consola del anfitrión cuando corre aparte (`hostLog.ts`).
// - `devices.json` (0600): dispositivos emparejados, con el sha256 de su token, nunca el token (`devices.ts`). Si no
//   se entiende, se copia a `devices.json.bad` y se sigue sin dispositivos.
// - `logs/audit.log` (y `audit.1.log`): registro de seguridad de la red: códigos creados y anulados, intentos de
//   emparejar, emparejados, revocados y tokens rechazados por TCP, sin secretos (`audit.ts`).
// - `health-probe.ps1`: en Windows, el script del PowerShell de larga vida que mide la salud de la máquina
//   (`health/windowsProbe.ts`); se reescribe en cada arranque.

import { isAbsolute, join } from 'node:path'
import { STORE_FILE } from '../store/appStore'

export const USAGE_PROBE_DIR = 'usage-probe'

export interface HostPaths {
  /** Carpeta de datos del anfitrión (absoluta). */
  userDataDir: string
  /** `orquesta.json`. */
  storeFile: string
  /** Carpeta vacía de la app para `claude -p /usage` (sin repo ni `CLAUDE.md` alrededor). */
  usageProbeDir: string
}

export function hostPaths(userDataDir: string): HostPaths {
  if (!isAbsolute(userDataDir)) throw new Error(`La carpeta de datos tiene que ser una ruta absoluta: ${userDataDir}`)
  return {
    userDataDir,
    storeFile: join(userDataDir, STORE_FILE),
    usageProbeDir: join(userDataDir, USAGE_PROBE_DIR)
  }
}
