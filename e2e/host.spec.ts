// Anfitrión sin ventana: `out/main/host.js` con Electron en modo Node (`ELECTRON_RUN_AS_NODE=1`), lanzado con
// `ensureHost` como lo hará la ventana, y un visor que le habla por el pipe local con `MachineConnection`. La escucha
// por Tailscale, con la CLI falsa (`ORQUESTA_TAILSCALE_CLI`) dando 127.0.0.1 como IP de Tailscale.
import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { connect as connectSocket } from 'node:net'
import { join } from 'node:path'
import treeKill from 'tree-kill'
import { HOST_EVENT, HOST_INVOKE, HOST_LOCAL_INVOKE, HOST_SEND } from '@shared/ipc'
import { PROTOCOL } from '@shared/protocol'
import type { HostMessage, PairedMessage } from '@shared/protocol'
import type { AgentDataEvent, AgentInfo, HostStatus } from '@shared/types'
import { ensureHost } from '../src/main/client/hostLauncher'
import type { EnsuredHost } from '../src/main/client/hostLauncher'
import { MachineConnection } from '../src/main/client/machineConnection'
import { HOST_CONFIG_FILE, HOST_LOCK_FILE, pidAlive, readHostLock, readLocalToken } from '../src/main/host/hostLock'
import type { HostLock } from '../src/main/host/hostLock'
import { CLIENT_FRAME_MAX_BYTES, encodeFrame, FrameDecoder, HOST_FRAME_MAX_BYTES } from '../src/main/net/framing'
import { appEnv, claudeInputs, claudeLaunches, cleanupEnvs, createEnv, electronPath, ROOT } from './helpers'
import type { Env } from './helpers'

const HOST_SCRIPT = join(ROOT, 'out', 'main', 'host.js')
const FAKE_TAILSCALE = join(ROOT, 'e2e', 'fixtures', 'fake-tailscale', 'fake-tailscale.mjs')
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
function ensure(extraEnv: Record<string, string> = {}): Promise<EnsuredHost> {
  return ensureHost({
    userDataDir: env.userData,
    execPath: electronPath,
    hostScript: HOST_SCRIPT,
    deps: { env: appEnv(env, extraEnv), spawn: trackedSpawn }
  })
}

/** `orquesta.json` del perfil tal cual está en disco. */
function savedStore(): { resumeOnStart?: string[]; agents: { id: string; endedWithApp?: boolean }[] } {
  return JSON.parse(readFileSync(join(env.userData, 'orquesta.json'), 'utf8')) as {
    resumeOnStart?: string[]
    agents: { id: string; endedWithApp?: boolean }[]
  }
}

