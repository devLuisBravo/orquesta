// Servicio de la copia con git real, un remoto bare local en lugar de GitHub (`url.<bare>.insteadOf`) y una `gh` falsa:
// solo sube si algo cambió, comprueba la visibilidad antes de cada push y nunca copia los repos públicos.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackupRepoStatus, BackupVisibility } from '@shared/backup'
import { cleanEnv } from '../env/shellEnv'
import { BackupService } from './backupService'
import type { GhRepoClient, GhRepoView } from './ghRepo'
import { createBackupGit } from './git'

const URL = 'https://github.com/prueba/demo.git'
const MACHINE = '082782f1-e4f5-40b7-ac43-02fad082a7dd'

// git real en Windows: cada proceso ~100 ms, bastante más con toda la batería en paralelo.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 })

let base: string
let repo: string
let remote: string
let service: BackupService
let events: BackupRepoStatus[]
let visibility: BackupVisibility
let owner: string
let login: string | null
let view: ReturnType<typeof vi.fn>

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Prueba', '-c', 'user.email=prueba@example.com', ...args], { cwd, encoding: 'utf8' })
}

function remoteRefs(): string[] {
  return sh(remote, 'for-each-ref', '--format=%(refname)', 'refs/orquesta').split('\n').filter(Boolean)
}

function gh(): GhRepoClient {
  view = vi.fn(
    async (): Promise<GhRepoView> => ({ ok: true, repo: { id: 'R_1', visibility, viewerPermission: 'ADMIN', owner } })
  )
  return {
    cliPath: async () => null,
    isRealCli: () => false,
    view: view as unknown as GhRepoClient['view'],
    createPrivate: async () => {
      throw new Error('no en estos tests')
    }
  }
}

