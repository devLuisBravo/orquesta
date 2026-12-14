// Dos visores del mismo agente con ventanas de tamaños distintos (como `window-size latest` de tmux). B es un anfitrión
// que escucha por el Tailscale falso y tiene su propia ventana, más pequeña; A, con una ventana grande, lo empareja y
// lanza allí un agente. El tamaño del PTY lo marca la última ventana en la que se escribe: la otra pone su xterm en
// ese tamaño y no manda `resize`, ni al volver a mostrar la terminal ni al cambiar de tamaño. El `claude` falso dice
// el tamaño de su PTY con `fake:size` (en su registro), y cada terminal lleva el suyo y su papel en `data-*`.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { claudeInputs, claudeLaunches, cleanupEnvs, close, createEnv, launch, selectProject, stopHosts } from './helpers'
import type { Env } from './helpers'
import { closeLocalConnections, connectMachine, pairCodeOf, startRemoteHost, tailscaleEnv } from './remote-helpers'

let envA: Env
let envB: Env
const apps: ElectronApplication[] = []

test.beforeEach(() => {
  envA = createEnv()
  envB = createEnv()
})

test.afterEach(async () => {
  await closeLocalConnections()
  for (const app of apps.splice(0)) await close(app)
  await stopHosts()
  cleanupEnvs()
})

interface Size {
  cols: number
  rows: number
}

/** Tamaños que ha dicho el `claude` falso de ese perfil con `fake:size`, en orden. */
function ptySizes(env: Env): Size[] {
  try {
    return readFileSync(env.claudeLog, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .flatMap((line) => {
        const entry = JSON.parse(line) as unknown
        return entry !== null && typeof entry === 'object' && 'size' in entry ? [entry.size as Size] : []
      })
  } catch {
    return []
  }
}

async function setContentSize(app: ElectronApplication, width: number, height: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(w as number, h as number)
    },
    [width, height]
  )
}

/** El contenedor de la terminal que se ve (las ocultas tienen `aria-hidden`). */
function terminal(page: Page): Locator {
  return page.locator('[aria-hidden="false"] > [data-size-role]')
}

/** Columnas y filas del xterm que se ve y su papel (`owner` / `follower`). */
async function terminalState(page: Page): Promise<Size & { role: string }> {
  const el = terminal(page)
  const [cols, rows, role] = await Promise.all([
    el.getAttribute('data-cols'),
    el.getAttribute('data-rows'),
    el.getAttribute('data-size-role')
  ])
  return { cols: Number(cols), rows: Number(rows), role: role ?? '' }
}

/** Lo que cabe en el contenedor de la terminal que se ve, medido en su último ajuste (`data-fit-*`); null sin medir. */
async function fitOf(page: Page): Promise<Size | null> {
  const el = terminal(page)
  const [cols, rows] = await Promise.all([el.getAttribute('data-fit-cols'), el.getAttribute('data-fit-rows')])
  return cols === null || rows === null ? null : { cols: Number(cols), rows: Number(rows) }
}

function size(state: Size): Size {
  return { cols: state.cols, rows: state.rows }
}

