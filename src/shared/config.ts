// Fase 4: ajustes del proyecto. Tipos, constantes y plantillas compartidas (sin Node ni DOM).
// Formatos comprobados en https://code.claude.com/docs (settings, env-vars, sub-agents, skills, hooks, mcp, memory).
// Los mismos archivos existen en tres niveles (equipo, space y repo): ver `cascade.ts`.

import type { ConfigLevel } from './cascade'

/** Valor JSON (lo que se puede guardar en settings, `.mcp.json` o el frontmatter). */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

export const CLAUDE_MD_FILES = ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'] as const
export type ClaudeMdFile = (typeof CLAUDE_MD_FILES)[number]

/** shared = `.claude/settings.json` (se versiona); local = `.claude/settings.local.json` (solo yo). */
export const SETTINGS_SCOPES = ['shared', 'local'] as const
export type SettingsScope = (typeof SETTINGS_SCOPES)[number]

/** Instrucciones comunes a todas las IAs (Claude Code, Grok y Codex leen `AGENTS.md`). */
export const AGENTS_MD_FILE = 'AGENTS.md'
/** Lo que deja «Pasar a AGENTS.md» en `CLAUDE.md`: Claude Code importa `AGENTS.md` también si lo lanzas a mano. */
export const AGENTS_MD_BRIDGE = '@AGENTS.md'
/** Subagentes de Grok (`.grok/agents/<file>.md`). Solo en un repo: Grok no los busca en el space ni en el equipo. */
export const GROK_AGENTS_DIR = '.grok/agents'

/** ¿Es una línea que solo importa `AGENTS.md` (`@AGENTS.md` o `@./AGENTS.md`)? */
export function isAgentsMdImportLine(line: string): boolean {
  return /^@(\.\/)?AGENTS\.md$/.test(line.trim())
}

/**
 * ¿Es un `CLAUDE.md` puente, que solo importa `AGENTS.md` (líneas en blanco aparte)? Uno vacío no lo es. Entonces no
 * tiene nada propio: no hay nada que pasar y no se repite en las instrucciones que se añaden al lanzar.
 */
export function isAgentsMdBridge(text: string): boolean {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
  return lines.length > 0 && lines.every(isAgentsMdImportLine)
}

/**
 * Archivo de configuración de un proyecto. El renderer nunca manda rutas: main resuelve la ruta
 * dentro del repo a partir de esto. `agent` = `.claude/agents/<file>.md`; `skill` = `.claude/skills/<dir>/SKILL.md`;
 * `agentsMd` = `AGENTS.md` (en cualquier nivel); `grokAgent` = `.grok/agents/<file>.md` (solo en un repo).
 * `agentsMd` y `grokAgent` solo con `CAP_PROVIDER_SETTINGS` en el anfitrión (uno anterior los rechaza).
 */
export type ConfigFileRef =
  | { kind: 'claudeMd'; file: ClaudeMdFile }
  | { kind: 'settings'; scope: SettingsScope }
  | { kind: 'agent'; file: string }
  | { kind: 'skill'; dir: string }
  | { kind: 'mcp' }
  | { kind: 'agentsMd' }
  | { kind: 'grokAgent'; file: string }

export interface ConfigFileSnapshot {
  ref: ConfigFileRef
  /** Relativa al proyecto, con `/` (para mostrarla). */
  relPath: string
  exists: boolean
  /** '' si no existe. */
  content: string
  /** Huella (sha256) de lo leído; null si no existe. `configApply` la usa para detectar cambios externos. */
  hash: string | null
}

// ── Resumen del proyecto ──

export interface AgentFileSummary {
  /** Nombre del archivo sin `.md`. */
  file: string
  relPath: string
  /** `name` del frontmatter (es lo que usa `--agent`). */
  name: string | null
  description: string | null
  model: string | null
  /** Error de lectura o de frontmatter, en español. */
  error: string | null
}

export interface SkillSummary {
  dir: string
  relPath: string
  name: string | null
  description: string | null
  /** La carpeta solo tiene `SKILL.md`: solo entonces se puede borrar desde la app. */
  onlySkillMd: boolean
  error: string | null
}

export type McpServerKind = 'stdio' | 'http' | 'sse' | 'unknown'

export interface McpServerSummary {
  name: string
  kind: McpServerKind
  /** Una línea: el comando con sus argumentos, o la URL. */
  summary: string
  /** El objeto tal cual está en `.mcp.json` (para el formulario). */
  config: { [key: string]: JsonValue }
}

