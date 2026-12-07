// Anfitrión sin ventana: `out/main/host.js` con Electron en modo Node (`ELECTRON_RUN_AS_NODE=1`), lanzado con
// `ensureHost` como lo hará la ventana, y un visor que le habla por el pipe local con `MachineConnection`.
import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import treeKill from 'tree-kill'
import { HOST_EVENT, HOST_INVOKE, HOST_LOCAL_INVOKE, HOST_SEND } from '@shared/ipc'
import type { AgentDataEvent } from '@shared/types'
import { ensureHost } from '../src/main/client/hostLauncher'
import type { EnsuredHost } from '../src/main/client/hostLauncher'
import { MachineConnection } from '../src/main/client/machineConnection'
import { HOST_CONFIG_FILE, HOST_LOCK_FILE, pidAlive, readHostLock, readLocalToken } from '../src/main/host/hostLock'
import type { HostLock } from '../src/main/host/hostLock'
import { appEnv, claudeInputs, claudeLaunches, cleanupEnvs, createEnv, electronPath, ROOT } from './helpers'
import type { Env } from './helpers'

const HOST_SCRIPT = join(ROOT, 'out', 'main', 'host.js')
const APP_VERSION = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version

let env: Env
/** Todos los anfitriones lanzados en el test (para no dejar ninguno vivo). */
let children: ChildProcess[]
let connections: MachineConnection[]

test.beforeEach(() => {
  env = createEnv()
  children = []
  connections = []
})

test.afterEach(async () => {
  await Promise.all(connections.map((c) => c.close()))
  // Si algo falló a medias: fuera los anfitriones que sigan vivos (el del lock y los lanzados), con sus agentes.
  const pids = new Set<number>()
  for (const child of children) {
    if (child.pid && child.exitCode === null && child.signalCode === null) pids.add(child.pid)
  }
  const lock = await readHostLock(env.userData)
  if (lock && pidAlive(lock.pid)) pids.add(lock.pid)
  await Promise.all([...pids].map(killTree))
  cleanupEnvs()
})

function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => treeKill(pid, 'SIGKILL', () => resolve()))
}

/** Código de salida del proceso (también si ya salió). */
function exitCodeOf(child: ChildProcess): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode)
  return new Promise((resolve) => child.once('exit', (code) => resolve(code)))
}

/** `spawn` real que apunta cada hijo (para ver cómo sale y matarlo si queda vivo). */
function trackedSpawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  const child = spawn(command, [...args], options)
  children.push(child)
  return child
}

/** Lo que hará la ventana: asegurar el anfitrión de su carpeta de datos. */
function ensure(): Promise<EnsuredHost> {
  return ensureHost({
    userDataDir: env.userData,
    execPath: electronPath,
    hostScript: HOST_SCRIPT,
    deps: { env: appEnv(env), spawn: trackedSpawn }
  })
}

async function connect(lock: HostLock): Promise<MachineConnection> {
  const token = await readLocalToken(env.userData)
  expect(token).toBeTruthy()
  const connection = new MachineConnection({
    endpoint: lock.endpoint,
    token: token ?? '',
    client: { kind: 'desktop', version: 'e2e' }
  })
  connections.push(connection)
  connection.start()
  return connection
}

