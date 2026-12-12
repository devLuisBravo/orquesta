// Otra máquina en este mismo PC para los e2e: un perfil B con su anfitrión sin ventana que escucha por el Tailscale
// falso (con la IP que se le diga, en el loopback), su código sale por el pipe local (como «Mostrar código»), y la
// ventana de A que lo empareja con el asistente. Además, lo que la ventana manda fuera (notificaciones del sistema y
// URLs que abre en el navegador), apuntado en el main para mirarlo desde el test.
import { expect } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { HOST_LOCAL_INVOKE } from '@shared/ipc'
import { ensureHost } from '../src/main/client/hostLauncher'
import { MachineConnection } from '../src/main/client/machineConnection'
import { HOST_CONFIG_FILE, readHostLock, readLocalToken } from '../src/main/host/hostLock'
import { appEnv, electronPath, FAKE_TAILSCALE, ROOT } from './helpers'
import type { Env } from './helpers'

const HOST_SCRIPT = join(ROOT, 'out', 'main', 'host.js')

/** Un puerto TCP libre en `host` (se suelta enseguida para que lo use el anfitrión de B). */
export function freePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, host, () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

/**
 * Estado del Tailscale falso de un perfil: en marcha, con `ip` como IP propia (127.0.0.1 por defecto; cualquiera de
 * 127.0.0.0/8 vale para escuchar) y algún par en la red. Quien pregunta por `whois` es siempre «portatil-a».
 */
export function tailscaleEnv(
  env: Env,
  self: string,
  peers: Record<string, unknown> = {},
  ip = '127.0.0.1'
): Record<string, string> {
  const file = join(env.base, 'fake-tailscale.json')
  writeFileSync(
    file,
    JSON.stringify({
      status: {
        Version: '1.80.0-fake',
        BackendState: 'Running',
        TailscaleIPs: [ip],
        MagicDNSSuffix: 'fake.ts.net',
        Self: { HostName: self, DNSName: `${self}.fake.ts.net.`, OS: 'windows', TailscaleIPs: [ip], Online: true },
        Peer: peers
      },
      whois: {
        '*': {
          Node: { Name: 'portatil-a.fake.ts.net.', ComputedName: 'portatil-a', Hostinfo: { Hostname: 'portatil-a', OS: 'windows' } },
          UserProfile: { LoginName: 'ana@example.com', DisplayName: 'Ana' }
        }
      }
    })
  )
  return { ORQUESTA_TAILSCALE_CLI: FAKE_TAILSCALE, ORQUESTA_FAKE_TAILSCALE_STATE: file }
}

/** Conexiones abiertas por el pipe local de algún perfil (se cierran con `closeLocalConnections`). */
const connections: MachineConnection[] = []

/** Conexión por el pipe local de un perfil, con su token local (lo que hace su propia ventana). */
export async function connectLocal(env: Env): Promise<MachineConnection> {
  const lock = await readHostLock(env.userData)
  const token = await readLocalToken(env.userData)
  if (!lock || !token) throw new Error('El anfitrión no está escuchando.')
  const connection = new MachineConnection({ endpoint: lock.endpoint, token, client: { kind: 'desktop', version: 'e2e' } })
  connections.push(connection)
  connection.start()
  await connection.ready()
  return connection
}

/** Cierra las conexiones de `connectLocal` (antes de parar los anfitriones). */
export async function closeLocalConnections(): Promise<void> {
  await Promise.all(connections.splice(0).map((c) => c.close()))
}

export interface RemoteHost {
  machineId: string
  /** IP «de Tailscale» (falsa) y puerto en los que escucha. */
  ip: string
  port: number
  /** Lo que se escribe en «Dirección» del asistente. */
  address: string
  /** Vuelve a arrancar su anfitrión (con el mismo entorno) si no está vivo. */
  start(): Promise<void>
}

/**
 * B: anfitrión sin ventana del perfil `env` que escucha por el Tailscale falso en `ip` y un puerto libre fijo (el
 * mismo al volver), con nombre propio. Su carpeta personal es la del perfil temporal (`USERPROFILE`/`HOME`: el
 * explorador de carpetas no entra en `AppData` ni en `.claude`). `extraEnv` va a su entorno (y al de sus agentes).
 */
