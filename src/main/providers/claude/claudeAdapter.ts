// Adaptador de Claude Code: envuelve el código de siempre (`buildArgs`, `accountEnv`, `claudeAuth`, `claudeBin`,
// `setupTasks`, `sessionSettings`, `usageProbe` y `transcriptUsage`) sin cambiar el argv ni el entorno que salen.

import { isEffortLevel, isPermissionMode, PROVIDER_INFO } from '@shared/providers'
import type { ClaudeAuthStatus } from '@shared/types'
import { accountEnv } from '../../accounts/accountEnv'
import { buildClaudeArgs, buildResumeArgs } from '../../agents/buildArgs'
import { mergeEnv } from '../../agents/orchestrator'
import { buildPtyEnv } from '../../agents/ptyEnv'
import { claudeAuthLogout, claudeAuthStatus, UNKNOWN_AUTH } from '../../env/claudeAuth'
import { claudeVersion, findClaude } from '../../env/claudeBin'
import type { Env } from '../../env/shellEnv'
import { AGENT_ENV, PORT_ENV, TOKEN_ENV, writeSessionFiles } from '../../hooks/sessionSettings'
import { setupCommand } from '../../procs/setupTasks'
import { createClaudeTurnReader } from '../../stats/claudeTurnReader'
import { claudeProjectsDir, parseUsageLine, resolveTranscript } from '../../stats/transcriptUsage'
import { probeUsage } from '../../stats/usageProbe'
import type { UsageWindows } from '../../stats/usageProbe'
import type { ProviderAdapter, ProviderEnvInput, ProviderLaunchFiles } from '../types'

/** Lo que el adaptador toma del sistema. Los tests (y `HostSystem`) lo sustituyen. */
export interface ClaudeSystem {
  findClaude(env: Env): Promise<string | null>
  claudeVersion(claudePath: string, env: Env): Promise<string | null>
  /** `claude auth status` con ese entorno (ya pasado por `buildPtyEnv`). */
  authStatus(claudePath: string, env: Env): Promise<ClaudeAuthStatus>
  /** `claude auth logout` con ese entorno (ya pasado por `buildPtyEnv`). Lanza si falla. */
  logout(claudePath: string, env: Env): Promise<void>
  /** `claude -p /usage` con ese entorno (ya pasado por `buildPtyEnv`). */
  probeUsage(claudePath: string, env: Env, cwd: string): Promise<UsageWindows | null>
}

const defaultSystem: ClaudeSystem = {
  findClaude: (env) => findClaude(env),
  claudeVersion: (claudePath, env) => claudeVersion(claudePath, env),
  authStatus: (claudePath, env) => claudeAuthStatus(claudePath, env),
  logout: (claudePath, env) => claudeAuthLogout(claudePath, env),
  probeUsage: (claudePath, env, cwd) => probeUsage(claudePath, env, cwd)
}

/**
 * Entorno del PTY de un agente: el de la cuenta filtrado (`buildPtyEnv`), lo del lanzamiento encima y, al final,
 * lo que Orquesta necesita que mande.
 */
export function claudeAgentEnv(input: ProviderEnvInput): Env {
  // Lo del modo orquestador va después del filtro: sustituye a lo heredado, pero un `env` del repo manda.
  const env = mergeEnv(buildPtyEnv(input.env), input.extraEnv ?? {})
  // Orquesta es el gestor de agentes: una sesión pasada a segundo plano escapa a su PTY y no se puede reanudar.
  // Va al final para mandar sobre el `env` del repo y el `extra`. https://code.claude.com/docs/en/env-vars
  env['CLAUDE_CODE_DISABLE_AGENT_VIEW'] = '1'
  if (input.session) {
    env[TOKEN_ENV] = input.session.token
    env[PORT_ENV] = String(input.session.port)
    env[AGENT_ENV] = input.agentId
  }
  return env
}

/** `--settings`, `--mcp-config`, `--add-dir` y `--append-system-prompt-file`. */
function fileArgs(files: ProviderLaunchFiles): {
  settingsPath: string | null
  mcpConfigPath: string | null
  addDir: string | null
  extraDirs: readonly string[]
  appendSystemPromptFile: string | null
} {
  return {
    settingsPath: files.settingsPath,
    mcpConfigPath: files.mcpConfigPath,
    addDir: files.addDir,
    extraDirs: files.docsDirs ?? [],
    appendSystemPromptFile: files.instructionsPath
  }
}

export function createClaudeAdapter(system: Partial<ClaudeSystem> = {}): ProviderAdapter {
  const sys: ClaudeSystem = { ...defaultSystem, ...system }
  return {
    id: 'claude',
    info: PROVIDER_INFO.claude,

    async detect(env) {
      try {
        const path = await sys.findClaude(env)
        const version = path ? await sys.claudeVersion(path, env) : null
        return { path, version }
      } catch {
        return { path: null, version: null }
      }
    },

    accountEnv: (base, configDir, platform) => accountEnv(base, configDir, platform),

    prepareSession: (input) => writeSessionFiles(input),

    buildLaunch(input) {
      const args = buildClaudeArgs({
        sessionId: input.sessionId,
        title: input.title,
        agentName: input.agentName,
        worktreeSlug: input.worktreeSlug ?? null,
        model: input.model,
        // Solo los de Claude Code (la petición ya se validó con su catálogo).
        effort: isEffortLevel(input.effort) ? input.effort : null,
        permissionMode: isPermissionMode(input.permissionMode) ? input.permissionMode : null,
        ...fileArgs(input.files),
        strictMcpConfig: input.assist === true
      })
      return { args, env: claudeAgentEnv(input) }
    },

    buildResume(input) {
      const args = buildResumeArgs({
        sessionId: input.sessionId,
        worktreeSlug: input.worktreeSlug ?? null,
        permissionMode: isPermissionMode(input.permissionMode) ? input.permissionMode : null,
        effort: isEffortLevel(input.effort) ? input.effort : null,
        ...fileArgs(input.files),
        strictMcpConfig: input.assist === true
      })
      return { args, env: claudeAgentEnv(input) }
    },

    async authStatus(cliPath, env) {
      if (!cliPath) return { ...UNKNOWN_AUTH }
      return sys.authStatus(cliPath, buildPtyEnv(env))
    },

    loginCommand: (cliPath, platform, comspec) => setupCommand('login', platform, cliPath, comspec),

    async logoutCommand(cliPath, env) {
      if (!cliPath) throw new Error('No se encontró el ejecutable de claude.')
      await sys.logout(cliPath, buildPtyEnv(env))
    },

    readUsage: (line) => parseUsageLine(line),
    // Solo un `.jsonl` dentro de `projects` de la cuenta del agente.
    turnReader: async ({ env, transcriptPath, platform }) => {
      if (!transcriptPath) return null
      const real = await resolveTranscript(transcriptPath, claudeProjectsDir(env), platform)
      return real ? createClaudeTurnReader(real, platform) : null
    },

    rateLimits: (cliPath, env, cwd) => sys.probeUsage(cliPath, buildPtyEnv(env), cwd)
  }
}
