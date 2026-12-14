// Cascada equipo → space → repo con el `claude` falso, solo por la API de la ventana (`window.orquesta`), sin la
// interfaz de ajustes: lo que se configura en el equipo y en el space llega al lanzamiento en sus flags
// (`--settings`, `--append-system-prompt-file`, `--add-dir` y `--mcp-config`), y sin nada heredado el argv es el de
// siempre. Los argumentos se leen del registro del `claude` falso (`FAKE_CLAUDE_LOG`, ver `claudeLaunches`).
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import type { ConfigLevel } from '@shared/cascade'
import type { ConfigEdit } from '@shared/config'
import type { OrquestaApi } from '@shared/ipc'
import { DEFAULT_AGENT_DEFAULTS, SUMMARY_INSTRUCTION } from '@shared/types'
import type { AgentInfo, LaunchRequest } from '@shared/types'
import { claudeLaunches, cleanupEnvs, close, createEnv, launch, stopHosts } from './helpers'
import type { Env } from './helpers'

type Bridge = { orquesta: OrquestaApi }

/** Settings de la sesión de Orquesta (`hooks/sessionSettings.ts`; no se importa: lleva un `?raw` de Vite). */
const SESSION_SETTINGS_FILE = 'claude-session-settings.json'
const MACHINE: ConfigLevel = { kind: 'machine' }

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

async function start(): Promise<Page> {
  const launched = await launch(env)
  app = launched.app
  return launched.page
}

/** Un cambio en un nivel como lo hace la interfaz: vista previa y, con sus huellas, aplicar. */
async function applyAt(page: Page, level: ConfigLevel, edit: ConfigEdit): Promise<void> {
  // En JSON: los tipos de `ConfigEdit` son demasiado hondos para los de `page.evaluate`.
  await page.evaluate(
    async ([level, edit]: string[]) => {
      const l = JSON.parse(level as string) as ConfigLevel
      const e = JSON.parse(edit as string) as ConfigEdit
      const o = (globalThis as unknown as Bridge).orquesta
      const api = o.machine(o.localMachineId)
      const preview = await api.configLevels.preview(l, e)
      if (preview.errors.length > 0) throw new Error(preview.errors.join('\n'))
      await api.configLevels.apply(l, e, preview.baseHashes)
    },
    [JSON.stringify(level), JSON.stringify(edit)]
  )
}

/** El CLAUDE.md del nivel, entero. */
function claudeMd(content: string): ConfigEdit {
  return { kind: 'text', ref: { kind: 'claudeMd', file: 'CLAUDE.md' }, content }
}

/** Un `settingsSet` en el settings compartido del nivel. */
function setting(path: string[], value: string): ConfigEdit {
  return { kind: 'settingsSet', scope: 'shared', changes: [{ path, value }] }
}

async function spaceLevel(page: Page): Promise<ConfigLevel> {
  const { spaces } = await page.evaluate(() => (globalThis as unknown as Bridge).orquesta.spaces.list())
  const space = spaces.find((s) => s.name === 'space-e2e')
  if (!space) throw new Error('No está el space del perfil')
  return { kind: 'space', spaceId: space.id }
}

/** Lanza un agente `claude` en `repo-e2e` y espera a que arranque el `claude` falso; da sus argumentos. */
async function launchAgent(page: Page, title: string): Promise<{ agent: AgentInfo; args: string[] }> {
  const before = claudeLaunches(env).length
  const request: LaunchRequest = {
    projectPath: env.repoDir,
    title,
    kind: 'claude',
    worktree: false,
    cols: 80,
    rows: 24
  }
  const agent = await page.evaluate((r) => (globalThis as unknown as Bridge).orquesta.agents.launch(r), request)
  await expect.poll(() => claudeLaunches(env).length, { timeout: 30_000 }).toBe(before + 1)
  return { agent, args: claudeLaunches(env)[before] as string[] }
}

/** Valor de un flag; null si no va. */
function flag(args: string[], name: string): string | null {
  const i = args.indexOf(name)
  return i === -1 ? null : (args[i + 1] ?? null)
}

/** Los flags, en orden y sin sus valores. */
function flags(args: string[]): string[] {
  return args.filter((a) => a.startsWith('--'))
}

/** ¿`path` está dentro de `dir`? (`relative` no distingue mayúsculas en Windows). */
function inside(dir: string, path: string): boolean {
  const rel = relative(dir, path)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
}

test('cascada: sin nada heredado, el lanzamiento es el de siempre', async () => {
  const page = await start()
  const { args } = await launchAgent(page, 'Sin herencia')
  expect(flags(args)).toEqual([
    '--session-id',
    '--name',
    '--model',
    '--effort',
    '--settings',
    '--append-system-prompt-file'
  ])
  // El perfil trae un orquesta.json de antes sin «Nuevos agentes»: conserva los de entonces (opus y high).
  expect(flag(args, '--model')).toBe('opus')
  expect(flag(args, '--effort')).toBe('high')
  // El settings de la sesión tal cual (hooks y status line de Orquesta), sin fundir con nada.
  expect(relative(join(env.userData, SESSION_SETTINGS_FILE), flag(args, '--settings') as string)).toBe('')
  // Las instrucciones de orquestador y la petición del resumen, como siempre; el archivo va en `cascade/run/`.
  const prompt = flag(args, '--append-system-prompt-file') as string
  expect(inside(join(env.userData, 'cascade', 'run'), prompt)).toBe(true)
  expect(readFileSync(prompt, 'utf8')).toBe(
    `${DEFAULT_AGENT_DEFAULTS.instructions.trim()}\n\n${SUMMARY_INSTRUCTION}`
  )
})