/** Lanza un agente en el repo del perfil y espera a que el `claude` falso arranque. */
async function launchAgent(connection: MachineConnection, title: string): Promise<AgentInfo> {
  const before = claudeLaunches(env).length
  const launched = await connection.invoke(HOST_INVOKE.agentLaunch, [
    { projectPath: env.repoDir, title, kind: 'claude', worktree: false, cols: 100, rows: 30 }
  ])
  if (!launched.ok) throw new Error(launched.error)
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBe(before + 1)
  return launched.value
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
  // La compilación de `out/` (con `define`), la misma en el lock y en `welcome`.
  expect(lock.buildId).toMatch(/^\d{8}T\d{6}Z-[0-9a-f]{8}$/)
  expect(welcome.buildId).toBe(lock.buildId)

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

  // Estado del proceso, para «Parar este equipo» y comparar compilaciones.
  const status = await connection.invoke(HOST_LOCAL_INVOKE.hostStatus, [])
  const expected: HostStatus = {
    pid: lock.pid,
    version: APP_VERSION,
    buildId: lock.buildId ?? '',
    startedAt: lock.startedAt,
    viewers: 1,
    liveWork: { agents: 1, servers: 0 }
  }
  expect(status.ok && status.value).toEqual(expected)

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

test('un visor que llega mientras el anfitrión se para espera a que suelte el lock y después lanza otro', async () => {
  const first = await ensure()
  const connection = await connect(first.lock)
  await connection.ready()
  // Con un agente vivo, la parada tarda un poco (cerrarlo y guardar): da tiempo a verla.
  await launchAgent(connection, 'Agente que alarga la parada')

  const lockFile = join(env.userData, HOST_LOCK_FILE)
  const lockNow = (): HostLock | null => {
    try {
      return JSON.parse(readFileSync(lockFile, 'utf8')) as HostLock
    } catch {
      return null
    }
  }
  /** Lo que había en `host.lock` justo al lanzar el segundo anfitrión. */
  let lockAtLaunch: HostLock | null | undefined
  const firstExited = exitCodeOf(children[0])
  void connection.invoke(HOST_LOCAL_INVOKE.hostStop, [])
  await expect.poll(() => lockNow()?.stopping ?? false, { intervals: [5], timeout: 10_000 }).toBe(true)
  expect(await readHostLock(env.userData)).toMatchObject({ pid: first.lock.pid, stopping: true })

  const second = await ensureHost({
    userDataDir: env.userData,
    execPath: electronPath,
    hostScript: HOST_SCRIPT,
    deps: {
      env: appEnv(env),
      spawn: (command, args, options) => {
        lockAtLaunch = lockNow()
        return trackedSpawn(command, args, options)
      }
    }
  })
  expect(await firstExited).toBe(0)
  expect(second.launched).toBe(true)
  expect(second.lock.pid).not.toBe(first.lock.pid)
  // No se lanzó hasta que el primero terminó de guardar y soltó el lock.
  expect(lockAtLaunch).toBeNull()
  expect(savedStore().agents).toHaveLength(1)
  expect(savedStore().agents[0]).toMatchObject({ endedWithApp: true })

  const viewer = await connect(second.lock)
  await viewer.ready()
  const exited = exitCodeOf(children[1])
  expect((await viewer.invoke(HOST_LOCAL_INVOKE.hostStop, [])).ok).toBe(true)
  expect(await exited).toBe(0)
})

test('actualizar: `host:stop` con `forUpdate` y el anfitrión nuevo reanuda el agente vivo con `--resume`', async () => {
  const first = await ensure()
  const connection = await connect(first.lock)
  await connection.ready()
  const agent = await launchAgent(connection, 'Agente que sobrevive a actualizar')
  const agentId = agent.record.id
  const launch = claudeLaunches(env)[0]
  const sessionId = launch[launch.indexOf('--session-id') + 1]
  expect(sessionId).toBeTruthy()

  // El actualizador para el anfitrión: los agentes vivos quedan apuntados para volver.
  const exited = exitCodeOf(children[0])
  expect(await connection.invoke(HOST_LOCAL_INVOKE.hostStop, [{ forUpdate: true }])).toEqual({ ok: true, value: undefined })
  expect(await exited).toBe(0)
  expect(existsSync(join(env.userData, HOST_LOCK_FILE))).toBe(false)
  expect(savedStore().resumeOnStart).toEqual([agentId])
  expect(savedStore().agents.find((a) => a.id === agentId)).toMatchObject({ endedWithApp: true })
  if (agent.runtime.pid) await expect.poll(() => pidAlive(agent.runtime.pid as number), { timeout: 10_000 }).toBe(false)
  expect(hostLog()).toMatch(/Parando \(host:stop para actualizar\)/)

  // Vuelve el anfitrión (la versión nueva): reanuda solo ese agente, con su sesión.
  const second = await ensure()
  expect(second.launched).toBe(true)
  expect(second.lock.pid).not.toBe(first.lock.pid)
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBe(2)
  const resumed = claudeLaunches(env)[1]
  expect(resumed).toContain('--resume')
  expect(resumed[resumed.indexOf('--resume') + 1]).toBe(sessionId)
  await expect.poll(() => savedStore().resumeOnStart, { timeout: 10_000 }).toBeUndefined()

  const viewer = await connect(second.lock)
  await viewer.ready()
  const list = await viewer.invoke(HOST_INVOKE.agentsList, [])
  if (!list.ok) throw new Error(list.error)
  const again = list.value.find((a) => a.record.id === agentId)
  expect(again?.runtime.status).toBe('running')
  expect(hostLog()).toMatch(/Reanudando 1 agente\(s\) que seguían vivos al actualizar/)

  // Limpieza: parar el nuevo sin dejar el agente huérfano.
  const exitedAgain = exitCodeOf(children[1])
  expect((await viewer.invoke(HOST_LOCAL_INVOKE.hostStop, [])).ok).toBe(true)
  expect(await exitedAgain).toBe(0)
  if (again?.runtime.pid) await expect.poll(() => pidAlive(again.runtime.pid as number), { timeout: 10_000 }).toBe(false)
  expect(savedStore()).not.toHaveProperty('resumeOnStart')
})

test('sin visores ni trabajo, el anfitrión se apaga solo; un visor conectado lo impide', async () => {
  const { lock } = await ensure({ ORQUESTA_HOST_IDLE_MS: '1000' })
  const host = children[0]
  const viewer = await connect(lock)
  await viewer.ready()
  // Con un visor, ni a los 3 s.
  await new Promise((r) => setTimeout(r, 3000))
  expect(host.exitCode).toBeNull()
  expect(pidAlive(lock.pid)).toBe(true)

  const exited = exitCodeOf(host)
  await viewer.close()
  expect(await exited).toBe(0)
  expect(existsSync(join(env.userData, HOST_LOCK_FILE))).toBe(false)
  expect(hostLog()).toMatch(/Sin visores ni trabajo en 1 s: se apaga solo/)
  expect(hostLog()).toMatch(/Parando \(inactividad\)/)
  expect(hostLog()).toMatch(/Parado \(código 0\)/)
})

test('sin visores pero con un agente vivo, el anfitrión sigue', async () => {
  const { lock } = await ensure({ ORQUESTA_HOST_IDLE_MS: '1000' })
  const host = children[0]
  const viewer = await connect(lock)
  await viewer.ready()
  const agent = await launchAgent(viewer, 'Agente sin visor')
  await viewer.close()

  await expect.poll(() => hostLog(), { timeout: 15_000 }).toMatch(/Sin visores, pero con agentes o servidores en marcha: sigue/)
  // Varias vueltas del temporizador después, sigue vivo con su agente.
  await new Promise((r) => setTimeout(r, 3000))
  expect(host.exitCode).toBeNull()
  expect(pidAlive(lock.pid)).toBe(true)
  if (agent.runtime.pid) expect(pidAlive(agent.runtime.pid)).toBe(true)
  expect(hostLog()).not.toMatch(/Parando/)

  // Limpieza sin huérfanos: otro visor lo para.
  const again = await connect(lock)
  await again.ready()
  const exited = exitCodeOf(host)
  expect((await again.invoke(HOST_LOCAL_INVOKE.hostStop, [])).ok).toBe(true)
  expect(await exited).toBe(0)
  if (agent.runtime.pid) await expect.poll(() => pidAlive(agent.runtime.pid as number), { timeout: 10_000 }).toBe(false)
})

/** Lo que hará otro equipo con un código: `pair` por TCP y, si vale, `paired` con su token (y el anfitrión cierra). */
function pairOverTcp(
  port: number,
  fields: { code: string; deviceId: string; deviceName: string; kind: 'desktop' | 'web' }
): Promise<PairedMessage> {
  return new Promise((resolve, reject) => {
    const socket = connectSocket({ host: '127.0.0.1', port })
    const decoder = new FrameDecoder({ maxBytes: HOST_FRAME_MAX_BYTES })
    socket.once('connect', () =>
      socket.write(
        encodeFrame({ t: 'pair', protocol: PROTOCOL, minProtocol: PROTOCOL, ...fields }, { maxBytes: CLIENT_FRAME_MAX_BYTES })
      )
    )
    socket.on('data', (chunk: Buffer) =>
      decoder.push(chunk, (raw) => {
        const message = raw as HostMessage
        if (message.t === 'paired') resolve(message)
        else if (message.t === 'fail') reject(new Error(`${message.code}: ${message.message}`))
      })
    )
    socket.on('error', reject)
    socket.on('close', () => reject(new Error('El anfitrión cerró sin responder al emparejamiento.')))
  })
}

test('escucha por Tailscale: emparejar con un código, conectar por TCP, listar spaces y revocar', async () => {
  const stateFile = join(env.base, 'fake-tailscale.json')
  writeFileSync(
    stateFile,
    JSON.stringify({
      status: {
        BackendState: 'Running',
        TailscaleIPs: ['127.0.0.1'],
        MagicDNSSuffix: 'fake.ts.net',
        Self: { HostName: 'fake-host', DNSName: 'fake-host.fake.ts.net.', OS: 'windows', TailscaleIPs: ['127.0.0.1'], Online: true }
      },
      whois: {
        '*': {
          Node: { Name: 'portatil.fake.ts.net.', ComputedName: 'portatil', Hostinfo: { Hostname: 'portatil', OS: 'windows' } },
          UserProfile: { LoginName: 'ana@example.com', DisplayName: 'Ana' }
        }
      }
    })
  )
  const { lock } = await ensure({ ORQUESTA_TAILSCALE_CLI: FAKE_TAILSCALE, ORQUESTA_FAKE_TAILSCALE_STATE: stateFile })
  const host = children[0]
  expect(lock.tcp).toBeNull()
  const local = await connect(lock)
  await local.ready()
  // Apagada por defecto.
  expect(await local.invoke(HOST_LOCAL_INVOKE.listenGet, [])).toEqual({
    ok: true,
    value: { config: { enabled: false, port: 47100 }, state: { kind: 'off' } }
  })

  // 1. Activarla (puerto libre) por el pipe local. 2. `listen:get` da la dirección, y `host.lock` también.
  const set = await local.invoke(HOST_LOCAL_INVOKE.listenSet, [{ enabled: true, port: 0 }])
  if (!set.ok) throw new Error(set.error)
  expect(set.value.state).toMatchObject({ kind: 'listening', addresses: ['127.0.0.1'] })
  const got = await local.invoke(HOST_LOCAL_INVOKE.listenGet, [])
  if (!got.ok || got.value.state.kind !== 'listening') throw new Error('No escucha por Tailscale')
  const { port } = got.value.state
  expect(port).toBeGreaterThan(0)
  expect((await readHostLock(env.userData))?.tcp).toEqual({ addr: '127.0.0.1', port })
  const tailscale = await local.invoke(HOST_INVOKE.tailscaleStatus, [])
  expect(tailscale.ok && tailscale.value.kind).toBe('running')

  // 3. Un código. 4. El otro equipo se empareja por TCP, conecta con su token y lista los spaces.
  const code = await local.invoke(HOST_LOCAL_INVOKE.pairCreate, [])
  if (!code.ok) throw new Error(code.error)
  const deviceId = randomUUID()
  const paired = await pairOverTcp(port, { code: code.value.display, deviceId, deviceName: 'Portátil e2e', kind: 'desktop' })
  expect(paired).toMatchObject({ t: 'paired', machineId: lock.machineId, deviceId })
  expect(await local.invoke(HOST_LOCAL_INVOKE.pairActive, [])).toEqual({ ok: true, value: null })

  const remote = new MachineConnection({
    endpoint: { host: '127.0.0.1', port },
    token: paired.token,
    client: { kind: 'desktop', version: 'e2e' }
  })
  connections.push(remote)
  remote.start()
  const welcome = await remote.ready()
  expect(welcome).toMatchObject({ scope: 'full', machineId: lock.machineId })
  const spaces = await remote.invoke(HOST_INVOKE.spacesList, [])
  expect(spaces.ok && spaces.value.spaces.map((s) => s.path)).toEqual([env.spaceDir])
  // Lo de esta máquina (rutas, escucha, códigos) no se puede por TCP.
  expect((await remote.invoke(HOST_LOCAL_INVOKE.listenGet, [])).ok).toBe(false)
  const devices = await local.invoke(HOST_INVOKE.devicesList, [])
  expect(devices.ok && devices.value).toEqual([
    expect.objectContaining({ id: deviceId, name: 'Portátil e2e', kind: 'desktop', scope: 'full', tailscale: { node: 'portatil', login: 'ana@example.com' } })
  ])

  // 5. Revocarlo lo corta al momento.
  expect(await local.invoke(HOST_INVOKE.devicesRevoke, [deviceId])).toEqual({ ok: true, value: [] })
  await expect.poll(() => remote.status, { timeout: 10_000 }).toBe('auth-failed')
  expect(remote.lastFailure).toEqual({ code: 'auth', message: 'Este dispositivo ya no tiene acceso a este equipo.' })

  // Parar: sale con 0 y sin dejar nada; ni el token ni el código en los registros.
  const exited = exitCodeOf(host)
  expect((await local.invoke(HOST_LOCAL_INVOKE.hostStop, [])).ok).toBe(true)
  expect(await exited).toBe(0)
  expect(pidAlive(lock.pid)).toBe(false)
  expect(existsSync(join(env.userData, HOST_LOCK_FILE))).toBe(false)
  const audit = readFileSync(join(env.userData, 'logs', 'audit.log'), 'utf8')
  expect(audit).toContain('"event":"paired"')
  expect(audit).toContain('"event":"device-revoked"')
  expect(hostLog()).toMatch(/Escuchando por Tailscale en 127\.0\.0\.1, puerto \d+\./)
  for (const secret of [paired.token, code.value.display, code.value.display.replace('-', '')]) {
    expect(audit).not.toContain(secret)
    expect(hostLog()).not.toContain(secret)
  }
})
