// Lista de secciones de ajustes en la pestaña ⚙ Ajustes del panel derecho (Fase 4).
import { useEffect } from 'react'
import { SECTION_LABELS, SETTINGS_SECTIONS, sectionOrDefault, sectionStatus } from '@renderer/lib/settings/sections'
import type { ProjectRef } from '@renderer/lib/machines'
import { isSameProject, useSettingsStore } from '@renderer/state/settingsStore'
import { ChevronIcon } from '../icons'
import { navItemClass } from './ui'

export interface SettingsSectionListProps {
  project: ProjectRef
}

const TONE_CLASS = { ok: 'text-status-done', empty: 'text-dim', error: 'text-danger' } as const

export function SettingsSectionList({ project }: SettingsSectionListProps): React.JSX.Element {
  const { machineId, path: projectPath } = project
  const open = useSettingsStore((s) => s.open)
  const openFor = useSettingsStore((s) => s.openFor)
  const section = useSettingsStore((s) => s.section)
  const overviewFor = useSettingsStore((s) => s.overviewFor)
  const storedOverview = useSettingsStore((s) => s.overview)
  const overviewError = useSettingsStore((s) => s.overviewError)
  const overview = isSameProject(overviewFor, project) ? storedOverview : null
  const activeSection = isSameProject(openFor, project) ? sectionOrDefault(section) : null

  useEffect(() => {
    void useSettingsStore.getState().loadOverview({ machineId, path: projectPath })
  }, [machineId, projectPath])

  return (
    <div className="flex flex-col px-2 py-3">
      <p className="px-2 pb-3 text-[11px] leading-snug text-dim">
        Los archivos de Claude Code de este repo. Al elegir una sección, se edita en el centro.
      </p>
      {overviewError && !overview && <p className="px-2 pb-2 text-[11px] text-danger">{overviewError}</p>}
      <ul className="flex flex-col gap-1">
        {SETTINGS_SECTIONS.map((id) => {
          const status = overview ? sectionStatus(id, overview) : null
          const active = id === activeSection
          return (
            <li key={id}>
              <button
                type="button"
                aria-current={active ? 'true' : undefined}
                onClick={() => open(project, id)}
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
