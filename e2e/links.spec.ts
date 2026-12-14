// Agentes que se coordinan (pieza 1): el MCP de Orquesta con el `claude` falso, que llama a las herramientas por HTTP
// como el real (la entrada `orquesta` de su `--mcp-config`, con `${VAR}` expandidas). Un agente lista y lee a otro, pide
// crear uno (se aprueba como en Foco), le escribe, lo espera y choca con el límite.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentInfo, AgentRequestResponse } from '../src/shared/types'
import { claudeLaunches, cleanupEnvs, close, createEnv, launch, stopHosts } from './helpers'
import type { Env } from './helpers'

let env: Env
let app: ElectronApplication | null = null

test.beforeEach(() => {
  env = createEnv()
  // Encendido en el equipo, con 1 agente creado por agentes por repo (para ver el límite).
  const file = join(env.userData, 'orquesta.json')
  const data = JSON.parse(readFileSync(file, 'utf8')) as { settings: Record<string, unknown> }
  data.settings['agentDefaults'] = { linksEnabled: true, linksSpawn: 'ask', linksMaxAgents: 1 }
  writeFileSync(file, JSON.stringify(data))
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
      respondRequest(agentId: string, requestId: string, response: AgentRequestResponse): Promise<boolean>
    }
  }
}

interface McpEntry {
  tool: string
  status?: number
  isError?: boolean
  error?: string
  result?: unknown
}

function mcpCalls(e: Env): McpEntry[] {
  try {
    return readFileSync(e.claudeLog, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown)
      .filter((x): x is { mcp: McpEntry } => x !== null && typeof x === 'object' && 'mcp' in x)
      .map((x) => x.mcp)
  } catch {
    return []
  }
}