/** Un hook de un settings del proyecto. Solo los de tipo `command` se editan con formulario. */
export interface HookEntry {
  scope: SettingsScope
  event: string
  /** Posición del grupo `{matcher, hooks}` dentro del evento y del hook dentro del grupo. */
  groupIndex: number
  hookIndex: number
  matcher: string
  hook: { [key: string]: JsonValue }
}

/** Hook desactivado: se quitó del archivo y su copia se guarda en `orquesta.json`. */
export interface DisabledHook {
  id: string
  /**
   * Nivel del settings del que se quitó. Los guardados antes de los niveles solo tenían `projectPath`: el store los
   * migra a `{ kind: 'repo', projectPath }` al cargar.
   */
  level: ConfigLevel
  scope: SettingsScope
  event: string
  matcher: string
  hook: { [key: string]: JsonValue }
  /** ISO */
  disabledAt: string
}

/**
 * Qué archivos de configuración hay en una raíz (repo, space o equipo), con su resumen. En el space y el equipo solo
 * hay `CLAUDE.md` y el settings `shared` (`LEVEL_CLAUDE_MD_FILES` y `LEVEL_SETTINGS_SCOPES` de `cascade.ts`).
 */
export interface ConfigOverview {
  claudeMd: { file: ClaudeMdFile; exists: boolean }[]
  settings: { scope: SettingsScope; exists: boolean; error: string | null }[]
  /** `.claude/agents/orquestador.md`, si existe. */
  orchestrator: AgentFileSummary | null
  /** El resto de `.claude/agents/*.md`. */
  agents: AgentFileSummary[]
  skills: SkillSummary[]
  mcp: { exists: boolean; error: string | null; servers: McpServerSummary[] }
  hooks: HookEntry[]
  /** Los desactivados de este nivel. */
  disabledHooks: DisabledHook[]
  /** `AGENTS.md` y si hay algo que «Pasar a AGENTS.md». Aditivo: un anfitrión anterior no lo manda. */
  instructions?: InstructionsState
  /** `.grok/agents/*.md` (solo en un repo; fuera, vacío). Aditivo: un anfitrión anterior no lo manda. */
  grokAgents?: AgentFileSummary[]
}

/** Las instrucciones de una raíz: `AGENTS.md` (común a las IAs) frente a `CLAUDE.md` (solo Claude). */
export interface InstructionsState {
  /** Existe `AGENTS.md`. */
  agentsMd: boolean
  /** Existe `CLAUDE.md` y es solo `@AGENTS.md` (`isAgentsMdBridge`): ya está pasado. */
  claudeMdIsBridge: boolean
  /**
   * «Pasar a AGENTS.md» tiene algo que hacer: hay un `CLAUDE.md` que no es el puente, no es un enlace simbólico y, si
   * está vacío, hay un `AGENTS.md` al que apuntar.
   */
  canMigrate: boolean
}

/** Resumen de un repo (`config:overview`). El de cualquier nivel es `LevelConfigOverview` (`cascade.ts`). */
export interface ProjectConfigOverview extends ConfigOverview {
  projectPath: string
}

// ── Cambios ──

/** Hook de comando (el que se edita con formulario). */
export interface CommandHook {
  type: 'command'
  command: string
  args?: string[]
  /** Segundos. */
  timeout?: number
  async?: boolean
  shell?: 'bash' | 'powershell'
}

/** Servidor MCP: stdio (`command`) o http (`type: "http"`, `url`). Las claves desconocidas se conservan. */
export type McpServerConfig =
  | { type?: 'stdio'; command: string; args?: string[]; env?: Record<string, string> }
  | { type: 'http'; url: string; headers?: Record<string, string> }

/**
 * Un cambio en la configuración del proyecto. Main lo aplica sobre el archivo actual conservando
 * lo que no se toca (claves desconocidas, orden, comentarios del YAML y el cuerpo del markdown).
 * En frontmatter y settings, `null` en un valor = quitar esa clave.
 */
