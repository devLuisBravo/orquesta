// Lo que se hace en otra máquina desde esta (paso 12), con dos perfiles en este PC: B es un anfitrión sin ventana que
// escucha por el Tailscale falso en 127.0.0.2 (otra dirección del loopback, como si fuera la suya de Tailscale) y A, con
// ventana, lo empareja con el asistente.
// - Cuentas de B: el inicio de sesión corre en la terminal de B, su URL se abre una vez en este equipo y el código que
//   se escribe en esa terminal deja la cuenta con sesión.
// - Explorador de carpetas de B: sin `.claude`, `AppData` ni la carpeta de datos de Orquesta; y «Añadir carpeta
//   existente…» en un space de B.
// - Avisos de B: notificación con «en {máquina}»; con B desconectada, ninguno.
// - Servidor de B que solo escucha en su localhost: no se abre y se explica `--host 0.0.0.0`; escuchando en su
//   dirección, se abre con ella.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { HOST_INVOKE, HOST_SEND } from '@shared/ipc'
import type { AgentInfo, DevServerInfo } from '@shared/types'
import type { MachineConnection } from '../src/main/client/machineConnection'
import {
  claudeLaunches,
  claudeLoginCodes,
  cleanupEnvs,
  close,
  createEnv,
  launch,
  stopHosts
} from './helpers'
import type { Env } from './helpers'
import {
  captureNotifications,
  captureOpenedUrls,
  closeLocalConnections,
  connectLocal,
  connectMachine,
  openedUrls,
  pairCodeOf,
  sentNotifications,
  startRemoteHost,
  tailscaleEnv
} from './remote-helpers'
import type { RemoteHost } from './remote-helpers'

/** La IP «de Tailscale» de B: otra del loopback, para que lo que solo escucha en 127.0.0.1 no se vea desde A. */
const B_IP = '127.0.0.2'
const B_NAME = 'Torre B'

let envA: Env
let envB: Env
let app: ElectronApplication | null = null

test.beforeEach(() => {
  envA = createEnv()
  envB = createEnv()
})

test.afterEach(async () => {
  await closeLocalConnections()
  if (app) await close(app)
  app = null
  await stopHosts()
  cleanupEnvs()
})

/** Repo git con un commit en `dir`. */
function gitRepo(dir: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'README.md'), '# externo\n')
  const git = (...args: string[]): void => {
    execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd: dir, stdio: 'ignore' })
  }
  git('init', '-q')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
}

/** B arrancado y A con ventana, ya emparejados (B se llama «Torre B» en A). */
async function pairedAB(extraEnvB: Record<string, string> = {}): Promise<{ page: Page; remote: RemoteHost }> {
  const remote = await startRemoteHost(envB, { name: 'torre-e2e', ip: B_IP, extraEnv: extraEnvB })
  const code = await pairCodeOf(envB)
  const launched = await launch(envA, tailscaleEnv(envA, 'portatil-a'))
  app = launched.app
  await captureOpenedUrls(app)
  await connectMachine(launched.page, { address: remote.address, code, name: B_NAME })
  return { page: launched.page, remote }
}

async function agentsOn(local: MachineConnection): Promise<AgentInfo[]> {
  const result = await local.invoke(HOST_INVOKE.agentsList, [])
  if (!result.ok) throw new Error(result.error)
  return result.value
}

async function serversOn(local: MachineConnection): Promise<DevServerInfo[]> {
  const result = await local.invoke(HOST_INVOKE.serversList, [])
  if (!result.ok) throw new Error(result.error)
  return result.value
}