export async function startRemoteHost(
  env: Env,
  options: { name: string; ip?: string; extraEnv?: Record<string, string> }
): Promise<RemoteHost> {
  const ip = options.ip ?? '127.0.0.1'
  const port = await freePort(ip)
  writeFileSync(join(env.userData, HOST_CONFIG_FILE), JSON.stringify({ name: options.name, listen: { enabled: true, port } }))
  const hostEnv = appEnv(env, {
    ...tailscaleEnv(env, options.name, {}, ip),
    USERPROFILE: env.base,
    HOME: env.base,
    ...options.extraEnv
  })
  const start = async (): Promise<string> => {
    const { lock } = await ensureHost({
      userDataDir: env.userData,
      execPath: electronPath,
      hostScript: HOST_SCRIPT,
      deps: { env: hostEnv, spawn: (command, args, spawnOptions) => spawn(command, [...args], spawnOptions) }
    })
    return lock.machineId
  }
  const machineId = await start()
  await expect.poll(async () => (await readHostLock(env.userData))?.tcp?.port ?? 0, { timeout: 15_000 }).toBe(port)
  return {
    machineId,
    ip,
    port,
    address: `${ip}:${port}`,
    start: async () => {
      await start()
    }
  }
}

/** Código de emparejamiento nuevo de B por su pipe local (lo que enseña «Mostrar código»), como lo teclearía A. */
export async function pairCodeOf(env: Env): Promise<string> {
  const local = await connectLocal(env)
  const code = await local.invoke(HOST_LOCAL_INVOKE.pairCreate, [])
  if (!code.ok) throw new Error(code.error)
  return code.value.display
}

/**
 * «Conectar una máquina» por el camino feliz, desde la cabecera: Ajustes → Máquinas → asistente con la dirección y
 * el código, y el nombre que se le da. Termina con los ajustes cerrados y la máquina conectada.
 */
export async function connectMachine(page: Page, machine: { address: string; code: string; name: string }): Promise<void> {
  await page.getByRole('banner').getByRole('button', { name: 'Ajustes de la app' }).click()
  const settings = page.getByRole('dialog', { name: 'Ajustes de la app' })
  await settings.getByRole('button', { name: /^Máquinas/ }).click()
  await settings.getByRole('button', { name: 'Conectar máquina', exact: true }).click()
  const wizard = page.getByRole('dialog', { name: 'Conectar una máquina' })
  await wizard.getByRole('textbox', { name: 'Dirección' }).fill(machine.address)
  await wizard.getByRole('button', { name: 'Siguiente', exact: true }).click()
  await wizard.getByRole('textbox', { name: 'Código de emparejamiento' }).fill(machine.code)
  await wizard.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(wizard.getByText('Paso 3 de 3 · Listo', { exact: true })).toBeVisible({ timeout: 20_000 })
  await wizard.getByRole('textbox', { name: 'Nombre de la máquina' }).fill(machine.name)
  await wizard.getByRole('button', { name: 'Listo', exact: true }).click()
  await expect(wizard).toBeHidden()
  await expect(settings.getByText(`«${machine.name}» conectada.`, { exact: true })).toBeVisible()
  await settings.getByRole('button', { name: 'Cerrar ajustes' }).click()
  await expect(settings).toBeHidden()
}

export interface SentNotification {
  title: string
  body: string
}

type E2EGlobals = { e2eNotifications?: SentNotification[]; e2eOpened?: string[] }

/**
 * Desde ahora, las notificaciones del sistema de la ventana se apuntan (título y cuerpo) en vez de mostrarse, y la
 * ventana dice no tener el foco (con el foco no se notifica nada): lo que pasaría con ella en segundo plano.
 */
export async function captureNotifications(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow, Notification }) => {
    const g = globalThis as E2EGlobals
    const sent: SentNotification[] = []
    g.e2eNotifications = sent
    Notification.isSupported = () => true
    Notification.prototype.show = function (this: Electron.Notification) {
      sent.push({ title: this.title, body: this.body })
    }
    for (const win of BrowserWindow.getAllWindows()) win.isFocused = () => false
  })
}

/** Las notificaciones apuntadas desde `captureNotifications`. */
export function sentNotifications(app: ElectronApplication): Promise<SentNotification[]> {
  return app.evaluate(() => [...((globalThis as E2EGlobals).e2eNotifications ?? [])])
}

/** Desde ahora, lo que la ventana abriría en el navegador (`shell.openExternal`) se apunta en vez de abrirse. */
export async function captureOpenedUrls(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    const g = globalThis as E2EGlobals
    const opened: string[] = []
    g.e2eOpened = opened
    shell.openExternal = async (url: string) => {
      opened.push(url)
    }
  })
}

/** Las URLs apuntadas desde `captureOpenedUrls`. */
export function openedUrls(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => [...((globalThis as E2EGlobals).e2eOpened ?? [])])
}
