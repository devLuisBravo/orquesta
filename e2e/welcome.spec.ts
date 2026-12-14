// La bienvenida y Ajustes → General por la interfaz, con la `gh` falsa del perfil (instalada y sin sesión), el
// `claude` falso (con sesión) y el Tailscale falso:
// - Bienvenida a pantalla completa (sin columnas), en tres pasos: 1 · Tus IAs (Claude con sesión) → «Continuar» →
//   2 · la carpeta («Elegir carpeta», con el diálogo nativo sustituido) → «Continuar» → 3 · Listo, con GitHub ofrecido
//   ahí: «Conectar GitHub» → el código de la `gh` falsa → «Abrir GitHub» (apuntada en vez de abierta) → «Conectado como
//   @fake-user» → «Empezar» → Foco con «Tu primer agente».
// - General: el resumen (GitHub, cuentas de IA y máquinas) y las versiones de las herramientas falsas.
import { expect, test } from '@playwright/test'
import type { ElectronApplication } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanupEnvs, close, createEnv, launch, stopHosts } from './helpers'
import type { Env } from './helpers'
import { captureOpenedUrls, openedUrls, tailscaleEnv } from './remote-helpers'

let app: ElectronApplication | null = null

test.afterEach(async () => {
  if (app) await close(app)
  app = null
  await stopHosts()
  cleanupEnvs()
})

/** El perfil sin spaces: la primera vez, con la bienvenida. */
function withoutSpaces(env: Env): void {
  const file = join(env.userData, 'orquesta.json')
  const data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  writeFileSync(file, JSON.stringify({ ...data, spaces: [], activeSpaceId: null }))
}

