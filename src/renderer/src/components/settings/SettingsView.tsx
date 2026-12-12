// Ajustes de Claude Code en el centro (Fase 4), por nivel: repo, space o máquina. Cabecera con el selector de nivel
// (si el anfitrión los tiene), índice de secciones y el editor de la elegida.
import { useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { CascadeView, ConfigLevel } from '@shared/cascade'
import type { ConfigOverview } from '@shared/config'
import { levelAccount, levelAccountStatus } from '@renderer/lib/account'
import { machineApi } from '@renderer/lib/api'
import { levelSectionStatus } from '@renderer/lib/settings/levelStatus'
import {
  levelChoices,
  levelConfigApi,
  levelName,
  type LevelContext,
  type SettingsTarget
} from '@renderer/lib/settings/levels'
import { levelSections, SECTION_LABELS, sectionOrDefault, type SettingsSection } from '@renderer/lib/settings/sections'
import { levelEntry, useSettingsStore } from '@renderer/state/settingsStore'
import { useStore } from '@renderer/state/store'
import { CloseIcon } from '../icons'
import { LevelAccountSection } from '../accounts/LevelAccountSection'
import { HelpTip, Tooltip } from '../ui/Tooltip'
import { AgentDefaultsLevelSection } from './AgentDefaultsLevelSection'
import { AgentsSection } from './AgentsSection'
import { ClaudeMdSection } from './ClaudeMdSection'
import { HooksSection } from './HooksSection'
import { ArrowLeftIcon } from './icons'
import { LimitsSection } from './LimitsSection'
import { McpSection } from './McpSection'
import { OrchestratorSection } from './OrchestratorSection'
import { SavePreviewDialog } from './SavePreviewDialog'
import { SkillsSection } from './SkillsSection'
import { headerGradient, iconButton, Loading, navItemClass, Segmented } from './ui'

const LEVEL_TIP =
  'Los ajustes se heredan de la máquina al space y del space al repo; manda el nivel más bajo.\nLo heredado solo llega a los agentes que abre Orquesta: con claude lanzado a mano, no.'

export interface SettingsViewProps {
  target: SettingsTarget
  /** Vuelve a las terminales. */
  onClose(): void
}

/** Spaces, sistema y nombre de la máquina de un nivel (para nombrar sus niveles). */
export function useLevelContext(machineId: string): LevelContext {
  const spaces = useStore(useShallow((s) => s.spaces.filter((sp) => sp.machineId === machineId)))
  const windows = useStore((s) => s.windowsOf(machineId))
  const machineName = useStore((s) => s.machines.find((m) => m.machineId === machineId)?.name ?? 'Máquina')
  return { spaces, windows, machineName }
}

/** «Trabajo» o «heredada · Principal» (estado de «Cuenta» en el índice); null fuera de esta máquina o sin cuentas. */
export function useLevelAccountText(machineId: string, level: ConfigLevel): string | null {
  const ctx = useLevelContext(machineId)
  const accounts = useStore((s) => (s.localMachineId === machineId ? s.accounts : null))
  return accounts ? levelAccountStatus(levelAccount(accounts, level, ctx)) : null
}

export function SettingsView({ target, onClose }: SettingsViewProps): React.JSX.Element {
  const { machineId, level, levels } = target
  const ctx = useLevelContext(machineId)
  const local = useStore((s) => s.localMachineId === machineId)
  const available = levelSections(level.kind, { levels, local })
  const section = sectionOrDefault(
    useSettingsStore((s) => s.section),
    available
  )
  const open = useSettingsStore((s) => s.open)
  const overviewEntry = useSettingsStore((s) => levelEntry(s.overviews, machineId, level))
  const cascadeEntry = useSettingsStore((s) => levelEntry(s.cascades, machineId, level))
  const actionError = useSettingsStore((s) => s.actionError)
  const clearActionError = useSettingsStore((s) => s.clearActionError)
  const overview = overviewEntry?.value ?? null
  const cascade = cascadeEntry?.value ?? null
  const accountText = useLevelAccountText(machineId, level)
  // La pestaña «Ajustes» de la derecha ya enseña las secciones del repo: entonces no se repiten aquí (y el editor gana
  // su ancho). En otro nivel, o con otra pestaña a la derecha (p. ej. abierta con el atajo), la lista va aquí.
  const listOnRight = useStore((s) => s.rightTab === 'settings') && level.kind === 'repo'
  const choices = levelChoices(target, ctx)
  const name = levelName(level, ctx)
  const levelKeyText = JSON.stringify(level)

  // Vigila los archivos del nivel (y, con niveles, los de encima) mientras la vista está abierta.
  useEffect(() => {
    const lvl = JSON.parse(levelKeyText) as ConfigLevel
    const ref = { machineId, level: lvl, levels }
    const api = machineApi(machineId)
    const { loadOverview, loadCascade, notifyChanged } = useSettingsStore.getState()
    const files = levelConfigApi(api, lvl, levels)
    void loadOverview(ref)
    void loadCascade(ref)
    void files.watch(true).catch(() => undefined)
    const off = api.config.onChanged((event) => notifyChanged(event, machineId, useStore.getState().windowsOf(machineId)))
    return () => {
      off()
      void files.watch(false).catch(() => undefined)
    }
  }, [machineId, levelKeyText, levels])

  // Al cerrar la vista, una vista previa pendiente se cancela.
  useEffect(() => () => useSettingsStore.getState().finishSave('cancelled'), [])

  const titleTip =
    level.kind === 'repo' ? (
      <span className="font-mono">{level.projectPath}</span>
    ) : level.kind === 'space' ? (
      <span className="font-mono">{ctx.spaces.find((s) => s.id === level.spaceId)?.path ?? name}</span>
    ) : (
      `Máquina ${name}`
    )

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-bg">
      <header className={`flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-2.5 ${headerGradient}`}>
        <button
          type="button"
          onClick={onClose}
          className="flex items-center gap-1.5 rounded-md border border-transparent px-2.5 py-1 text-muted hover:border-line hover:bg-hover hover:text-fg"
        >
          <ArrowLeftIcon />
          Volver a las terminales
        </button>
        <Tooltip content={titleTip} maxWidth={480}>
          <span className="min-w-0 truncate text-dim">
            Ajustes de <span className="text-fg">{name}</span>
          </span>
        </Tooltip>
        {choices.length > 1 && (
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            <Segmented
              label="Nivel"
              value={level.kind}
              onChange={(kind) => {
                const choice = choices.find((c) => c.level.kind === kind)
                if (choice) open({ ...target, level: choice.level }, section)
              }}
              options={choices.map((c) => ({ value: c.level.kind, label: c.label, tip: `${c.label} ${c.name}` }))}
            />
            <HelpTip label="Más información: Nivel">{LEVEL_TIP}</HelpTip>
          </span>
        )}
      </header>
      {actionError && (
        <div role="alert" className="flex items-center gap-3 border-b border-danger/40 bg-danger/10 px-6 py-2 text-danger">
          <span className="min-w-0 flex-1">{actionError}</span>
          <Tooltip content="Cerrar">
            <button type="button" aria-label="Cerrar el aviso" className={iconButton} onClick={clearActionError}>
              <CloseIcon />
            </button>
          </Tooltip>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {!listOnRight && (
          <nav
            aria-label="Secciones de ajustes"
            className="w-52 shrink-0 overflow-y-auto border-r border-line bg-panel/40 px-2 py-3"
          >
            <ul className="flex flex-col gap-1">
              {available.map((id) => {
                const active = id === section
                const status = levelSectionStatus(id, overview, cascade, accountText)
                return (
                  <li key={id}>
                    <button
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onClick={() => open(target, id)}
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
          {section === 'newAgents' ? (
            <AgentDefaultsLevelSection key={`${machineId}:${levelKeyText}`} machineId={machineId} level={level} />
          ) : section === 'account' ? (
            <LevelAccountSection machineId={machineId} level={level} />
          ) : overview ? (
            <SectionBody
              key={`${machineId}:${levelKeyText}:${section}`}
              section={section}
              level={level}
              overview={overview}
              cascade={cascade}
            />
          ) : (
            <Loading error={overviewEntry?.error} />
          )}
        </main>
      </div>
      <SavePreviewDialog />
    </div>
  )
}

function SectionBody({
  section,
  level,
  overview,
  cascade
}: {
  section: Exclude<SettingsSection, 'newAgents' | 'account'>
  level: ConfigLevel
  overview: ConfigOverview
  /** Lo heredado (null sin ajustes por nivel o mientras carga). */
  cascade: CascadeView | null
}): React.JSX.Element {
  switch (section) {
    case 'claudeMd':
      return <ClaudeMdSection level={level} overview={overview} cascade={cascade} />
    case 'limits':
      return <LimitsSection level={level} />
    case 'orchestrator':
      return <OrchestratorSection level={level} overview={overview} cascade={cascade} />
    case 'agents':
      return <AgentsSection level={level} overview={overview} cascade={cascade} />
    case 'hooks':
      return <HooksSection level={level} overview={overview} cascade={cascade} />
    case 'skills':
      return <SkillsSection level={level} overview={overview} cascade={cascade} />
    case 'mcp':
      return <McpSection level={level} overview={overview} cascade={cascade} />
  }
}
