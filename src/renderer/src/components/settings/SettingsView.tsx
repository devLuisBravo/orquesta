// Editor de ajustes del proyecto en el centro (Fase 4): navegación de secciones y su editor.
import { useEffect } from 'react'
import type { ProjectConfigOverview } from '@shared/config'
import { machineApi } from '@renderer/lib/api'
import { baseName } from '@renderer/lib/format'
import type { ProjectRef } from '@renderer/lib/machines'
import {
  SECTION_LABELS,
  SETTINGS_SECTIONS,
  sectionOrDefault,
  sectionStatus,
  type SettingsSection
} from '@renderer/lib/settings/sections'
import { isSameProject, useSettingsStore } from '@renderer/state/settingsStore'
import { useStore } from '@renderer/state/store'
import { Tooltip } from '../ui/Tooltip'
import { AgentsSection } from './AgentsSection'
import { ClaudeMdSection } from './ClaudeMdSection'
import { HooksSection } from './HooksSection'
import { ArrowLeftIcon } from './icons'
import { LimitsSection } from './LimitsSection'
import { McpSection } from './McpSection'
import { OrchestratorSection } from './OrchestratorSection'
import { SavePreviewDialog } from './SavePreviewDialog'
import { SkillsSection } from './SkillsSection'
import { headerGradient, Loading, navItemClass } from './ui'

export interface SettingsViewProps {
  project: ProjectRef
  /** Vuelve a las terminales. */
  onClose(): void
}

export function SettingsView({ project, onClose }: SettingsViewProps): React.JSX.Element {
  const { machineId, path: projectPath } = project
  const section = sectionOrDefault(useSettingsStore((s) => s.section))
  const open = useSettingsStore((s) => s.open)
  const overviewFor = useSettingsStore((s) => s.overviewFor)
  const storedOverview = useSettingsStore((s) => s.overview)
  const overviewError = useSettingsStore((s) => s.overviewError)
  const overview = isSameProject(overviewFor, project) ? storedOverview : null
  // La pestaña «Ajustes» de la derecha ya enseña la lista de secciones: entonces no se repite aquí (y el editor gana
  // su ancho). Con otra pestaña a la derecha (p. ej. abierta con el atajo), la lista va aquí.
  const listOnRight = useStore((s) => s.rightTab === 'settings')

  // Vigila los archivos del proyecto (en su máquina) mientras la vista está abierta.
  useEffect(() => {
    const api = machineApi(machineId)
    const { loadOverview, notifyChanged } = useSettingsStore.getState()
    void loadOverview({ machineId, path: projectPath })
    void api.config.watch(projectPath).catch(() => undefined)
    const off = api.config.onChanged((event) => {
      if (event.projectPath === projectPath) notifyChanged(event, machineId)
    })
    return () => {
      off()
      void api.config.watch(null).catch(() => undefined)
    }
  }, [machineId, projectPath])

  // Al cerrar la vista, una vista previa pendiente se cancela.
  useEffect(() => () => useSettingsStore.getState().finishSave('cancelled'), [])

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-bg">
      <header className={`flex items-center gap-3 border-b border-line px-4 py-2.5 ${headerGradient}`}>
        <button
          type="button"
          onClick={onClose}
          className="flex items-center gap-1.5 rounded-md border border-transparent px-2.5 py-1 text-muted hover:border-line hover:bg-hover hover:text-fg"
        >
          <ArrowLeftIcon />
          Volver a las terminales
        </button>
        <Tooltip content={<span className="font-mono">{projectPath}</span>} maxWidth={480}>
          <span className="min-w-0 truncate text-dim">
            Ajustes de <span className="text-fg">{baseName(projectPath)}</span>
          </span>
        </Tooltip>
      </header>
      <div className="flex min-h-0 flex-1">
        {!listOnRight && (
          <nav
            aria-label="Secciones de ajustes"
            className="w-52 shrink-0 overflow-y-auto border-r border-line bg-panel/40 px-2 py-3"
          >
            <ul className="flex flex-col gap-1">
              {SETTINGS_SECTIONS.map((id) => {
                const active = id === section
                const status = overview ? sectionStatus(id, overview) : null
                return (
                  <li key={id}>
                    <button
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onClick={() => open(project, id)}
                      className={`${navItemClass(active)} flex-col items-start gap-0.5`}
                    >
                      <span>{SECTION_LABELS[id]}</span>
                      {status && (
                        <span
                          className={`w-full truncate text-[11px] ${status.tone === 'error' ? 'text-danger' : 'text-dim'}`}
                        >
                          {status.text}
                        </span>
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          </nav>
        )}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {overview ? (
            <SectionBody
              key={`${machineId}:${projectPath}:${section}`}
              section={section}
              projectPath={projectPath}
              overview={overview}
            />
          ) : (
            <Loading error={overviewError} />
          )}
        </main>
      </div>
      <SavePreviewDialog />
    </div>
  )
}

function SectionBody({
  section,
  projectPath,
  overview
}: {
  section: SettingsSection
  projectPath: string
  overview: ProjectConfigOverview
}): React.JSX.Element {
  switch (section) {
    case 'claudeMd':
      return <ClaudeMdSection projectPath={projectPath} overview={overview} />
    case 'limits':
      return <LimitsSection projectPath={projectPath} />
    case 'orchestrator':
      return <OrchestratorSection projectPath={projectPath} overview={overview} />
    case 'agents':
      return <AgentsSection projectPath={projectPath} overview={overview} />
    case 'hooks':
      return <HooksSection projectPath={projectPath} overview={overview} />
    case 'skills':
      return <SkillsSection projectPath={projectPath} overview={overview} />
    case 'mcp':
      return <McpSection projectPath={projectPath} overview={overview} />
  }
}
