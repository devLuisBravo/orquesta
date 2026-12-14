// Lista de secciones de ajustes en la pestaña ⚙ Ajustes del panel derecho (Fase 4): los ajustes de Claude Code del
// repo; la sección elegida se edita en el centro (que entonces no repite esta lista).
import { useEffect } from 'react'
import { levelSectionStatus } from '@renderer/lib/settings/levelStatus'
import { isRepoTarget, machineLevels, repoTarget } from '@renderer/lib/settings/levels'
import {
  levelSectionGroups,
  sectionGroupTitle,
  sectionLabel,
  sectionOrDefault,
  sectionReaders
} from '@renderer/lib/settings/sections'
import type { ProjectRef } from '@renderer/lib/machines'
import { levelEntry, useSettingsStore } from '@renderer/state/settingsStore'
import { useStore } from '@renderer/state/store'
import { ChevronIcon } from '../icons'
import { Fragment } from 'react'
import { AdvancedLabel, ProviderChips, SectionGroupTitle, splitAdvanced } from './ProviderChips'
import { useLevelAccountText, useSectionOptions } from './SettingsView'
import { useBackupSectionStatus } from '../backup/useBackupStatus'
import { navItemClass } from './ui'

export interface SettingsSectionListProps {
  project: ProjectRef
}

const TONE_CLASS = { ok: 'text-muted', empty: 'text-dim', error: 'text-error' } as const

export function SettingsSectionList({ project }: SettingsSectionListProps): React.JSX.Element {
  const { machineId, path: projectPath } = project
  const levels = useStore((s) => machineLevels(s.machines, machineId))
  const windows = useStore((s) => s.windowsOf(machineId))
  const level = { kind: 'repo', projectPath } as const
  const open = useSettingsStore((s) => s.open)
  const openFor = useSettingsStore((s) => s.openFor)
  const section = useSettingsStore((s) => s.section)
  const overviewEntry = useSettingsStore((s) => levelEntry(s.overviews, machineId, level))
  const cascadeEntry = useSettingsStore((s) => levelEntry(s.cascades, machineId, level))
  const accountText = useLevelAccountText(machineId, level)
  const backupStatus = useBackupSectionStatus(machineId, projectPath)
  const overview = overviewEntry?.value ?? null
  const cascade = cascadeEntry?.value ?? null
  const options = useSectionOptions(machineId, levels)
  const groups = levelSectionGroups('repo', options)
  const grouped = groups.some((g) => g.id !== null)
  const available = groups.flatMap((g) => g.sections)
  const activeSection = isRepoTarget(openFor, project, windows) ? sectionOrDefault(section, available) : null

  useEffect(() => {
    const ref = { machineId, level: { kind: 'repo', projectPath } as const, levels }
    const { loadOverview, loadCascade } = useSettingsStore.getState()
    void loadOverview(ref)
    void loadCascade(ref)
  }, [machineId, projectPath, levels])

  return (
    <div className="flex flex-col px-2 py-3">
      {overviewEntry?.error && !overview && <p className="px-3 pb-2 text-[12px] text-error">{overviewEntry.error}</p>}
      {groups.map((group) => (
        <div key={group.id ?? 'all'} className="flex flex-col">
          <SectionGroupTitle id={group.id} />
          <ul aria-label={sectionGroupTitle(group.id) ?? undefined} className="flex flex-col gap-0.5">
            {splitAdvanced(group.sections).sections.map((id, i, list) => {
              const status = levelSectionStatus(id, overview, cascade, accountText, backupStatus)
              const active = id === activeSection
              // Sin estado: cargando, salvo en las que el índice no resume (los «Nuevos agentes» de Grok).
              const statusText = status ? status.text : overview ? null : '…'
              return (
                <Fragment key={id}>
                {i === splitAdvanced(list).advancedFrom && <AdvancedLabel />}
                <li>
                  <button
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => open(repoTarget(project, levels), id)}
                    className={`group ${navItemClass(active)} items-center gap-2`}
                  >
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate">{sectionLabel(id, grouped)}</span>
                        <ProviderChips readers={sectionReaders(id, options.providers)} decorative />
                      </span>
                      {statusText !== null && (
                        <span className={`truncate text-[12px] leading-4 font-normal ${status ? TONE_CLASS[status.tone] : 'text-dim'}`}>
                          {statusText}
                        </span>
                      )}
                    </span>
                    <ChevronIcon className="h-3 w-3 shrink-0 text-dim group-hover:text-muted" />
                  </button>
                </li>
                </Fragment>
              )
            })}
          </ul>
        </div>
      ))}
    </div>
  )
}
