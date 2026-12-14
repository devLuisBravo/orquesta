// Línea de tiempo legible (base de Foco): el resumen del turno (`runtime.turn` y `agent:turn`) y la línea de tiempo
// (`agent:turn-timeline`) por `window.orquesta`, con el `claude` y el `grok` falsos (`fake:turn`), en esta máquina y a
// través de otro anfitrión emparejado. Nunca el `~/.claude` ni el `~/.grok` reales: cada uno con su carpeta temporal.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentTurnEvent, TurnDigest, TurnTimeline, TurnTimelineRequest } from '../src/shared/turn'
import type { AccountCreateResult, AccountsState, AgentInfo, LaunchRequest } from '../src/shared/types'
import { claudeLaunches, cleanupEnvs, close, createEnv, grokHooksSent, grokLaunches, launch, stopHosts } from './helpers'
import type { Env } from './helpers'
import { closeLocalConnections, connectMachine, pairCodeOf, startRemoteHost, tailscaleEnv } from './remote-helpers'

let env: Env
let envB: Env | null = null
let app: ElectronApplication | null = null

test.beforeEach(() => {
  env = createEnv()
})

test.afterEach(async () => {
  await closeLocalConnections()
  if (app) await close(app)
  app = null
  await stopHosts()
  cleanupEnvs()
  envB = null
})

type AgentsApi = {
  list(): Promise<AgentInfo[]>
  launch(request: LaunchRequest): Promise<AgentInfo>
  write(id: string, data: string): void
  watchTurn(ids: string[]): Promise<void>
  onTurn(listener: (event: AgentTurnEvent) => void): () => void
  turnTimeline(id: string, request: TurnTimelineRequest): Promise<TurnTimeline>
}
type Bridge = {
  orquesta: {
    localMachineId: string
    accounts: {
      createFor(provider: 'grok', name: string, cols: number, rows: number): Promise<AccountCreateResult>
      refresh(): Promise<AccountsState>
    }
    machine(machineId: string): { agents: AgentsApi }
  }
  e2eTurns?: AgentTurnEvent[]
}

/** Una carpeta de Claude temporal con sesión del `claude` falso (`CLAUDE_CONFIG_DIR`). */
function claudeConfig(e: Env): string {
  const dir = join(e.base, 'claude-config')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '.fake-claude-session'), 'e2e')
  return dir
}

async function machineOf(page: Page, machineId: string | null): Promise<string> {
  return machineId ?? (await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.localMachineId))
}

async function launchAgent(page: Page, machineId: string, request: LaunchRequest): Promise<string> {
  const info = await page.evaluate(
    ([m, r]) => (globalThis as unknown as Bridge).orquesta.machine(m).agents.launch(r),
    [machineId, request] as const
  )
  return info.record.id
}

async function turnOf(page: Page, machineId: string, agentId: string): Promise<TurnDigest | null> {
  const list = await page.evaluate((m) => (globalThis as unknown as Bridge).orquesta.machine(m).agents.list(), machineId)
  return list.find((a) => a.record.id === agentId)?.runtime.turn ?? null
}

/** Mira el agente en Foco: apunta lo que llega por `agent:turn` y pide la concesión. */
async function watch(page: Page, machineId: string, agentId: string): Promise<void> {
  await page.evaluate(
    async ([m, id]) => {
      const g = globalThis as unknown as Bridge
      g.e2eTurns = []
      g.orquesta.machine(m).agents.onTurn((event) => g.e2eTurns?.push(event))
      await g.orquesta.machine(m).agents.watchTurn([id])
    },
    [machineId, agentId] as const
  )
}

const turnEvents = (page: Page): Promise<AgentTurnEvent[]> => page.evaluate(() => (globalThis as unknown as Bridge).e2eTurns ?? [])

const write = (page: Page, machineId: string, id: string, data: string): Promise<void> =>
  page.evaluate(([m, a, d]) => (globalThis as unknown as Bridge).orquesta.machine(m).agents.write(a, d), [machineId, id, data] as const)

const timeline = (page: Page, machineId: string, id: string, request: TurnTimelineRequest): Promise<TurnTimeline> =>
  page.evaluate(
    ([m, a, r]) => (globalThis as unknown as Bridge).orquesta.machine(m).agents.turnTimeline(a, r),
    [machineId, id, request] as const
  )

