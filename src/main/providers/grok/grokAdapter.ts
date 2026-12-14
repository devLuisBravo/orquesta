// Adaptador de Grok Build (CLI `grok`). Cada cuenta tiene su propio `GROK_HOME` (`<userData>/accounts/<id>`): Grok
// no tiene cuenta «heredada» y Orquesta nunca toca el `~/.grok` real. Los hooks y la status line van en el
// `GROK_HOME` de la cuenta (Grok no los acepta por argumentos); el token y el agente, en el entorno del PTY.

import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { GROK_MCP_ALLOW_RULE } from '@shared/agentLinks'
import { ASSIST_DENY_RULES } from '@shared/assist'
import { PROVIDER_INFO, providerAcceptsEffort, providerAcceptsPermissionMode } from '@shared/providers'
import type { TokenUsage } from '@shared/types'
import { mergeEnv } from '../../agents/orchestrator'
import { buildSpawnCommand } from '../../agents/buildArgs'
import { buildPtyEnv } from '../../agents/ptyEnv'
import type { Env } from '../../env/shellEnv'
import { AGENT_ENV, PORT_ENV, STATUSLINE_FILE, STATUSLINE_SOURCE, TOKEN_ENV } from '../../hooks/sessionSettings'
import { writeFileAtomic } from '../../store/appStore'
import type {
  ProviderAccountOptions,
  ProviderAdapter,
  ProviderEnvInput,
  ProviderSessionFiles,
  ProviderSessionInput
} from '../types'
import {
  createGrokLoginWatcher,
  findGrok,
  GROK_LOGIN_ARGS,
  grokLogout,
  grokModels,
  grokSessionUsage,
  grokVersion,
  grokWorktreeForget
} from './grokCli'
import type { GrokModelsOutput } from './grokCli'
import { ensureOrquestaMcp, ensureStatusLine, GROK_CONFIG_FILE } from './grokConfig'
import { createGrokTurnReader, resolveGrokUpdates } from './grokTurnReader'
import { GROK_HOOKS_FILE, hooksFileContent, mapGrokHook } from './grokHooks'
import {
  expectedGrokWorktreePath,
  grokTakenWorktreeSlugs,
  grokWorktreesRoot,
  locateGrokWorktree
} from './grokWorktree'

export const GROK_HOME_VAR = 'GROK_HOME'
/** Telemetría y avisos de errores de Grok, apagados en todo lo que lanza Orquesta (fase 0). */
export const GROK_TELEMETRY_ENV: Readonly<Env> = {
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
  GROK_TELEMETRY_TRACE_UPLOAD: 'false'
}
/** Envoltorio de la status line (Grok no puede ejecutar `node "…"` en Windows: va por cmd). */
export const GROK_STATUSLINE_WRAPPER = { win32: 'grok-statusline.cmd', other: 'grok-statusline.sh' } as const
/** Plantilla de los hooks (la misma para todas las cuentas: lo variable sale del entorno). */
export const GROK_HOOKS_TEMPLATE = 'grok-hooks.json'

export const NO_GROK_MESSAGE = 'No se encontró el ejecutable de grok. Instala Grok y vuelve a comprobarlo.'
export const NO_GROK_HOME_MESSAGE = 'Las cuentas de Grok necesitan su propia carpeta (Grok no tiene cuenta heredada).'

/** Lo que el adaptador toma del sistema. Los tests (y `HostSystem`) lo sustituyen. */
export interface GrokSystem {
  findGrok(env: Env): Promise<string | null>
  grokVersion(grokPath: string, env: Env): Promise<string | null>
  /** `grok models` con ese entorno (ya pasado por `buildPtyEnv`). Lanza si no arranca. */
  models(grokPath: string, env: Env): Promise<GrokModelsOutput>
  /** `grok logout` con ese entorno. Lanza (en español) si falla. */
  logout(grokPath: string, env: Env): Promise<void>
  /** `grok usage <id>` con ese entorno; null si no se pudo. */
  sessionUsage(grokPath: string, env: Env, sessionId: string): Promise<TokenUsage | null>
  /** `grok worktree rm <ruta>` (sin `-f`) con ese entorno. Nunca lanza. */
  forgetWorktree(grokPath: string, env: Env, path: string): Promise<boolean>
}

const defaultSystem: GrokSystem = {
  findGrok: (env) => findGrok(env),
  grokVersion: (grokPath, env) => grokVersion(grokPath, env),
  models: (grokPath, env) => grokModels(grokPath, env),
  logout: (grokPath, env) => grokLogout(grokPath, env),
  sessionUsage: (grokPath, env, sessionId) => grokSessionUsage(grokPath, env, sessionId),
  forgetWorktree: (grokPath, env, path) => grokWorktreeForget(grokPath, env, path)
}

function sameVar(a: string, b: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? a.toUpperCase() === b.toUpperCase() : a === b
}

/**
 * Entorno de una cuenta de Grok: `GROK_HOME` = su carpeta y la telemetría apagada. Sin carpeta lanza: nunca se usa el
 * `~/.grok` real.
 */
