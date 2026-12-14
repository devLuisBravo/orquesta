// La consola (ConPTY) de cada terminal se cierra cuando su proceso termina: sin `conhost.exe` huérfanos en el anfitrión.
// Cada PTY de node-pty en Windows tiene un `conhost.exe` hijo del anfitrión; si nadie cierra la consola tras una
// salida natural, se queda vivo (unos 10 MB y 120 handles) para siempre. Anfitrión sin ventana, como `host.spec.ts`.
import { expect, test } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import treeKill from 'tree-kill'
import { HOST_INVOKE, HOST_SEND } from '@shared/ipc'
import type { AgentInfo } from '@shared/types'
import { ensureHost } from '../src/main/client/hostLauncher'
import type { EnsuredHost } from '../src/main/client/hostLauncher'
import { MachineConnection } from '../src/main/client/machineConnection'
import { pidAlive, readHostLock, readLocalToken } from '../src/main/host/hostLock'
import type { HostLock } from '../src/main/host/hostLock'
import { appEnv, claudeLaunches, cleanupEnvs, createEnv, electronPath, ROOT } from './helpers'
import type { Env } from './helpers'

const HOST_SCRIPT = join(ROOT, 'out', 'main', 'host.js')

let env: Env
let children: ChildProcess[]
let connections: MachineConnection[]
/** Procesos que deja el `claude` falso (`fake:orphan`): se matan al terminar si siguen vivos. */
let orphans: number[]

test.skip(process.platform !== 'win32', 'ConPTY solo existe en Windows')

test.beforeEach(() => {
  env = createEnv()
  children = []
  connections = []
  orphans = []
})

test.afterEach(async () => {
  await Promise.all(connections.map((c) => c.close()))
  const pids = new Set<number>(orphans.filter(pidAlive))
  for (const child of children) {
    if (child.pid && child.exitCode === null && child.signalCode === null) pids.add(child.pid)
  }
  const lock = await readHostLock(env.userData)
  if (lock && pidAlive(lock.pid)) pids.add(lock.pid)
  await Promise.all([...pids].map((pid) => new Promise<void>((done) => treeKill(pid, 'SIGKILL', () => done()))))
  cleanupEnvs()
})

function trackedSpawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  const child = spawn(command, [...args], options)
  children.push(child)
  return child
}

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
  const connection = new MachineConnection({
    endpoint: lock.endpoint,
    token: token ?? '',
    client: { kind: 'desktop', version: 'e2e' }
  })
  connections.push(connection)
  connection.start()
  await connection.ready()
  return connection
}

/** PIDs de los `conhost.exe` hijos directos de `parentPid`. */
function conhostsOf(parentPid: number): number[] {
  const out = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Get-CimInstance Win32_Process -Filter "ParentProcessId=${parentPid} AND Name='conhost.exe'" | ForEach-Object { $_.ProcessId }`
    ],
    { encoding: 'utf8', windowsHide: true }
  )
  return out
    .split(/\r?\n/)
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0)
}

async function launchAgent(connection: MachineConnection, title: string): Promise<AgentInfo> {
  const before = claudeLaunches(env).length
  const launched = await connection.invoke(HOST_INVOKE.agentLaunch, [
    { projectPath: env.repoDir, title, kind: 'claude', worktree: false, cols: 100, rows: 30 }
  ])
  if (!launched.ok) throw new Error(launched.error)
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBe(before + 1)
  return launched.value
}

/** Lanza un agente y devuelve su PID y el `conhost.exe` nuevo de su PTY. */
async function agentWithConsole(connection: MachineConnection, hostPid: number, title: string): Promise<{ agent: AgentInfo; conhost: number }> {
  const before = new Set(conhostsOf(hostPid))
  const agent = await launchAgent(connection, title)
  let fresh: number[] = []
  await expect
    .poll(() => (fresh = conhostsOf(hostPid).filter((pid) => !before.has(pid))).length, { timeout: 10_000 })
    .toBe(1)
  return { agent, conhost: fresh[0] as number }
}

function orphanPids(): number[] {
  return readFileSync(env.claudeLog, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { orphanPid?: number })
    .flatMap((entry) => (typeof entry.orphanPid === 'number' ? [entry.orphanPid] : []))
}

test('salida natural y cierre desde Orquesta: la consola de cada agente se cierra', async () => {
  const { lock } = await ensure()
  const connection = await connect(lock)

  // Sale solo (`/exit`): nadie llama a `pty.kill()`.
  const first = await agentWithConsole(connection, lock.pid, 'Agente que sale solo')
  connection.send(HOST_SEND.agentWrite, [first.agent.record.id, 'fake:exit\r'])
  await expect.poll(() => pidAlive(first.agent.runtime.pid as number), { timeout: 15_000 }).toBe(false)
  // La comprobación va 10 s después del `exit` (fuera de la parada) y lista procesos con PowerShell.
  await expect.poll(() => conhostsOf(lock.pid).includes(first.conhost), { timeout: 30_000 }).toBe(false)

  // Cerrar desde Orquesta (dos Ctrl+C: también sale solo, sin `pty.kill()`).
  const second = await agentWithConsole(connection, lock.pid, 'Agente que se cierra')
  const closed = await connection.invoke(HOST_INVOKE.agentClose, [second.agent.record.id])
  expect(closed.ok && closed.value.runtime.status).toBe('closed')
  await expect.poll(() => conhostsOf(lock.pid).includes(second.conhost), { timeout: 30_000 }).toBe(false)
})

test('un proceso que sigue vivo en la consola no se mata: la consola se cierra cuando termina', async () => {
  test.setTimeout(150_000)
  const { lock } = await ensure()
  const connection = await connect(lock)
  const { agent, conhost } = await agentWithConsole(connection, lock.pid, 'Agente que deja un hijo')

  // Sale y deja un hijo vivo 20 s en su consola.
  connection.send(HOST_SEND.agentWrite, [agent.record.id, 'fake:orphan 20000\r'])
  await expect.poll(() => orphanPids().length, { timeout: 15_000 }).toBe(1)
  const orphan = orphanPids()[0] as number
  orphans.push(orphan)
  await expect.poll(() => pidAlive(agent.runtime.pid as number), { timeout: 15_000 }).toBe(false)

  // Pasada la primera comprobación (10 s tras el `exit`, que llega 1 s después), el hijo sigue vivo y su consola también.
  await new Promise((done) => setTimeout(done, 15_000))
  expect(pidAlive(orphan)).toBe(true)
  expect(conhostsOf(lock.pid)).toContain(conhost)

  // Al terminar el hijo, la consola se cierra en el siguiente intento.
  await expect.poll(() => pidAlive(orphan), { timeout: 30_000 }).toBe(false)
  await expect.poll(() => conhostsOf(lock.pid).includes(conhost), { timeout: 60_000, intervals: [2000] }).toBe(false)
})
