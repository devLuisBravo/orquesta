// Lista de secciones de ajustes en la pestaña ⚙ Ajustes del panel derecho (Fase 4).
import { useEffect } from 'react'
import { SECTION_LABELS, SETTINGS_SECTIONS, sectionOrDefault, sectionStatus } from '@renderer/lib/settings/sections'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { ChevronIcon } from '../icons'

export interface SettingsSectionListProps {
  projectPath: string
}

const TONE_CLASS = { ok: 'text-status-done', empty: 'text-dim', error: 'text-danger' } as const

export function SettingsSectionList({ projectPath }: SettingsSectionListProps): React.JSX.Element {
  const open = useSettingsStore((s) => s.open)
  const openFor = useSettingsStore((s) => s.openFor)
  const section = useSettingsStore((s) => s.section)
  const overviewFor = useSettingsStore((s) => s.overviewFor)
  const storedOverview = useSettingsStore((s) => s.overview)
  const overviewError = useSettingsStore((s) => s.overviewError)
  const overview = overviewFor === projectPath ? storedOverview : null
  const activeSection = openFor === projectPath ? sectionOrDefault(section) : null

  useEffect(() => {
    void useSettingsStore.getState().loadOverview(projectPath)
  }, [projectPath])

  return (
    <div className="flex flex-col py-2">
      <p className="px-3 pb-2 text-[11px] leading-snug text-dim">
        Los archivos de Claude Code de este repo. Al elegir una sección, se edita en el centro.
      </p>
      {overviewError && !overview && <p className="px-3 py-1 text-[11px] text-danger">{overviewError}</p>}
      <ul>
        {SETTINGS_SECTIONS.map((id) => {
          const status = overview ? sectionStatus(id, overview) : null
          const active = id === activeSection
          return (
            <li key={id}>
              <button
                type="button"
                aria-current={active ? 'true' : undefined}
                onClick={() => open(projectPath, id)}
                className={`group flex w-full items-center gap-2 px-3 py-1.5 text-left ${
                  active ? 'bg-hover text-fg' : 'text-muted hover:bg-hover hover:text-fg'
                }`}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{SECTION_LABELS[id]}</span>
                  <span className={`truncate text-[11px] ${status ? TONE_CLASS[status.tone] : 'text-dim'}`}>
                    {status ? status.text : '…'}
                  </span>
                </span>
                <ChevronIcon className="h-3 w-3 shrink-0 -rotate-90 text-dim group-hover:text-muted" />
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