function create(overrides: Partial<ConstructorParameters<typeof BackupService>[0]> = {}): BackupService {
  const env = {
    ...cleanEnv(process.env),
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${remote.replace(/\\/g, '/')}.insteadOf`,
    GIT_CONFIG_VALUE_0: URL
  }
  return new BackupService({
    git: createBackupGit({ getEnv: async () => env }),
    gh: gh(),
    githubLogin: async () => login,
    identity: () => ({ machineId: MACHINE, name: 'Portátil' }),
    dataDir: join(base, 'userdata', 'backup'),
    emit: (status) => events.push(status),
    intervalMs: 3_600_000,
    ...overrides
  })
}

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'orquesta-backup-svc-'))
  repo = join(base, 'repo')
  remote = join(base, 'remote.git')
  mkdirSync(repo)
  sh(base, 'init', '-q', '--bare', '-b', 'main', remote)
  sh(repo, 'init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'README.md'), '# demo\n')
  sh(repo, 'add', '.')
  sh(repo, 'commit', '-q', '-m', 'inicio')
  sh(repo, 'remote', 'add', 'origin', URL)
  events = []
  visibility = 'PRIVATE'
  owner = 'prueba'
  login = 'prueba'
  service = create()
  await service.start()
})

afterEach(async () => {
  await service.stop()
  // Un git que tarde en soltar la carpeta no hace fallar la prueba.
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {
    // Se queda en la carpeta temporal.
  }
})

describe('BackupService', () => {
  it('copia al activar y con «Copiar ahora» solo si algo cambió', async () => {
    expect((await service.status(repo)).state).toBe('off')
    writeFileSync(join(repo, 'trabajo.txt'), 'sin commit\n')
    await service.set(repo, { enabled: true })
    const status = await service.runNow(repo)
    expect(status).toMatchObject({ enabled: true, state: 'ok', remote: { nameWithOwner: 'prueba/demo', personal: true, visibility: 'PRIVATE' } })
    expect(status.lastCopyAt).toBeTruthy()
    const refs = remoteRefs()
    expect(refs).toHaveLength(1)
    expect(refs[0]).toMatch(/^refs\/orquesta\/backup\/082782f1e4f5\/\d{8}T\d{6}Z\/main$/)
    expect(sh(remote, 'show', `${refs[0]}:trabajo.txt`)).toBe('sin commit\n')
    const calls = view.mock.calls.length

    // Sin cambios: ni commit, ni push, ni llamada a la API.
    await service.runNow(repo)
    expect(remoteRefs()).toHaveLength(1)
    expect(view.mock.calls.length).toBe(calls)

    writeFileSync(join(repo, 'trabajo.txt'), 'otro cambio\n')
    await service.runNow(repo)
    expect(remoteRefs()).toHaveLength(2)
    expect(events.some((e) => e.state === 'running')).toBe(true)
  })

  it('un repo público nunca se copia', async () => {
    visibility = 'PUBLIC'
    writeFileSync(join(repo, 'trabajo.txt'), 'sin commit\n')
    await service.set(repo, { enabled: true })
    const status = await service.runNow(repo)
    expect(status).toMatchObject({ state: 'error', problem: 'public' })
    expect(remoteRefs()).toEqual([])
    // Bloqueado sin cambios: no vuelve a preguntar ni a construir en cada pasada.
    const calls = view.mock.calls.length
    await (service as unknown as { enqueue(r: string, s: boolean): Promise<void> }).enqueue(repo, true)
    expect(view.mock.calls.length).toBe(calls)
  })

  it('un repo interno o sin sesión de GitHub, tampoco', async () => {
    visibility = 'INTERNAL'
    writeFileSync(join(repo, 'x.txt'), 'x\n')
    await service.set(repo, { enabled: true })
    expect(await service.runNow(repo)).toMatchObject({ problem: 'internal' })
    login = null
    visibility = 'PRIVATE'
    expect(await service.runNow(repo)).toMatchObject({ problem: 'no-github' })
    expect(remoteRefs()).toEqual([])
  })

  it('un repo de otra cuenta u organización pide confirmación; confirmado, se copia', async () => {
    owner = 'una-empresa'
    writeFileSync(join(repo, 'x.txt'), 'x\n')
    await service.set(repo, { enabled: true })
    expect(await service.runNow(repo)).toMatchObject({ problem: 'needs-confirm', remote: { personal: false } })
    expect(remoteRefs()).toEqual([])
    await service.set(repo, { enabled: true, confirmShared: true })
    expect(await service.runNow(repo)).toMatchObject({ state: 'ok' })
    expect(remoteRefs()).toHaveLength(1)
  })

  it('«Listo» de un agente copia tras la espera', async () => {
    await service.stop()
    service = create({ doneDelayMs: 50 })
    await service.start()
    await service.set(repo, { enabled: true })
    await vi.waitFor(() => expect(remoteRefs()).toHaveLength(1), { timeout: 15_000 })
    writeFileSync(join(repo, 'agente.txt'), 'hecho\n')
    service.onAgentDone(repo)
    service.onAgentDone(repo)
    await vi.waitFor(() => expect(remoteRefs()).toHaveLength(2), { timeout: 15_000 })
  })

  it('con git a medias se aplaza y luego copia', async () => {
    await service.stop()
    service = create({ busyRetryMs: 300 })
    await service.start()
    writeFileSync(join(repo, '.git', 'index.lock'), '')
    writeFileSync(join(repo, 'x.txt'), 'x\n')
    await service.set(repo, { enabled: true })
    await service.runNow(repo)
    expect(remoteRefs()).toEqual([])
    rmSync(join(repo, '.git', 'index.lock'))
    await vi.waitFor(() => expect(remoteRefs()).toHaveLength(1), { timeout: 15_000 })
  })

  it('lista las copias y recupera una como rama nueva', async () => {
    writeFileSync(join(repo, 'x.txt'), 'recuperable\n')
    await service.set(repo, { enabled: true })
    await service.runNow(repo)
    const copies = await service.list(repo)
    expect(copies).toHaveLength(1)
    expect(copies[0]).toMatchObject({ thisMachine: true, branch: 'main' })
    const { branch } = await service.restore(repo, copies[0]!.ref)
    expect(sh(repo, 'show', `${branch}:x.txt`)).toBe('recuperable\n')
    await expect(service.restore(repo, 'refs/heads/main')).rejects.toThrow()
    await service.deleteCopies(repo, 'this-machine')
    expect(remoteRefs()).toEqual([])
  })

  it('sin remoto de GitHub: «Sin remoto» y ofrece crear el repo', async () => {
    sh(repo, 'remote', 'remove', 'origin')
    await service.set(repo, { enabled: true })
    const status = await service.runNow(repo)
    expect(status).toMatchObject({ state: 'error', problem: 'no-remote', canCreateRepo: true, remote: null })
    login = null
    expect((await service.status(repo)).canCreateRepo).toBe(false)
  })

  it('el estado sobrevive a un reinicio (state.json)', async () => {
    writeFileSync(join(repo, 'x.txt'), 'x\n')
    await service.set(repo, { enabled: true })
    await service.runNow(repo)
    await service.stop()
    service = create()
    await service.start()
    const status = await service.status(repo)
    expect(status).toMatchObject({ enabled: true, state: 'ok' })
    expect(status.targets[0]).toMatchObject({ label: 'main', files: 1 })
  })
})
