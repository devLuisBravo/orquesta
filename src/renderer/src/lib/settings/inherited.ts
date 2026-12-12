// Lo heredado de los niveles de encima (`CascadeView`), tal como se pinta en las listas de ajustes: atenuado, con un
// texto discreto de dónde sale, tachado si lo sustituye uno de abajo, y sus acciones («Cambiar solo aquí», «No usar
// aquí» y abrir su nivel). Puro: sin DOM ni store.
import { ORCHESTRATOR_FILE, type ConfigEdit, type ConfigFileRef, type McpServerConfig } from '@shared/config'
import type {
  CascadeSection,
  CascadeView,
  ConfigLevel,
  ConfigLevelKind,
  InheritedItem
} from '@shared/cascade'
import { isCommandHook } from './hookForm'
import { fromText } from './levels'

export type InheritedOf<S extends CascadeSection> = Extract<InheritedItem, { section: S }>

/** Lo heredado de una sección, en el orden de la vista. */
export function inheritedIn<S extends CascadeSection>(view: CascadeView | null | undefined, section: S): InheritedOf<S>[] {
  return (view?.inherited ?? []).filter((item): item is InheritedOf<S> => item.section === section)
}

/** Agentes heredados sin el orquestador (va en su sección) y el orquestador heredado. */
export function inheritedAgents(view: CascadeView | null | undefined): InheritedOf<'agents'>[] {
  return inheritedIn(view, 'agents').filter((item) => item.agent.file !== ORCHESTRATOR_FILE)
}

export function inheritedOrchestrators(view: CascadeView | null | undefined): InheritedOf<'agents'>[] {
  return inheritedIn(view, 'agents').filter((item) => item.agent.file === ORCHESTRATOR_FILE)
}

/** `used`: llega a los agentes; `overridden`: lo sustituye uno de abajo (tachado); `optedOut`: «No usar aquí». */
export type InheritedState = 'used' | 'overridden' | 'optedOut'

export function inheritedState(item: Pick<InheritedItem, 'overriddenBy' | 'optedOutAt'>): InheritedState {
  if (item.optedOutAt) return 'optedOut'
  if (item.overriddenBy) return 'overridden'
  return 'used'
}

/** Un MCP heredado que no se pasa a los agentes porque falta aprobarlo (cambió fuera de la app). */
export function pendingApproval(item: InheritedItem): boolean {
  return item.section === 'mcp' && !item.approved
}

/** Lo heredado que llega de verdad a un agente nuevo (para «2 propios · 3 heredados»). */
export function usedInheritedCount(view: CascadeView | null | undefined, section: CascadeSection): number {
  const items = section === 'agents' ? inheritedAgents(view) : inheritedIn(view, section)
  return items.filter((item) => inheritedState(item) === 'used' && !pendingApproval(item)).length
}

/** «heredado del space self» o «heredado de la máquina». */
export function inheritedLabel(item: Pick<InheritedItem, 'from' | 'fromName'>): string {
  return `heredado ${fromText(item.from, item.fromName)}`
}

const BELOW: Record<ConfigLevelKind, string> = { machine: 'el de la máquina', space: 'el del space', repo: 'el del repo' }

/** Explicación de un elemento heredado (tooltip), según su estado y desde qué nivel se mira. */
export function inheritedTip(item: InheritedItem, viewKind: ConfigLevelKind): string {
  const from = item.from.kind === 'machine' ? 'Heredado de la máquina' : `Heredado del space ${item.fromName ?? ''}`.trim()
  switch (inheritedState(item)) {
    case 'optedOut':
      return item.optedOutAt === viewKind ? `${from}. No se usa aquí.` : `${from}. El space no lo usa: se cambia en sus ajustes.`
    case 'overridden':
      return item.section === 'hooks'
        ? `${from}. Ya está igual más abajo: se ejecuta una vez.`
        : `${from}. Lo sustituye ${BELOW[item.overriddenBy ?? viewKind]}.`
    case 'used':
      return pendingApproval(item)
        ? `${from}. Pendiente de aprobar allí: no se pasa a los agentes.`
        : `${from}. Se edita allí.`
  }
}

/** «No usar aquí» (`off`), «Volver a usar» (`on`) o nada, con el motivo. */
export type OptOutAction = { kind: 'off' } | { kind: 'on' } | { kind: 'none'; reason: string }

export function optOutAction(item: Pick<InheritedItem, 'optedOutAt'>, level: ConfigLevel): OptOutAction {
  if (level.kind === 'machine') return { kind: 'none', reason: 'La máquina no hereda nada.' }
  if (item.optedOutAt === level.kind) return { kind: 'on' }
  if (item.optedOutAt) return { kind: 'none', reason: 'El space no lo usa: se cambia en sus ajustes.' }
  return { kind: 'off' }
}

/** Archivo de origen de un agente o una skill heredados (para leerlo en su nivel o copiarlo aquí). */
export function inheritedFileRef(item: InheritedOf<'agents'> | InheritedOf<'skills'>): ConfigFileRef {
  return item.section === 'agents' ? { kind: 'agent', file: item.agent.file } : { kind: 'skill', dir: item.skill.dir }
}

/** Por qué no se puede «Cambiar solo aquí»; null si se puede. */
export function copyHereBlock(item: InheritedItem): string | null {
  if (item.section === 'skills' && !item.skill.onlySkillMd) {
    return 'Su carpeta tiene más archivos que SKILL.md: cópiala a mano.'
  }
  if (item.section === 'hooks' && !isCommandHook(item.hook.hook)) {
    return 'No es un hook de comando: cópialo en la vista «JSON / texto crudo».'
  }
  return null
}

/**
 * «Cambiar solo aquí» de un agente o una skill: el archivo tal cual (`content`, leído en su nivel) en este nivel. Con
 * el mismo nombre, el de aquí sustituye al heredado.
 */
export function copyFileEdit(item: InheritedOf<'agents'> | InheritedOf<'skills'>, content: string): ConfigEdit {
  return { kind: 'text', ref: inheritedFileRef(item), content }
}

/** «Cambiar solo aquí» de un servidor MCP: la misma entrada en el `.mcp.json` de este nivel (gana por nombre). */
export function copyMcpEdit(item: InheritedOf<'mcp'>): ConfigEdit {
  return { kind: 'mcpSet', name: item.server.name, server: item.server.config as unknown as McpServerConfig }
}

/** Clave estable de un elemento heredado en una lista (puede haber dos con el mismo nombre, de niveles distintos). */
export function inheritedKey(item: InheritedItem): string {
  const from = item.from.kind === 'machine' ? 'machine' : `space:${item.from.spaceId}`
  return `inherited:${from}:${item.section}:${item.name}`
}
