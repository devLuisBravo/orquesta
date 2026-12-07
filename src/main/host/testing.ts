// Solo para tests: un anfitrión real (`createHost`) en una carpeta temporal, con PTY falso y sin `claude` real.

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { HOST_EVENT, HOST_INVOKE, HOST_LOCAL_INVOKE } from '@shared/ipc'
import type { HostEventChannel, HostEventContract } from '@shared/ipc'
import type { AgentDataEvent } from '@shared/types'
import { cleanEnv } from '../env/shellEnv'
import type { PtyExitEvent, PtyProcess, PtySpawnOptions } from '../pty/ptyFactory'
import { createHost } from './createHost'
import type { Host, HostOptions } from './createHost'

/** PTY falso: sale al segundo Ctrl+C (la salida limpia de AgentManager). */
export class FakePty implements PtyProcess {
  readonly pid = 4242
  written: string[] = []
  private dataListeners: ((d: string) => void)[] = []
  private exitListeners: ((e: PtyExitEvent) => void)[] = []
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
    this.written.push(data)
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

export const FAKE_CLAUDE = process.platform === 'win32' ? 'C:\\fake\\claude.exe' : '/fake/claude'
export const FAKE_CLAUDE_VERSION = '2.1.200 (Claude Code)'

export interface Emitted {
  channel: HostEventChannel
  payload: unknown
}

export interface TestHost {
  host: Host
  userData: string
  spaceDir: string
  ptys: FakePty[]
  events: Emitted[]
  of<C extends HostEventChannel>(channel: C): HostEventContract[C][]
}

/** Anfitrión real en `<base>/userdata`, con un space vacío en `<base>/space`. Hay que llamar a `shutdown`. */
export function createTestHost(base: string, overrides: Partial<HostOptions> = {}): TestHost {
  const userData = join(base, 'userdata')
  const spaceDir = join(base, 'space')
  mkdirSync(spaceDir, { recursive: true })
  const ptys: FakePty[] = []
  const events: Emitted[] = []
  // Sin variables CLAUDE* del usuario: la cuenta 1 vive en la carpeta temporal.
  const env = Object.fromEntries(Object.entries(cleanEnv(process.env)).filter(([k]) => !/^CLAUDE/i.test(k)))
  const host = createHost({
    userDataDir: userData,
    appVersion: '9.9.9',
    runtime: 'node',
    execPath: join(base, 'node-del-anfitrion'),
    emit: (channel, payload) => events.push({ channel, payload }),
    canHoldRequests: () => true,
    system: {
      ptyFactory: (options) => {
        const pty = new FakePty(options)
        ptys.push(pty)
        return pty
      },
      resolveEnv: async () => env,
      findClaude: async () => FAKE_CLAUDE,
      claudeVersion: async () => FAKE_CLAUDE_VERSION,
      claudeAuthStatus: async () => ({
        loggedIn: true,
        method: 'claude.ai',
        email: 'host@example.com',
        plan: 'max',
        orgName: null
      }),
      claudeAuthLogout: async () => undefined,
      probeUsage: async () => null,
      agentProcessOps: null,
      serverProcessOps: null,
      treeKill: async () => undefined,
      homeDir: base,
      processEnv: { CLAUDE_CONFIG_DIR: join(base, 'claude-config') }
    },
    ...overrides
  })
  const of = <C extends HostEventChannel>(channel: C): HostEventContract[C][] =>
    events.filter((e) => e.channel === channel).map((e) => e.payload as HostEventContract[C])
  return { host, userData, spaceDir, ptys, events, of }
}

/** Lanza un agente en un repo nuevo del space (llamando al anfitrión directamente). Hace falta `start()` antes. */
export async function launchAgent(th: TestHost): Promise<{ id: string; pty: FakePty }> {
  const space = await th.host.dispatch(HOST_LOCAL_INVOKE.spacesAddPath, [th.spaceDir], 'local')
  if (!space.ok) throw new Error(space.error)
  const project = await th.host.dispatch(HOST_INVOKE.projectCreate, [space.value.id, `repo-${th.ptys.length}`], 'full')
  if (!project.ok) throw new Error(project.error)
  const agent = await th.host.dispatch(
    HOST_INVOKE.agentLaunch,
    [{ projectPath: project.value.path, title: 'Agente', kind: 'claude', worktree: false, cols: 80, rows: 24 }],
    'full'
  )
  if (!agent.ok) throw new Error(agent.error)
  return { id: agent.value.record.id, pty: th.ptys.at(-1) as FakePty }
}

/** Salida del PTY de un agente; espera a que el anfitrión la agrupe y devuelve su `seq`. */
export async function agentOutput(th: TestHost, pty: FakePty, id: string, data: string): Promise<number> {
  const mine = (): AgentDataEvent[] => th.of(HOST_EVENT.agentData).filter((e) => e.id === id)
  const before = mine().length
  pty.emit(data)
  await vi.waitFor(() => expect(mine().length).toBe(before + 1), { interval: 5 })
  return (mine().at(-1) as AgentDataEvent).seq
}