test('otra máquina: iniciar sesión en una cuenta de allí, su explorador sin carpetas internas y añadir una carpeta existente', async () => {
  test.setTimeout(180_000)
  // En la carpeta personal de B: lo que el explorador no enseña nunca y un repo fuera de sus spaces.
  mkdirSync(join(envB.base, '.claude'))
  mkdirSync(join(envB.base, 'AppData', 'Roaming'), { recursive: true })
  gitRepo(join(envB.base, 'externo'))
  const { page } = await pairedAB({ FAKE_CLAUDE_LOGIN_URL: '1' })
  const spacesB = page.getByRole('list', { name: `Spaces de ${B_NAME}` })

  // ── Explorador de B: su carpeta personal sin `.claude`, `AppData` ni `userdata` (la de Orquesta) ───────────────
  await page.getByRole('button', { name: `Opciones de la máquina ${B_NAME}` }).click()
  await page.getByRole('menuitem', { name: 'Añadir space' }).click()
  const spaceBrowser = page.getByRole('dialog', { name: `Añadir space en «${B_NAME}»` })
  const spaceFolders = spaceBrowser.getByRole('list', { name: 'Carpetas' })
  await spaceFolders.getByRole('button', { name: /Carpeta personal/ }).click()
  await expect(spaceFolders.getByRole('button', { name: 'externo repo', exact: true })).toBeVisible()
  await expect(spaceFolders.getByRole('button', { name: 'space-e2e', exact: true })).toBeVisible()
  for (const hidden of ['.claude', 'AppData', 'userdata']) {
    await expect(spaceFolders.getByRole('button', { name: hidden, exact: true })).toHaveCount(0)
  }
  await spaceBrowser.getByRole('button', { name: 'Cancelar', exact: true }).click()
  await expect(spaceBrowser).toBeHidden()

  // ── «Añadir carpeta existente…» en el space de B: con su explorador, y queda en ese space ─────────────────────
  await spacesB.getByRole('button', { name: 'space-e2e', exact: true }).click()
  await page.getByRole('button', { name: /repo-e2e/ }).hover()
  await expect(page.getByRole('tooltip')).toContainText(envB.repoDir)
  await page.getByRole('button', { name: 'Añadir repositorio' }).click()
  await page.getByRole('menuitem', { name: 'Añadir carpeta existente…' }).click()
  const folderBrowser = page.getByRole('dialog', { name: `Añadir carpeta en «${B_NAME}»` })
  const folders = folderBrowser.getByRole('list', { name: 'Carpetas' })
  await folders.getByRole('button', { name: /Carpeta personal/ }).click()
  await folders.getByRole('button', { name: 'externo repo', exact: true }).click()
  await expect(folderBrowser.getByText('«externo» es un repo.', { exact: true })).toBeVisible()
  await folderBrowser.getByRole('button', { name: 'Añadir al space', exact: true }).click()
  await expect(folderBrowser).toBeHidden()
  const external = page.getByRole('button', { name: /^externo\b/ })
  await external.hover()
  await expect(page.getByRole('tooltip')).toContainText(join(envB.base, 'externo'))

  // ── Cuentas de B: añadir «Trabajo B»; el inicio de sesión es de B y su URL se abre aquí una vez ──────────────────
  await page.getByRole('banner').getByRole('button', { name: 'Ajustes de la app' }).click()
  const settings = page.getByRole('region', { name: 'Ajustes de la app' })
  await settings.getByRole('button', { name: /^Cuentas/ }).click()
  await settings.getByRole('radiogroup', { name: 'Máquina de las cuentas' }).getByRole('radio', { name: B_NAME }).click()
  await expect(settings.getByRole('list', { name: 'Tus cuentas' }).getByRole('listitem', { name: 'Principal' })).toBeVisible()
  await settings.getByRole('button', { name: 'Añadir cuenta' }).click()
  const wizard = page.getByRole('dialog', { name: `Añadir cuenta en «${B_NAME}»` })
  await wizard.getByRole('textbox', { name: /Nombre de la cuenta/ }).fill('Trabajo B')
  await wizard.getByRole('button', { name: 'Siguiente' }).click()
  await wizard.getByRole('button', { name: 'Iniciar sesión' }).click()
  await expect(wizard.getByText(`Terminal · ${B_NAME}`)).toBeVisible()
  // La URL que `claude` escribe en la terminal de B se abre en el navegador de este equipo.
  await expect
    .poll(() => openedUrls(app!), { timeout: 30_000 })
    .toEqual(['https://claude.ai/oauth/authorize?code=true&state=e2e'])
  await expect(wizard.getByRole('button', { name: 'Abrir en el navegador' })).toBeVisible()
  await expect(wizard.getByText('claude.ai', { exact: true })).toBeVisible()

  // El código de la página, en la terminal de B: la cuenta queda con sesión.
  await wizard.locator('.xterm-helper-textarea').focus()
  await page.keyboard.type('CODIGO-E2E')
  await page.keyboard.press('Enter')
  await expect.poll(() => claudeLoginCodes(envB), { timeout: 15_000 }).toEqual(['CODIGO-E2E'])
  expect(claudeLoginCodes(envA)).toEqual([])
  await wizard.getByRole('button', { name: 'Continuar' }).click({ timeout: 30_000 })
  await expect(wizard.locator('[data-account-result]')).toHaveText(
    `e2e@example.com · plan Pro · sesión iniciada en «${B_NAME}»`
  )
  await wizard.getByRole('button', { name: 'Listo' }).click()
  await expect(wizard).toHaveCount(0)
  await expect(settings.getByRole('listitem', { name: 'Trabajo B' }).getByText('Sesión iniciada')).toBeVisible()
  // Se abrió una sola vez.
  expect(await openedUrls(app!)).toEqual(['https://claude.ai/oauth/authorize?code=true&state=e2e'])
})