/** El turno de `fake:turn` del `claude` falso, en la máquina que sea. */
async function checkClaudeTurn(page: Page, machineId: string, agentId: string): Promise<void> {
  await watch(page, machineId, agentId)
  await write(page, machineId, agentId, 'fake:turn Arregla el login\r')
  await expect.poll(async () => (await turnOf(page, machineId, agentId))?.phase, { timeout: 20_000 }).toBe('done')
  const turn = (await turnOf(page, machineId, agentId)) as TurnDigest
  expect(turn).toMatchObject({ provider: 'claude', turn: 1, partial: false })
  expect(turn.asked?.text).toBe('Arregla el login')
  expect(turn.files).toEqual([{ path: 'src/turno.ts', change: 'edited', added: 2, removed: 1, touches: 1 }])
  expect(turn.tests).toMatchObject({ outcome: 'failed', failed: 1, passed: 4, runner: 'vitest' })
  // El código de salida llega por `PostToolUseFailure`.
  expect(turn.commands.recent[0]).toMatchObject({ text: 'npm test', kind: 'test', outcome: 'failed', exitCode: 1 })
  expect(turn.failure).toMatchObject({ kind: 'command', text: 'npm test', exitCode: 1 })
  expect(turn.unavailable).not.toContain('exitCodes')
  // Mirando: llega por `agent:turn` también.
  await expect.poll(async () => (await turnEvents(page)).at(-1)?.digest.phase, { timeout: 10_000 }).toBe('done')

  const t = await timeline(page, machineId, agentId, { turn: 'current' })
  expect(t.source).toBe('transcript')
  expect(t.entries.map((e) => e.action)).toEqual(['prompt', 'say', 'edit', 'test', 'end'])
  expect(t.entries.find((e) => e.action === 'edit')).toMatchObject({ target: 'src/turno.ts', lines: { added: 2, removed: 1 } })
  expect(t.entries.find((e) => e.action === 'test')).toMatchObject({ outcome: 'failed' })
  // Sin cambios: con el cursor, nada nuevo.
  const again = await timeline(page, machineId, agentId, { turn: 'current', afterSeq: t.lastSeq, epoch: t.epoch })
  expect(again.entries).toEqual([])
}

test('1. Claude: resumen del turno por hooks (con PostToolUseFailure) y línea de tiempo del transcript', async () => {
  test.setTimeout(120_000)
  const launched = await launch(env, { CLAUDE_CONFIG_DIR: claudeConfig(env) })
  app = launched.app
  const page = launched.page
  const machineId = await machineOf(page, null)
  const agentId = await launchAgent(page, machineId, { projectPath: env.repoDir, title: 'Turno', kind: 'claude', worktree: false })
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBeGreaterThan(0)
  await checkClaudeTurn(page, machineId, agentId)
})

test('1b. Claude: autotítulo del ai-title del transcript; un nombre puesto a mano no cambia', async () => {
  test.setTimeout(120_000)
  const launched = await launch(env, { CLAUDE_CONFIG_DIR: claudeConfig(env) })
  app = launched.app
  const page = launched.page
  const machineId = await machineOf(page, null)
  const auto = await launchAgent(page, machineId, { projectPath: env.repoDir, title: 'Agente 1', kind: 'claude', worktree: false })
  const mine = await launchAgent(page, machineId, { projectPath: env.repoDir, title: 'Mi agente', kind: 'claude', worktree: false })
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBe(2)
  // Automático: sin `--name` (así Claude Code escribe su `ai-title`); a mano, con él.
  const [first, second] = claudeLaunches(env) as [string[], string[]]
  expect(first).not.toContain('--name')
  expect(second).toEqual(expect.arrayContaining(['--name', 'Mi agente']))
  await write(page, machineId, auto, 'fake:title Cambios de UI en Foco y Terminales\r')
  await write(page, machineId, mine, 'fake:title Cambios de UI en Foco y Terminales\r')
  const titleOf = async (id: string): Promise<string | undefined> => {
    const list = await page.evaluate((m) => (globalThis as unknown as Bridge).orquesta.machine(m).agents.list(), machineId)
    return list.find((a) => a.record.id === id)?.record.title
  }
  await expect.poll(() => titleOf(auto), { timeout: 20_000 }).toBe('Cambios UI Foco')
  // El de a mano: ya ha acabado su turno (`done`) y sigue igual.
  await expect.poll(async () => (await turnOf(page, machineId, mine))?.phase, { timeout: 20_000 }).toBe('done')
  expect(await titleOf(mine)).toBe('Mi agente')
})