export function grokAccountEnv(base: Env, configDir: string | null, platform: NodeJS.Platform = process.platform): Env {
  if (configDir === null) throw new Error(NO_GROK_HOME_MESSAGE)
  const env: Env = {}
  const own = [GROK_HOME_VAR, ...Object.keys(GROK_TELEMETRY_ENV)]
  for (const [k, v] of Object.entries(base)) if (!own.some((name) => sameVar(k, name, platform))) env[k] = v
  return { ...env, ...GROK_TELEMETRY_ENV, [GROK_HOME_VAR]: configDir }
}

/** Entorno del PTY de un agente de Grok: el de la cuenta filtrado, lo del lanzamiento encima y lo de Orquesta. */
export function grokAgentEnv(input: ProviderEnvInput): Env {
  const env = mergeEnv(buildPtyEnv(input.env), input.extraEnv ?? {})
  if (input.session) {
    env[TOKEN_ENV] = input.session.token
    env[PORT_ENV] = String(input.session.port)
    env[AGENT_ENV] = input.agentId
  }
  return env
}

/**
 * `-m`, `--effort`, `--permission-mode` y `--rules`, solo si se piden (y si son de Grok). `--trust` solo para Assist,
 * en su carpeta de Orquesta, con `--deny` de lo que nunca puede usar.
 */
function flagArgs(input: {
  model?: string | null
  effort?: string | null
  permissionMode?: string | null
  instructions?: string | null
  mcp?: boolean
  assist?: boolean
}): string[] {
  const args: string[] = []
  if (input.assist) {
    args.push('--trust')
    for (const rule of ASSIST_DENY_RULES) args.push('--deny', rule)
  }
  if (input.model) args.push('-m', input.model)
  if (input.effort && providerAcceptsEffort('grok', input.effort)) args.push('--effort', input.effort)
  if (input.permissionMode && providerAcceptsPermissionMode('grok', input.permissionMode)) {
    args.push('--permission-mode', input.permissionMode)
  }
  // Sin preguntar en la terminal por cada herramienta de Orquesta: ya aplica su propia aprobación (paso 0). Antes de
  // `--rules`, que puede llevar saltos de línea (un `.cmd` corta la línea de comandos en el primero).
  if (input.mcp) args.push('--allow', GROK_MCP_ALLOW_RULE)
  const rules = input.instructions?.trim()
  if (rules) args.push('--rules', rules)
  return args
}

/** Ruta para el `command` de la status line: tal cual o, con espacios, entre comillas dobles. */
export function statusLineCommandFor(path: string): string {
  return /\s/.test(path) ? `"${path}"` : path
}

/** Envoltorio que ejecuta `statusline.cjs` con `node` o, sin él, con Electron en modo Node. */
export function statusLineWrapper(
  platform: NodeJS.Platform,
  runtime: { nodePath: string | null; electronPath: string },
  scriptPath: string
): { file: string; content: string } {
  if (platform === 'win32') {
    const run = runtime.nodePath
      ? `"${runtime.nodePath}" "${scriptPath}"`
      : `set ELECTRON_RUN_AS_NODE=1\r\n"${runtime.electronPath}" "${scriptPath}"`
    return { file: GROK_STATUSLINE_WRAPPER.win32, content: `@echo off\r\n${run}\r\n` }
  }
  const q = (p: string): string => `'${p.replace(/'/g, `'\\''`)}'`
  const run = runtime.nodePath
    ? `exec ${q(runtime.nodePath)} ${q(scriptPath)}`
    : `ELECTRON_RUN_AS_NODE=1 exec ${q(runtime.electronPath)} ${q(scriptPath)}`
  return { file: GROK_STATUSLINE_WRAPPER.other, content: `#!/bin/sh\n${run}\n` }
}

/** Escribe solo si cambió (evita tocar archivos que Grok puede estar leyendo). */
async function writeIfChanged(path: string, content: string): Promise<void> {
  const current = await fs.readFile(path, 'utf8').catch(() => null)
  if (current !== content) await writeFileAtomic(path, content)
}

/** `statusline.cjs`, su envoltorio y la plantilla de hooks en la carpeta de datos (una vez por arranque). */
export async function writeGrokSessionFiles(input: ProviderSessionInput): Promise<ProviderSessionFiles> {
  await fs.mkdir(input.userDataDir, { recursive: true })
  const statusLinePath = join(input.userDataDir, STATUSLINE_FILE)
  await writeIfChanged(statusLinePath, STATUSLINE_SOURCE)
  const wrapper = statusLineWrapper(input.platform, input, statusLinePath)
  const wrapperPath = join(input.userDataDir, wrapper.file)
  await writeIfChanged(wrapperPath, wrapper.content)
  if (input.platform !== 'win32') await fs.chmod(wrapperPath, 0o755)
  const settingsPath = join(input.userDataDir, GROK_HOOKS_TEMPLATE)
  await writeIfChanged(settingsPath, hooksFileContent())
  return { settingsPath, statusLinePath, statusLineCommand: statusLineCommandFor(wrapperPath) }
}

/**
 * Hooks de Orquesta en `<GROK_HOME>/hooks/orquesta.json` y status line en `<GROK_HOME>/config.toml` (edición mínima,
 * releído justo antes). Sin servidor de hooks (`session` null) solo se dejan los hooks: sin las variables, fallan
 * abiertos sin molestar.
 */
