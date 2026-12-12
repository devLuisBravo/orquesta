// Lista de secciones de ajustes en la pestaña ⚙ Ajustes del panel derecho (Fase 4): los ajustes de Claude Code del
// repo; la sección elegida se edita en el centro (que entonces no repite esta lista).
import { useEffect } from 'react'
import { levelSectionStatus } from '@renderer/lib/settings/levelStatus'
import { isRepoTarget, machineLevels, repoTarget } from '@renderer/lib/settings/levels'
import { levelSections, SECTION_LABELS, sectionOrDefault } from '@renderer/lib/settings/sections'
import type { ProjectRef } from '@renderer/lib/machines'
import { levelEntry, useSettingsStore } from '@renderer/state/settingsStore'
import { useStore } from '@renderer/state/store'
import { ChevronIcon } from '../icons'
import { useLevelAccountText } from './SettingsView'
import { navItemClass } from './ui'

export interface SettingsSectionListProps {
  project: ProjectRef
}

const TONE_CLASS = { ok: 'text-status-done', empty: 'text-dim', error: 'text-danger' } as const

export function SettingsSectionList({ project }: SettingsSectionListProps): React.JSX.Element {
  const { machineId, path: projectPath } = project
  const levels = useStore((s) => machineLevels(s.machines, machineId))
  const local = useStore((s) => s.localMachineId === machineId)
  const windows = useStore((s) => s.windowsOf(machineId))
  const level = { kind: 'repo', projectPath } as const
  const open = useSettingsStore((s) => s.open)
  const openFor = useSettingsStore((s) => s.openFor)
  const section = useSettingsStore((s) => s.section)
  const overviewEntry = useSettingsStore((s) => levelEntry(s.overviews, machineId, level))
  const cascadeEntry = useSettingsStore((s) => levelEntry(s.cascades, machineId, level))
  const accountText = useLevelAccountText(machineId, level)
  const overview = overviewEntry?.value ?? null
  const cascade = cascadeEntry?.value ?? null
  const available = levelSections('repo', { levels, local })
  const activeSection = isRepoTarget(openFor, project, windows) ? sectionOrDefault(section, available) : null

  useEffect(() => {
    const ref = { machineId, level: { kind: 'repo', projectPath } as const, levels }
    const { loadOverview, loadCascade } = useSettingsStore.getState()
    void loadOverview(ref)
    void loadCascade(ref)
  }, [machineId, projectPath, levels])

  return (
    <div className="flex flex-col px-2 py-3">
      {overviewEntry?.error && !overview && <p className="px-2 pb-2 text-[11px] text-danger">{overviewEntry.error}</p>}
      <ul className="flex flex-col gap-1">
        {available.map((id) => {
          const status = levelSectionStatus(id, overview, cascade, accountText)
          const active = id === activeSection
          return (
            <li key={id}>
              <button
                type="button"
                aria-current={active ? 'true' : undefined}
                onClick={() => open(repoTarget(project, levels), id)}
                className={`group ${navItemClass(active)} items-center gap-2`}
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate">{SECTION_LABELS[id]}</span>
                  <span className={`truncate text-[11px] ${status ? TONE_CLASS[status.tone] : 'text-dim'}`}>
                    {status ? status.text : '…'}
                  </span>
                </span>
                <ChevronIcon className="h-3 w-3 shrink-0 text-dim group-hover:translate-x-0.5 group-hover:text-muted" />
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