test('bienvenida: tres pasos, elegir la carpeta, Conectar GitHub con el código de la gh falsa y Empezar', async () => {
  test.setTimeout(120_000)
  const env = createEnv()
  withoutSpaces(env)
  const launched = await launch(env, tailscaleEnv(env, 'fake-host'))
  app = launched.app
  const page = launched.page
  await captureOpenedUrls(app)
  // El diálogo nativo de «Elegir carpeta» elige el space del perfil.
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as typeof dialog.showOpenDialog
  }, env.spaceDir)

  // A pantalla completa: sin las columnas.
  await expect(page.getByRole('heading', { name: 'Bienvenido a Orquesta', exact: true })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Máquinas y spaces' })).toHaveCount(0)
  const steps = page.getByRole('list', { name: 'Pasos' })
  await expect(steps.getByRole('listitem')).toHaveCount(3)
  const stepButton = (name: string) => steps.getByRole('listitem', { name }).getByRole('button')
  await expect(stepButton('Tus IAs')).toHaveAttribute('aria-current', 'step')
  // Tailscale no es un paso: se pide al conectar otra máquina.
  await expect(steps.getByRole('listitem', { name: 'Tailscale' })).toHaveCount(0)

  // 1 · Ninguna IA es obligatoria: basta una con la sesión iniciada (aquí, la del `claude` falso). Grok sale también.
  const ais = page.getByRole('region', { name: 'Tus IAs' })
  const aiRows = ais.getByRole('list', { name: 'Tus IAs' })
  await expect(aiRows.getByRole('listitem', { name: 'Claude Code' })).toContainText('Sesión iniciada')
  await expect(aiRows.getByRole('listitem', { name: 'Grok' })).toBeVisible()
  await expect(page.getByText('Obligatorio', { exact: true })).toHaveCount(0)
  // La carpeta aún no se puede saltar.
  await expect(stepButton('Listo')).toBeDisabled()
  await ais.getByRole('button', { name: 'Continuar', exact: true }).click()

  // 2 · La carpeta: el paso queda hecho y la bienvenida sigue.
  const space = page.getByRole('region', { name: 'Tu primera carpeta de proyectos' })
  await expect(space.getByRole('button', { name: 'Continuar', exact: true })).toBeDisabled()
  await expect(space.getByText('Falta tu primer space', { exact: true })).toBeVisible()
  await space.getByRole('button', { name: 'Elegir carpeta', exact: true }).click()
  await expect(space.getByText('Hecho', { exact: true })).toBeVisible()
  await expect(space.getByText('space-e2e', { exact: true })).toBeVisible()
  await space.getByRole('button', { name: 'Continuar', exact: true }).click()

  // 3 · Listo, con GitHub opcional: sin sesión → «Conectar GitHub» → terminal y código → «Abrir GitHub» → conectado.
  const ready = page.getByRole('region', { name: 'Listo' })
  const start = ready.getByRole('button', { name: 'Empezar', exact: true })
  await expect(start).toBeEnabled()
  const github = ready.getByRole('region', { name: 'GitHub' })
  await expect(github.getByText('Recomendado', { exact: true })).toBeVisible()
  await github.getByRole('button', { name: 'Conectar GitHub', exact: true }).click()
  await expect(github.getByLabel('Código de GitHub')).toHaveText('FAKE-1234', { timeout: 30_000 })
  await expect(github.getByText('Iniciar sesión en GitHub · en curso', { exact: true })).toBeVisible()
  await github.getByRole('button', { name: /^Abrir GitHub/ }).click()
  await expect(github.getByText('Conectado como @fake-user', { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(github.getByText('Hecho', { exact: true })).toBeVisible()
  await expect(github.getByLabel('Código de GitHub')).toHaveCount(0)
  expect(await openedUrls(app)).toEqual(['https://github.com/login/device'])

  await start.click()
  await expect(page.getByRole('heading', { name: 'Bienvenido a Orquesta', exact: true })).toHaveCount(0)
  // Día 1: Foco, con la caja lista para lanzar el primer agente en el repo recién elegido.
  const focus = page.locator('[data-view="focus"]')
  await expect(focus.getByRole('heading', { name: 'Tu primer agente', exact: true })).toBeVisible()
  await expect(focus.getByLabel('Repo')).toContainText('repo-e2e')
  await expect(focus.getByRole('button', { name: 'Lanzar en repo-e2e' })).toBeVisible()
})

test('ajustes de la app: General, la primera, con el resumen y las versiones', async () => {
  const env = createEnv()
  const launched = await launch(env, tailscaleEnv(env, 'fake-host'))
  app = launched.app
  const page = launched.page

  await page.getByRole('banner').getByRole('button', { name: 'Ajustes de la app' }).click()
  const settings = page.getByRole('region', { name: 'Ajustes de la app' })
  // «General», la primera del menú y la que sale al abrir; sin «Perfil» ni alias.
  const nav = settings.getByRole('navigation', { name: 'Secciones de los ajustes de la app' })
  await expect(nav.getByRole('button').first()).toHaveText('General')
  await expect(nav.getByRole('button', { name: 'Perfil', exact: true })).toHaveCount(0)
  await expect(settings.getByRole('heading', { name: 'General', exact: true })).toBeVisible()
  await expect(settings.getByRole('textbox', { name: 'Alias' })).toHaveCount(0)

  // Arriba, GitHub de este equipo (sin sesión), las cuentas de IA y las máquinas, con sus enlaces.
  const summary = settings.getByRole('region', { name: 'Resumen' })
  await expect(summary.getByText('Sin conectar', { exact: true })).toBeVisible()
  await expect(summary.getByRole('button', { name: 'Conectar GitHub', exact: true })).toBeVisible()
  await expect(
    summary.getByRole('list', { name: 'Cuentas de IA' }).getByRole('listitem', { name: 'Principal' })
  ).toContainText('Conectada')
  await expect(summary.getByRole('list', { name: 'Máquinas' }).getByText('Este equipo', { exact: true })).toBeVisible()

  // Versiones: el `claude`, la `gh` y el Tailscale falsos.
  const version = (name: string) => settings.locator('dt', { hasText: name }).locator('xpath=following-sibling::dd[1]')
  await expect(version('Claude Code')).toHaveText('9.9.9')
  await expect(version('GitHub CLI')).toHaveText('2.106.1')
  await expect(version('Tailscale')).toHaveText('1.80.0')

  // «Ver cuentas» lleva a la sección.
  await summary.getByRole('button', { name: 'Ver cuentas', exact: true }).click()
  await expect(settings.getByRole('heading', { name: 'Cuentas de IA', exact: true })).toBeVisible()
})