function hostLog(): string {
  return readFileSync(join(env.userData, 'logs', 'host.log'), 'utf8')
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[@-_]/g

test('anfitrión aparte: saludo, canales, agente y «Parar este equipo»', async () => {
  const { lock, launched } = await ensure()
  expect(launched).toBe(true)
  expect(children).toHaveLength(1)
  const host = children[0]
  expect(lock.pid).toBe(host.pid)
  expect(lock.version).toBe(APP_VERSION)

  const connection = await connect(lock)
  const welcome = await connection.ready()
  const identity = JSON.parse(readFileSync(join(env.userData, HOST_CONFIG_FILE), 'utf8')) as { machineId: string }
  expect(welcome.machineId).toBe(identity.machineId)
  expect(welcome.machineId).toBe(lock.machineId)
  expect(welcome.hostVersion).toBe(APP_VERSION)
  expect(welcome.scope).toBe('local')
  expect(welcome.claudeVersion).toBe('9.9.9 (Claude Code)')

  const info = await connection.invoke(HOST_INVOKE.hostInfo, [])
  expect(info.ok && info.value).toMatchObject({ appVersion: APP_VERSION, claudeVersion: '9.9.9 (Claude Code)' })

  // Un agente en el repo del perfil: su salida llega por la suscripción (`buf` y después `agent:data`).
  const launchedAgent = await connection.invoke(HOST_INVOKE.agentLaunch, [
    { projectPath: env.repoDir, title: 'Agente del anfitrión', kind: 'claude', worktree: false, cols: 100, rows: 30 }
  ])
  if (!launchedAgent.ok) throw new Error(launchedAgent.error)
  const agentId = launchedAgent.value.record.id
  const agentPid = launchedAgent.value.runtime.pid
  let output = ''
  connection.onBuffer((b) => {
    if (b.kind === 'agent' && b.id === agentId) output = b.reset ? b.data : output + b.data
  })
  connection.onEvent((channel, payload) => {
    const event = payload as AgentDataEvent
    if (channel === HOST_EVENT.agentData && event.id === agentId) output += event.data
  })
  connection.subscribe({ kind: 'agent', id: agentId })
  await expect.poll(() => output.replace(ANSI, ''), { timeout: 30_000 }).toContain('FAKE-CLAUDE ARGS')
  expect(claudeLaunches(env)).toHaveLength(1)
  expect(claudeLaunches(env)[0]).toContain('--session-id')

  connection.send(HOST_SEND.agentWrite, [agentId, 'hola desde el visor\r'])
  await expect.poll(() => claudeInputs(env), { timeout: 15_000 }).toContain('hola desde el visor')
  await expect.poll(() => output.replace(ANSI, ''), { timeout: 15_000 }).toContain('eco: hola desde el visor')

  // «Parar este equipo»: responde, sale con 0, borra el lock y el agente queda «de la última vez».
  const exited = exitCodeOf(host)
  const stopped = await connection.invoke(HOST_LOCAL_INVOKE.hostStop, [])
  expect(stopped).toEqual({ ok: true, value: undefined })
  expect(await exited).toBe(0)
  expect(existsSync(join(env.userData, HOST_LOCK_FILE))).toBe(false)
  const saved = JSON.parse(readFileSync(join(env.userData, 'orquesta.json'), 'utf8')) as {
    agents: { id: string; endedWithApp?: boolean }[]
  }
  expect(saved.agents.find((a) => a.id === agentId)).toMatchObject({ endedWithApp: true })
  if (agentPid) await expect.poll(() => pidAlive(agentPid), { timeout: 10_000 }).toBe(false)
  expect(hostLog()).toMatch(/Parando \(host:stop\)/)
  expect(hostLog()).toMatch(/Parado \(código 0\)/)
})

test('un segundo anfitrión con la misma carpeta sale solo y el primero sigue respondiendo', async () => {
  const first = await ensure()
  const connection = await connect(first.lock)
  await connection.ready()

  const second = trackedSpawn(electronPath, [HOST_SCRIPT, 'run', '--user-data-dir', env.userData], {
    env: { ...appEnv(env), ELECTRON_RUN_AS_NODE: '1' },
    windowsHide: true,
    stdio: 'ignore'
  })
  expect(await exitCodeOf(second)).toBe(0)
  expect(hostLog()).toMatch(/Ya hay un anfitrión con esta carpeta de datos/)

  expect((await readHostLock(env.userData))?.pid).toBe(first.lock.pid)
  const info = await connection.invoke(HOST_INVOKE.hostInfo, [])
  expect(info.ok).toBe(true)
  expect(connection.status).toBe('online')
  // La ventana lo encontraría sin lanzar otro.
  const again = await ensure()
  expect(again).toEqual({ lock: first.lock, launched: false })
  expect(children).toHaveLength(2)

  const exited = exitCodeOf(children[0])
  expect((await connection.invoke(HOST_LOCAL_INVOKE.hostStop, [])).ok).toBe(true)
  expect(await exited).toBe(0)
})

test('dos visores lanzando a la vez acaban con el mismo anfitrión', async () => {
  const [a, b] = await Promise.all([ensure(), ensure()])
  expect(a.lock).toEqual(b.lock)
  expect(children).toHaveLength(2)
  const winner = children.find((c) => c.pid === a.lock.pid)
  const loser = children.find((c) => c.pid !== a.lock.pid)
  expect(winner).toBeDefined()
  expect(await exitCodeOf(loser as ChildProcess)).toBe(0)

  const connection = await connect(a.lock)
  await connection.ready()
  const exited = exitCodeOf(winner as ChildProcess)
  expect((await connection.invoke(HOST_LOCAL_INVOKE.hostStop, [])).ok).toBe(true)
  expect(await exited).toBe(0)
})
