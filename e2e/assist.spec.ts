// Assist (pieza 2) con el `claude` falso: su carpeta y su lanzamiento (sin shell ni web, solo el MCP de Orquesta),
// una propuesta que se hace con un clic en Foco, un permiso de nivel 2 que actúa solo (y se deshace), la pausa y el relé
// por la ventana hasta un anfitrión de otra máquina (B, sin ventana, por el Tailscale falso).
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AssistGrantInput, AssistState } from '../src/shared/assist'
import type { AgentInfo, ClientPrefs } from '../src/shared/types'
import { claudeLaunches, cleanupEnvs, close, createEnv, launch, stopHosts } from './helpers'
import type { Env } from './helpers'
import { closeLocalConnections, connectMachine, pairCodeOf, startRemoteHost, tailscaleEnv } from './remote-helpers'

let envA: Env
let envB: Env | null = null
let app: ElectronApplication | null = null

test.beforeEach(() => {
  envA = createEnv()
})

test.afterEach(async () => {
  await closeLocalConnections()
  if (app) await close(app)
  app = null
  await stopHosts()
  cleanupEnvs()
  envB = null
})

interface MachineBridge {
  agents: {
    list(): Promise<AgentInfo[]>
    launch(request: { projectPath: string; title: string; kind: 'claude'; worktree: boolean }): Promise<AgentInfo>
  }
  assist: {
    get(): Promise<AssistState>
    configure(patch: Record<string, unknown>): Promise<AssistState>
    send(text: string): Promise<AssistState>
    pause(paused: boolean): Promise<AssistState>
    addGrant(grant: AssistGrantInput): Promise<AssistState>
    undo(activityId: string): Promise<AssistState>
  }
}
type Bridge = {
  orquesta: {
    localMachineId: string
    machine(id: string): MachineBridge
    clientPrefs: { set(patch: Partial<ClientPrefs>): Promise<ClientPrefs> }
  }
}

