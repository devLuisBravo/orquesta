import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentRecord } from '@shared/types'
import type { PtyExitEvent, PtyProcess, PtySpawnOptions } from '../pty/ptyFactory'
import { AgentHistory } from './agentHistory'
import type { AgentHistoryDeps } from './agentHistory'
import { AgentManager } from './agentManager'

class FakePty implements PtyProcess {
  readonly pid = 77
  private exitListeners: ((e: PtyExitEvent) => void)[] = []
  private dataListeners: ((d: string) => void)[] = []
  private ctrlC = 0
  constructor(readonly options: PtySpawnOptions) {}
  onData(l: (d: string) => void) {
    this.dataListeners.push(l)
    return { dispose: () => undefined }
  }
  onExit(l: (e: PtyExitEvent) => void) {
    this.exitListeners.push(l)
    return { dispose: () => undefined }
  }
  write(data: string): void {
    if (data === '\x03' && ++this.ctrlC >= 2) this.exit(0)
  }
  resize(): void {}
  kill(): void {
    this.exit(1)
  }
  emit(data: string): void {
    for (const l of this.dataListeners) l(data)
  }
  exit(exitCode: number): void {
    for (const l of this.exitListeners) l({ exitCode })
  }
}

const NEW_ID = 'aaaaaaaa-2222-4333-8444-555555555555'
const SLEEPY = 'bbbbbbbb-2222-4333-8444-555555555555'
const ARCHIVED = 'cccccccc-2222-4333-8444-555555555555'

function record(id: string, extra: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id,
    title: `Agente ${id.slice(0, 4)}`,
    projectPath: 'C:\\dev\\a',
    kind: 'claude',
    agentName: null,
    worktree: null,
    branch: 'main',
    model: null,
    effort: null,
    permissionMode: null,
    createdAt: '2026-11-01T10:00:00.000Z',
    lastStatus: 'closed',
    ...extra
  }
}