test('agentes que se coordinan: listar y leer, crear con aprobación, escribir, esperar y el límite', async () => {
  const configDir = join(env.base, 'claude-config')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(join(configDir, '.fake-claude-session'), 'e2e')
  const launched = await launch(env, { CLAUDE_CONFIG_DIR: configDir })
  app = launched.app
  const page: Page = launched.page
  const agents = (): Promise<AgentInfo[]> => page.evaluate(() => (globalThis as unknown as Bridge).orquesta.agents.list())
  const byTitle = async (title: string): Promise<AgentInfo | undefined> => (await agents()).find((a) => a.record.title === title)
  const write = (id: string, data: string): Promise<void> =>
    page.evaluate(([i, d]) => (globalThis as unknown as Bridge).orquesta.agents.write(i, d), [id, data] as const)
  const launchAgent = (title: string): Promise<AgentInfo> =>
    page.evaluate(
      ([p, t]) => (globalThis as unknown as Bridge).orquesta.agents.launch({ projectPath: p, title: t, kind: 'claude', worktree: false }),
      [env.repoDir, title] as const
    )
  /** Llama a una herramienta desde el `claude` falso de `id` y devuelve lo que anotó. */
  const call = async (id: string, tool: string, args?: unknown): Promise<McpEntry> => {
    const before = mcpCalls(env).length
    await write(id, `fake:mcp ${tool}${args === undefined ? '' : ` ${JSON.stringify(args)}`}\r`)
    await expect.poll(() => mcpCalls(env).length, { timeout: 60_000 }).toBeGreaterThan(before)
    return mcpCalls(env)[before] as McpEntry
  }

  const jefe = (await launchAgent('jefe')).record.id
  const vecino = (await launchAgent('vecino')).record.id
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBe(2)
  // Lleva el MCP: `--mcp-config` con la entrada `orquesta` (sin secretos) y el permiso en su `--settings`.
  const args = claudeLaunches(env)[0] as string[]
  const mcpConfig = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1] as string, 'utf8')) as {
    mcpServers: Record<string, { url: string; headers: Record<string, string> }>
  }
  expect(mcpConfig.mcpServers['orquesta']).toEqual({
    type: 'http',
    url: 'http://127.0.0.1:${ORQUESTA_MCP_PORT}/mcp',
    headers: { Authorization: 'Bearer ${ORQUESTA_MCP_TOKEN}' }
  })
  const settings = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1] as string, 'utf8')) as {
    permissions: { allow: string[] }
  }
  expect(settings.permissions.allow).toContain('mcp__orquesta')

  // 1. Las 4 herramientas; lista y ficha del otro agente del repo.
  expect((await call(jefe, 'list')).result).toEqual(['agents', 'agent_send', 'agent_new', 'agent_wait'])
  const list = (await call(jefe, 'agents')).result as { agents: { id: string; name: string; where: string }[] }
  const row = list.agents.find((a) => a.name === 'vecino')
  expect(row?.id).toBe(vecino.slice(0, 8))
  expect(row?.where).toContain('repo-e2e')
  expect(list.agents.some((a) => a.name === 'jefe')).toBe(false)
  const detail = (await call(jefe, 'agents', { id: vecino.slice(0, 8) })).result as { name: string }
  expect(detail.name).toBe('vecino')
  // Por defecto solo escribe a los que creó y a su padre.
  expect((await call(jefe, 'agent_send', { id: vecino.slice(0, 8), text: 'hola' })).isError).toBe(true)

  // 2. Crear: la petición entra como «Te necesita» en el que lo pide y se aprueba como en Foco.
  const before = mcpCalls(env).length
  await write(jefe, `fake:mcp agent_new ${JSON.stringify({ task: 'fake:done Revisado', name: 'ayudante', worktree: false })}\r`)
  await expect.poll(async () => (await byTitle('jefe'))?.runtime.request?.kind ?? null, { timeout: 30_000 }).toBe('spawn')
  const jefeInfo = (await byTitle('jefe'))!
  expect(jefeInfo.runtime.activity).toBe('needs-input')
  expect(jefeInfo.runtime.request?.spawn).toMatchObject({ task: 'fake:done Revisado', name: 'ayudante', worktree: false })
  const requestId = jefeInfo.runtime.request!.id
  expect(
    await page.evaluate(
      ([i, r]) => (globalThis as unknown as Bridge).orquesta.agents.respondRequest(i, r, { decision: 'allow' }),
      [jefe, requestId] as const
    )
  ).toBe(true)
  await expect.poll(() => mcpCalls(env).length, { timeout: 60_000 }).toBeGreaterThan(before)
  const created = mcpCalls(env)[before]!.result as { id: string; status: string }
  expect(created.status).toBe('started')
  const ayudante = (await byTitle('ayudante'))!
  expect(ayudante.record.createdBy).toMatchObject({ agentId: jefe, depth: 1 })
  expect(ayudante.record.id.startsWith(created.id)).toBe(true)
  await expect.poll(async () => (await byTitle('jefe'))?.runtime.request ?? null).toBeNull()

  // 3. Escribirle a su hijo (con la cabecera de «no es del usuario») y esperarlo hasta que acaba.
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBe(3)
  const sent = await call(jefe, 'agent_send', { id: created.id, text: 'fake:done listo' })
  expect(sent.isError).toBe(false)
  const inputs = (): string[] =>
    readFileSync(env.claudeLog, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { input?: string })
      .flatMap((x) => (x.input ? [x.input] : []))
  await expect.poll(inputs, { timeout: 30_000 }).toContain('[Orquesta] Mensaje del agente «jefe» (no es del usuario): fake:done listo')
  const waited = (await call(jefe, 'agent_wait', { ids: [created.id], seconds: 30 })).result as {
    ready: { id: string; state: string }[]
    still: string[]
  }
  expect(waited.still).toEqual([])
  expect(waited.ready[0]).toMatchObject({ id: created.id, state: 'done' })

  // 4. Límite: 1 vivo creado por agentes en el repo → no crea otro y queda una línea en su hilo.
  const limited = await call(jefe, 'agent_new', { task: 'Otra cosa' })
  expect(limited.isError).toBe(true)
  await expect.poll(async () => (await byTitle('jefe'))?.runtime.linkNote?.text ?? '').toContain('límite')
  expect(claudeLaunches(env).length).toBe(3)

  // 5. El registro guarda quién y qué, nunca el texto.
  const log = readFileSync(join(env.userData, 'logs', 'agents.log'), 'utf8')
  expect(log).toContain('"tool":"agent_new"')
  expect(log).not.toContain('Revisado')
  expect(log).not.toContain('fake:done listo')
})
