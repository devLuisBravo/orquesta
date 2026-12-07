// Tests e2e de Orquesta con un `claude` falso (e2e/fixtures/fake-claude).
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { claudeInputs, claudeLaunches, cleanupEnvs, close, createEnv, launch, selectProject } from './helpers'
import type { Env, SeedAgent } from './helpers'

let env: Env
let app: ElectronApplication | null = null

test.beforeEach(() => {
  env = createEnv()
})

test.afterEach(async () => {
  if (app) await close(app)
  app = null
  cleanupEnvs()
})

async function start(): Promise<Page> {
  const launched = await launch(env)
  app = launched.app
  return launched.page
}

/** Cierra la app y la vuelve a abrir con el mismo perfil. */
async function restart(): Promise<Page> {
  await close(app!)
  app = null
  return start()
}

/** Perfil nuevo con un agente dormido sembrado. */
function seedSleeping(agent: SeedAgent): void {
  env = createEnv([agent])
}

test('1. distribución de la interfaz', async () => {
  const page = await start()
  const space = page.getByRole('button', { name: 'space-e2e' })
  await expect(space).toBeVisible()
  await expect(space.locator('svg')).toBeVisible()
  await expect(page.getByRole('button', { name: /repo-e2e/ })).toBeVisible()
  await selectProject(page)
  for (const name of ['Agentes', 'Servidor', 'Ajustes']) {
    await expect(page.getByRole('tab', { name })).toBeVisible()
  }
})

test('2. agente con un clic', async () => {
  const page = await start()
  await selectProject(page)
  await page.getByRole('button', { name: 'Nuevo agente', exact: true }).last().click()
  await expect(page.getByText('Agente 1', { exact: true }).first()).toBeVisible()
  // xterm 6 pinta en canvas: los argumentos se leen del registro del `claude` falso.
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBeGreaterThan(0)
  expect(claudeLaunches(env)[0]).toContain('--session-id')
})