test('2. Grok: resumen del turno por sus hooks y línea de tiempo de updates.jsonl', async () => {
  test.setTimeout(120_000)
  const launched = await launch(env)
  app = launched.app
  const page = launched.page
  const machineId = await machineOf(page, null)
  const created = await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.accounts.createFor('grok', 'Grokito', 80, 24))
  // El `grok login` falso termina solo (~1,5 s) y deja la sesión: hasta entonces no se puede lanzar con esa cuenta.
  await expect
    .poll(
      async () => {
        const state = await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.accounts.refresh())
        return state.accounts.find((a) => a.id === created.account.id)?.auth?.loggedIn ?? null
      },
      { timeout: 30_000 }
    )
    .toBe(true)
  const agentId = await launchAgent(page, machineId, {
    projectPath: env.repoDir,
    title: 'Turno Grok',
    kind: 'claude',
    worktree: false,
    provider: 'grok',
    accountId: created.account.id
  })
  await expect.poll(() => grokLaunches(env).length, { timeout: 30_000 }).toBeGreaterThan(0)
  // Confianza en la carpeta (antes no manda hooks).
  await write(page, machineId, agentId, 'y')
  await expect.poll(() => grokHooksSent(env), { timeout: 15_000 }).toContain('SessionStart')

  await watch(page, machineId, agentId)
  await write(page, machineId, agentId, 'fake:turn Haz el saludo\r')
  await expect.poll(async () => (await turnOf(page, machineId, agentId))?.phase, { timeout: 20_000 }).toBe('done')
  const turn = (await turnOf(page, machineId, agentId)) as TurnDigest
  expect(turn).toMatchObject({ provider: 'grok', turn: 1 })
  expect(turn.asked?.text).toBe('Haz el saludo')
  expect(turn.files).toEqual([{ path: 'hola.txt', change: 'unknown', added: null, removed: null, touches: 1 }])
  expect(turn.commands.recent.at(-1)).toMatchObject({ text: 'npm test', outcome: 'failed', exitCode: 1 })
  expect(turn.tests).toMatchObject({ outcome: 'failed', failed: 1, passed: 4 })
  expect(turn.unavailable).toEqual(expect.arrayContaining(['answerInApp', 'lineCounts']))
  await expect.poll(async () => (await turnEvents(page)).at(-1)?.digest.phase, { timeout: 10_000 }).toBe('done')

  const t = await timeline(page, machineId, agentId, { turn: 'current' })
  expect(t.source).toBe('session')
  expect(t.entries.map((e) => e.action)).toEqual(['prompt', 'say', 'create', 'test', 'end'])
  expect(t.entries.find((e) => e.action === 'create')).toMatchObject({ target: 'hola.txt', lines: { added: 1, removed: 0 } })
  expect(t.tokens).toEqual({ input: 50, output: 9 })
  expect(JSON.stringify(t)).not.toContain('pienso')
})

test('3. otra máquina: el resumen y la línea de tiempo de un agente de B, desde la ventana de A', async () => {
  test.setTimeout(240_000)
  envB = createEnv()
  const remote = await startRemoteHost(envB, { name: 'torre-turnos', ip: '127.0.0.2', extraEnv: { CLAUDE_CONFIG_DIR: claudeConfig(envB) } })
  const code = await pairCodeOf(envB)
  const launched = await launch(env, tailscaleEnv(env, 'portatil-a'))
  app = launched.app
  const page = launched.page
  await connectMachine(page, { address: remote.address, code, name: 'Torre T' })
  const agentId = await launchAgent(page, remote.machineId, { projectPath: envB.repoDir, title: 'Turno remoto', kind: 'claude', worktree: false })
  await expect.poll(() => claudeLaunches(envB as Env).length, { timeout: 30_000 }).toBeGreaterThan(0)
  await checkClaudeTurn(page, remote.machineId, agentId)
})
