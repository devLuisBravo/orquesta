// Foco: la pantalla de inicio. Arranca aquí, lanza un agente desde la caja (su tarea es el primer mensaje), responde
// un permiso y pasa al siguiente, «Para» con Ctrl+K, un borrador bloquea el cambio de destinatario y «+ Nuevo agente».
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentInfo } from '../src/shared/types'
import { claudeInputs, claudeLaunches, cleanupEnvs, close, createEnv, launch, stopHosts } from './helpers'
import type { Env } from './helpers'

let env: Env
let app: ElectronApplication | null = null

test.beforeEach(() => {
  env = createEnv()
})

test.afterEach(async () => {
  if (app) await close(app)
  app = null
  await stopHosts()
  cleanupEnvs()
})

type Bridge = {
  orquesta: {
    agents: {
      list(): Promise<AgentInfo[]>
      write(id: string, data: string): void
      launch(request: { projectPath: string; title: string; kind: 'claude'; worktree: boolean }): Promise<AgentInfo>
    }
  }
}

/** Decisiones que el `claude` falso anota tras cada `PermissionRequest`. */
function decisions(e: Env): { decision: { behavior: string } | null }[] {
  try {
    return readFileSync(e.claudeLog, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown)
      .filter((x): x is { decision: { behavior: string } | null } => x !== null && typeof x === 'object' && 'decision' in x)
  } catch {
    return []
  }
}

test('Foco: inicio, lanzar, permiso y siguiente, Para con Ctrl+K, borrador bloqueado y nuevo agente', async () => {
  const configDir = join(env.base, 'claude-config')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(join(configDir, '.fake-claude-session'), 'e2e')
  const launched = await launch(env, { CLAUDE_CONFIG_DIR: configDir }, { focus: true })
  app = launched.app
  const page: Page = launched.page
  const focus = page.locator('[data-view="focus"]')
  const composer = page.locator('#fx-ta')
  const agents = (): Promise<AgentInfo[]> => page.evaluate(() => (globalThis as unknown as Bridge).orquesta.agents.list())
  const idOf = async (title: string): Promise<string> => (await agents()).find((a) => a.record.title === title)!.record.id
  const write = (id: string, data: string): Promise<void> =>
    page.evaluate(([i, d]) => (globalThis as unknown as Bridge).orquesta.agents.write(i, d), [id, data] as const)

  // 1. Arranca en Foco, la primera vista de la barra de título; sin agentes, invita a lanzar el primero.
  await expect(focus).toBeVisible()
  await expect(page.getByRole('radio', { name: /Foco/ })).toHaveAttribute('aria-checked', 'true')
  await expect(focus.getByRole('heading', { name: 'Tu primer agente' })).toBeVisible()

  // 2. Sin nadie en la ficha, la caja lanza un agente en el repo; la tarea es su primer mensaje (Ctrl+Enter).
  await expect(focus.getByLabel('Repo')).toContainText('repo-e2e')
  await composer.fill('Arregla el login con GitHub')
  await expect(focus.getByRole('button', { name: 'Lanzar en repo-e2e' })).toBeEnabled()
  await composer.press('Control+Enter')
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBe(1)
  await expect.poll(() => claudeInputs(env), { timeout: 30_000 }).toContain('Arregla el login con GitHub')
  await expect(focus).toBeVisible()
  await expect(focus.locator('.fx-latest')).toContainText('Lanzado login-github')
  const first = await idOf('login-github')

  // 3. Un segundo agente (en el mismo repo) con un plan; el primero pide permiso: los dos a la cola.
  const repoPath = env.repoDir
  await page.evaluate(
    (p) => (globalThis as unknown as Bridge).orquesta.agents.launch({ projectPath: p, title: 'docs-sync', kind: 'claude', worktree: false }),
    repoPath
  )
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBe(2)
  const second = await idOf('docs-sync')
  await write(first, 'fake:permission Bash npm install left-pad\r')
  await expect(focus.locator('.fx-name')).toHaveText('login-github', { timeout: 15_000 })
  await expect(focus.getByText('¿Permitir esto?')).toBeVisible()
  await write(second, 'fake:plan\r')
  await expect(focus.locator('[data-pending]', { hasText: 'docs-sync' })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('radio', { name: /Foco/ })).toContainText('2')

  // 4. Permitir: el agente lo recibe y la ficha pasa al siguiente (el plan), con «Permitido a…» arriba.
  await focus.getByRole('button', { name: 'Permitir', exact: true }).click()
  await expect.poll(() => decisions(env).length, { timeout: 15_000 }).toBe(1)
  expect(decisions(env)[0]?.decision?.behavior).toBe('allow')
  await expect(focus.locator('.fx-name')).toHaveText('docs-sync')
  await expect(focus.getByText('¿Apruebas este plan?')).toBeVisible()
  await expect(focus.locator('.fx-latest')).toContainText('Permitido a login-github')
  // «Más» de «Hizo»: la línea de tiempo del turno, pedida al anfitrión.
  await focus.locator('.fx-sec').nth(1).getByRole('button', { name: 'Más' }).click()
  await expect(focus.getByLabel('Línea de tiempo del turno')).toBeVisible()

  // 5. «Para» con Ctrl+K: buscar y elegir otro agente lo pone en la ficha.
  await composer.click()
  await page.keyboard.press('Control+k')
  const search = focus.getByLabel('Buscar destinatario')
  await expect(search).toBeFocused()
  await expect(focus.getByText('Sin activar')).toBeVisible()
  await search.fill('login')
  await search.press('Enter')
  await expect(focus.locator('.fx-name')).toHaveText('login-github')
  await expect(focus.getByRole('button', { name: /Para: login-github/ })).toBeVisible()

  // 6. Con un borrador, cambiar de destinatario pide confirmar; «Seguir escribiendo» lo deja como estaba.
  await composer.fill('Usa fetch nativo y no añadas dependencias')
  await page.keyboard.press('Control+k')
  await focus.getByLabel('Buscar destinatario').fill('docs')
  await focus.getByLabel('Buscar destinatario').press('Enter')
  await expect(focus.getByText('Tienes un borrador para login-github.')).toBeVisible()
  await focus.getByRole('button', { name: 'Seguir escribiendo' }).click()
  await expect(focus.locator('.fx-name')).toHaveText('login-github')
  await expect(composer).toHaveValue('Usa fetch nativo y no añadas dependencias')
  // Enviarlo lo teclea en su terminal (fuera de la cola: «Enviar a…»).
  await composer.press('Control+Enter')
  await expect.poll(() => claudeInputs(env), { timeout: 15_000 }).toContain('Usa fetch nativo y no añadas dependencias')
  await expect(composer).toHaveValue('')

  // 7. «+ Nuevo agente»: fichas del repo y la tarea como primer mensaje.
  await focus.getByRole('button', { name: 'Nuevo agente', exact: true }).click()
  await expect(focus.getByLabel('Rama')).toBeVisible()
  await composer.fill('Revisa los textos de la portada')
  await expect(focus.getByRole('button', { name: 'Lanzar en repo-e2e' })).toBeEnabled()
  await composer.press('Control+Enter')
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBe(3)
  await expect.poll(() => claudeInputs(env), { timeout: 30_000 }).toContain('Revisa los textos de la portada')
  await expect(focus).toBeVisible()

  // 8. Ctrl+3 baja a Terminales y Ctrl+1 vuelve a Foco.
  await page.keyboard.press('Control+3')
  await expect(focus).toHaveCount(0)
  await page.keyboard.press('Control+1')
  await expect(focus).toBeVisible()
})
