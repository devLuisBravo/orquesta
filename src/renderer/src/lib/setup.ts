import type { SetupTask, SetupTaskInfo } from '@shared/types'

export const SETUP_TASK_LABEL: Record<SetupTask, string> = {
  'install-claude': 'Instalar Claude Code',
  login: 'Iniciar sesión en Claude'
}

export function setupStatusText(info: Pick<SetupTaskInfo, 'status' | 'exitCode'>): string {
  if (info.status === 'running') return 'en curso'
  return info.exitCode === 0 || info.exitCode === null ? 'terminado' : `terminó con código ${info.exitCode}`
}