export async function prepareGrokAccount(
  configDir: string,
  session: ProviderSessionFiles | null,
  options: ProviderAccountOptions = {}
): Promise<void> {
  const hooksDir = join(configDir, 'hooks')
  await fs.mkdir(hooksDir, { recursive: true })
  await writeIfChanged(join(hooksDir, GROK_HOOKS_FILE), hooksFileContent())
  if (options.mcp !== undefined && !(await ensureOrquestaMcp(join(configDir, GROK_CONFIG_FILE), options.mcp))) {
    console.warn('[grok] El MCP de Orquesta del config.toml de la cuenta está escrito de otra forma: no se toca.')
  }
  if (!session) return
  const ok = await ensureStatusLine(join(configDir, GROK_CONFIG_FILE), session.statusLineCommand)
  if (!ok) console.warn('[grok] La status line del config.toml de la cuenta está escrita de otra forma: no se toca.')
}

export function createGrokAdapter(system: Partial<GrokSystem> = {}): ProviderAdapter {
  const sys: GrokSystem = { ...defaultSystem, ...system }
  return {
    id: 'grok',
    info: PROVIDER_INFO.grok,

    async detect(env) {
      try {
        const path = await sys.findGrok(env)
        const version = path ? await sys.grokVersion(path, env) : null
        return { path, version }
      } catch {
        return { path: null, version: null }
      }
    },

    accountEnv: (base, configDir, platform) => grokAccountEnv(base, configDir, platform),

    prepareSession: (input) => writeGrokSessionFiles(input),

    prepareAccount: (configDir, session, options) => prepareGrokAccount(configDir, session, options),

    buildLaunch(input) {
      // `-s`: la sesión con el id del agente (así llegan los hooks y se reanuda). `-w <nombre>`: Grok crea el worktree
      // en su `GROK_HOME` y abre la sesión en él; con `--worktree-ref`, desde la ref que enseña el diálogo.
      const worktree = input.worktreeSlug
        ? ['-w', input.worktreeSlug, ...(input.worktreeRef ? ['--worktree-ref', input.worktreeRef] : [])]
        : []
      return { args: ['-s', input.sessionId, ...worktree, ...flagArgs(input)], env: grokAgentEnv(input) }
    },

    buildResume(input) {
      // Sin `-m` (la sesión sigue con el suyo); el modo de permisos sí, para no caer en el de Grok por defecto. Con
      // worktree, en su carpeta: `-w` crearía otro y la sesión es de esa carpeta.
      const args = ['-r', input.sessionId, ...flagArgs({ ...input, model: null })]
      return { args, env: grokAgentEnv(input), ...(input.worktreePath ? { cwd: input.worktreePath } : {}) }
    },

    worktrees: {
      root: (env) => grokWorktreesRoot(env),
      expectedPath: (env, repo, slug) => expectedGrokWorktreePath(env, repo, slug),
      locate: (env, repo, slug, gitEnv) => locateGrokWorktree(env, repo, slug, gitEnv),
      takenSlugs: (env) => grokTakenWorktreeSlugs(env),
      async forget(cliPath, env, path) {
        if (!(await sys.forgetWorktree(cliPath, buildPtyEnv(env), path))) {
          console.warn('[grok] No se pudo quitar el worktree del registro de Grok (lo hará `grok worktree gc`).')
        }
      }
    },

    async authStatus(cliPath, env) {
      if (!cliPath) return { loggedIn: null }
      try {
        const out = await sys.models(cliPath, buildPtyEnv(env))
        return { loggedIn: out.loggedIn, method: out.method }
      } catch {
        return { loggedIn: null }
      }
    },

    loginCommand(cliPath, platform, comspec) {
      if (!cliPath) throw new Error(NO_GROK_MESSAGE)
      return buildSpawnCommand(cliPath, GROK_LOGIN_ARGS, platform, comspec)
    },

    loginWatcher: () => createGrokLoginWatcher(),

    async logoutCommand(cliPath, env) {
      if (!cliPath) throw new Error(NO_GROK_MESSAGE)
      await sys.logout(cliPath, buildPtyEnv(env))
    },

    async listModels(cliPath, env) {
      const out = await sys.models(cliPath, buildPtyEnv(env))
      return { models: out.models, defaultModel: out.defaultModel, loggedIn: out.loggedIn }
    },

    mapHook: (event, body, mainSessionId) => mapGrokHook(event, body, mainSessionId),

    sessionUsage: (cliPath, env, sessionId) => sys.sessionUsage(cliPath, buildPtyEnv(env), sessionId),
    // Solo `updates.jsonl` de `<GROK_HOME de la cuenta>/sessions`: nunca `~/.grok` ni otro archivo.
    turnReader: async ({ env, sessionId, cwd, platform }) => {
      const home = env[GROK_HOME_VAR]?.trim()
      if (!home) return null
      const real = await resolveGrokUpdates(home, sessionId, platform)
      return real ? createGrokTurnReader(real, cwd, platform) : null
    }
  }
}
