// Grok Build como segundo proveedor, con un `grok` falso (e2e/fixtures/fake-grok): cuenta, lanzamiento, confianza en la
// carpeta, estados por hooks, salida con Ctrl+Q ×2 y reanudar. Nunca se usa el `grok` real ni el `~/.grok` real.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentInfo } from '../src/shared/types'
import {
  claudeLaunches,
  cleanupEnvs,
  close,
  createEnv,
  grokHooksSent,
  grokInputs,
  grokLaunches,
  launch,
  selectProject,
  stopHost,
  stopHosts
} from './helpers'
import type { Env } from './helpers'

let env: Env
let app: ElectronApplication | null = null

test.beforeEach(() => {
  env = createEnv()
})

test.afterEach(async () => {
  if (app) await close(app)
  app = null
  // Cerrar la ventana no para el anfitrión: fuera él y sus agentes antes de borrar el perfil.
  await stopHosts()
  cleanupEnvs()
})

type Bridge = {
  orquesta: { agents: { list(): Promise<AgentInfo[]>; write(id: string, data: string): void } }
}

const ACCOUNT_NAME = 'Grokito'

async function start(extraEnv: Record<string, string> = {}): Promise<Page> {
  // Con claude falso de sesión propia: no se leen los ajustes ni la cuenta reales del usuario.
  const launched = await launch(env, extraEnv)
  app = launched.app
  return launched.page
}

function savedAccounts(e: Env): { id: string; name: string; provider: string; configDir: string | null }[] {
  try {
    const data = JSON.parse(readFileSync(join(e.userData, 'orquesta.json'), 'utf8')) as {
      accounts?: { id: string; name: string; provider: string; configDir: string | null }[]
    }
    return data.accounts ?? []
  } catch {
    return []
  }
}