interface McpEntry {
  tool: string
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

/** Helpers sobre la ventana: llamar a una máquina por el puente del preload. */
function bridge(page: Page) {
  const localId = (): Promise<string> => page.evaluate(() => (globalThis as unknown as Bridge).orquesta.localMachineId)
  const agents = (machineId: string): Promise<AgentInfo[]> =>
    page.evaluate((m) => (globalThis as unknown as Bridge).orquesta.machine(m).agents.list(), machineId)
  const assist = <T>(machineId: string, method: keyof MachineBridge['assist'], ...args: unknown[]): Promise<T> =>
    page.evaluate(
      ([m, name, rest]) =>
        ((globalThis as unknown as Bridge).orquesta.machine(m).assist as unknown as Record<string, (...a: unknown[]) => Promise<T>>)[
          name
        ]!(...(rest as unknown[])),
      [machineId, method, args] as const
    )
  const launchAgent = (machineId: string, projectPath: string, title: string): Promise<AgentInfo> =>
    page.evaluate(
      ([m, p, t]) =>
        (globalThis as unknown as Bridge).orquesta.machine(m).agents.launch({ projectPath: p, title: t, kind: 'claude', worktree: false }),
      [machineId, projectPath, title] as const
    )
  const setPrefs = (patch: Partial<ClientPrefs>): Promise<ClientPrefs> =>
    page.evaluate((p) => (globalThis as unknown as Bridge).orquesta.clientPrefs.set(p), patch)
  return { localId, agents, assist, launchAgent, setPrefs }
}

/** Le escribe a Assist una orden del `claude` falso y devuelve la llamada MCP que hizo. */
async function ask(page: Page, machineId: string, order: string): Promise<McpEntry> {
  const before = mcpCalls(envA).length
  await bridge(page).assist(machineId, 'send', order)
  await expect.poll(() => mcpCalls(envA).length, { timeout: 60_000 }).toBeGreaterThan(before)
  return mcpCalls(envA)[before] as McpEntry
}

const grant = (machineId: string, name: string, controls: ('sleep' | 'resume')[]): AssistGrantInput => ({
  name,
  action: 'control',
  controls,
  scope: { machineId, machineName: 'equipo', spaceId: null, spaceName: null, repo: null },
  maxNew: null,
  expiresAt: null
})

function sessionFor(env: Env): Record<string, string> {
  const configDir = join(env.base, 'claude-config')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(join(configDir, '.fake-claude-session'), 'e2e')
  return { CLAUDE_CONFIG_DIR: configDir }
}

test('Assist propone y actúa: propuesta con un clic, permiso de nivel 2 con deshacer, pausa y lanzamiento sin shell', async () => {
  test.setTimeout(240_000)
  const launched = await launch(envA, sessionFor(envA), { focus: true })
  app = launched.app
  const page = launched.page
  const b = bridge(page)
  const home = await b.localId()
  const byTitle = async (title: string): Promise<AgentInfo | undefined> =>
    (await b.agents(home)).find((a) => a.record.title === title)

  const obrero = (await b.launchAgent(home, envA.repoDir, 'obrero')).record.id
  await expect.poll(() => claudeLaunches(envA).length, { timeout: 30_000 }).toBe(1)

  // 1. Activar: su carpeta con las plantillas y su git local; apagado no conversa.
  await expect(b.assist(home, 'send', 'hola')).rejects.toThrow(/Activa Assist/)
  await b.assist(home, 'configure', { enabled: true })
  const dir = join(envA.userData, 'assist')
  for (const f of ['AGENTS.md', 'CLAUDE.md', join('.claude', 'settings.json'), join('notas', 'perfil.md'), '.git']) {
    expect(existsSync(join(dir, f))).toBe(true)
  }

  // 2. Primer mensaje: abre su conversación con lo justo y propone crear un agente (nada se crea todavía).
  const proposed = await ask(
    page,
    home,
    `fake:mcp agent_new ${JSON.stringify({ task: 'fake:done hecho', repo: 'repo-e2e', name: 'nuevo' })}`
  )
  expect(proposed.result).toEqual({ status: 'proposed', n: 1 })
  const assistArgs = claudeLaunches(envA).find((args) => args.includes('--strict-mcp-config')) as string[]
  expect(assistArgs).toBeTruthy()
  expect(assistArgs).toContain('--permission-mode')
  expect(assistArgs[assistArgs.indexOf('--permission-mode') + 1]).toBe('default')
  expect(assistArgs[assistArgs.indexOf('--model') + 1]).toBe('haiku')
  const settings = JSON.parse(readFileSync(assistArgs[assistArgs.indexOf('--settings') + 1] as string, 'utf8')) as {
    permissions: { allow: string[]; deny: string[] }
  }
  expect(settings.permissions.allow).toEqual(expect.arrayContaining(['mcp__orquesta', 'Edit(notas/**)', 'Write(notas/**)']))
  expect(settings.permissions.deny).toEqual(expect.arrayContaining(['Bash', 'PowerShell', 'WebFetch', 'WebSearch']))
  const mcpConfig = JSON.parse(readFileSync(assistArgs[assistArgs.indexOf('--mcp-config') + 1] as string, 'utf8')) as {
    mcpServers: Record<string, unknown>
  }
  expect(Object.keys(mcpConfig.mcpServers)).toEqual(['orquesta'])
  expect(await byTitle('nuevo')).toBeUndefined()
  const assistId = (await b.assist<AssistState>(home, 'get')).agentId as string
  // Assist no sale en las listas de los agentes ni lo ve nadie por el MCP.
  expect((await ask(page, home, 'fake:mcp list')).result).toEqual([
    'agents',
    'agent_send',
    'agent_new',
    'agent_wait',
    'agent_answer',
    'agent_control',
    'rule_propose'
  ])

  // 3. En Foco: [Hacer] y el agente se crea, «creado por» Assist.
  const proposal = page.getByTestId('assist-proposal').first()
  await expect(proposal).toBeVisible({ timeout: 20_000 })
  await proposal.getByTestId('assist-proposal-do').click()
  await expect.poll(async () => (await byTitle('nuevo'))?.record.createdBy?.agentId ?? null, { timeout: 30_000 }).toBe(assistId)
  await expect.poll(async () => (await b.assist<AssistState>(home, 'get')).proposals[0]?.state).toBe('done')

  // 4. Nivel 2: con el permiso «Dormir», duerme solo y se puede deshacer; lo que no cubre sigue siendo propuesta.
  await b.assist(home, 'configure', { level: 'act' })
  await b.assist(home, 'addGrant', grant(home, 'Dormir agentes', ['sleep']))
  const slept = await ask(page, home, `fake:mcp agent_control ${JSON.stringify({ id: obrero.slice(0, 8), action: 'sleep' })}`)
  expect(slept.result).toEqual({ status: 'done', result: 'Dormido' })
  await expect.poll(async () => (await byTitle('obrero'))?.runtime.status).toBe('closed')
  const send = await ask(page, home, `fake:mcp agent_send ${JSON.stringify({ id: obrero.slice(0, 8), text: 'x' })}`)
  expect(send.isError).toBe(true)
  const state = await b.assist<AssistState>(home, 'get')
  const entry = state.activity.find((a) => a.action.kind === 'control')
  expect(entry?.by).toMatchObject({ kind: 'grant', grantName: 'Dormir agentes' })
  await b.assist(home, 'undo', entry!.id)
  await expect.poll(async () => (await byTitle('obrero'))?.runtime.status, { timeout: 30_000 }).toBe('running')

  // 5. Pausa: el MCP devuelve `paused` y nada se hace.
  await b.assist(home, 'pause', true)
  const paused = await ask(page, home, `fake:mcp agent_control ${JSON.stringify({ id: obrero.slice(0, 8), action: 'sleep' })}`)
  expect(paused.result).toEqual({ status: 'paused' })
  expect((await byTitle('obrero'))?.runtime.status).toBe('running')

  // 6. El registro guarda quién y qué, nunca el texto.
  const log = readFileSync(join(envA.userData, 'logs', 'agents.log'), 'utf8')
  expect(log).toContain('"tool":"agent_new"')
  expect(log).not.toContain('fake:done hecho')
})

test('Assist llega a otra máquina por el relé de la ventana, solo si está marcada', async () => {
  test.setTimeout(240_000)
  envB = createEnv()
  const remote = await startRemoteHost(envB, { name: 'torre-e2e', ip: '127.0.0.2' })
  const code = await pairCodeOf(envB)
  const launched = await launch(envA, { ...sessionFor(envA), ...tailscaleEnv(envA, 'portatil-a') })
  app = launched.app
  const page = launched.page
  await connectMachine(page, { address: remote.address, code, name: 'Torre B' })
  const b = bridge(page)
  const home = await b.localId()
  const lejos = (await b.launchAgent(remote.machineId, envB.repoDir, 'lejos')).record.id
  await expect.poll(async () => (await b.agents(remote.machineId)).find((a) => a.record.id === lejos)?.runtime.status).toBe('running')

  await b.assist(home, 'configure', { enabled: true, level: 'act' })
  await b.assist(home, 'addGrant', grant(remote.machineId, 'Dormir en Torre B', ['sleep']))

  // Sin marcar B en esta ventana, Assist no la ve.
  const hidden = await ask(page, home, 'fake:mcp agents')
  expect(JSON.stringify(hidden.result)).not.toContain('lejos')

  // Marcada: la ve (con su nombre en esta ventana) y actúa allí por el relé.
  await b.setPrefs({ assistMachines: [remote.machineId] })
  const seen = (await ask(page, home, 'fake:mcp agents')).result as { agents: { id: string; where: string }[] }
  const row = seen.agents.find((a) => a.id.startsWith(lejos.slice(0, 8)))
  expect(row?.where.startsWith('Torre B')).toBe(true)
  const slept = await ask(page, home, `fake:mcp agent_control ${JSON.stringify({ id: lejos.slice(0, 8), action: 'sleep' })}`)
  expect(slept.result).toEqual({ status: 'done', result: 'Dormido' })
  await expect
    .poll(async () => (await b.agents(remote.machineId)).find((a) => a.record.id === lejos)?.runtime.status, { timeout: 30_000 })
    .toBe('closed')

  // Desmarcada otra vez: ya no la ve.
  await b.setPrefs({ assistMachines: [] })
  const gone = await ask(page, home, `fake:mcp agent_control ${JSON.stringify({ id: lejos.slice(0, 8), action: 'resume' })}`)
  expect(gone.isError).toBe(true)
})