function setup(overrides: Partial<AgentHistoryDeps> = {}) {
  const records: AgentRecord[] = [
    record(SLEEPY, { endedWithApp: true, currentSessionId: 'dddddddd-2222-4333-8444-555555555555' }),
    record(ARCHIVED, { archivedAt: '2026-11-05T10:00:00.000Z' })
  ]
  const store: AgentHistoryDeps['store'] = {
    getAgents: () => records,
    getAgent: (id) => {
      const r = records.find((a) => a.id === id)
      return r ? structuredClone(r) : undefined
    },
    upsertAgent: (r) => {
      const i = records.findIndex((a) => a.id === r.id)
      if (i === -1) records.push(structuredClone(r))
      else records[i] = structuredClone(r)
    },
    removeAgent: (id) => {
      const i = records.findIndex((a) => a.id === id)
      if (i !== -1) records.splice(i, 1)
      return i !== -1
    }
  }
  const ptys: FakePty[] = []
  const manager = new AgentManager({
    ptyFactory: (o) => {
      const p = new FakePty(o)
      ptys.push(p)
      return p
    },
    platform: 'linux',
    persist: (r) => store.upsertAgent(r),
    emitData: () => undefined,
    emitUpdate: () => undefined,
    pathExists: async () => false,
    currentBranch: async () => null,
    newId: () => NEW_ID,
    now: () => new Date('2026-12-03T10:00:00.000Z')
  })
  const history = new AgentHistory({
    manager,
    store,
    getEnv: async () => ({ PATH: '/bin' }),
    getCliPath: async () => '/bin/claude',
    getSessionHooks: async () => ({ settingsPath: '/o/session.json', token: 't', port: 9 }),
    pathExists: async () => true,
    now: () => new Date('2026-12-03T12:00:00.000Z'),
    ...overrides
  })
  const launchPlan = {
    cliPath: '/bin/claude',
    env: {},
    projectPath: 'C:\\dev\\a',
    title: 'Nuevo',
    kind: 'claude' as const,
    agentName: null,
    worktree: null,
    branch: 'main'
  }
  return { history, manager, records, ptys, launchPlan }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('AgentHistory', () => {
  it('historial: solo lo que no está en la sesión (dormidos y archivados)', () => {
    const { history, manager, launchPlan } = setup()
    manager.launch(launchPlan)
    const list = history.list()
    expect(list.map((r) => r.id)).toEqual([SLEEPY, ARCHIVED])
    expect(list.filter((r) => !r.archivedAt).map((r) => r.id)).toEqual([SLEEPY])
    expect(list.filter((r) => r.archivedAt).map((r) => r.id)).toEqual([ARCHIVED])
  })

  it('archivar: no si está vivo; uno cerrado de la sesión sale de ella; quita endedWithApp', async () => {
    const { history, manager, launchPlan } = setup()
    manager.launch(launchPlan)
    expect(() => history.archive(NEW_ID)).toThrow('Cierra el agente')
    const closing = manager.close(NEW_ID)
    await vi.advanceTimersByTimeAsync(200)
    await closing
    const list = history.archive(NEW_ID)
    expect(manager.has(NEW_ID)).toBe(false)
    expect(list.find((r) => r.id === NEW_ID)?.archivedAt).toBe('2026-12-03T12:00:00.000Z')

    const after = history.archive(SLEEPY).find((r) => r.id === SLEEPY)
    expect(after?.archivedAt).toBe('2026-12-03T12:00:00.000Z')
    expect(after?.endedWithApp).toBeUndefined()
    expect(() => history.archive('eeeeeeee-2222-4333-8444-555555555555')).toThrow('no existe')
  })

  it('restaurar quita archivedAt', () => {
    const { history } = setup()
    const r = history.restore(ARCHIVED).find((a) => a.id === ARCHIVED)
    expect(r).toBeDefined()
    expect(r?.archivedAt).toBeUndefined()
  })

  it('olvidar: solo archivados y nunca de la sesión', () => {
    const { history, manager, launchPlan, records } = setup()
    expect(() => history.forget(SLEEPY)).toThrow('Solo se pueden olvidar agentes archivados.')
    expect(history.forget(ARCHIVED).map((r) => r.id)).toEqual([SLEEPY])
    expect(records.some((r) => r.id === ARCHIVED)).toBe(false)
    manager.launch(launchPlan)
    expect(() => history.forget(NEW_ID)).toThrow('archívalo')
  })

  it('reanudar: la CLI es la del proveedor del registro (sin provider, Claude); sin ella, error', async () => {
    const asked: string[] = []
    const { history, ptys } = setup({
      getCliPath: async (provider) => {
        asked.push(provider)
        return '/bin/claude'
      }
    })
    await history.resume(ARCHIVED, 100, 30)
    expect(asked).toEqual(['claude'])
    expect(ptys[0]?.options.file).toBe('/bin/claude')
    const missing = setup({ getCliPath: async () => null })
    await expect(missing.history.resume(SLEEPY, 100, 30)).rejects.toThrow('No se encontró el ejecutable de claude')
  })

  it('reanudar Grok: sin cascada, `-r` con las instrucciones por --rules y lo de su cuenta preparado', async () => {
    const prepared: [string, string | null][] = []
    const asked: string[] = []
    const { history, ptys, records } = setup({
      getCliPath: async (provider) => {
        asked.push(provider)
        return `/bin/${provider}`
      },
      getAgentAccount: async () => ({ accountId: 'g1', env: { GROK_HOME: '/data/accounts/g1' } }),
      prepareResume: async () => {
        throw new Error('la cascada es de Claude')
      },
      prepareProviderResume: async (record, accountId) => {
        prepared.push([record.id, accountId])
        return { instructions: 'Resumen: …' }
      }
    })
    const i = records.findIndex((r) => r.id === ARCHIVED)
    records[i] = { ...(records[i] as AgentRecord), provider: 'grok', permissionMode: 'bypassPermissions', effort: 'minimal' }
    await history.resume(ARCHIVED, 100, 30)
    expect(asked).toEqual(['grok'])
    expect(prepared).toEqual([[ARCHIVED, 'g1']])
    expect(ptys[0]?.options.file).toBe('/bin/grok')
    expect(ptys[0]?.options.args).toEqual(['-r', ARCHIVED, '--effort', 'minimal', '--permission-mode', 'bypassPermissions', '--rules', 'Resumen: …'])
    expect(ptys[0]?.options.env['GROK_HOME']).toBe('/data/accounts/g1')
  })

  it('reanudar un agente de un proveedor desconocido: error claro, nunca Claude', async () => {
    const asked: string[] = []
    const { history, ptys, records } = setup({ getCliPath: async (p) => (asked.push(p), '/bin/claude') })
    const i = records.findIndex((r) => r.id === ARCHIVED)
    records[i] = { ...(records[i] as AgentRecord), provider: 'codex' }
    await expect(history.resume(ARCHIVED, 100, 30)).rejects.toThrow('«codex»')
    expect(asked).toEqual([])
    expect(ptys).toEqual([])
    // Se sigue viendo en el historial.
    expect(history.list().map((r) => r.id)).toContain(ARCHIVED)
  })

  it('reanudar uno archivado: lo desarchiva, entra en la sesión y sale del historial', async () => {
    const { history, ptys, records } = setup()
    const info = await history.resume(ARCHIVED, 100, 30)
    expect(info.record.id).toBe(ARCHIVED)
    expect(info.runtime.status).toBe('running')
    expect(ptys[0]?.options.args).toEqual(['--resume', ARCHIVED, '--settings', '/o/session.json'])
    expect(ptys[0]?.options.env).toMatchObject({ ORQUESTA_AGENT_ID: ARCHIVED, ORQUESTA_TOKEN: 't', ORQUESTA_PORT: '9' })
    expect(records.find((r) => r.id === ARCHIVED)?.archivedAt).toBeUndefined()
    expect(history.list().map((r) => r.id)).toEqual([SLEEPY])
    await expect(history.resume(ARCHIVED, 100, 30)).rejects.toThrow('ya está en marcha')
  })

  it('reanudar con la cascada: la de ahora, con el registro y la sesión de hooks', async () => {
    const seen: [string, string | undefined][] = []
    const { history, ptys } = setup({
      prepareResume: async (record, session) => {
        seen.push([record.id, session?.settingsPath])
        return {
          settingsPath: '/o/run/abc/settings.json',
          mcpConfigPath: '/o/run/abc/mcp.json',
          addDir: null,
          promptPath: '/o/run/abc/prompt.md',
          env: {},
          runDir: '/o/run/abc'
        }
      }
    })
    await history.resume(ARCHIVED, 100, 30)
    expect(seen).toEqual([[ARCHIVED, '/o/session.json']])
    expect(ptys[0]?.options.args).toEqual([
      '--resume', ARCHIVED,
      '--settings', '/o/run/abc/settings.json',
      '--mcp-config', '/o/run/abc/mcp.json',
      '--append-system-prompt-file', '/o/run/abc/prompt.md'
    ])
  })

  it('reanudar: si la cascada no se puede preparar, no arranca', async () => {
    const { history, ptys } = setup({
      prepareResume: async () => {
        throw new Error('No se pudo leer el settings de sesión')
      }
    })
    await expect(history.resume(ARCHIVED, 100, 30)).rejects.toThrow('No se pudo leer')
    expect(ptys).toHaveLength(0)
  })

  it('reanudar: la última sesión, sin endedWithApp, y detecta «No conversation found»', async () => {
    const { history, ptys, manager } = setup()
    const info = await history.resume(SLEEPY, 80, 24)
    expect(ptys[0]?.options.args).toContain('dddddddd-2222-4333-8444-555555555555')
    expect(info.record.endedWithApp).toBeUndefined()
    ptys[0]?.emit('No conversation found with session ID: dddddddd-2222-4333-8444-555555555555\r\n')
    ptys[0]?.exit(1)
    const after = manager.get(SLEEPY)
    expect(after.runtime.status).toBe('error')
    expect(after.runtime.errorMessage).toMatch(/^La conversación ya no existe/)
  })

  it('reanudar: si la carpeta del worktree ya no existe, se niega', async () => {
    const worktree = { slug: 'wt', path: 'C:\\dev\\a\\.claude\\worktrees\\wt', baseRef: null }
    const { history, ptys, records } = setup({ pathExists: async (p) => p !== worktree.path })
    ;(records[0] as AgentRecord).worktree = worktree
    await expect(history.resume(SLEEPY, 80, 24)).rejects.toThrow('El worktree de este agente ya no existe')
    expect(ptys).toHaveLength(0)
    expect(history.list().map((r) => r.id)).toContain(SLEEPY)
  })

  it('borrar un worktree mientras otro agente se reanuda en él: se niega', async () => {
    const worktree = { slug: 'wt', path: 'C:\\dev\\a\\.claude\\worktrees\\wt', baseRef: null }
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    let envCalls = 0
    const { history, records } = setup({
      getEnv: async () => {
        // Solo la primera llamada (la reanudación) se queda esperando.
        if (envCalls++ === 0) await gate
        return {}
      }
    })
    ;(records[0] as AgentRecord).worktree = worktree
    ;(records[1] as AgentRecord).worktree = { ...worktree }
    const resuming = history.resume(SLEEPY, 80, 24)
    await vi.advanceTimersByTimeAsync(0)
    await expect(history.removeWorktree(ARCHIVED, true)).rejects.toThrow('Se está reanudando un agente en ese worktree.')
    release()
    await resuming
    await expect(history.removeWorktree(ARCHIVED, true)).rejects.toThrow('Hay un agente en marcha en ese worktree.')
  })

  it('reanudar: error si la carpeta del proyecto ya no existe', async () => {
    const { history } = setup({ pathExists: async () => false })
    await expect(history.resume(SLEEPY, 80, 24)).rejects.toThrow('La carpeta del proyecto ya no existe.')
  })

  it('reiniciar: cierre limpio y reanudación del mismo agente', async () => {
    const { history, manager, ptys, launchPlan } = setup()
    manager.launch(launchPlan)
    const restarting = history.restart(NEW_ID, 80, 24)
    await vi.advanceTimersByTimeAsync(200)
    const info = await restarting
    expect(info.record.id).toBe(NEW_ID)
    expect(info.runtime.status).toBe('running')
    expect(ptys).toHaveLength(2)
    expect(ptys[1]?.options.args).toEqual(['--resume', NEW_ID, '--settings', '/o/session.json'])
  })

  it('worktree: sin worktree, estado vacío; borrar, nunca con el agente vivo', async () => {
    const { history, manager, launchPlan } = setup()
    expect(await history.worktreeStatus(SLEEPY)).toEqual({
      exists: false,
      path: null,
      branch: null,
      uncommitted: [],
      unpushed: null,
      checked: true,
      ignored: []
    })
    await expect(history.removeWorktree(SLEEPY, false)).rejects.toThrow('no tiene worktree')
    manager.launch(launchPlan)
    await expect(history.removeWorktree(NEW_ID, true)).rejects.toThrow('Cierra el agente')
  })
})

describe('AgentHistory: worktrees fuera del repo (Grok)', () => {
  function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd,
      encoding: 'utf8',
      windowsHide: true
    }).trim()
  }

  it('borra solo dentro de la carpeta de su cuenta y después lo olvida la CLI; sin carpeta, no borra', async () => {
    vi.useRealTimers()
    const root = await fs.mkdtemp(join(tmpdir(), 'orquesta-hist-grok-'))
    try {
      const repo = join(root, 'repo')
      await fs.mkdir(repo)
      git(repo, 'init', '-q', '-b', 'main')
      await fs.writeFile(join(repo, 'a.txt'), 'a', 'utf8')
      git(repo, 'add', '.')
      git(repo, 'commit', '-q', '-m', 'init')
      const path = join(root, 'home', 'worktrees', 'k', 'uno')
      git(repo, 'worktree', 'add', '-q', '--detach', path)
      const forgotten: string[] = []
      let scopeRoot: string | null = null
      const { history, records } = setup({
        // Con el PATH de verdad: aquí git es el real.
        getEnv: async () => ({ ...process.env }) as Record<string, string>,
        worktreeScope: async () => {
          if (scopeRoot === null) throw new Error('No se sabe dónde guarda los worktrees la cuenta de este agente.')
          return { root: scopeRoot, forget: async (p) => void forgotten.push(p) }
        }
      })
      const rec = records[1] as AgentRecord
      rec.projectPath = repo
      rec.provider = 'grok'
      rec.worktree = { slug: 'uno', path, baseRef: null }
      await expect(history.removeWorktree(ARCHIVED, false)).rejects.toThrow('No se sabe dónde')
      scopeRoot = join(root, 'home', 'worktrees')
      const status = await history.removeWorktree(ARCHIVED, false)
      expect(status.exists).toBe(false)
      expect(forgotten).toEqual([path])
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})

describe('AgentHistory: cuentas', () => {
  const PRIMARY = '88888888-2222-4333-8444-555555555555'
  const OTHER = '99999999-2222-4333-8444-555555555555'

  it('reanudar usa la carpeta de la cuenta del agente y anota la 1 en un registro antiguo', async () => {
    const asked: (string | undefined)[] = []
    const { history, ptys, records } = setup({
      getAgentAccount: async (r) => {
        asked.push(r.accountId)
        const accountId = r.accountId ?? PRIMARY
        const env: Record<string, string> = { PATH: '/bin' }
        if (accountId === OTHER) env['CLAUDE_CONFIG_DIR'] = '/ud/accounts/x'
        return { accountId, env }
      }
    })
    const old = await history.resume(SLEEPY, 80, 24)
    expect(old.record.accountId).toBe(PRIMARY)
    expect(ptys[0]?.options.env['CLAUDE_CONFIG_DIR']).toBeUndefined()
    expect(records.find((r) => r.id === SLEEPY)?.accountId).toBe(PRIMARY)

    ;(records.find((r) => r.id === ARCHIVED) as AgentRecord).accountId = OTHER
    const mine = await history.resume(ARCHIVED, 80, 24)
    expect(mine.record.accountId).toBe(OTHER)
    expect(ptys[1]?.options.env['CLAUDE_CONFIG_DIR']).toBe('/ud/accounts/x')
    expect(asked).toEqual([undefined, OTHER])
  })

  it('reanudar: si la cuenta ya no existe, error y no se lanza nada', async () => {
    const { history, ptys } = setup({
      getAgentAccount: async () => {
        throw new Error('La cuenta de este agente ya no existe.')
      }
    })
    await expect(history.resume(SLEEPY, 80, 24)).rejects.toThrow('La cuenta de este agente ya no existe.')
    expect(ptys).toHaveLength(0)
  })
})
