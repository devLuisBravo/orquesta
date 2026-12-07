// Otra máquina en la misma: dos perfiles temporales A y B, cada uno con su anfitrión (pipes distintos). B escucha con
// el Tailscale falso en 127.0.0.1 y un puerto libre fijo (para que sea el mismo al volver), sin ventana; su código
// sale por el pipe local, como «Mostrar código». A, con ventana, lo empareja con el asistente, ve su space agrupado
// bajo B, añade otro space de B con su explorador de carpetas, lanza allí un agente y ve su eco; pierde la conexión (B deja de escuchar) y, al volver, su terminal sigue
// desde el último `seq` (`afterSeq`); se para el anfitrión de B y A lo ve sin conexión y atenuado; vuelve, A
// reconecta sin perder lo que pintaba; y quitarla la saca de la columna.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { HOST_LOCAL_INVOKE, HOST_SEND } from '@shared/ipc'
import type { AgentDataEvent, AgentInfo, AgentRecord } from '@shared/types'
import { ensureHost } from '../src/main/client/hostLauncher'
import { MachineConnection } from '../src/main/client/machineConnection'
import { HOST_CONFIG_FILE, readHostLock, readLocalToken } from '../src/main/host/hostLock'
import {
  appEnv,
  claudeInputs,
  claudeLaunches,
  cleanupEnvs,
  close,
  createEnv,
  electronPath,
  FAKE_TAILSCALE,
  launch,
  ROOT,
  stopHost,
  stopHosts
} from './helpers'
import type { Env } from './helpers'

const HOST_SCRIPT = join(ROOT, 'out', 'main', 'host.js')

let envA: Env
let envB: Env
let app: ElectronApplication | null = null
let connections: MachineConnection[] = []

test.beforeEach(() => {
  envA = createEnv()
  envB = createEnv()
  connections = []
})

test.afterEach(async () => {
  await Promise.all(connections.splice(0).map((c) => c.close()))
  if (app) await close(app)
  app = null
  await stopHosts()
  cleanupEnvs()
})

/** Un puerto TCP libre en 127.0.0.1 (se suelta enseguida para que lo use el anfitrión de B). */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

