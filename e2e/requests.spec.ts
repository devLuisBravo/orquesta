// Paso 5: responder desde la app a lo que pide un agente (permiso, pregunta o plan). El `claude` falso manda
// `PermissionRequest` y espera la respuesta como Claude Code; la UI la hace otro módulo: aquí se responde por
// `window.orquesta.agents.respondRequest`.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentInfo, AgentRequest, AgentRequestResponse } from '../src/shared/types'
import { claudeLaunches, cleanupEnvs, close, createEnv, launch, selectProject, stopHosts } from './helpers'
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
  orquesta: {
    agents: {
      list(): Promise<AgentInfo[]>
      write(id: string, data: string): void
      respondRequest(agentId: string, requestId: string, response: AgentRequestResponse): Promise<boolean>
    }
  }
}

/** Lo que el `claude` falso anota tras cada `PermissionRequest`. */
interface DecisionEntry {
  decision: { behavior: string; message?: string; updatedInput?: Record<string, unknown> } | null
  status: number | null
  closed: boolean
}

function decisions(e: Env): DecisionEntry[] {
  try {
    return readFileSync(e.claudeLog, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown)
      .filter((entry): entry is DecisionEntry => entry !== null && typeof entry === 'object' && 'decision' in entry)
  } catch {
    return []
  }
}

test('14. peticiones: permiso, pregunta y plan respondidos desde la app; rechazo y aprobación en la terminal', async () => {
  // Carpeta de configuración propia (con sesión del `claude` falso): no se leen los settings reales del usuario.
  const configDir = join(env.base, 'claude-config')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(join(configDir, '.fake-claude-session'), 'e2e')
  const launched = await launch(env, { CLAUDE_CONFIG_DIR: configDir })
  app = launched.app
  const page: Page = launched.page

  await selectProject(page)
  await page.getByRole('button', { name: 'Nuevo agente', exact: true }).last().click()
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBeGreaterThan(0)

  const agents = (): Promise<AgentInfo[]> => page.evaluate(() => (globalThis as unknown as Bridge).orquesta.agents.list())
  await expect.poll(async () => (await agents()).length, { timeout: 15_000 }).toBe(1)
  const agentId = (await agents())[0]!.record.id
  const runtime = async (): Promise<AgentInfo['runtime']> => (await agents()).find((a) => a.record.id === agentId)!.runtime
  const request = async (): Promise<AgentRequest | null> => (await runtime()).request
  const write = (data: string): Promise<void> =>
    page.evaluate(([id, d]) => (globalThis as unknown as Bridge).orquesta.agents.write(id, d), [agentId, data] as const)
  const respond = (requestId: string, response: AgentRequestResponse): Promise<boolean> =>
    page.evaluate(
      ([id, rid, r]) => (globalThis as unknown as Bridge).orquesta.agents.respondRequest(id, rid, r),
      [agentId, requestId, response] as const
    )
  /** Espera a que haya una petición pendiente y la devuelve. */
  const waitRequest = async (): Promise<AgentRequest> => {
    await expect.poll(async () => (await request())?.state ?? null, { timeout: 15_000, intervals: [100] }).toBe('pending')
    return (await request())!
  }
  const waitDecisions = (n: number): Promise<void> =>
    expect.poll(() => decisions(env).length, { timeout: 15_000 }).toBe(n)

  // 1. Permiso de Write: título legible y «te necesita»; permitir → el `claude` falso recibe allow y termina.
  await write('fake:permission Write src/a.txt\r')
  const permission = await waitRequest()
  expect(permission).toMatchObject({ kind: 'permission', toolName: 'Write', title: 'Crear src/a.txt', detail: 'hola' })
  expect((await runtime()).activity).toBe('needs-input')
  expect(await respond(permission.id, { decision: 'allow' })).toBe(true)
  await waitDecisions(1)
  expect(decisions(env)[0]).toMatchObject({ decision: { behavior: 'allow' }, status: 200 })
  await expect.poll(async () => (await runtime()).activity, { timeout: 15_000 }).toBe('done')
  expect(await request()).toBeNull()
  // Ya respondida: false.
  expect(await respond(permission.id, { decision: 'allow' })).toBe(false)

  // 2. Pregunta: se responde con una de sus opciones; va en `answers` por el texto de la pregunta.
  await write('fake:question\r')
  const question = await waitRequest()
  expect(question).toMatchObject({ kind: 'question', title: '¿Prefieres A o B?' })
  expect(question.questions[0]?.options.map((o) => o.label)).toEqual(['A', 'B'])
  expect(await respond(question.id, { decision: 'answer', answers: [['B']] })).toBe(true)
  await waitDecisions(2)
  expect(decisions(env)[1]?.decision).toMatchObject({
    behavior: 'allow',
    updatedInput: { answers: { '¿Prefieres A o B?': 'B' } }
  })
  await expect.poll(request, { timeout: 15_000 }).toBeNull()

  // 3. Plan: pedir cambios sin mensaje es un error (la petición sigue); con mensaje, deny + message.
  await write('fake:plan\r')
  const plan = await waitRequest()
  expect(plan).toMatchObject({ kind: 'plan', title: 'Plan: prueba' })
  expect(plan.plan).toContain('1. Paso uno')
  await expect(respond(plan.id, { decision: 'deny', message: null })).rejects.toThrow(/cambiar del plan/)
  expect((await request())?.id).toBe(plan.id)
  expect(await respond(plan.id, { decision: 'deny', message: 'Añade un paso de tests' })).toBe(true)
  await waitDecisions(3)
  expect(decisions(env)[2]?.decision).toEqual({ behavior: 'deny', message: 'Añade un paso de tests' })
  await expect.poll(request, { timeout: 15_000 }).toBeNull()
  expect((await runtime()).activity).toBe('working')

  // 4. Rechazo en la terminal: Claude cierra la conexión → sin petición y en reposo (no llegará Stop).
  await write('fake:reject Bash npm test\r')
  expect(await waitRequest()).toMatchObject({ kind: 'permission', title: 'Ejecutar: npm test', detail: 'npm test' })
  await waitDecisions(4)
  expect(decisions(env)[3]).toMatchObject({ decision: null, closed: true })
  await expect.poll(async () => (await runtime()).activity, { timeout: 15_000 }).toBe('idle')
  expect(await request()).toBeNull()

  // 5. Aprobado en la terminal: llega su `PostToolUse` → la app suelta la conexión con 204 (sin decisión).
  await write('fake:approve Bash ls\r')
  const approved = await waitRequest()
  await waitDecisions(5)
  expect(decisions(env)[4]).toMatchObject({ decision: null, status: 204, closed: false })
  await expect.poll(request, { timeout: 15_000 }).toBeNull()
  expect(await respond(approved.id, { decision: 'allow' })).toBe(false)
  expect((await runtime()).activity).toBe('working')
})
