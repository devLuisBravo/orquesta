// Ajustes de Claude Code en el centro (Fase 4), por nivel: repo, space o máquina. Cabecera con el selector de nivel
// (si el anfitrión los tiene), índice de secciones y el editor de la elegida.
import { useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { CascadeView, ConfigLevel } from '@shared/cascade'
import type { ConfigOverview } from '@shared/config'
import type { ProviderId } from '@shared/providers'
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
import {
  claudeMdIsBridge,
  levelSectionGroups,
  sectionGroupTitle,
  sectionLabel,
  sectionOrDefault,
  sectionReaders,
  type LevelSectionOptions,
  type SettingsSection
} from '@renderer/lib/settings/sections'
import { machineProviderSettings, settingsProviders } from '@renderer/lib/settings/settingsProviders'
import { levelEntry, useSettingsStore } from '@renderer/state/settingsStore'
import { useStore } from '@renderer/state/store'
import { CloseIcon } from '../icons'
import { LevelAccountSection } from '../accounts/LevelAccountSection'
import { HelpTip, Tooltip } from '../ui/Tooltip'
import { AgentDefaultsLevelSection } from './AgentDefaultsLevelSection'
import { AgentsSection } from './AgentsSection'
import { ClaudeMdSection } from './ClaudeMdSection'
import { GrokAgentsSection } from './GrokAgentsSection'
import { HooksSection } from './HooksSection'
import { ArrowLeftIcon } from './icons'
import { InstructionsSection } from './InstructionsSection'
import { LimitsSection } from './LimitsSection'
import { McpSection } from './McpSection'
import { OrchestratorSection } from './OrchestratorSection'
import { AdvancedLabel, ProviderChips, SectionGroupTitle, splitAdvanced } from './ProviderChips'
import { Fragment } from 'react'
import { ProviderDefaultsSection } from './ProviderDefaultsSection'
import { SavePreviewDialog } from './SavePreviewDialog'
import { SkillsSection } from './SkillsSection'
import { BackupSection } from './BackupSection'
import { useBackupSectionStatus, useHasBackup } from '../backup/useBackupStatus'
import { hasDocs } from '@shared/protocol'
import { DocsLevelSection } from './DocsLevelSection'
import { iconButton, Loading, navItemClass, Segmented } from './ui'
import { Button } from '../ui/Button'

const LEVEL_TIP =
  'Se heredan de la máquina al space y al repo; manda el nivel más bajo.'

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

/**
 * Cómo se agrupan las secciones en esa máquina: ajustes por IA en su anfitrión y las IAs que tienes allí (su CLI o sus
 * cuentas). Sin ajustes por IA, como antes.
 */
export function useSectionOptions(machineId: string, levels: boolean): LevelSectionOptions & { providers: ProviderId[] } {
  const local = useStore((s) => s.localMachineId === machineId)
  const providerSettings = useStore((s) => machineProviderSettings(s.machines, machineId))
  const info = useStore((s) => (s.localMachineId === machineId ? s.appInfo : (s.remoteHostInfo[machineId] ?? null)))
  const accounts = useStore((s) => (s.localMachineId === machineId ? s.accounts : (s.remoteAccounts[machineId] ?? null)))
  const providers = settingsProviders(info, accounts)
  const backup = useHasBackup(machineId)
  const docs = useStore((s) => hasDocs(s.machines.find((m) => m.machineId === machineId)?.hostCaps))
  return { levels, local, providerSettings, providers, backup, docs }
}

export function SettingsView({ target, onClose }: SettingsViewProps): React.JSX.Element {
  const { machineId, level, levels } = target
  const ctx = useLevelContext(machineId)
  const options = useSectionOptions(machineId, levels)
  const groups = levelSectionGroups(level.kind, options)
  const grouped = groups.some((g) => g.id !== null)
  const available = groups.flatMap((g) => g.sections)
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
  const backupStatus = useBackupSectionStatus(machineId, level.kind === 'repo' ? level.projectPath : null)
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
    <div data-ui-portal className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-page text-[13px] leading-[18px]">
      <header className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 border-b border-hairline px-3 py-2">
        <Button variant="text" size="sm" onClick={onClose}>
          <ArrowLeftIcon />
          Volver a las terminales
        </Button>
        <Tooltip content={titleTip} maxWidth={480}>
          <span className="min-w-0 truncate text-muted">
            Ajustes de <span className="font-semibold text-fg">{name}</span>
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
        <div role="alert" className="flex items-center gap-3 bg-error-soft px-8 py-2 text-error">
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
            className="w-[236px] shrink-0 overflow-y-auto border-r border-hairline bg-panel px-2.5 py-2"
          >
            {groups.map((group) => (
              <div key={group.id ?? 'all'} className="flex flex-col">
                <SectionGroupTitle id={group.id} />
                <ul aria-label={sectionGroupTitle(group.id) ?? undefined} className="flex flex-col gap-0.5">
                  {splitAdvanced(group.sections).sections.map((id, i, list) => {
                    const active = id === section
                    const status = levelSectionStatus(id, overview, cascade, accountText, backupStatus)
                    return (
                      <Fragment key={id}>
                      {i === splitAdvanced(list).advancedFrom && <AdvancedLabel />}
                      <li>
                        <button
                          type="button"
                          aria-current={active ? 'page' : undefined}
                          onClick={() => open(target, id)}
                          className={`${navItemClass(active)} flex-col items-start gap-0.5`}
                        >
                          <span className="flex w-full items-center gap-2">
                            <span className="min-w-0 flex-1 truncate">{sectionLabel(id, grouped)}</span>
                            <ProviderChips readers={sectionReaders(id, options.providers)} decorative />
                          </span>
                          {status && (
                            <span
                              className={`w-full truncate text-[12px] leading-4 font-normal ${status.tone === 'error' ? 'text-error' : 'text-dim'}`}
                            >
                              {status.text}
                            </span>
                          )}
                        </button>
                      </li>
                      </Fragment>
                    )
                  })}
                </ul>
              </div>
            ))}
          </nav>
        )}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {section === 'newAgents' ? (
            <AgentDefaultsLevelSection key={`${machineId}:${levelKeyText}`} machineId={machineId} level={level} />
          ) : section === 'grokNewAgents' ? (
            <ProviderDefaultsSection
              key={`${machineId}:${levelKeyText}:grok`}
              machineId={machineId}
              level={level}
              provider="grok"
            />
          ) : section === 'account' ? (
            <LevelAccountSection machineId={machineId} level={level} />
          ) : section === 'docs' ? (
            <DocsLevelSection key={`${machineId}:${levelKeyText}:docs`} machineId={machineId} level={level} />
          ) : section === 'backup' ? (
            level.kind === 'repo' ? (
              <BackupSection key={`${machineId}:${level.projectPath}`} machineId={machineId} projectPath={level.projectPath} />
            ) : (
              <Loading />
            )
          ) : overview ? (
            <SectionBody
              key={`${machineId}:${levelKeyText}:${section}`}
              section={section}
              level={level}
              overview={overview}
              cascade={cascade}
              grouped={grouped}
              providers={options.providers}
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
  cascade,
  grouped,
  providers
}: {
  section: Exclude<SettingsSection, 'newAgents' | 'grokNewAgents' | 'account' | 'backup' | 'docs'>
  level: ConfigLevel
  overview: ConfigOverview
  /** Lo heredado (null sin ajustes por nivel o mientras carga). */
  cascade: CascadeView | null
  /** Con ajustes por IA (grupos «Común» y por IA). */
  grouped: boolean
  /** Las IAs que tienes en esa máquina. */
  providers: readonly ProviderId[]
}): React.JSX.Element {
  switch (section) {
    case 'instructions':
      return <InstructionsSection level={level} overview={overview} cascade={cascade} providers={providers} />
    case 'claudeMd':
      return (
        <ClaudeMdSection level={level} overview={overview} cascade={cascade} bridge={grouped && claudeMdIsBridge(overview)} />
      )
    case 'grokAgents':
      return <GrokAgentsSection level={level} overview={overview} />
    case 'limits':
      return <LimitsSection level={level} />
    case 'orchestrator':
      return <OrchestratorSection level={level} overview={overview} cascade={cascade} />
    case 'agents':
      return (
        <AgentsSection
          level={level}
          overview={overview}
          cascade={cascade}
          title={grouped ? 'Subagentes' : 'Agentes'}
          copyToGrok={grouped && level.kind === 'repo' && providers.includes('grok')}
        />
      )
    case 'hooks':
      return <HooksSection level={level} overview={overview} cascade={cascade} />
    case 'skills':
      return <SkillsSection level={level} overview={overview} cascade={cascade} />
    case 'mcp':
      return <McpSection level={level} overview={overview} cascade={cascade} />
  }
}