/** Estado del Tailscale falso de un perfil: en marcha, con 127.0.0.1 como IP propia y algún par en la red. */
function tailscaleEnv(env: Env, self: string, peers: Record<string, unknown> = {}): Record<string, string> {
  const file = join(env.base, 'fake-tailscale.json')
  writeFileSync(
    file,
    JSON.stringify({
      status: {
        BackendState: 'Running',
        TailscaleIPs: ['127.0.0.1'],
        MagicDNSSuffix: 'fake.ts.net',
        Self: { HostName: self, DNSName: `${self}.fake.ts.net.`, OS: 'windows', TailscaleIPs: ['127.0.0.1'], Online: true },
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

/** Conexión por el pipe local de un perfil, con su token local (lo que hace su propia ventana). */
async function connectLocal(env: Env): Promise<MachineConnection> {
  const lock = await readHostLock(env.userData)
  const token = await readLocalToken(env.userData)
  if (!lock || !token) throw new Error('El anfitrión no está escuchando.')
  const connection = new MachineConnection({ endpoint: lock.endpoint, token, client: { kind: 'desktop', version: 'e2e' } })
  connections.push(connection)
  connection.start()
  await connection.ready()
  return connection
}

type Bridge = {
  orquesta: {
    machine(machineId: string): {
      agents: {
        list(): Promise<AgentInfo[]>
        history(): Promise<AgentRecord[]>
        getBuffer(id: string): Promise<{ data: string; seq: number }>
        onData(listener: (event: AgentDataEvent) => void): () => void
      }
    }
  }
  e2eEvents: AgentDataEvent[]
}

function agentsOf(page: Page, machineId: string): Promise<AgentInfo[]> {
  return page.evaluate((id) => (globalThis as unknown as Bridge).orquesta.machine(id).agents.list(), machineId)
}

/** Lo que ha llegado a la ventana de A de la terminal de ese agente desde que se empezó a apuntar. */
function receivedEvents(page: Page): Promise<AgentDataEvent[]> {
  return page.evaluate(() => (globalThis as unknown as Bridge).e2eEvents)
}

test('otra máquina: emparejar con el asistente, agente allí, perder la conexión y volver, y quitarla', async () => {
  test.setTimeout(240_000)

  // ── B: anfitrión sin ventana que escucha por el Tailscale falso, con nombre propio y un puerto fijo libre ─────
  const port = await freePort()
  writeFileSync(join(envB.userData, HOST_CONFIG_FILE), JSON.stringify({ name: 'torre-e2e', listen: { enabled: true, port } }))
  const tailscaleB = tailscaleEnv(envB, 'torre-e2e')
  // Su carpeta personal, la del perfil temporal (el explorador de carpetas no entra en `AppData`), con otra carpeta.
  mkdirSync(join(envB.base, 'otros'))
  const homeB = { USERPROFILE: envB.base, HOME: envB.base }
  const startB = (): ReturnType<typeof ensureHost> =>
    ensureHost({
      userDataDir: envB.userData,
      execPath: electronPath,
      hostScript: HOST_SCRIPT,
      deps: {
        env: appEnv(envB, { ...tailscaleB, ...homeB }),
        spawn: (command, args, options) => spawn(command, [...args], options)
      }
    })
  const { lock: lockB } = await startB()
  const machineB = lockB.machineId
  await expect.poll(async () => (await readHostLock(envB.userData))?.tcp?.port ?? 0, { timeout: 15_000 }).toBe(port)
  let localB = await connectLocal(envB)
  const code = await localB.invoke(HOST_LOCAL_INVOKE.pairCreate, [])
  if (!code.ok) throw new Error(code.error)

  // ── A: la ventana, con otro equipo en su red de Tailscale (solo para ver la lista del asistente) ─────────────
  const tailscaleA = tailscaleEnv(envA, 'portatil-a', {
    'nodekey:torre': {
      ID: 'nTORRE',
      HostName: 'otra-torre',
      DNSName: 'otra-torre.fake.ts.net.',
      OS: 'windows',
      TailscaleIPs: ['100.100.100.2'],
      Online: true
    }
  })
  const launched = await launch(envA, tailscaleA)
  app = launched.app
  const page = launched.page
  // Una sola máquina: la columna no agrupa.
  await expect(page.getByRole('button', { name: 'space-e2e' })).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Conectar máquina' })).toBeVisible()

  // ── El asistente: Elige → Código → Listo ───────────────────────────────────────────────────────────────────
  await page.getByRole('button', { name: 'Conectar máquina' }).click()
  const settings = page.getByRole('dialog', { name: 'Ajustes de la app' })
  await expect(settings.getByRole('heading', { name: 'Máquinas', exact: true })).toBeVisible()
  const yours = settings.getByRole('list', { name: 'Tus máquinas' })
  await expect(yours.locator(':scope > li')).toHaveCount(1)
  await expect(yours.getByText('Este equipo', { exact: true }).first()).toBeVisible()

  await settings.getByRole('button', { name: '＋ Conectar una máquina' }).click()
  const wizard = page.getByRole('dialog', { name: 'Conectar una máquina' })
  await expect(wizard.getByText('Paso 1 de 3 · Elige', { exact: true })).toBeVisible()
  const peer = wizard.getByRole('button', { name: /otra-torre/ })
  await expect(peer).toBeVisible()
  await expect(peer).toHaveAttribute('title', 'otra-torre.fake.ts.net · 100.100.100.2')
  // Sin dirección no sigue; elegir un equipo de la lista la rellena.
  await wizard.getByRole('button', { name: 'Siguiente', exact: true }).click()
  await expect(wizard.getByRole('alert')).toHaveText('Escribe la dirección o elige un equipo de la lista.')
  await peer.click()
  const address = wizard.getByRole('textbox', { name: 'Dirección' })
  await expect(address).toHaveValue('otra-torre.fake.ts.net')
  await address.fill(`127.0.0.1:${port}`)
  await wizard.getByRole('button', { name: 'Siguiente', exact: true }).click()

  await expect(wizard.getByText('Paso 2 de 3 · Código', { exact: true })).toBeVisible()
  const codeBox = wizard.getByRole('textbox', { name: 'Código de emparejamiento' })
  await codeBox.fill('ZZZ')
  await wizard.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(wizard.getByRole('alert')).toHaveText('El código tiene 6 caracteres.')
  // Uno que no es (el texto de `pairClient`); no gasta el bueno.
  await codeBox.fill('ZZZZZZ')
  await wizard.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(wizard.getByRole('alert')).toContainText('Código incorrecto o caducado')
  // El bueno, como lo enseña B («7KD-9QX»): se queda en 6 caracteres.
  await codeBox.fill(code.value.display.toLowerCase())
  await expect(codeBox).toHaveValue(code.value.display.replace('-', ''))
  await wizard.getByRole('button', { name: 'Conectar', exact: true }).click()

  await expect(wizard.getByText('Paso 3 de 3 · Listo', { exact: true })).toBeVisible({ timeout: 20_000 })
  const name = wizard.getByRole('textbox', { name: 'Nombre de la máquina' })
  await expect(name).toHaveValue('torre-e2e')
  const found = wizard.getByRole('group', { name: 'Spaces encontrados' })
  await expect(found.getByRole('checkbox')).toHaveCount(1)
  await expect(found.getByRole('checkbox')).toBeChecked()
  await expect(found.getByText(envB.spaceDir, { exact: true })).toBeVisible()
  await name.fill('Torre B')
  await wizard.getByRole('button', { name: 'Listo', exact: true }).click()
  await expect(wizard).toBeHidden()

  // En «Tus máquinas»: conectada, con su dirección y su space.
  await expect(settings.getByText('«Torre B» conectada.', { exact: true })).toBeVisible()
  const rowB = yours.getByRole('listitem', { name: 'Torre B' })
  await expect(rowB.getByText('Conectada', { exact: true })).toBeVisible()
  await expect(rowB.getByText(`127.0.0.1:${port}`, { exact: true })).toBeVisible()
  await expect(rowB.getByRole('button', { name: 'space-e2e' })).toHaveAttribute('aria-pressed', 'true')
  await settings.getByRole('button', { name: 'Cerrar ajustes' }).click()
  await expect(settings).toBeHidden()

  // ── La columna agrupa por máquina: el space de B, su repo y un agente allí ─────────────────────────────────
  // La cabecera de la máquina (plegable) en la columna.
  const headerB = page.locator('aside button[aria-expanded]', { hasText: 'Torre B' })
  await expect(headerB).toBeVisible()
  await expect(headerB).toHaveAttribute('aria-expanded', 'true')
  const spacesB = page.getByRole('list', { name: 'Spaces de Torre B' })

  // Otro space de B: su «＋» abre el explorador de carpetas de su anfitrión (sin rutas desde aquí).
  await page.getByRole('button', { name: 'Añadir space en Torre B' }).click()
  const browser = page.getByRole('dialog', { name: 'Añadir space en «Torre B»' })
  const folders = browser.getByRole('list', { name: 'Carpetas' })
  await folders.getByRole('button', { name: /Carpeta personal/ }).click()
  await folders.getByRole('button', { name: 'otros', exact: true }).click()
  await browser.getByRole('button', { name: 'Añadir como space', exact: true }).click()
  await expect(browser).toBeHidden()
  await expect(spacesB.getByRole('button', { name: 'otros', exact: true })).toHaveAttribute('aria-current', 'true')

  await spacesB.getByRole('button', { name: 'space-e2e' }).click()
  const repo = page.getByRole('button', { name: /repo-e2e/ })
  await expect(repo).toHaveAttribute('title', envB.repoDir)
  await repo.click()
  await page.getByRole('button', { name: 'Nuevo agente', exact: true }).last().click()
  await expect.poll(() => claudeLaunches(envB).length, { timeout: 30_000 }).toBe(1)
  expect(claudeLaunches(envA)).toHaveLength(0)

  await expect.poll(async () => (await agentsOf(page, machineB)).length, { timeout: 15_000 }).toBe(1)
  const [agent] = await agentsOf(page, machineB)
  const agentId = agent!.record.id

  // Lo que llega a la ventana de la terminal del agente (lo que pinta su terminal; xterm pinta en canvas).
  await page.evaluate(
    ([m, id]) => {
      const g = globalThis as unknown as Bridge
      g.e2eEvents = []
      g.orquesta.machine(m!).agents.onData((event) => {
        if (event.id === id) g.e2eEvents.push(event)
      })
    },
    [machineB, agentId]
  )
  const output = async (from = 0): Promise<string> =>
    (await receivedEvents(page))
      .slice(from)
      .map((e) => e.data)
      .join('')

  await page.locator('.xterm-helper-textarea').first().focus()
  await page.keyboard.type('hola remoto')
  await page.keyboard.press('Enter')
  await expect.poll(() => claudeInputs(envB), { timeout: 15_000 }).toContain('hola remoto')
  await expect.poll(() => output(), { timeout: 15_000 }).toContain('eco: hola remoto')
  const beforeCut = (await receivedEvents(page)).length

  // ── Se corta la red (B deja de escuchar): sin conexión; lo que sale mientras llega al volver, sin repetir ──────
  const off = await localB.invoke(HOST_LOCAL_INVOKE.listenSet, [{ enabled: false }])
  if (!off.ok) throw new Error(off.error)
  await expect(headerB).toContainText('sin conexión', { timeout: 15_000 })
  await expect(spacesB.getByRole('button', { name: 'space-e2e' })).toBeDisabled()
  localB.send(HOST_SEND.agentWrite, [agentId, 'durante el corte\r'])
  await expect.poll(() => claudeInputs(envB), { timeout: 15_000 }).toContain('durante el corte')
  const on = await localB.invoke(HOST_LOCAL_INVOKE.listenSet, [{ enabled: true, port }])
  if (!on.ok) throw new Error(on.error)
  await expect(headerB).not.toContainText('sin conexión', { timeout: 30_000 })
  // Solo lo que faltaba desde el último `seq` visto (`afterSeq`), como salida normal: ni se repite ni se borra.
  await expect.poll(() => output(beforeCut), { timeout: 15_000 }).toContain('eco: durante el corte')
  expect(await output(beforeCut)).not.toContain('eco: hola remoto')
  let events = await receivedEvents(page)
  expect(events.some((e) => e.reset)).toBe(false)

  // ── Se para el anfitrión de B: A la ve sin conexión y atenuada ────────────────────────────────────────────
  await localB.close()
  await stopHost(envB.userData)
  await expect(headerB).toContainText('sin conexión', { timeout: 15_000 })
  await expect(spacesB.getByRole('button', { name: 'space-e2e' })).toBeDisabled()
  await expect(spacesB.getByRole('button', { name: 'space-e2e' })).toHaveClass(/text-dim/)

  // ── Vuelve: A reconecta sola. Ese agente ya no vive allí (es «de la última vez»): su terminal no se borra ─────
  await startB()
  await expect(headerB).not.toContainText('sin conexión', { timeout: 45_000 })
  await expect(spacesB.getByRole('button', { name: 'space-e2e' })).toBeEnabled()
  await expect
    .poll(
      async () =>
        (
          await page.evaluate((m) => (globalThis as unknown as Bridge).orquesta.machine(m).agents.history(), machineB)
        ).map((r) => r.id),
      { timeout: 15_000 }
    )
    .toContain(agentId)
  events = await receivedEvents(page)
  expect(events.some((e) => e.reset)).toBe(false)

  // ── Quitarla: fuera de «Tus máquinas» y de la columna; en B no se toca nada ─────────────────────────────────
  await page.getByRole('banner').getByRole('button', { name: 'Ajustes de la app' }).click()
  await settings.getByRole('button', { name: /^Máquinas/ }).click()
  await rowB.getByRole('button', { name: 'Quitar Torre B de la lista' }).click()
  const confirm = rowB.getByRole('alert')
  await expect(confirm).toContainText('¿Quitar «Torre B» de esta lista?')
  await confirm.getByRole('button', { name: 'Quitar', exact: true }).click()
  await expect(rowB).toHaveCount(0)
  await expect(yours.locator(':scope > li')).toHaveCount(1)
  await settings.getByRole('button', { name: 'Cerrar ajustes' }).click()
  await expect(headerB).toHaveCount(0)
  await expect(spacesB).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'space-e2e' })).toHaveCount(1)
  // B sigue escuchando y con su dispositivo: quitar no revoca nada allí.
  localB = await connectLocal(envB)
  const listen = await localB.invoke(HOST_LOCAL_INVOKE.listenGet, [])
  expect(listen.ok && listen.value.state.kind).toBe('listening')
})