test('otra máquina: avisos «en Torre B» (ninguno desconectada) y su servidor que solo escucha en su localhost', async () => {
  test.setTimeout(180_000)
  // Servidor de desarrollo de B: escucha en 127.0.0.1 (lo de siempre: solo se ve desde B) y, con `listen-tailscale`,
  // también en la dirección de Tailscale de B con el mismo puerto (sin salir del loopback: ni 0.0.0.0 ni avisos del
  // cortafuegos). Deja en `bound` dónde escucha y después imprime su URL (de ahí saca B el puerto).
  writeFileSync(
    join(envB.repoDir, 'package.json'),
    JSON.stringify({ name: 'repo-e2e', version: '1.0.0', scripts: { dev: 'node server.js' } })
  )
  writeFileSync(
    join(envB.repoDir, 'server.js'),
    [
      "const http = require('node:http')",
      "const fs = require('node:fs')",
      "const handler = (_q, r) => r.end('ok')",
      'const local = http.createServer(handler)',
      "local.listen(0, '127.0.0.1', () => {",
      '  const port = local.address().port',
      '  const ready = (hosts) => {',
      "    fs.writeFileSync(__dirname + '/bound', hosts + ':' + port)",
      "    console.log('http://localhost:' + port)",
      '  }',
      "  if (!fs.existsSync(__dirname + '/listen-tailscale')) return ready('127.0.0.1')",
      `  http.createServer(handler).listen(port, '${B_IP}', () => ready('127.0.0.1,${B_IP}'))`,
      '})',
      ''
    ].join('\n')
  )
  const { page } = await pairedAB()
  await captureNotifications(app!)
  const localB = await connectLocal(envB)

  // Un agente en B.
  await page.getByRole('list', { name: `Spaces de ${B_NAME}` }).getByRole('button', { name: 'space-e2e', exact: true }).click()
  await page.getByRole('button', { name: /repo-e2e/ }).click()
  await page.getByRole('button', { name: 'Nuevo agente', exact: true }).last().click()
  await expect.poll(() => claudeLaunches(envB).length, { timeout: 30_000 }).toBe(1)
  await expect.poll(async () => (await agentsOn(localB)).length, { timeout: 15_000 }).toBe(1)
  const [agent] = await agentsOn(localB)
  const agentId = agent!.record.id
  const activity = async (): Promise<string | undefined> =>
    (await agentsOn(localB)).find((a) => a.record.id === agentId)?.runtime.activity

  // ── Te necesita en B: notificación aquí, con «en Torre B» ─────────────────────────────────────────────────────
  localB.send(HOST_SEND.agentWrite, [agentId, 'fake:needs\r'])
  await expect.poll(() => sentNotifications(app!), { timeout: 15_000 }).toHaveLength(1)
  const [first] = await sentNotifications(app!)
  expect(first!.title).toBe('«Agente 1» te necesita')
  expect(first!.body).toMatch(/^repo-e2e( · \S+)? · en Torre B$/)

  // ── Desconectada: lo que pasa en B no avisa aquí (ni al volver) ────────────────────────────────────────────────
  localB.send(HOST_SEND.agentWrite, [agentId, 'fake:working\r'])
  await expect.poll(activity, { timeout: 15_000 }).toBe('working')
  await page.getByRole('banner').getByRole('button', { name: 'Ajustes de la app' }).click()
  const settings = page.getByRole('region', { name: 'Ajustes de la app' })
  await settings.getByRole('button', { name: /^Máquinas/ }).click()
  const rowB = settings.getByRole('list', { name: 'Tus máquinas' }).getByRole('listitem', { name: B_NAME })
  const menuB = page.getByRole('menu', { name: `Acciones de ${B_NAME}` })
  await rowB.getByRole('button', { name: `Más acciones de ${B_NAME}` }).click()
  await menuB.getByRole('menuitem', { name: 'Desconectar' }).click()
  await expect(rowB.locator('[data-machine-status]')).toHaveText('Desconectada')
  localB.send(HOST_SEND.agentWrite, [agentId, 'fake:done fin\r'])
  await expect.poll(activity, { timeout: 15_000 }).toBe('done')
  await rowB.getByRole('button', { name: `Más acciones de ${B_NAME}` }).click()
  await menuB.getByRole('menuitem', { name: 'Reconectar' }).click()
  await expect(rowB.locator('[data-machine-status]')).toHaveText('Conectada', { timeout: 30_000 })
  await settings.getByRole('button', { name: 'Cerrar ajustes' }).click()
  // Otro aviso ya conectada: llega, y el «ha terminado» de mientras no llegó nunca.
  localB.send(HOST_SEND.agentWrite, [agentId, 'fake:needs\r'])
  await expect.poll(() => sentNotifications(app!), { timeout: 15_000 }).toHaveLength(2)
  expect((await sentNotifications(app!)).map((n) => n.title)).toEqual(['«Agente 1» te necesita', '«Agente 1» te necesita'])

  // ── Servidor de B que solo escucha en su localhost: no se abre y se dice cómo arrancarlo ───────────────────────
  // Dónde escucha ahora el servidor de B (`hosts:puerto` de su `bound`), cuando B ya lo da por arriba en ese puerto.
  const boundFile = join(envB.repoDir, 'bound')
  const listeningOnB = async (): Promise<string | null> => {
    const [server] = await serversOn(localB)
    if (server?.runtime.status !== 'up' || server.runtime.port === null) return null
    let bound: string
    try {
      bound = readFileSync(boundFile, 'utf8')
    } catch {
      return null
    }
    return bound.endsWith(`:${server.runtime.port}`) ? bound : null
  }
  const portOf = (bound: string | null): number => Number(bound?.split(':').pop())
  // Los botones del servidor, los de la pestaña «Servidor» de la derecha (los últimos): los de la cabecera de su panel
  // no ocupan sitio en un panel estrecho hasta pasar el ratón por ella.
  const open = page.getByRole('button', { name: 'Abrir', exact: true }).last()

  await page.getByRole('tab', { name: 'Servidor' }).click()
  await page.getByRole('button', { name: 'Levantar', exact: true }).click()
  await expect.poll(listeningOnB, { timeout: 30_000 }).toMatch(/^127\.0\.0\.1:\d+$/)
  const localPort = portOf(await listeningOnB())
  await expect(page.getByText(`:${localPort}`, { exact: true }).first()).toBeVisible({ timeout: 15_000 })
  await open.click()
  const notice = page.getByText(`No se puede abrir http://${B_IP}:${localPort} desde este equipo`)
  await expect(notice).toBeVisible({ timeout: 15_000 })
  await expect(notice).toContainText(`escucha solo en localhost de «${B_NAME}»`)
  await expect(notice).toContainText('Arráncalo con --host 0.0.0.0')
  expect(await openedUrls(app!)).toEqual([])

  // Escuchando también en su dirección de Tailscale, se abre con ella.
  await page.getByRole('button', { name: 'Cerrar aviso' }).click()
  await expect(notice).toBeHidden()
  writeFileSync(join(envB.repoDir, 'listen-tailscale'), '')
  await page.getByRole('button', { name: 'Reiniciar', exact: true }).last().click()
  await expect.poll(listeningOnB, { timeout: 30_000 }).toMatch(/^127\.0\.0\.1,127\.0\.0\.2:\d+$/)
  const tailscalePort = portOf(await listeningOnB())
  await expect(page.getByText(`:${tailscalePort}`, { exact: true }).first()).toBeVisible({ timeout: 15_000 })
  await expect(open).toBeEnabled({ timeout: 15_000 })
  await open.click()
  await expect.poll(() => openedUrls(app!), { timeout: 15_000 }).toEqual([`http://${B_IP}:${tailscalePort}`])
  await expect(notice).toBeHidden()

  await page.getByRole('button', { name: 'Parar', exact: true }).last().click()
  await expect.poll(async () => (await serversOn(localB))[0]?.runtime.status, { timeout: 20_000 }).toBe('stopped')
})
