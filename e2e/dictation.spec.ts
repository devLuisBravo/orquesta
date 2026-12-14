// Dictado local con un agente de otra máquina: B es un anfitrión sin ventana con un agente (el `claude` falso) y A, con
// ventana, lo empareja. El micro de ese agente en A no teclea Space en la terminal de B (grabaría con el micro de B):
// usa la sesión de dictado oculta del anfitrión de A (también el `claude` falso, que simula el modo `tap` y su hook) y
// el texto llega a la terminal de B como «Responder con texto».
import { expect, test } from '@playwright/test'
import type { ElectronApplication } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { claudeInputs, claudeLaunches, cleanupEnvs, close, createEnv, launch, stopHosts } from './helpers'
import type { Env } from './helpers'
import { closeLocalConnections, connectMachine, pairCodeOf, startRemoteHost, tailscaleEnv } from './remote-helpers'

const B_NAME = 'Torre B'
const DICTATED = 'texto dictado de prueba'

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

/** Lo que anotó el `claude` oculto del dictado de A (`{ dictation: 'session' | 'start' | 'stop' | … }`). */
function dictationLog(env: Env): string[] {
  try {
    return readFileSync(env.claudeLog, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .flatMap((line) => {
        const entry = JSON.parse(line) as unknown
        if (entry === null || typeof entry !== 'object') return []
        if ('dictation' in entry && typeof entry.dictation === 'string') return [entry.dictation]
        if ('dictationLeaked' in entry) return ['leaked']
        return []
      })
  } catch {
    return []
  }
}

test('dictado local: el micro de un agente de otra máquina graba aquí y le envía el texto', async () => {
  test.setTimeout(180_000)
  const remote = await startRemoteHost(envB, { name: 'torre-e2e', ip: '127.0.0.2' })
  const code = await pairCodeOf(envB)
  const launched = await launch(envA, tailscaleEnv(envA, 'portatil-a'))
  app = launched.app
  const page = launched.page
  await connectMachine(page, { address: remote.address, code, name: B_NAME })

  // Un agente en B.
  await page.getByRole('list', { name: `Spaces de ${B_NAME}` }).getByRole('button', { name: 'space-e2e', exact: true }).click()
  await page.getByRole('button', { name: /repo-e2e/ }).click()
  await page.getByRole('button', { name: 'Nuevo agente', exact: true }).last().click()
  await expect.poll(() => claudeLaunches(envB).length, { timeout: 30_000 }).toBe(1)

  // Su micro dice que graba con el de este equipo; pasar el ratón deja lista la sesión oculta de A (sin grabar).
  const mic = page.getByRole('button', { name: /^Dictar con el micrófono de este equipo: Agente 1/ }).first()
  await expect(mic).toBeVisible({ timeout: 30_000 })
  expect(dictationLog(envA)).toEqual([])
  await mic.hover()
  await expect(page.getByRole('tooltip')).toHaveText('Dictar con el micrófono de este equipo')
  await expect.poll(() => dictationLog(envA), { timeout: 30_000 }).toContain('session')
  expect(dictationLog(envA)).not.toContain('start')

  // Primer clic: graba con la sesión de A (no con la terminal de B) y el botón pasa a grabando.
  await mic.click()
  const recording = page.locator('button[aria-pressed="true"][aria-label^="Parar y enviar el dictado: Agente 1"]')
  await expect(recording.first()).toBeVisible()
  await expect.poll(() => dictationLog(envA), { timeout: 15_000 }).toContain('start')
  // Escribir en la terminal de B no corta este dictado (sigue al estado del dictado local).
  await page.locator('.xterm-helper-textarea').first().focus()
  await page.keyboard.press('Escape')
  await expect(recording.first()).toBeVisible()

  // Segundo clic: para; el texto llega a la terminal de B, enviado, y nunca al modelo de la sesión oculta.
  await recording.first().click()
  await expect(recording).toHaveCount(0)
  await expect.poll(() => claudeInputs(envB), { timeout: 15_000 }).toContain(DICTATED)
  expect(dictationLog(envA)).toContain('blocked')
  expect(dictationLog(envA)).not.toContain('leaked')
  await expect(page.getByRole('button', { name: /^Dictar con el micrófono de este equipo: Agente 1/ }).first()).toBeVisible()
})
