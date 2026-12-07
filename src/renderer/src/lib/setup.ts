import type { SetupTask, SetupTaskInfo } from '@shared/types'

export const SETUP_TASK_LABEL: Record<SetupTask, string> = {
  'install-claude': 'Instalar Claude Code',
  login: 'Iniciar sesión en Claude'
}

/** Clave de una tarea en el store: `install-claude` va sola; cada inicio de sesión, por cuenta (`login:<id>`). */
export function setupTaskKey(info: Pick<SetupTaskInfo, 'task' | 'accountId'>): string {
  return info.accountId ? `${info.task}:${info.accountId}` : info.task
}

/** Clave del inicio de sesión de una cuenta. */
export function loginTaskKey(accountId: string): string {
  return setupTaskKey({ task: 'login', accountId })
}

/** «Iniciar sesión en Claude · Trabajo» (con el nombre de la cuenta, si lo hay). */
export function setupTaskLabel(info: Pick<SetupTaskInfo, 'task'>, accountName?: string | null): string {
  const label = SETUP_TASK_LABEL[info.task]
  return info.task === 'login' && accountName ? `${label} · ${accountName}` : label
}

export function setupStatusText(info: Pick<SetupTaskInfo, 'status' | 'exitCode'>): string {
  if (info.status === 'running') return 'en curso'
  return info.exitCode === 0 || info.exitCode === null ? 'terminado' : `terminó con código ${info.exitCode}`
}

type SetupTasks = Readonly<Record<string, SetupTaskInfo>>

/**
 * Añade o actualiza una tarea. La respuesta de `run`/`login` puede llegar después del aviso de que ya terminó:
 * no se retrocede de `exited` a `running` en la misma tarea. Devuelve el mismo objeto si no cambia nada.
 */
export function upsertTask(tasks: SetupTasks, info: SetupTaskInfo): SetupTasks {
  const key = setupTaskKey(info)
  const prev = tasks[key]
  if (prev && prev.id === info.id && prev.status === 'exited' && info.status === 'running') return tasks
  if (prev && prev.id === info.id && prev.status === info.status && prev.exitCode === info.exitCode) return tasks
  return { ...tasks, [key]: info }
}

/** Quita los inicios de sesión de cuentas que ya no existen (sus terminales ya no tienen proceso). */
export function dropOrphanLogins(tasks: SetupTasks, accountIds: ReadonlySet<string>): SetupTasks {
  const orphans = Object.entries(tasks).filter(([, t]) => t.task === 'login' && t.accountId && !accountIds.has(t.accountId))
  if (orphans.length === 0) return tasks
  const next = { ...tasks }
  for (const [key] of orphans) delete next[key]
  return next
}