test('3. renombrar un agente', async () => {
  const page = await start()
  await selectProject(page)
  await page.getByRole('button', { name: 'Nuevo agente', exact: true }).last().click()
  // El título del panel del centro (clic para renombrar).
  await page.getByRole('main').getByText('Agente 1', { exact: true }).click()
  const input = page.getByRole('textbox', { name: 'Nuevo título del agente' })
  await input.fill('Revisor')
  await input.press('Enter')
  await expect(page.getByText('Revisor', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('Agente 1', { exact: true }).first()).toHaveCount(0)
})

test('4. dormir y reanudar', async () => {
  let page = await start()
  await selectProject(page)
  await page.getByRole('button', { name: 'Nuevo agente', exact: true }).last().click()
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBe(1)
  const first = claudeLaunches(env)[0]
  expect(first).toContain('--session-id')
  const sessionId = first[first.indexOf('--session-id') + 1]

  // Cierra con el agente vivo y relanza con el mismo perfil.
  page = await restart()
  await selectProject(page)
  await expect(page.getByText('Agente 1', { exact: true }).first()).toBeVisible()
  await expect(page.getByText(/de la última vez/i).first()).toBeVisible()
  await page.getByRole('button', { name: /Reanudar/ }).first().click()
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBe(2)
  const second = claudeLaunches(env)[1]
  expect(second).toContain('--resume')
  expect(second[second.indexOf('--resume') + 1]).toBe(sessionId)
  expect(second).not.toContain('--session-id')
})

test('5. eliminar un dormido', async () => {
  seedSleeping({ id: randomUUID(), title: 'Dormido' })
  let page = await start()
  await selectProject(page)
  await expect(page.getByText('Dormido', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Eliminar', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Eliminar "Dormido"' })
  await expect(dialog.getByText(/Su conversación sigue en Claude Code/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Eliminar', exact: true }).click()
  await expect(page.getByText('Dormido', { exact: true })).toHaveCount(0)
  // No vuelve al reiniciar: se olvidó, no solo se archivó.
  page = await restart()
  await selectProject(page)
  await expect(page.getByText('Dormido', { exact: true })).toHaveCount(0)
})

test('6. ajustes: guardar CLAUDE.md con diff', async () => {
  const page = await start()
  await selectProject(page)
  await page.getByRole('tab', { name: 'Ajustes' }).click()
  await page.getByRole('button', { name: /^CLAUDE\.md/ }).click()
  await page.getByRole('textbox', { name: /Contenido de/ }).fill('Responde siempre en español.')
  await page.getByRole('button', { name: 'Guardar…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Guardar', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect
    .poll(() => {
      try {
        return readFileSync(join(env.repoDir, 'CLAUDE.md'), 'utf8')
      } catch {
        return ''
      }
    })
    .toContain('Responde siempre en español.')
})

test('7. servidor con un clic', async () => {
  writeFileSync(
    join(env.repoDir, 'package.json'),
    JSON.stringify({ name: 'repo-e2e', version: '1.0.0', scripts: { dev: 'node server.js' } })
  )
  // Escucha en un puerto libre (o el de PORT), imprime su URL y deja su PID en server.pid.
  writeFileSync(
    join(env.repoDir, 'server.js'),
    [
      "const http = require('node:http')",
      "const fs = require('node:fs')",
      "const server = http.createServer((_q, r) => r.end('ok'))",
      "server.listen(Number(process.env.PORT) || 0, '127.0.0.1', () => {",
      "  fs.writeFileSync(__dirname + '/server.pid', String(process.pid))",
      "  console.log('http://localhost:' + server.address().port)",
      '})',
      ''
    ].join('\n')
  )
  const page = await start()
  await selectProject(page)
  await page.getByRole('tab', { name: 'Servidor' }).click()
  await page.getByRole('button', { name: 'Levantar', exact: true }).click()
  // Con el servidor arriba aparece «Parar».
  const stop = page.getByRole('button', { name: 'Parar', exact: true }).first()
  await expect(stop).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => readPid(env.repoDir), { timeout: 30_000 }).not.toBeNull()
  const pid = readPid(env.repoDir)!
  expect(alive(pid)).toBe(true)
  await stop.click()
  await expect.poll(() => alive(pid), { timeout: 20_000 }).toBe(false)
})

test('8. conversación inexistente: avisa y no deja reanudar', async () => {
  seedSleeping({ id: randomUUID(), title: 'Fantasma', currentSessionId: '0badbeef-dead-4eef-8000-deadbeef0000' })
  const page = await start()
  await selectProject(page)
  await expect(page.getByText('Fantasma', { exact: true })).toBeVisible()
  // Sin transcript, Claude Code ya la borró (o nunca existió): se avisa y reanudar queda desactivado.
  await expect(page.getByText('Conversación borrada', { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('button', { name: 'Reanudar todos' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Reanudar', exact: true })).toBeDisabled()
})

test('9. micrófono: clic graba y Esc en la terminal lo devuelve a reposo', async () => {
  const page = await start()
  await selectProject(page)
  await page.getByRole('button', { name: 'Nuevo agente', exact: true }).last().click()
  const mic = page.getByRole('button', { name: /^Dictar: Agente 1/ }).first()
  await expect(mic).toBeVisible({ timeout: 30_000 })
  await mic.click()
  const recording = page.locator('button[aria-pressed="true"][aria-label^="Parar y enviar el dictado: Agente 1"]')
  await expect(recording.first()).toBeVisible()
  // Cambiar el foco a la terminal no corta el dictado…
  await page.locator('.xterm-helper-textarea').first().focus()
  await expect(recording.first()).toBeVisible()
  // …pero cancelarlo a mano (Esc) sí: el botón vuelve a reposo.
  await page.keyboard.press('Escape')
  await expect(recording).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Dictar: Agente 1/ }).first()).toBeVisible()
})

test('10. ajustes de la app: el engranaje abre el modal y los límites van abajo a la izquierda', async () => {
  const page = await start()
  const header = page.getByRole('banner')
  await expect(header.getByText('Orquesta', { exact: true })).toBeVisible()
  // La cabecera ya no tiene los medidores de 5 h y 7 d: están en el bloque «Cuentas».
  await expect(header.getByText(/^(5|7) ?[hd]$/)).toHaveCount(0)
  await expect(header.getByRole('img', { name: /Límite de|límites/ })).toHaveCount(0)
  const accounts = page.getByRole('region', { name: 'Cuentas' })
  await expect(accounts.getByText('5 h', { exact: true })).toBeVisible()
  await expect(accounts.getByText('7 d', { exact: true })).toBeVisible()
  // Una fila por cuenta, con su nombre (la del entorno se llama «Principal»).
  await expect(accounts.getByText('Principal', { exact: true })).toBeVisible()
  await expect(accounts.getByRole('img')).toHaveCount(2)

  const gear = header.getByRole('button', { name: 'Ajustes de la app' })
  await gear.click()
  const dialog = page.getByRole('dialog', { name: 'Ajustes de la app' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('heading', { name: 'General', exact: true })).toBeVisible()
  await expect(dialog.getByRole('combobox', { name: 'Idioma del dictado' })).toBeVisible()

  await dialog.getByRole('button', { name: /^Nuevos agentes/ }).click()
  await expect(dialog.getByRole('heading', { name: 'Nuevos agentes', exact: true })).toBeVisible()
  await expect(dialog.getByRole('combobox', { name: 'Modelo', exact: true })).toBeVisible()

  // Guardar sigue funcionando dentro de la sección.
  const summary = dialog.getByRole('switch', { name: /Resumen al terminar/ })
  const before = await summary.isChecked()
  await summary.click()
  await dialog.getByRole('button', { name: 'Guardar', exact: true }).click()
  await expect(dialog.getByText('Guardado', { exact: true })).toBeVisible()
  await expect.poll(() => savedAgentDefaults(env)?.summary, { timeout: 10_000 }).toBe(!before)

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(gear).toBeFocused()
})

test('11. cuentas: el agente nuevo queda en la cuenta principal', async () => {
  const page = await start()
  await selectProject(page)
  await page.getByRole('button', { name: 'Nuevo agente', exact: true }).last().click()
  await expect(page.getByText('Agente 1', { exact: true }).first()).toBeVisible()
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBeGreaterThan(0)
  // El perfil sembrado no tenía cuentas: la migración crea la principal (sin carpeta propia) y el agente la guarda.
  await expect
    .poll(
      () => {
        const data = savedAccounts(env)
        const primary = data?.accounts.find((a) => a.configDir === null)
        return primary !== undefined && data?.agents.some((a) => a.accountId === primary.id) === true
      },
      { timeout: 10_000 }
    )
    .toBe(true)
  const data = savedAccounts(env)!
  expect(data.accounts).toHaveLength(1)
  expect(data.accounts[0]).toMatchObject({ name: 'Principal', provider: 'claude', configDir: null })
})

test('12. cuentas: añadir «Trabajo» en Ajustes, verla abajo y al crear un agente, y fijarla en un space', async () => {
  const page = await start()
  const block = page.getByRole('region', { name: 'Cuentas' })
  await expect(block.getByText('Principal', { exact: true })).toBeVisible()

  // El título del bloque abre Ajustes de la app → Cuentas.
  await block.getByRole('button', { name: 'Cuentas', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Ajustes de la app' })
  await expect(settings.getByRole('heading', { name: 'Cuentas', exact: true })).toBeVisible()
  await expect(settings.getByRole('listitem', { name: 'Principal' }).getByText('Sesión iniciada')).toBeVisible()

  // Asistente: el nombre es obligatorio.
  await settings.getByRole('button', { name: 'Añadir cuenta' }).click()
  const wizard = page.getByRole('dialog', { name: 'Añadir cuenta' })
  await wizard.getByRole('button', { name: 'Siguiente' }).click()
  await expect(wizard.getByRole('alert')).toHaveText('Ponle un nombre, por ejemplo «Trabajo».')
  await wizard.getByRole('textbox', { name: /Nombre de la cuenta/ }).fill('Trabajo')
  await wizard.getByRole('button', { name: 'Siguiente' }).click()

  // Inicio de sesión en la terminal: el `claude` falso deja la sesión en la carpeta de la cuenta y termina.
  await expect(wizard.getByText('Orquesta no ve tu contraseña: el inicio de sesión lo hace Claude Code.')).toBeVisible()
  await wizard.getByRole('button', { name: 'Iniciar sesión' }).click()
  await wizard.getByRole('button', { name: 'Continuar' }).click({ timeout: 30_000 })
  await expect(wizard.getByText('e2e@example.com · plan Pro · sesión iniciada en este equipo')).toBeVisible()
  await wizard.getByRole('button', { name: 'Listo' }).click()
  await expect(wizard).toHaveCount(0)
  const row = settings.getByRole('listitem', { name: 'Trabajo' })
  await expect(row.getByText('Sesión iniciada')).toBeVisible()
  // La principal no se puede quitar; «Trabajo» (sin agentes) sí.
  await expect(settings.getByRole('button', { name: 'Quitar «Principal»' })).toHaveAttribute('aria-disabled', 'true')
  await expect(row.getByRole('button', { name: 'Quitar «Trabajo»' })).not.toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)

  // Abajo a la izquierda, una fila más.
  await expect(block.getByText('Trabajo', { exact: true })).toBeVisible()
  await expect(block.getByRole('img')).toHaveCount(4)
  const trabajo = savedAccounts(env)?.accounts.find((a) => a.name === 'Trabajo')
  expect(trabajo?.configDir).toBeTruthy()

  // Diálogo de nuevo agente: campo «Cuenta» con las dos.
  await selectProject(page)
  await page.getByRole('button', { name: 'Nuevo agente con opciones…' }).last().click()
  const dialog = page.getByRole('dialog', { name: 'Nuevo agente' })
  const select = dialog.getByRole('combobox', { name: 'Cuenta', exact: true })
  await expect(select.locator('option', { hasText: 'Trabajo' })).toHaveCount(1)
  await expect(select.locator('option', { hasText: 'Principal' })).toHaveCount(1)
  await expect(dialog.getByText(/Preseleccionada: global\. Queda fija/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancelar' }).click()

  // ⋯ del space: «Trabajo» para sus agentes nuevos.
  await page.getByRole('button', { name: 'space-e2e', exact: true }).hover()
  await page.getByRole('button', { name: 'Ajustes del space space-e2e' }).click()
  const pop = page.getByRole('dialog', { name: 'Ajustes del space space-e2e' })
  await expect(pop.getByRole('radio', { name: 'Heredar la global (Principal)' })).toBeChecked()
  await pop.getByRole('radio', { name: 'Trabajo' }).click()
  await expect(pop.getByRole('radio', { name: 'Trabajo' })).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(pop).toHaveCount(0)
  await expect.poll(() => savedSpaceAccounts(env), { timeout: 10_000 }).toContain(trabajo!.id)

  // «Nuevo agente» dice con qué cuenta y de dónde sale.
  const line = page.locator('[data-new-agent-account]').last()
  await expect(line).toContainText('Trabajo')
  await expect(line).toContainText('· del space «space-e2e»')

  // Ajustes del repo: hereda la del space.
  await page.getByRole('tab', { name: 'Ajustes' }).click()
  const repoSelect = page.getByRole('combobox', { name: 'Cuenta para nuevos agentes' })
  await expect(repoSelect.locator('option').first()).toHaveText('Heredar del space «space-e2e» (Trabajo)')

  // El agente nuevo queda en «Trabajo» y su tarjeta lo dice.
  await page.getByRole('tab', { name: 'Agentes' }).click()
  await page.getByRole('button', { name: 'Nuevo agente', exact: true }).last().click()
  await expect(page.getByText('Agente 1', { exact: true }).first()).toBeVisible()
  await expect
    .poll(() => savedAccounts(env)?.agents.find((a) => a.accountId)?.accountId, { timeout: 10_000 })
    .toBe(trabajo!.id)
  await expect(page.locator('[data-agent-card]').getByText('Trabajo', { exact: true })).toBeVisible()
})

test('13. vista Agentes: tarjeta con su estado, minimodal, responder con texto y doble clic a su terminal', async () => {
  const page = await start()
  await selectProject(page)
  await page.getByRole('button', { name: 'Nuevo agente', exact: true }).last().click()
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBeGreaterThan(0)
  // La columna izquierda ya no lista los agentes (la vista Agentes la sustituye): spaces, repos y cuentas.
  const left = page.locator('aside').first()
  await expect(left.getByRole('region', { name: 'Cuentas' })).toBeVisible()
  await expect(left.getByText('Agente 1', { exact: true })).toHaveCount(0)

  // Interruptor de la cabecera: Terminales | Agentes.
  const header = page.getByRole('banner')
  const terminals = header.getByRole('radio', { name: /Terminales/ })
  const agents = header.getByRole('radio', { name: /Agentes/ })
  await expect(terminals).toHaveAttribute('aria-checked', 'true')
  await agents.click()
  await expect(agents).toHaveAttribute('aria-checked', 'true')

  // Una tarjeta por agente vivo, agrupada por space, con su estado y su repo.
  const field = page.locator('[data-center="agents"]')
  await expect(field.getByRole('region', { name: 'space-e2e' })).toBeVisible()
  const card = field.locator('[data-card]').filter({ hasText: 'Agente 1' })
  await expect(card).toHaveCount(1)
  await expect(card).toContainText('En espera')
  await expect(card).toContainText('repo-e2e')
  const agentId = (await card.getAttribute('data-card'))!

  // Clic: minimodal de ese agente. Borrador: se queda al cerrar (✎ en la tarjeta) y vuelve al abrir.
  await card.click()
  const pop = page.getByRole('dialog', { name: 'Agente Agente 1' })
  await expect(pop).toBeVisible()
  await expect(pop).toContainText('repo-e2e · space-e2e')
  const input = pop.getByRole('textbox', { name: 'Mensaje para Agente 1' })
  await input.fill('hola desde la vista Agentes')
  await page.keyboard.press('Escape')
  await expect(pop).toHaveCount(0)
  await expect(card).toContainText('✎')
  await card.click()
  await expect(input).toHaveValue('hola desde la vista Agentes')

  // Enviar: el texto se teclea en su terminal con Enter (el `claude` falso lo recibe como una línea).
  await pop.getByRole('button', { name: 'Enviar' }).click()
  await expect.poll(() => claudeInputs(env), { timeout: 15_000 }).toContain('hola desde la vista Agentes')
  await expect(input).toHaveValue('')
  await expect(pop.getByText('Enviado ✓')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(card).not.toContainText('✎')

  // Errores: cuentan como «te necesitan» en la cabecera y en el resumen.
  type Bridge = { orquesta: { agents: { write(id: string, data: string): void } } }
  const write = (data: string): Promise<void> =>
    page.evaluate(([id, d]) => (globalThis as unknown as Bridge).orquesta.agents.write(id, d), [agentId, data] as const)
  await write('fake:error\r')
  await expect(card).toContainText('Error')
  await expect(agents).toContainText('1')
  await expect(field).toContainText('1 te necesita')
  // Ctrl+Mayús+J («siguiente que te necesita»), sin salir de la vista: abre su minimodal.
  await page.keyboard.press('Control+Shift+J')
  await expect(pop).toBeVisible()
  await expect(agents).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
  await expect(pop).toHaveCount(0)

  // Termina con la vista Agentes delante: sigue «Terminado» (sin ver) aunque sea el agente del panel con foco…
  await write('fake:done Resumen: tests en verde y PR listo\r')
  await expect(card).toContainText('Terminado')
  await expect(field).toContainText('1 listo')
  // …y abrir su minimodal lo deja «Visto», con el resumen del hook Stop.
  await card.click()
  await expect(pop).toContainText('tests en verde y PR listo')
  await expect(card).toContainText('Visto')
  await page.keyboard.press('Escape')

  // Doble clic: vuelve a Terminales con ese agente enfocado en su panel.
  await card.dblclick()
  await expect(terminals).toHaveAttribute('aria-checked', 'true')
  await expect(page.locator('[data-card]')).toHaveCount(0)
  await expect(page.getByRole('main').getByText('Agente 1', { exact: true })).toBeVisible()

  // Atajo para alternar.
  await page.keyboard.press('Control+Shift+A')
  await expect(agents).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Control+Shift+A')
  await expect(terminals).toHaveAttribute('aria-checked', 'true')
})

/** `spaceAccounts` de `orquesta.json` (ids de las cuentas). */
function savedSpaceAccounts(e: Env): string[] {
  try {
    const data = JSON.parse(readFileSync(join(e.userData, 'orquesta.json'), 'utf8')) as {
      spaceAccounts?: Record<string, string>
    }
    return Object.values(data.spaceAccounts ?? {})
  } catch {
    return []
  }
}

/** Cuentas y agentes de `orquesta.json` (se guarda con un pequeño retardo). */
function savedAccounts(e: Env): {
  accounts: { id: string; name: string; provider: string; configDir: string | null }[]
  agents: { id: string; accountId?: string }[]
} | null {
  try {
    const data = JSON.parse(readFileSync(join(e.userData, 'orquesta.json'), 'utf8')) as {
      accounts?: { id: string; name: string; provider: string; configDir: string | null }[]
      agents?: { id: string; accountId?: string }[]
    }
    return { accounts: data.accounts ?? [], agents: data.agents ?? [] }
  } catch {
    return null
  }
}

/** `settings.agentDefaults` de `orquesta.json` (se guarda con un pequeño retardo). */
function savedAgentDefaults(e: Env): { summary?: boolean } | null {
  try {
    const data = JSON.parse(readFileSync(join(e.userData, 'orquesta.json'), 'utf8')) as {
      settings?: { agentDefaults?: { summary?: boolean } }
    }
    return data.settings?.agentDefaults ?? null
  } catch {
    return null
  }
}

function readPid(dir: string): number | null {
  try {
    return Number(readFileSync(join(dir, 'server.pid'), 'utf8')) || null
  } catch {
    return null
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
