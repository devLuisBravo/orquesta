// Hooks de un settings del proyecto: `{hooks: {Evento: [{matcher?, hooks: [{type, …}]}]}}`.
// Todas las funciones modifican el objeto que reciben (ya parseado del archivo).

import type { CommandHook, HookEntry, JsonValue, SettingsScope } from '@shared/config'
import type { JsonObject } from './jsonText'
import { assertSafeKey } from './jsonText'
import { isPlainObject } from './validate'

export const STALE_HOOK_MESSAGE = 'El hook ya no está en el archivo: recarga los ajustes.'

const COMMAND_HOOK_KEYS = ['type', 'command', 'args', 'timeout', 'async', 'shell'] as const

/** Hooks de un settings ya parseado (lo que no tenga la forma esperada se salta). */
export function listHooks(scope: SettingsScope, settings: unknown): HookEntry[] {
  if (!isPlainObject(settings) || !isPlainObject(settings['hooks'])) return []
  const out: HookEntry[] = []
  for (const [event, groups] of Object.entries(settings['hooks'])) {
    if (!Array.isArray(groups)) continue
    groups.forEach((group: unknown, groupIndex) => {
      if (!isPlainObject(group) || !Array.isArray(group['hooks'])) return
      const matcher = typeof group['matcher'] === 'string' ? group['matcher'] : ''
      group['hooks'].forEach((hook: unknown, hookIndex) => {
        if (!isPlainObject(hook)) return
        out.push({ scope, event, groupIndex, hookIndex, matcher, hook: structuredClone(hook) as { [k: string]: JsonValue } })
      })
    })
  }
  return out
}

/** El hook del formulario sin claves `undefined`. */
export function commandHookObject(hook: CommandHook): JsonObject {
  const out: JsonObject = {}
  for (const key of COMMAND_HOOK_KEYS) {
    const v = hook[key]
    if (v !== undefined) out[key] = structuredClone(v)
  }
  return out
}

function hooksRoot(settings: JsonObject, create: boolean): JsonObject | null {
  const root = settings['hooks']
  if (root === undefined) {
    if (!create) return null
    const created: JsonObject = {}
    settings['hooks'] = created
    return created
  }
  if (!isPlainObject(root)) throw new Error('«hooks» no es un objeto. Arréglalo en la vista cruda.')
  return root
}

function eventGroups(root: JsonObject, event: string, create: boolean): unknown[] | null {
  assertSafeKey(event)
  const groups = root[event]
  if (groups === undefined) {
    if (!create) return null
    const created: unknown[] = []
    root[event] = created
    return created
  }
  if (!Array.isArray(groups)) throw new Error(`«hooks.${event}» no es una lista. Arréglalo en la vista cruda.`)
  return groups
}

const groupMatcher = (group: JsonObject): string => (typeof group['matcher'] === 'string' ? group['matcher'] : '')

/** Al grupo con el mismo `matcher` o a uno nuevo al final. */
export function addHook(settings: JsonObject, event: string, matcher: string, hook: JsonObject): void {
  const root = hooksRoot(settings, true) as JsonObject
  const groups = eventGroups(root, event, true) as unknown[]
  const group = groups.find(
    (g): g is JsonObject => isPlainObject(g) && Array.isArray(g['hooks']) && groupMatcher(g) === matcher
  )
  if (group) {
    ;(group['hooks'] as unknown[]).push(hook)
    return
  }
  groups.push(matcher === '' ? { hooks: [hook] } : { matcher, hooks: [hook] })
}

function locate(
  settings: JsonObject,
  event: string,
  groupIndex: number,
  hookIndex: number
): { root: JsonObject; groups: unknown[]; group: JsonObject; list: unknown[]; hook: JsonObject } {
  const root = hooksRoot(settings, false)
  const groups = root ? eventGroups(root, event, false) : null
  const group = groups?.[groupIndex]
  if (!root || !groups || !isPlainObject(group) || !Array.isArray(group['hooks'])) throw new Error(STALE_HOOK_MESSAGE)
  const list = group['hooks'] as unknown[]
  const hook = list[hookIndex]
  if (!isPlainObject(hook)) throw new Error(STALE_HOOK_MESSAGE)
  return { root, groups, group, list, hook }
}

/** Lo quita; quita también el grupo, el evento y `hooks` si se quedan vacíos. Devuelve lo quitado. */
export function removeHook(
  settings: JsonObject,
  event: string,
  groupIndex: number,
  hookIndex: number
): { matcher: string; hook: JsonObject } {
  const { root, groups, group, list, hook } = locate(settings, event, groupIndex, hookIndex)
  const matcher = groupMatcher(group)
  list.splice(hookIndex, 1)
  if (list.length === 0) groups.splice(groupIndex, 1)
  if (groups.length === 0) delete root[event]
  if (Object.keys(root).length === 0) delete settings['hooks']
  return { matcher, hook }
}

/** Sustituye los campos del formulario conservando las claves desconocidas; si cambia el matcher, cambia de grupo. */
export function updateHook(
  settings: JsonObject,
  event: string,
  groupIndex: number,
  hookIndex: number,
  matcher: string,
  next: CommandHook
): void {
  const { group, list, hook } = locate(settings, event, groupIndex, hookIndex)
  const merged: JsonObject = { ...hook }
  const fields = commandHookObject(next)
  for (const key of COMMAND_HOOK_KEYS) if (!(key in fields)) delete merged[key]
  Object.assign(merged, fields)
  if (groupMatcher(group) === matcher) {
    list[hookIndex] = merged
    return
  }
  removeHook(settings, event, groupIndex, hookIndex)
  addHook(settings, event, matcher, merged)
}