/** Ajustes → Cuentas de IA → «Añadir cuenta» → Grok, hasta «Listo». Devuelve el diálogo de ajustes ya cerrado. */
async function addGrokAccount(page: Page): Promise<void> {
  await page.getByRole('region', { name: 'Cuentas' }).getByRole('button', { name: 'Cuentas', exact: true }).click()
  const settings = page.getByRole('region', { name: 'Ajustes de la app' })
  await settings.getByRole('button', { name: 'Añadir cuenta' }).click()
  const wizard = page.getByRole('dialog', { name: 'Añadir cuenta' })
  // Paso 1: el asistente pide la IA.
  const choice = wizard.getByRole('radiogroup', { name: 'IA de la cuenta' })
  await expect(choice).toBeVisible()
  await choice.getByRole('radio', { name: /Grok/ }).check()
  await wizard.getByRole('textbox', { name: /Nombre de la cuenta/ }).fill(ACCOUNT_NAME)
  await wizard.getByRole('button', { name: 'Siguiente' }).click()
  // Paso 2: el código del dispositivo.
  await expect(wizard.getByText('Orquesta no ve tu contraseña: el inicio de sesión lo hace Grok.')).toBeVisible()
  await wizard.getByRole('button', { name: 'Iniciar sesión' }).click()
  await expect(wizard.locator('[data-device-login]')).toContainText('FAKE-1234', { timeout: 30_000 })
  // Paso 3: sesión iniciada.
  await wizard.getByRole('button', { name: 'Continuar' }).click({ timeout: 30_000 })
  await expect(wizard.locator('[data-account-result]')).toContainText('sesión iniciada en este equipo')
  await wizard.getByRole('button', { name: 'Listo' }).click()
  await expect(wizard).toHaveCount(0)
  await expect(settings.getByRole('listitem', { name: ACCOUNT_NAME }).getByText('Sesión iniciada')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
}

/** «Nuevo agente con opciones…» con la cuenta de Grok elegida. Devuelve el id del agente. */
async function launchGrokAgent(page: Page): Promise<string> {
  await selectProject(page)
  await page.getByRole('button', { name: 'Nuevo agente con opciones…' }).last().click()
  const dialog = page.getByRole('dialog', { name: 'Nuevo agente' })
  const account = savedAccounts(env).find((a) => a.name === ACCOUNT_NAME)!
  await dialog.getByRole('combobox', { name: 'Cuenta', exact: true }).click()
  await page.getByRole('listbox', { name: 'Cuenta' }).getByRole('option', { name: new RegExp(account.name) }).click()
  await dialog.getByRole('button', { name: 'Lanzar' }).click()
  await expect.poll(() => grokLaunches(env).length, { timeout: 30_000 }).toBeGreaterThan(0)
  return firstAgentId(page)
}

const agents = (page: Page): Promise<AgentInfo[]> =>
  page.evaluate(() => (globalThis as unknown as Bridge).orquesta.agents.list())

async function firstAgentId(page: Page): Promise<string> {
  await expect.poll(async () => (await agents(page)).length, { timeout: 15_000 }).toBe(1)
  return (await agents(page))[0]!.record.id
}

const write = (page: Page, id: string, data: string): Promise<void> =>
  page.evaluate(([agentId, d]) => (globalThis as unknown as Bridge).orquesta.agents.write(agentId, d), [id, data] as const)

/** Responde `y` a la pregunta de confianza escribiendo en la terminal del agente (no por la API). */
async function trustFolder(page: Page): Promise<void> {
  await page.locator('.xterm-helper-textarea').first().focus()
  await page.keyboard.type('y')
  await expect.poll(() => existsSync(trustedFile()), { timeout: 15_000 }).toBe(true)
}

function accountDir(): string {
  return savedAccounts(env).find((a) => a.name === ACCOUNT_NAME)!.configDir!
}
function trustedFile(): string {
  return join(accountDir(), 'trusted_folders.toml')
}

/** Cambia a la vista Agentes y devuelve la tarjeta del agente. */
async function agentCard(page: Page): Promise<Locator> {
  await page.getByRole('banner').getByRole('radio', { name: /Agentes/ }).click()
  const card = page.locator('[data-center="agents"] [data-card]').filter({ hasText: 'Agente 1' })
  await expect(card).toHaveCount(1)
  return card
}

test('1. cuenta de Grok: el asistente pide la IA, enseña el código y termina con la sesión iniciada', async () => {
  const page = await start()
  await addGrokAccount(page)
  const account = savedAccounts(env).find((a) => a.name === ACCOUNT_NAME)
  expect(account?.provider).toBe('grok')
  // La carpeta de la cuenta está en el userData de la prueba, nunca en `~/.grok`.
  expect(account?.configDir?.startsWith(env.userData)).toBe(true)
  expect(existsSync(join(account!.configDir!, '.fake-grok-session'))).toBe(true)
})

test('2. agente de Grok: -s <id>, sin los valores de Claude, GROK_HOME de la cuenta y telemetría apagada', async () => {
  const page = await start()
  await addGrokAccount(page)
  const agentId = await launchGrokAgent(page)
  const launch = grokLaunches(env)[0]!
  expect(launch.args.slice(0, 2)).toEqual(['-s', agentId])
  expect(launch.args).not.toContain('-m')
  expect(launch.args).not.toContain('--effort')
  expect(launch.args).not.toContain('opus')
  expect(launch.args).not.toContain('high')
  expect(launch.args).not.toContain('--session-id')
  expect(launch.env.GROK_HOME).toBe(accountDir())
  expect(launch.env.GROK_HOME?.startsWith(env.userData)).toBe(true)
  expect(launch.env.DISABLE_TELEMETRY).toBe('1')
  expect(launch.env.ORQUESTA_AGENT_ID).toBe(agentId)
  // Los hooks de Orquesta quedaron en la carpeta de la cuenta.
  expect(readFileSync(join(accountDir(), 'hooks', 'orquesta.json'), 'utf8')).toContain('${ORQUESTA_AGENT_ID}')
  // Solo se lanzó el `grok` falso: ningún `claude`.
  expect(claudeLaunches(env)).toHaveLength(0)
})

test('3. confianza: sin responder y con la carpeta sin confiar, no hay hooks; con `y` se guarda y llegan', async () => {
  const page = await start()
  await addGrokAccount(page)
  const agentId = await launchGrokAgent(page)
  // Antes de confiar nadie ha mandado hooks ni se ha guardado nada.
  expect(existsSync(trustedFile())).toBe(false)
  await page.waitForTimeout(2000)
  expect(grokHooksSent(env)).toEqual([])
  expect((await agents(page))[0]!.runtime.activity).toBe('idle')
  // Con `y` en la terminal: se guarda la confianza y empiezan a llegar los hooks.
  await trustFolder(page)
  expect(readFileSync(trustedFile(), 'utf8')).toContain('trusted = true')
  await expect.poll(() => grokHooksSent(env), { timeout: 15_000 }).toContain('SessionStart')
  const card = await agentCard(page)
  await write(page, agentId, 'fake:working\r')
  await expect(card).toContainText('Trabajando')
})

test('4. estados por hooks: Trabajando, Te necesita (sin Aceptar/Rechazar), Listo con resumen y Ctrl+Q ×2', async () => {
  const page = await start()
  await addGrokAccount(page)
  const agentId = await launchGrokAgent(page)
  await trustFolder(page)
  const card = await agentCard(page)

  await write(page, agentId, 'fake:working\r')
  await expect(card).toContainText('Trabajando')

  // Te necesita: se responde en la terminal (Grok no retiene el permiso).
  await write(page, agentId, 'fake:needs\r')
  await expect(card).toContainText('Te necesita')
  await card.click()
  const pop = page.getByRole('dialog', { name: 'Agente Agente 1' })
  await expect(pop).toBeVisible()
  const needs = pop.getByRole('region', { name: 'Te necesita' })
  await expect(needs.getByRole('button', { name: 'Responder en la terminal' })).toBeVisible()
  await expect(pop.getByRole('button', { name: /^Aceptar|^Rechazar/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(pop).toHaveCount(0)

  // Listo, con el resumen del `Stop`.
  await write(page, agentId, 'fake:done Resumen: tests en verde y PR listo\r')
  await expect(card).toContainText('Listo')
  await card.click()
  await expect(pop).toContainText('tests en verde y PR listo')
  await page.keyboard.press('Escape')

  // Trabajando otra vez y Ctrl+Q dos veces: el `Stop` de `shutdown` no lo marca como Listo.
  await write(page, agentId, 'fake:working\r')
  await expect(card).toContainText('Trabajando')
  await write(page, agentId, '\x11\x11')
  await expect
    .poll(async () => (await agents(page))[0]!.runtime.status, { timeout: 20_000 })
    .not.toBe('running')
  await page.waitForTimeout(1000)
  const runtime = (await agents(page))[0]!.runtime
  expect(runtime.activity).not.toBe('done')
  // Cerrado, su tarjeta (si sigue en la vista) no dice «Listo».
  await expect(card.filter({ hasText: 'Listo' })).toHaveCount(0)
  expect(grokHooksSent(env).slice(-2)).toEqual(['SessionEnd', 'Stop'])
})

test('5. reanudar: -r con el mismo id', async () => {
  let page = await start()
  await addGrokAccount(page)
  const agentId = await launchGrokAgent(page)
  await trustFolder(page)
  // Cierra con el agente vivo, para el anfitrión y vuelve a abrir con el mismo perfil.
  await close(app!)
  app = null
  await stopHost(env.userData)
  page = await start()
  await selectProject(page)
  await expect(page.getByText('Agente 1', { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: /Reanudar/ }).first().click()
  await expect.poll(() => grokLaunches(env).length, { timeout: 30_000 }).toBe(2)
  const second = grokLaunches(env)[1]!
  expect(second.args.slice(0, 2)).toEqual(['-r', agentId])
  expect(second.args).not.toContain('-s')
  expect(second.env.GROK_HOME).toBe(accountDir())
  expect(grokInputs(env)).toEqual([])
})

test('6. regresión: un agente de una cuenta de Claude sigue lanzando `claude`', async () => {
  const page = await start()
  await addGrokAccount(page)
  // El agente con un clic usa la cuenta global (la principal de Claude): no `grok`.
  await selectProject(page)
  await page.getByRole('button', { name: 'Nuevo agente', exact: true }).last().click()
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBeGreaterThan(0)
  expect(claudeLaunches(env)[0]).toContain('--session-id')
  expect(grokLaunches(env)).toHaveLength(0)
})

test('7. agentes que se coordinan: el MCP de Orquesta en el config.toml de la cuenta, --allow y sus herramientas', async () => {
  // Encendido en el equipo antes de arrancar.
  const file = join(env.userData, 'orquesta.json')
  const data = JSON.parse(readFileSync(file, 'utf8')) as { settings: Record<string, unknown> }
  data.settings['agentDefaults'] = { linksEnabled: true }
  writeFileSync(file, JSON.stringify(data))
  const page = await start()
  await addGrokAccount(page)
  const agentId = await launchGrokAgent(page)
  await trustFolder(page)
  const launch = grokLaunches(env)[0]!
  expect(launch.args).toContain('--allow')
  expect(launch.args[launch.args.indexOf('--allow') + 1]).toBe('MCPTool(orquesta__*)')
  // Sin secretos en el archivo: el puerto y el token, por variables.
  const toml = readFileSync(join(accountDir(), 'config.toml'), 'utf8')
  expect(toml).toContain('[mcp_servers.orquesta]\nurl = "http://127.0.0.1:${ORQUESTA_MCP_PORT}/mcp"\nbearer_token_env_var = "ORQUESTA_MCP_TOKEN"')
  const mcp = (): { tool: string; result?: unknown }[] =>
    readFileSync(env.grokLog, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { mcp?: { tool: string; result?: unknown } })
      .flatMap((x) => (x.mcp ? [x.mcp] : []))
  await write(page, agentId, 'fake:mcp list\r')
  await expect.poll(() => mcp()[0]?.result, { timeout: 30_000 }).toEqual(['agents', 'agent_send', 'agent_new', 'agent_wait'])
  await write(page, agentId, 'fake:mcp agents\r')
  await expect.poll(() => mcp()[1]?.result, { timeout: 30_000 }).toEqual({ agents: [] })
})
