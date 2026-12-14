// Entrada del anfitrión sin ventana (`out/main/host.js`):
//
//   ELECTRON_RUN_AS_NODE=1 <Orquesta.exe | electron> out/main/host.js run --user-data-dir <carpeta absoluta>
//
// Lo lanza el visor (`client/hostLauncher.ts`) desacoplado y sin consola, también al iniciar sesión si está activado
// «Arrancar con el sistema» (la app en modo `--host`, `autostart/windows.ts`); se puede arrancar a mano. Nada
// de este grafo puede importar `electron` (con `ELECTRON_RUN_AS_NODE`, `require('electron')` da una ruta).
//
// - El orden de arranque y la parada están en `hostProcess.ts`; aquí solo se conecta con `process`.
// - Log en `<userData>/logs/host.log` (`hostLog.ts`): toda la consola va ahí. El registro de seguridad de la red
//   (emparejar, revocar, tokens rechazados) va aparte, a `logs/audit.log` (`network.ts`).
// - Variables de entorno solo de pruebas, que se leen y se quitan (no las heredan los agentes):
//   `ORQUESTA_HOST_IDLE_MS`, `ORQUESTA_TAILSCALE_CLI` (la CLI de Tailscale falsa; un `.mjs` se ejecuta en modo Node),
//   `ORQUESTA_GH_CLI` y `ORQUESTA_WINGET_CLI` (la CLI de GitHub y el winget falsos; igual) y
//   `ORQUESTA_FAKE_AVAILABILITY` (la disponibilidad de un archivo, con un `powercfg` falso).
// - Parada ordenada con `SIGINT`, `SIGTERM`, `SIGBREAK` y `SIGHUP`, con el canal `host:stop` («Parar este equipo»
//   o, con `forUpdate`, para actualizar), sola sin visores ni trabajo (`ORQUESTA_HOST_IDLE_MS`, 10 min por defecto)
//   y, con código 1, ante un error no capturado. En Windows, `process.kill(pid)` es `TerminateProcess`: mata sin
//   dejar cerrar (los agentes no quedan «de la última vez» y `host.lock` se queda viejo). Por eso la parada buena
//   desde otro proceso es `host:stop`.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BUILD_ID } from '../buildInfo'
import { FAKE_AVAILABILITY_ENV } from './availability/fakeAvailability'
import { AutostartFlag } from './autostart/hostFlag'
import { createHost } from './createHost'
import { GH_CLI_ENV, WINGET_CLI_ENV } from './github'
import { HostLog } from './hostLog'
import { createHostProcess, HOST_USAGE, IDLE_SHUTDOWN_ENV, idleShutdownMsFromEnv, parseHostArgs } from './hostProcess'
import { startLocalHostServer } from './hostServer'
import { HostNetwork } from './network'
import { TAILSCALE_CLI_ENV } from './tailscale'

const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const

/** Versión de `package.json`: junto a `out/` en desarrollo y dentro de `app.asar` empaquetado. */
function readAppVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version?: unknown }
    if (typeof pkg.version === 'string' && pkg.version) return pkg.version
  } catch (error) {
    console.error('[host] No se pudo leer package.json:', error)
  }
  return '0.0.0'
}

async function main(): Promise<void> {
  const args = parseHostArgs(process.argv.slice(2))
  if (!args.ok) {
    process.stderr.write(`${args.error}\n${HOST_USAGE}\n`)
    process.exit(2)
  }
  // Ya hicieron su efecto al arrancar: que no lo hereden `git`, `claude` ni los servidores de desarrollo.
  delete process.env['ELECTRON_RUN_AS_NODE']
  const idleShutdownMs = idleShutdownMsFromEnv(process.env[IDLE_SHUTDOWN_ENV])
  delete process.env[IDLE_SHUTDOWN_ENV]
  // Solo pruebas: la CLI de Tailscale falsa. Tampoco la heredan los agentes.
  const tailscaleCli = process.env[TAILSCALE_CLI_ENV]?.trim() || undefined
  delete process.env[TAILSCALE_CLI_ENV]
  // Solo pruebas: la CLI de GitHub y el winget falsos (con la ruta de una CLI que no existe, «no instalada»).
  const githubCli = process.env[GH_CLI_ENV]?.trim() || undefined
  delete process.env[GH_CLI_ENV]
  const wingetCli = process.env[WINGET_CLI_ENV]?.trim() || undefined
  delete process.env[WINGET_CLI_ENV]
  // Solo pruebas: la disponibilidad (energía, arranques, esperas) de un archivo, sin PowerShell ni `powercfg`.
  const availabilityFake = process.env[FAKE_AVAILABILITY_ENV]?.trim() || undefined
  delete process.env[FAKE_AVAILABILITY_ENV]

  let log: HostLog | null = null
  try {
    log = await HostLog.open(args.userDataDir)
    // A mano desde una terminal, también se ve en ella.
    log.captureConsole({ tee: process.stderr.isTTY === true })
  } catch (error) {
    process.stderr.write(`[host] No se pudo abrir el log: ${error instanceof Error ? error.message : String(error)}\n`)
  }

  const runtime = process.versions['electron'] ? 'electron-node' : 'node'
  console.info(
    `[host] Arrancando (pid ${process.pid}, ${runtime} ${process.versions['electron'] ?? process.version}, compilación ${BUILD_ID}).`
  )

  const hostProcess = createHostProcess(
    {
      userDataDir: args.userDataDir,
      appVersion: readAppVersion(),
      runtime,
      execPath: process.execPath,
      idleShutdownMs,
      tailscaleCli,
      githubCli,
      wingetCli,
      availabilityFake
    },
    {
      createHost,
      startLocalHostServer,
      openNetwork: (options) => HostNetwork.open(options),
      // `autostart` de `host.json`: con él activado no se apaga solo (la clave Run la pone el visor).
      openAutostart: (userDataDir) => AutostartFlag.load(userDataDir),
      // Quedan timers y handles (PTYs, vigilancia, sondeos): la salida tiene que ser explícita.
      exit: async (code) => {
        await log?.close()
        process.exit(code)
      }
    }
  )

  for (const signal of STOP_SIGNALS) process.on(signal, () => void hostProcess.stop(0, signal))
  process.on('uncaughtException', (error) => {
    console.error('[host] Error no capturado:', error)
    void hostProcess.stop(1, 'uncaughtException')
  })
  process.on('unhandledRejection', (reason) => {
    console.error('[host] Promesa rechazada sin capturar:', reason)
    void hostProcess.stop(1, 'unhandledRejection')
  })

  await hostProcess.run().catch((error: unknown) => {
    console.error('[host] Error al arrancar:', error)
    void hostProcess.stop(1, 'arranque')
  })
}

void main().catch((error: unknown) => {
  console.error('[host] Error al arrancar:', error)
  process.exitCode = 1
  process.exit(1)
})
