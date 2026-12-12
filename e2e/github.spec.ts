// GitHub en el anfitrión de este equipo, solo por la API de la ventana (`window.orquesta`), sin interfaz: siempre con
// la `gh` y la winget falsas del perfil (`ORQUESTA_GH_CLI`, `ORQUESTA_WINGET_CLI`, ver `createEnv`), nunca la `gh`
// real ni la cuenta del usuario.
// - Sin sesión: `gh-login` en una terminal auxiliar, `github:device` con el código y la página, la página se abre en
//   el navegador de este equipo (solo https de github.com), Enter a su terminal y `github:changed` con la sesión. La
//   `gh` falsa ejecuta el `GH_BROWSER` que le pone el anfitrión (no abre nada en el anfitrión).
// - No instalada: `install-gh` con la winget falsa y `github:changed` con GitHub CLI instalada.
// - El alias del perfil (`client.json` del visor).
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OrquestaApi } from '@shared/ipc'
import type { GithubDeviceEvent, GithubStatus } from '@shared/github'
import { cleanupEnvs, close, createEnv, launch, readGhState, stopHosts } from './helpers'
import type { CreateEnvOptions, Env } from './helpers'
import { captureOpenedUrls, openedUrls } from './remote-helpers'

type Bridge = {
  orquesta: OrquestaApi
  e2eGithub?: { devices: GithubDeviceEvent[]; changed: GithubStatus[] }
}

let env: Env
let app: ElectronApplication | null = null

test.afterEach(async () => {
  if (app) await close(app)
  app = null
  await stopHosts()
  cleanupEnvs()
})

async function start(options: CreateEnvOptions = {}): Promise<Page> {
  env = createEnv([], options)
  const launched = await launch(env)
  app = launched.app
  await captureOpenedUrls(app)
  const page = launched.page
  // Desde ya, los eventos de GitHub de esta máquina se apuntan en la ventana.
  await page.evaluate(() => {
    const g = globalThis as unknown as Bridge
    const seen: NonNullable<Bridge['e2eGithub']> = { devices: [], changed: [] }
    g.e2eGithub = seen
    g.orquesta.github.onDevice((event) => seen.devices.push(event))
    g.orquesta.github.onChanged((status) => seen.changed.push(status))
  })
  return page
}

function seen(page: Page): Promise<NonNullable<Bridge['e2eGithub']>> {
  return page.evaluate(() => structuredClone((globalThis as unknown as Bridge).e2eGithub!))
}

