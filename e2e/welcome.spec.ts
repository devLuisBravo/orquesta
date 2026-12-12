// La bienvenida y Ajustes → Perfil por la interfaz, con la `gh` falsa del perfil (instalada y sin sesión), el
// `claude` falso (con sesión) y el Tailscale falso:
// - Bienvenida a pantalla completa (sin columnas) → «Conectar GitHub» → el código de la `gh` falsa → «Abrir GitHub»
//   (la página, apuntada en vez de abierta) → «Conectado como @fake-user» → «Elegir carpeta» (el diálogo nativo,
//   sustituido) no la cierra → «Empezar».
// - Perfil: el alias se guarda al salir del campo y se ve al volver a abrir los ajustes.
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

test('bienvenida: Conectar GitHub con el código de la gh falsa, elegir la carpeta y Empezar', async () => {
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
  const claude = steps.getByRole('listitem', { name: 'Claude Code' })
  const github = steps.getByRole('listitem', { name: 'GitHub' })
  const tailscale = steps.getByRole('listitem', { name: 'Tailscale' })
  const space = steps.getByRole('listitem', { name: 'Tu primer space' })
  await expect(claude.getByText('Obligatorio', { exact: true })).toBeVisible()
  await expect(claude.getByText('Hecho', { exact: true })).toBeVisible()
  await expect(tailscale.getByText('Hecho', { exact: true })).toBeVisible()
  const start = page.getByRole('button', { name: 'Empezar', exact: true })
  await expect(start).toBeDisabled()
  await expect(page.getByText('Falta tu primer space', { exact: true })).toBeVisible()

  // GitHub: sin sesión → «Conectar GitHub» → terminal y código → «Abrir GitHub» → conectado.
  await expect(github.getByText('Recomendado', { exact: true })).toBeVisible()
  await github.getByRole('button', { name: 'Conectar GitHub', exact: true }).click()
  await expect(github.getByLabel('Código de GitHub')).toHaveText('FAKE-1234', { timeout: 30_000 })
  await expect(github.getByText('Iniciar sesión en GitHub · en curso', { exact: true })).toBeVisible()
  await github.getByRole('button', { name: /^Abrir GitHub/ }).click()
  await expect(github.getByText('Conectado como @fake-user', { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(github.getByText('Hecho', { exact: true })).toBeVisible()
  await expect(github.getByLabel('Código de GitHub')).toHaveCount(0)
  expect(await openedUrls(app)).toEqual(['https://github.com/login/device'])

  // La carpeta: el paso queda hecho y la bienvenida sigue hasta «Empezar».
  await space.getByRole('button', { name: 'Elegir carpeta', exact: true }).click()
  await expect(space.getByText('Hecho', { exact: true })).toBeVisible()
  await expect(space.getByText('space-e2e', { exact: true })).toBeVisible()
  await expect(start).toBeEnabled()
  await start.click()
  await expect(page.getByRole('heading', { name: 'Bienvenido a Orquesta', exact: true })).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Máquinas y spaces' })).toBeVisible()
  await expect(page.getByRole('button', { name: /repo-e2e/ })).toBeVisible()
})

test('perfil: el alias se guarda y se ve al volver a abrir los ajustes', async () => {
  const env = createEnv()
  const launched = await launch(env, tailscaleEnv(env, 'fake-host'))
  app = launched.app
  const page = launched.page

  const gear = page.getByRole('banner').getByRole('button', { name: 'Ajustes de la app' })
  await gear.click()
  const settings = page.getByRole('dialog', { name: 'Ajustes de la app' })
  // «Perfil», la primera del menú.
  const nav = settings.getByRole('navigation', { name: 'Secciones de los ajustes de la app' })
  await expect(nav.getByRole('button').first()).toHaveText('Perfil')
  await nav.getByRole('button', { name: 'Perfil', exact: true }).click()
  await expect(settings.getByRole('heading', { name: 'Perfil', exact: true })).toBeVisible()

  // GitHub de este equipo (sin sesión), las cuentas y las máquinas, con sus enlaces.
  await expect(settings.getByText('Sin conectar', { exact: true })).toBeVisible()
  await expect(settings.getByRole('button', { name: 'Conectar GitHub', exact: true })).toBeVisible()
  await expect(
    settings.getByRole('list', { name: 'Cuentas de Claude' }).getByRole('listitem', { name: 'Principal' })
  ).toContainText('Conectada')
  await expect(settings.getByRole('list', { name: 'Máquinas' }).getByText('Este equipo', { exact: true })).toBeVisible()

  const alias = settings.getByRole('textbox', { name: 'Alias' })
  await expect(alias).toBeEnabled()
  await expect(alias).toHaveValue('')
  await alias.fill('  Luis  ')
  await alias.press('Enter')
  await expect
    .poll(() => (JSON.parse(readFileSync(join(env.userData, 'client.json'), 'utf8')) as { profile?: unknown }).profile)
    .toEqual({ alias: 'Luis' })

  await settings.getByRole('button', { name: 'Cerrar ajustes' }).click()
  await expect(settings).toBeHidden()
  await gear.click()
  await expect(settings.getByRole('heading', { name: 'Perfil', exact: true })).toBeVisible()
  await expect(settings.getByRole('textbox', { name: 'Alias' })).toHaveValue('Luis')

  // «Ver cuentas» lleva a la sección.
  await settings.getByRole('button', { name: 'Ver cuentas', exact: true }).click()
  await expect(settings.getByRole('heading', { name: 'Cuentas', exact: true })).toBeVisible()
})
