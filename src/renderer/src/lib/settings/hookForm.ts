// Formulario de un hook de comando (sección Hooks).
import type { CommandHook, HookEntry, JsonValue } from '@shared/config'
import { HOOK_EVENT_NAMES } from '@shared/config'

export interface HookFormValues {
  event: string
  matcher: string
  command: string
  /** Segundos, como texto; '' = por defecto. */
  timeout: string
  async: boolean
}

export function isCommandHook(hook: Record<string, JsonValue>): boolean {
  return hook.type === 'command' && typeof hook.command === 'string'
}

export function emptyHookForm(event: string = 'PreToolUse'): HookFormValues {
  return { event, matcher: '', command: '', timeout: '', async: false }
}

export function hookFormFromEntry(entry: Pick<HookEntry, 'event' | 'matcher' | 'hook'>): HookFormValues {
  const { hook } = entry
  return {
    event: entry.event,
    matcher: entry.matcher,
    command: typeof hook.command === 'string' ? hook.command : '',
    timeout: typeof hook.timeout === 'number' ? String(hook.timeout) : '',
    async: hook.async === true
  }
}

export function validateHookForm(values: HookFormValues): string[] {
  const errors: string[] = []
  if (!(HOOK_EVENT_NAMES as readonly string[]).includes(values.event)) errors.push('Elige un evento.')
  if (!values.command.trim()) errors.push('El comando es obligatorio.')
  const timeout = values.timeout.trim()
  if (timeout && !/^[1-9][0-9]*$/.test(timeout)) errors.push('El timeout es un número entero de segundos.')
  return errors
}

/** Hook de comando del formulario; conserva `args` y `shell` del original si los tenía. */
export function buildCommandHook(values: HookFormValues, original?: Record<string, JsonValue>): CommandHook {
  const hook: CommandHook = { type: 'command', command: values.command.trim() }
  const args = original?.args
  if (Array.isArray(args) && args.every((a) => typeof a === 'string')) hook.args = args as string[]
  const timeout = values.timeout.trim()
  if (timeout) hook.timeout = Number(timeout)
  if (values.async) hook.async = true
  const shell = original?.shell
  if (shell === 'bash' || shell === 'powershell') hook.shell = shell
  return hook
}

/** Una línea para la lista: el comando, o el tipo y su contenido si no es de comando. */
export function hookSummary(hook: Record<string, JsonValue>): string {
  if (isCommandHook(hook)) return String(hook.command)
  const type = typeof hook.type === 'string' ? hook.type : '¿?'
  const rest = { ...hook }
  delete rest.type
  return `${type}: ${JSON.stringify(rest)}`
}

/** Agrupa por evento, en el orden de `HOOK_EVENT_NAMES` (los desconocidos al final). */
export function groupByEvent<T extends { event: string }>(items: T[]): { event: string; items: T[] }[] {
  const order = HOOK_EVENT_NAMES as readonly string[]
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const list = groups.get(item.event)
    if (list) list.push(item)
    else groups.set(item.event, [item])
  }
  const rank = (e: string): number => {
    const i = order.indexOf(e)
    return i === -1 ? order.length : i
  }
  return [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([event, list]) => ({ event, items: list }))
}