export type ConfigEdit =
  /** Contenido completo (CLAUDE.md, y la vista «JSON / texto crudo» de cualquier archivo). */
  | { kind: 'text'; ref: ConfigFileRef; content: string }
  /** Cambios en un settings: `path` dentro del JSON (p. ej. ['env', 'CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS']). */
  | { kind: 'settingsSet'; scope: SettingsScope; changes: { path: string[]; value: JsonValue }[] }
  /** Crear o editar `.claude/agents/<file>.md`. Con `previousFile` distinto, además se renombra el archivo. */
  | {
      kind: 'agentSave'
      file: string
      previousFile?: string
      frontmatter: { [key: string]: JsonValue }
      body: string
    }
  /** Crear o editar `.claude/skills/<dir>/SKILL.md`. Con `previousDir` distinto, se renombra la carpeta. */
  | {
      kind: 'skillSave'
      dir: string
      previousDir?: string
      frontmatter: { [key: string]: JsonValue }
      body: string
    }
  /** Borrar un agente (de Claude o de Grok) o una skill (esta, solo si su carpeta no tiene más que SKILL.md). */
  | { kind: 'delete'; ref: Extract<ConfigFileRef, { kind: 'agent' | 'skill' | 'grokAgent' }> }
  /** Crear o editar `.grok/agents/<file>.md`, como `agentSave` (solo en un repo). */
  | {
      kind: 'grokAgentSave'
      file: string
      previousFile?: string
      frontmatter: { [key: string]: JsonValue }
      body: string
    }
  /**
   * «Copiar a Grok»: `.claude/agents/<file>.md` → `.grok/agents/<target ?? file>.md`, con el mismo cuerpo y solo el
   * frontmatter que entiende Grok (`name` y `description`). Si el destino existe, error salvo con `overwrite`
   * (después de confirmarlo a la vista del diff). Solo en un repo.
   */
  | { kind: 'agentCopyToGrok'; file: string; target?: string; overwrite?: boolean }
  /**
   * «Pasar a AGENTS.md»: el contenido de `CLAUDE.md` pasa a `AGENTS.md` (al final y separado, si ya existe) y
   * `CLAUDE.md` queda solo con `@AGENTS.md`. `CLAUDE.local.md` no se toca. Ya pasado (`isAgentsMdBridge`): sin cambios.
   */
  | { kind: 'migrateToAgentsMd' }
  /** Alta, edición (con `previousName` para renombrar) o borrado (`server: null`) en `.mcp.json`. */
  | { kind: 'mcpSet'; name: string; previousName?: string; server: McpServerConfig | null }
  | { kind: 'hookAdd'; scope: SettingsScope; event: string; matcher: string; hook: CommandHook }
  | {
      kind: 'hookUpdate'
      scope: SettingsScope
      event: string
      groupIndex: number
      hookIndex: number
      matcher: string
      hook: CommandHook
    }
  | { kind: 'hookDelete'; scope: SettingsScope; event: string; groupIndex: number; hookIndex: number }
  /** Lo quita del archivo y guarda una copia en `orquesta.json`. */
  | { kind: 'hookDisable'; scope: SettingsScope; event: string; groupIndex: number; hookIndex: number }
  /** Lo devuelve al archivo y borra la copia. */
  | { kind: 'hookEnable'; disabledId: string }

export type DiffLine =
  | { type: 'context' | 'add' | 'remove'; text: string; oldLine: number | null; newLine: number | null }
  /** Tramo sin cambios que no se muestra. */
  | { type: 'skip'; count: number }

export interface ConfigFileChange {
  relPath: string
  action: 'create' | 'modify' | 'delete'
  before: string
  after: string
  /** Diff por líneas con 3 de contexto. */
  diff: DiffLine[]
}

export interface ConfigPreview {
  /** Puede tocar más de un archivo (renombrar un agente). Vacío si no cambia nada. */
  changes: ConfigFileChange[]
  /** Errores de validación en español. Con alguno, `configApply` se niega a escribir. */
  errors: string[]
  /** Avisos que no impiden guardar (p. ej. «puede necesitar una sesión nueva»). */
  warnings: string[]
  /** Huellas de lo leído (por `relPath`; null = no existía): se pasan tal cual a `configApply`. */
  baseHashes: Record<string, string | null>
}

/** Archivos de configuración de un proyecto que cambiaron en disco (fuera de la app o por ella). */
export interface ConfigChangedEvent {
  /** El repo; '' si el cambio es del space o del equipo (un visor anterior a los niveles lo ignora). */
  projectPath: string
  /** Relativas a la raíz del nivel. */
  relPaths: string[]
  /**
   * Nivel de los archivos que cambiaron (aditivo: un anfitrión anterior no lo manda y entonces es el repo
   * `projectPath`). Con `config:level-watch` llegan también los de los niveles de encima del vigilado.
   */
  level?: ConfigLevel
}

