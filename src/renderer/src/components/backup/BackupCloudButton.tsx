// Nube de la copia en GitHub en la cabecera del panel derecho: su color y su tooltip dicen el estado del repo; al
// pulsarla se abre «Copia en GitHub» en los ajustes del repo. Solo si el anfitrión de su máquina tiene la copia.
import { BACKUP_TONE_CLASS, backupSummary } from '@renderer/lib/backup'
import { useNow } from '@renderer/lib/clock'
import type { ProjectRef } from '@renderer/lib/machines'
import { repoTarget } from '@renderer/lib/settings/levels'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { CloudIcon } from '../icons'
import { Tooltip } from '../ui/Tooltip'
import { useBackupStatus } from './useBackupStatus'

export function BackupCloudButton({ project, levels }: { project: ProjectRef; levels: boolean }): React.JSX.Element | null {
  const { status } = useBackupStatus(project.machineId, project.path)
  const now = useNow()
  const open = useSettingsStore((s) => s.open)
  if (!status) return null
  const { text, tone } = backupSummary(status, now)
  return (
    <Tooltip content={text} side="left">
      <button
        type="button"
        aria-label={`Copia en GitHub: ${text}`}
        onClick={() => open(repoTarget(project, levels), 'backup')}
        className={`relative flex size-7 shrink-0 items-center justify-center rounded-control hover:bg-fill ${BACKUP_TONE_CLASS[tone]}`}
      >
        <CloudIcon className="size-3.5" />
        {tone === 'busy' && <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-muted" />}
      </button>
    </Tooltip>
  )
}