test('cascada: lo del equipo y del space llega en --settings, el prompt, --add-dir y --mcp-config', async () => {
  test.setTimeout(90_000)
  const page = await start()
  const space = await spaceLevel(page)
  const repo: ConfigLevel = { kind: 'repo', projectPath: env.repoDir }

  // Equipo: CLAUDE.md, una skill, un model en su settings y un MCP. Space: CLAUDE.md y `env` en su settings.
  await applyAt(page, MACHINE, claudeMd('Equipo: usa pnpm.\n'))
  await applyAt(page, MACHINE, {
    kind: 'skillSave',
    dir: 'deploy',
    frontmatter: { name: 'deploy', description: 'Despliega' },
    body: 'Despliega con cuidado.\n'
  })
  await applyAt(page, MACHINE, setting(['model'], 'sonnet'))
  await applyAt(page, MACHINE, { kind: 'mcpSet', name: 'docs', server: { command: 'docs-mcp' } })
  await applyAt(page, space, claudeMd('Space: commits en inglés.\n'))
  await applyAt(page, space, setting(['env', 'SPACE_VAR'], 'desde-el-space'))
  expect(existsSync(join(env.spaceDir, 'CLAUDE.md'))).toBe(true)
  expect(readJson(join(env.spaceDir, '.claude', 'settings.json'))).toEqual({ env: { SPACE_VAR: 'desde-el-space' } })

  // Un MCP heredado no se usa hasta aprobarlo, con la huella de lo que se vio.
  const fingerprint = await page.evaluate(async (level) => {
    const o = (globalThis as unknown as Bridge).orquesta
    const view = await o.machine(o.localMachineId).cascade.view(level)
    return view.ownMcp.find((m) => m.name === 'docs')?.fingerprint ?? null
  }, MACHINE)
  expect(fingerprint).toMatch(/^[0-9a-f]{64}$/)
  const before = await launchAgent(page, 'Sin aprobar')
  expect(before.args).not.toContain('--mcp-config')
  await page.evaluate(
    async ([level, f]) => {
      const o = (globalThis as unknown as Bridge).orquesta
      await o.machine(o.localMachineId).cascade.approveMcp(level, 'docs', f)
    },
    [MACHINE, fingerprint as string] as const
  )

  const { args } = await launchAgent(page, 'Con herencia')
  const run = join(env.userData, 'cascade', 'run')

  // --settings: lo heredado (el model del equipo, el env del space) y, encima, lo de Orquesta (hooks y status line).
  const settingsPath = flag(args, '--settings') as string
  expect(inside(run, settingsPath)).toBe(true)
  const settings = readJson(settingsPath)
  expect(settings).toMatchObject({
    model: 'sonnet',
    env: { SPACE_VAR: 'desde-el-space' },
    statusLine: expect.any(Object)
  })
  expect(Object.keys(settings['hooks'] as object)).toContain('Stop')
  // El model sale del settings del equipo: viaja en --settings y no va --model; --effort, el de «Nuevos agentes».
  expect(args).not.toContain('--model')
  expect(flag(args, '--effort')).toBe('high')

  // Prompt: el CLAUDE.md del equipo con su cabecera y, tras `---`, lo de siempre. El del space no: el repo está
  // dentro de su carpeta y Claude Code ya lo lee solo.
  const prompt = readFileSync(flag(args, '--append-system-prompt-file') as string, 'utf8')
  expect(prompt.startsWith('# Instrucciones del equipo')).toBe(true)
  expect(prompt).toContain('Equipo: usa pnpm.')
  expect(prompt).not.toContain('Space: commits en inglés.')
  expect(prompt.endsWith(SUMMARY_INSTRUCTION)).toBe(true)

  // --add-dir: una copia con la skill del equipo.
  const addDir = flag(args, '--add-dir') as string
  expect(inside(run, addDir)).toBe(true)
  const skill = readFileSync(join(addDir, '.claude', 'skills', 'deploy', 'SKILL.md'), 'utf8')
  expect(skill).toContain('Despliega con cuidado.')

  // --mcp-config: el MCP aprobado.
  const mcpPath = flag(args, '--mcp-config') as string
  expect(inside(run, mcpPath)).toBe(true)
  expect(readJson(mcpPath)).toMatchObject({ mcpServers: { docs: { command: 'docs-mcp' } } })

  // Los archivos, siempre en este orden y detrás de las opciones del agente.
  expect(flags(args).slice(-4)).toEqual(['--settings', '--mcp-config', '--add-dir', '--append-system-prompt-file'])

  // «No usar aquí» en el repo: el MCP deja de llegar a sus agentes.
  await page.evaluate(
    async (level) => {
      const o = (globalThis as unknown as Bridge).orquesta
      await o.machine(o.localMachineId).cascade.setOptOut(level, 'mcp', 'docs', true)
    },
    repo
  )
  const optedOut = await launchAgent(page, 'Sin el MCP')
  expect(optedOut.args).not.toContain('--mcp-config')
  expect(flag(optedOut.args, '--add-dir')).not.toBeNull()
})