// ── Valores de los formularios (documentados) ──

export const SUBAGENT_ENV = {
  /** Subagentes a la vez en una sesión. Entero positivo; por defecto, al menos 20. */
  maxConcurrent: 'CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS',
  /** Niveles de subagentes por debajo de la conversación. Entero positivo; por defecto 3; 1 = sin anidar. */
  maxDepth: 'CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH',
  /** Modelo por defecto de los subagentes: alias, ID completo o `inherit` (= sin definir). */
  model: 'CLAUDE_CODE_SUBAGENT_MODEL',
  /** Esfuerzo por defecto de los subagentes: low … max. */
  effort: 'CLAUDE_CODE_SUBAGENT_EFFORT'
} as const

export const SUBAGENT_MODELS = ['inherit', 'sonnet', 'opus', 'haiku', 'fable'] as const
/** Colores de `color` en el frontmatter de un subagente (los de Claude Code, no los de Orquesta). */
export const SUBAGENT_FRONTMATTER_COLORS = ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan'] as const
export const SUBAGENT_MEMORY_SCOPES = ['user', 'project', 'local'] as const
/** Herramientas habituales para el selector de `tools` (se pueden escribir otras, p. ej. de MCP). */
export const KNOWN_TOOLS = [
  'Read',
  'Edit',
  'Write',
  'Glob',
  'Grep',
  'Bash',
  'PowerShell',
  'WebFetch',
  'WebSearch',
  'Agent',
  'NotebookEdit'
] as const

/** Eventos de hook documentados (34). */
export const HOOK_EVENT_NAMES = [
  'SessionStart',
  'Setup',
  'UserPromptSubmit',
  'UserPromptExpansion',
  'PreSkillShellCommand',
  'PreToolUse',
  'PermissionRequest',
  'PermissionDenied',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'Notification',
  'MessageDisplay',
  'SubagentStart',
  'SubagentStop',
  'TaskCreated',
  'TaskCompleted',
  'Stop',
  'StopFailure',
  'TeammateIdle',
  'InstructionsLoaded',
  'ConfigChange',
  'CwdChanged',
  'DirectoryAdded',
  'FileChanged',
  'WorktreeCreate',
  'WorktreeRemove',
  'PreCompact',
  'PostCompact',
  'PreModelSwitch',
  'PostModelSwitch',
  'Elicitation',
  'ElicitationResult',
  'SessionEnd'
] as const

/** Archivo del orquestador (el que usa «+ Nuevo agente» con tipo Orquestador). */
export const ORCHESTRATOR_FILE = 'orquestador'

// ── Plantillas ──

export const ORCHESTRATOR_TEMPLATE = {
  frontmatter: {
    name: 'orquestador',
    description:
      'Orquestador del proyecto: planifica, reparte el trabajo en subagentes y verifica el resultado. Úsalo como agente principal de la sesión.',
    model: 'inherit'
  },
  body: `
Eres el orquestador de este proyecto. Hablas con el usuario, decides y repartes; el trabajo grande lo hacen subagentes.

## Cómo trabajas
- Antes de tocar código, entiende la tarea. Si es grande, propón un plan corto y espera aprobación.
- Lo pequeño (leer un archivo, una búsqueda, una edición puntual) hazlo tú.
- Lo grande o lo que se puede hacer en paralelo, delégalo en subagentes con un encargo completo: objetivo, archivos, reglas, qué no tocar y cómo verificar.
- Cada subagente con un módulo y archivos propios, para que no se pisen. No lances más a la vez de los que puedas revisar.
- Revisa lo que entregan: no des nada por hecho sin comprobarlo (tests, typecheck, ejecutar).

## Al terminar
- Resume qué se hizo, qué se comprobó y qué queda pendiente.
- Si algo falló o no se pudo verificar, dilo con la evidencia.
`
} as const

export const AGENT_TEMPLATE = {
  frontmatter: {
    name: 'nuevo-agente',
    description: 'Cuándo debe usarlo el orquestador y para qué.',
    model: 'inherit'
  },
  body: `
Eres un subagente especializado en …

## Cómo trabajas
- …

## Qué devuelves
- Un informe corto: qué hiciste, qué comprobaste y qué queda pendiente.
`
} as const

export const SKILL_TEMPLATE = {
  frontmatter: {
    name: 'nueva-skill',
    description: 'Qué hace esta skill y cuándo usarla.'
  },
  body: `
# Nueva skill

Instrucciones paso a paso…
`
} as const