test('GitHub: sin sesión → «Iniciar sesión» con el código de la gh falsa → Enter → con sesión', async () => {
  test.setTimeout(90_000)
  const page = await start()
  const status = await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.github.status())
  expect(status).toEqual({
    installed: true,
    version: '2.106.1',
    loggedIn: false,
    host: 'github.com',
    problem: 'not-logged-in',
    message: 'GitHub CLI no tiene ninguna sesión de github.com.'
  })
  expect(await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.github.tasks())).toEqual({
    install: null,
    login: null,
    device: null
  })

  // La API de cualquier máquina (la de esta, por su id) da lo mismo.
  const viaMachine = await page.evaluate(async () => {
    const o = (globalThis as unknown as Bridge).orquesta
    const [local] = await o.machines.list()
    return o.machine(local!.machineId).github.status({ refresh: true })
  })
  expect(viaMachine).toEqual(status)

  // «Iniciar sesión»: una tarea de la bienvenida, en su terminal.
  const info = await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.setup.run('gh-login', 100, 14))
  expect(info).toMatchObject({ task: 'gh-login', status: 'running', exitCode: null })
  const device = { taskId: info.id, code: 'FAKE-1234', url: 'https://github.com/login/device' }
  await expect.poll(async () => (await seen(page)).devices.at(-1), { timeout: 30_000 }).toEqual(device)
  expect(await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.github.tasks())).toMatchObject({
    login: { id: info.id, task: 'gh-login', status: 'running' },
    device
  })
  // El código también está en su terminal (lo que pinta la interfaz).
  const buffer = await page.evaluate((id) => (globalThis as unknown as Bridge).orquesta.procs.getBuffer(id), info.id)
  expect(JSON.stringify(buffer)).toContain('FAKE-1234')

  // «Abrir GitHub»: la página, en el navegador de este equipo; otra que no sea https de github.com, ni se abre.
  await page.evaluate((url) => (globalThis as unknown as Bridge).orquesta.github.openDevice(url), device.url)
  const rejected = await page.evaluate(async () => {
    try {
      await (globalThis as unknown as Bridge).orquesta.github.openDevice('https://github.com.evil.example/login/device')
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  })
  expect(rejected).toMatch(/^Datos no válidos/)
  expect(await openedUrls(app!)).toEqual(['https://github.com/login/device'])

  // …y Enter a la terminal de la tarea: la gh falsa sigue y deja la sesión.
  await page.evaluate((id) => (globalThis as unknown as Bridge).orquesta.procs.write(id, '\r'), info.id)
  await expect
    .poll(async () => (await seen(page)).changed.at(-1), { timeout: 30_000 })
    .toEqual({ installed: true, version: '2.106.1', loggedIn: true, login: 'fake-user', source: 'keyring', host: 'github.com' })
  expect((await seen(page)).changed).toHaveLength(1)
  expect(await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.github.status())).toMatchObject({
    loggedIn: true,
    login: 'fake-user'
  })
  const tasks = await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.github.tasks())
  expect(tasks).toEqual({ install: null, login: { ...info, status: 'exited', exitCode: 0 }, device: null })

  // Lo que vio la gh falsa: sus flags, sin telemetría y un `GH_BROWSER` que se ejecutó sin abrir nada (sale con 0).
  const state = readGhState(env)
  expect(state).toMatchObject({
    login: 'fake-user',
    loginCount: 1,
    loginArgs: ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web'],
    loginTelemetry: '0'
  })
  expect(state['browser']).toMatchObject({ status: 0 })
  expect((state['browser'] as { launcher: string }).launcher).toMatch(/^".+" -e 0$/)
  // Solo se abrió una vez, aquí.
  expect(await openedUrls(app!)).toEqual(['https://github.com/login/device'])
  // Nada de la tarea en el log del anfitrión que pueda llevar credenciales.
  const hostLog = readFileSync(join(env.userData, 'logs', 'host.log'), 'utf8')
  expect(hostLog).not.toContain('FAKE-1234')
})

test('GitHub: no instalada → «Instalar» con la winget falsa → instalada (y sin sesión)', async () => {
  test.setTimeout(90_000)
  const page = await start({ github: { installed: false } })
  expect(await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.github.status())).toEqual({
    installed: false,
    loggedIn: false,
    host: 'github.com',
    problem: 'not-installed',
    message: 'No se encontró GitHub CLI (gh) en esta máquina.'
  })
  // Sin gh, iniciar sesión no lanza nada.
  const noGh = await page.evaluate(async () => {
    try {
      await (globalThis as unknown as Bridge).orquesta.setup.run('gh-login', 100, 14)
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  })
  expect(noGh).toBe('No se encontró GitHub CLI (gh) en esta máquina: instálala primero.')

  const info = await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.setup.run('install-gh', 100, 14))
  expect(info).toMatchObject({ task: 'install-gh', status: 'running' })
  await expect
    .poll(async () => (await seen(page)).changed.at(-1), { timeout: 30_000 })
    .toEqual({
      installed: true,
      version: '2.106.1',
      loggedIn: false,
      host: 'github.com',
      problem: 'not-logged-in',
      message: 'GitHub CLI no tiene ninguna sesión de github.com.'
    })
  const buffer = await page.evaluate((id) => (globalThis as unknown as Bridge).orquesta.procs.getBuffer(id), info.id)
  expect(JSON.stringify(buffer)).toContain('Instalado correctamente')
  expect(await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.github.tasks())).toMatchObject({
    install: { id: info.id, status: 'exited', exitCode: 0 },
    login: null
  })
})

test('perfil: el alias se guarda en client.json (recortado) y se quita', async () => {
  const page = await start()
  expect(await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.profile.get())).toEqual({ alias: null })
  expect(await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.profile.set('  Luis  '))).toEqual({ alias: 'Luis' })
  const tooLong = await page.evaluate(async () => {
    try {
      await (globalThis as unknown as Bridge).orquesta.profile.set('x'.repeat(41))
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  })
  expect(tooLong).toMatch(/demasiado largo/)
  expect(await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.profile.get())).toEqual({ alias: 'Luis' })
  await expect
    .poll(() => (JSON.parse(readFileSync(join(env.userData, 'client.json'), 'utf8')) as { profile?: unknown }).profile)
    .toEqual({ alias: 'Luis' })
  expect(await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.profile.set(null))).toEqual({ alias: null })
})
