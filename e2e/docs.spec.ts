// Docs (Ctrl+4): abrir la vista, crear carpeta y nota, editar con guardado automático, marcar una tarea (solo cambia
// su línea), recargar al cambiar el disco, conflicto con un cambio en disco mientras se edita y exportar a PDF.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanupEnvs, close, createEnv, launch, stopHosts } from './helpers'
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

const TAREAS = ['# Tareas', '', 'Ver [[decisiones]].', '', '- [ ] Revisar el scope', '- [ ] Probar en el portátil', '', '![logo](https://example.com/x.png)', ''].join('\n')

async function openDocs(page: Page): Promise<void> {
  await page.keyboard.press('Control+4')
  await expect(page.getByRole('radio', { name: /Docs/ })).toHaveAttribute('aria-checked', 'true')
  const nav = page.getByRole('navigation', { name: 'Docs' })
  await nav.getByRole('button', { name: /repo-e2e/ }).click()
  await expect(nav.getByRole('button', { name: 'tareas' })).toBeVisible()
}

test('Docs: carpeta y nota nuevas, editar y guardar, tarea, recarga, conflicto y PDF', async () => {
  const docs = join(env.repoDir, 'docs')
  mkdirSync(docs, { recursive: true })
  writeFileSync(join(docs, 'tareas.md'), TAREAS)
  writeFileSync(join(docs, 'decisiones.md'), '# Decisiones\n\nUsar Docs.\n')
  const launched = await launch(env, {}, { focus: true })
  app = launched.app
  const page = launched.page
  await openDocs(page)
  const nav = page.getByRole('navigation', { name: 'Docs' })

  // Leer: la casilla con forma, el enlace a otra nota y la imagen externa sin cargar.
  await nav.getByRole('button', { name: 'tareas' }).click()
  const prose = page.locator('.dx-prose')
  await expect(prose.getByRole('heading', { name: 'Tareas' })).toBeVisible()
  await expect(page.getByText('2 tareas abiertas')).toBeVisible()
  await expect(prose.getByText('Imagen externa')).toBeVisible()
  expect(await prose.locator('img[src^="http"]').count()).toBe(0)

  // Marcar una tarea: solo cambia su línea.
  await prose.getByRole('checkbox').first().click()
  await expect.poll(() => readFileSync(join(docs, 'tareas.md'), 'utf8')).toBe(TAREAS.replace('- [ ] Revisar', '- [x] Revisar'))
  await expect(page.getByText('1 tarea abierta')).toBeVisible()

  // Un cambio en disco (un agente) se recarga en su sitio.
  writeFileSync(join(docs, 'tareas.md'), `${TAREAS.replace('- [ ] Revisar', '- [x] Revisar')}- [ ] Nueva del agente\n`)
  await expect(prose.getByText('Nueva del agente')).toBeVisible({ timeout: 15_000 })

  // Enlace [[…]] dentro de la raíz.
  await prose.getByRole('link', { name: 'decisiones' }).click()
  await expect(prose.getByText('Usar Docs.')).toBeVisible()

  // Carpeta nueva.
  await nav.getByRole('button', { name: '+ Nueva carpeta' }).click()
  await nav.getByRole('textbox', { name: 'Nombre de la carpeta' }).fill('handoffs')
  await page.keyboard.press('Enter')
  await expect(nav.getByRole('button', { name: 'handoffs' })).toBeVisible()
  expect(existsSync(join(docs, 'handoffs'))).toBe(true)

  // Nota nueva: se abre para editar; guardado automático.
  await nav.getByRole('button', { name: '+ Nueva nota' }).click()
  await nav.getByRole('textbox', { name: 'Nombre de la nota' }).fill('Mi nota')
  await page.keyboard.press('Enter')
  const editor = page.getByRole('textbox', { name: 'Editar nota' })
  await expect(editor).toBeVisible()
  await editor.fill('# Hola\n\n- [ ] primera\n')
  await expect(page.locator('.dx-status', { hasText: 'Guardado' })).toBeVisible({ timeout: 10_000 })
  expect(readFileSync(join(docs, 'Mi nota.md'), 'utf8')).toBe('# Hola\n\n- [ ] primera\n')

  // Conflicto: escribo y, antes de que se guarde, el disco cambia.
  await editor.fill('# Hola\n\nlo mío\n')
  writeFileSync(join(docs, 'Mi nota.md'), '# Hola\n\ndel agente\n')
  await expect(page.getByText('Este archivo cambió en disco mientras lo editabas.')).toBeVisible({ timeout: 15_000 })
  expect(readFileSync(join(docs, 'Mi nota.md'), 'utf8')).toBe('# Hola\n\ndel agente\n')
  await page.getByRole('button', { name: 'Ver cambios' }).click()
  await expect(page.getByText('del agente').first()).toBeVisible()
  await page.getByRole('button', { name: 'Usar el del disco' }).click()
  await expect(editor).toHaveValue('# Hola\n\ndel agente\n')

  // Exportar a PDF (el diálogo «Guardar como…» devuelve una ruta del perfil temporal).
  const pdf = join(env.base, 'nota.pdf')
  await app.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: target })) as typeof dialog.showSaveDialog
  }, pdf)
  await page.getByRole('button', { name: 'Leer' }).click()
  await page.getByRole('button', { name: 'Exportar PDF' }).click()
  await expect(page.getByText('PDF guardado: nota.pdf')).toBeVisible({ timeout: 20_000 })
  expect(readFileSync(pdf).subarray(0, 5).toString('latin1')).toBe('%PDF-')
})