/** Escribe una línea en la terminal que se ve (como el usuario: foco y teclas). */
async function typeLine(page: Page, text: string): Promise<void> {
  await terminal(page).locator('.xterm-helper-textarea').focus()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

/** `fake:size` en esa ventana (ya dueña): el tamaño del PTY ahora. */
async function askSize(page: Page, env: Env): Promise<Size> {
  // Ya dueña: si reclamara al escribir, el redibujado de ida y vuelta (`cols-1`, luego `cols`) se cruzaría con la línea.
  await expect(terminal(page)).toHaveAttribute('data-size-role', 'owner')
  const before = ptySizes(env).length
  await typeLine(page, 'fake:size')
  await expect.poll(() => ptySizes(env).length, { timeout: 15_000 }).toBe(before + 1)
  return ptySizes(env)[before] as Size
}

test('dos visores del mismo agente: el tamaño lo marca la última ventana en la que se escribe', async () => {
  test.setTimeout(240_000)
  const remote = await startRemoteHost(envB, { name: 'torre-e2e' })
  const code = await pairCodeOf(envB)

  // ── A, ventana grande: empareja con B y lanza allí un agente. Sola, manda ella, como siempre ─────────────────
  const a = await launch(envA, tailscaleEnv(envA, 'portatil-a'))
  apps.push(a.app)
  await setContentSize(a.app, 1500, 950)
  await connectMachine(a.page, { address: remote.address, code, name: 'Torre B' })
  await a.page.getByRole('list', { name: 'Spaces de Torre B' }).getByRole('button', { name: 'space-e2e', exact: true }).click()
  await a.page.getByRole('button', { name: /repo-e2e/ }).click()
  await a.page.getByRole('button', { name: 'Nuevo agente', exact: true }).last().click()
  await expect.poll(() => claudeLaunches(envB).length, { timeout: 30_000 }).toBe(1)
  await expect(terminal(a.page)).toHaveAttribute('data-size-role', 'owner', { timeout: 15_000 })
  const alone = await terminalState(a.page)
  expect(await askSize(a.page, envB)).toEqual(size(alone))

  // ── B, ventana pequeña, abre el mismo agente ───────────────────────────────────────────────────────────────
  const b = await launch(envB, tailscaleEnv(envB, 'torre-e2e'))
  apps.push(b.app)
  await setContentSize(b.app, 1000, 650)
  await selectProject(b.page)
  await expect(terminal(b.page)).toHaveCount(1, { timeout: 15_000 })

  // ── Se escribe en A: el PTY toma su tamaño y B pone su xterm en esas columnas y filas ───────────────────────
  await typeLine(a.page, 'hola desde A')
  await expect.poll(() => claudeInputs(envB), { timeout: 15_000 }).toContain('hola desde A')
  const sizeA = await terminalState(a.page)
  expect(sizeA.role).toBe('owner')
  await expect.poll(() => terminalState(b.page), { timeout: 15_000 }).toEqual({ ...size(sizeA), role: 'follower' })
  expect(await askSize(a.page, envB)).toEqual(size(sizeA))

  // ── Se escribe en B: ahora manda B (más pequeña) y A la sigue ──────────────────────────────────────────────
  await typeLine(b.page, 'hola desde B')
  await expect.poll(() => claudeInputs(envB), { timeout: 15_000 }).toContain('hola desde B')
  await expect.poll(async () => (await terminalState(b.page)).role, { timeout: 15_000 }).toBe('owner')
  const sizeB = await terminalState(b.page)
  expect(sizeB.cols).toBeLessThan(sizeA.cols)
  expect(sizeB.rows).toBeLessThan(sizeA.rows)
  await expect.poll(() => terminalState(a.page), { timeout: 15_000 }).toEqual({ ...size(sizeB), role: 'follower' })
  expect(await askSize(b.page, envB)).toEqual(size(sizeB))
  await a.page.screenshot({ path: test.info().outputPath('a-sigue-a-b.png') })

  // ── A vuelve a mostrar la terminal y cambia de tamaño sin escribir: no le quita el tamaño a B ───────────────
  // (Al mostrarla, la app le da el foco: ese foco no es usarla.)
  await a.page.getByRole('radio', { name: 'Agentes', exact: true }).click()
  await a.page.getByRole('radio', { name: 'Terminales', exact: true }).click()
  await expect(terminal(a.page)).toHaveCount(1)
  await expect.poll(() => fitOf(a.page), { timeout: 15_000 }).not.toBeNull()
  const fitBefore = await fitOf(a.page)
  await setContentSize(a.app, 1400, 900)
  // A ya ha medido su contenedor nuevo: el mismo ajuste en el que una dueña mandaría su tamaño.
  await expect.poll(() => fitOf(a.page), { timeout: 15_000 }).not.toEqual(fitBefore)
  expect(await terminalState(a.page)).toEqual({ ...size(sizeB), role: 'follower' })
  expect(await askSize(b.page, envB)).toEqual(size(sizeB))
  expect(await terminalState(a.page)).toEqual({ ...size(sizeB), role: 'follower' })

  // ── Otra vez en A: vuelve a mandar A, con el tamaño de su ventana nueva ────────────────────────────────────
  await typeLine(a.page, 'otra vez A')
  await expect.poll(async () => (await terminalState(a.page)).role, { timeout: 15_000 }).toBe('owner')
  const resizedA = await terminalState(a.page)
  expect(resizedA.cols).toBeGreaterThan(sizeB.cols)
  await expect.poll(() => terminalState(b.page), { timeout: 15_000 }).toEqual({ ...size(resizedA), role: 'follower' })
  expect(await askSize(a.page, envB)).toEqual(size(resizedA))
  await b.page.screenshot({ path: test.info().outputPath('b-sigue-a-a.png') })
})
