// Tests e2e de Orquesta con un `claude` falso (e2e/fixtures/fake-claude).
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { claudeLaunches, cleanupEnvs, close, createEnv, launch, selectProject } from './helpers'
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
  // El título del panel (clic para renombrar); el de la lista de la izquierda solo salta al agente.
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

test('8. conversación inexistente al reanudar', async () => {
  seedSleeping({ id: randomUUID(), title: 'Fantasma', currentSessionId: '0badbeef-dead-4eef-8000-deadbeef0000' })
  const page = await start()
  await selectProject(page)
  await expect(page.getByText('Fantasma', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: /Reanudar/ }).first().click()
  await expect(page.getByText(/conversación|No conversation found/i).first()).toBeVisible({ timeout: 30_000 })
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
  await expect(accounts.getByText('Claude Pro', { exact: true })).toBeVisible()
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
