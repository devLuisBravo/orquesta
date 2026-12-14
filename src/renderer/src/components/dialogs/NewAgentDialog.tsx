import { useEffect, useMemo, useRef, useState } from 'react'
import { isDefaultsProvider, type AgentDefaultsView, type ProviderDefaultsView } from '@shared/cascade'
import {
  isEffortLevel,
  isPermissionMode,
  missingCliMessage,
  PROVIDER_INFO,
  type ProviderId,
  type ProviderModelsResult
} from '@shared/providers'
import { WORKTREE_NO_COMMITS_MESSAGE } from '@shared/types'
import type { AgentColor, AgentEffort, AgentKind, AgentPermissionMode, ProjectInspection } from '@shared/types'
import { slugify, uniqueSlug, worktreeBranch } from '@shared/slug'
import { agentsOfProject, useStore } from '@renderer/state/store'
import { agentDefaults, AGENT_TITLE_MAX, defaultWorktree } from '@renderer/lib/newAgent'
import { isolationToSave } from '@renderer/lib/agentDefaults'
import { dialogLaunchFields, originText, saveAsDefaultChanges } from '@renderer/lib/levelDefaults'
import { machineLevels } from '@renderer/lib/settings/levels'
import {
  providerLaunchChoices,
  providerOriginText,
  providerSaveAsDefault
} from '@renderer/lib/settings/providerDefaults'
import { machineProviderSettings } from '@renderer/lib/settings/settingsProviders'
import { errorMessage, machineApi } from '@renderer/lib/api'
import type { ProjectRef } from '@renderer/lib/machines'
import { getLastTerminalSize } from '@renderer/lib/terminalBus'
import {
  AGENT_EFFORT_LABELS,
  AGENT_PERMISSION_LABELS,
  BASE_SOURCE_LABELS,
  baseName,
  isAlive
} from '@renderer/lib/format'
import { agentColor } from '@renderer/lib/agentColors'
import {
  accountOptionLabel,
  findAccount,
  hasSession,
  newAgentAccount,
  planLabel,
  providerShortName,
  repoSpace
} from '@renderer/lib/account'
import {
  cliDefaultLabel,
  CUSTOM_MODEL_CHOICE,
  effortOptions,
  explicitLaunchFields,
  initialLaunchChoices,
  launchProviderField,
  modelChoiceOf,
  modelOptions,
  permissionOptions,
  providerCliFound,
  type LaunchChoices
} from '@renderer/lib/providers'
import { BranchIcon, ChevronIcon } from '../icons'
import { ColorSwatches } from '../AgentColorPicker'
import { Switch } from '../appSettings/parts'
import { buttonClass, cardClass, inputClass } from '../settings/ui'
import { OneLine, PathText } from '../ui/OneLine'
import { ProviderLogo } from '../ui/ProviderLogo'
import { HelpTip, Tooltip } from '../ui/Tooltip'
import { Modal, modalBody, modalForm } from './Modal'

const fieldClass = inputClass

/** Opción del selector de modelo de Claude (lista fija) para un modelo guardado: alias, «otro» o el de su CLI. */
const CLAUDE_MODEL_OPTIONS = modelOptions('claude', null)

function Field({
  label,
  hint,
  children
}: {
  label: string
  /** Discreto, tras la etiqueta: de dónde sale el valor («del space self»). */
  hint?: string | null
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="flex min-w-0 items-baseline gap-1.5 text-[11px] text-muted">
        {label}
        {hint && <span className="min-w-0 truncate text-dim">· {hint}</span>}
      </span>
      {children}
    </label>
  )
}

function KindOption({
  checked,
  disabled,
  onSelect,
  title,
  hint,
  hintTitle
}: {
  checked: boolean
  disabled?: boolean
  onSelect(): void
  title: string
  hint: React.ReactNode
  /** El texto de `hint` (tooltip si se corta). */
  hintTitle: string
}): React.JSX.Element {
  return (
    <label
      className={`flex flex-1 cursor-pointer items-start gap-2 rounded-md border px-3 py-2.5 ${
        checked
          ? 'border-accent/50 bg-accent/10 shadow-[0_0_12px_-4px_color-mix(in_srgb,var(--color-accent)_50%,transparent)]'
          : 'border-line hover:bg-hover'
      } ${disabled ? 'cursor-not-allowed opacity-45 hover:bg-transparent' : ''}`}
    >
      <input
        type="radio"
        name="agent-kind"
        className="mt-0.5 accent-accent"
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
      />
      <span className="flex min-w-0 flex-col">
        <span className="text-fg">{title}</span>
        <OneLine className="text-[11px] text-dim" tip={hintTitle}>
          {hint}
        </OneLine>
      </span>
    </label>
  )
}

export function NewAgentDialog({ project: target }: { project: ProjectRef }): React.JSX.Element {
  const { machineId, path: projectPath } = target
  const closeNewAgent = useStore((s) => s.closeNewAgent)
  const launchAgent = useStore((s) => s.launchAgent)
  const updateHostSettings = useStore((s) => s.updateHostSettings)
  const project = useStore((s) => s.projects.find((p) => p.machineId === machineId && p.path === projectPath))
  const projectName = project?.name ?? baseName(projectPath)

  // Valores por defecto (los mismos que el lanzamiento con un clic), calculados al abrir.
  const [projectAgents] = useState(() => {
    const state = useStore.getState()
    return agentsOfProject(state.agents, target, state.windowsOf(machineId)).map((a) => a.record)
  })
  // Con ajustes por nivel, main resuelve «Nuevos agentes» (máquina → space → repo y el settings del repo): el diálogo
  // parte de lo resuelto y solo manda lo que se cambie. Sin ellos, los de Ajustes de la app, como siempre.
  const [levels] = useState(() => machineLevels(useStore.getState().machines, machineId))
  const [levelView, setLevelView] = useState<AgentDefaultsView | null>(null)
  // Con ajustes por IA en el anfitrión, los «Nuevos agentes» de Grok (máquina → space → repo), resueltos para el repo.
  const [providerSettings] = useState(() => machineProviderSettings(useStore.getState().machines, machineId))
  const [providerView, setProviderView] = useState<ProviderDefaultsView | null>(null)
  // Predeterminados al abrir; con niveles, lo resuelto en cuanto llega.
  const [prefs, setPrefs] = useState(() => useStore.getState().hostSettings.agentDefaults)
  // Colores de todos los agentes vivos (de este proyecto y de los demás), fijados al abrir para que el color aleatorio
  // no cambie.
  const [liveColors] = useState(() =>
    useStore
      .getState()
      .agents.filter((a) => isAlive(a.runtime.status))
      .map((a) => agentColor(a.record))
  )
  const [initial] = useState(() => agentDefaults(null, projectAgents, prefs, liveColors))
  const [title, setTitle] = useState(initial.title)
  const [color, setColor] = useState<AgentColor>(initial.color)
  const [inspection, setInspection] = useState<ProjectInspection | null>(null)
  const [inspectError, setInspectError] = useState<string | null>(null)
  // Tipo y worktree: los elegidos o, si no, los de por defecto con el repo inspeccionado (y lo resuelto por niveles).
  const [kindChoice, setKind] = useState<AgentKind | null>(null)
  const kind: AgentKind = kindChoice ?? (inspection?.orchestrator ? 'orchestrator' : 'claude')
  const [worktreeChoice, setWorktree] = useState<boolean | null>(null)
  const worktree = worktreeChoice ?? (inspection ? defaultWorktree(inspection, prefs.isolation) : false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [modelChoice, setModelChoice] = useState(() => modelChoiceOf(CLAUDE_MODEL_OPTIONS, initial.model))
  const [customModel, setCustomModel] = useState(() =>
    modelChoiceOf(CLAUDE_MODEL_OPTIONS, initial.model) === CUSTOM_MODEL_CHOICE ? (initial.model ?? '') : ''
  )
  const [effort, setEffort] = useState<AgentEffort | ''>(initial.effort ?? '')
  const [permissionMode, setPermissionMode] = useState<AgentPermissionMode | ''>(initial.permissionMode ?? '')
  const [orchestrate, setOrchestrate] = useState(initial.orchestrate)
  const [saveAsDefault, setSaveAsDefault] = useState(false)
  const [launching, setLaunching] = useState(false)
  const [launchError, setLaunchError] = useState<string | null>(null)
  // Lanzado, pero sin guardar como predeterminado: queda el aviso y «Cerrar».
  const [launched, setLaunched] = useState(false)
  // Cuenta (fija desde que se crea): por defecto, la que resuelve la cascada (repo > space > global). Las cuentas son
  // de esta máquina: en un repo de otra no se elige.
  const accountsState = useStore((s) => (machineId === s.localMachineId ? s.accounts : null))
  const spaces = useStore((s) => s.spaces).filter((sp) => sp.machineId === machineId)
  const windows = useStore((s) => s.windowsOf(machineId))
  const [pickedAccount, setPickedAccount] = useState<string | null>(null)
  const resolvedAccount = accountsState
    ? newAgentAccount(accountsState, {
        projectPath,
        spaces,
        windows,
        spaceName: (id) => spaces.find((sp) => sp.id === id)?.name ?? null
      })
    : null
  // Con una sola cuenta no hay qué elegir.
  const showAccount = accountsState !== null && accountsState.accounts.length > 1
  const accountValue = pickedAccount ?? resolvedAccount?.account.id ?? ''
  // El proveedor sale de la cuenta (en un repo de otra máquina, Claude: allí no se elige cuenta).
  const provider: ProviderId = findAccount(accountsState, accountValue)?.provider ?? 'claude'
  const providerInfo = PROVIDER_INFO[provider]
  const caps = providerInfo.capabilities
  const shortName = providerShortName(provider)
  const cliMissing = useStore((s) => machineId === s.localMachineId && providerCliFound(s.appInfo, provider) === false)
  // Modelos de su CLI (`provider:models`), con la cuenta elegida; null mientras no llegan.
  const [models, setModels] = useState<{ key: string; result: ProviderModelsResult } | null>(null)
  const modelsKey = caps.dynamicModels ? `${provider}|${accountValue}` : null
  const modelsResult = models && models.key === modelsKey ? models.result : null
  const options = modelOptions(provider, modelsResult)

  // Modelo, esfuerzo y permisos de partida: los «Nuevos agentes» si el proveedor los usa; si no, los de su CLI. Al
  // cambiar de proveedor (otra cuenta), se vuelve a partir de ahí.
  const applyChoices = (target: ProviderId, from: LaunchChoices): void => {
    const choices = initialLaunchChoices(target, from)
    const choice = modelChoiceOf(target === 'claude' ? CLAUDE_MODEL_OPTIONS : [], choices.model)
    setModelChoice(choice)
    setCustomModel(choice === CUSTOM_MODEL_CHOICE ? (choices.model ?? '') : '')
    setEffort(choices.effort ?? '')
    setPermissionMode(choices.permissionMode ?? '')
  }
  const providerRef = useRef<ProviderId>(provider)
  const [choicesFor, setChoicesFor] = useState<ProviderId>('claude')
  if (choicesFor !== provider) {
    setChoicesFor(provider)
    applyChoices(provider, prefs)
  }
  useEffect(() => {
    providerRef.current = provider
  }, [provider])

  useEffect(() => {
    if (!modelsKey) return
    let cancelled = false
    machineApi(machineId)
      .providers.models(provider, accountValue || null)
      .then((result) => {
        if (!cancelled) setModels({ key: modelsKey, result })
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [machineId, provider, accountValue, modelsKey])

  // Con una IA que tiene «Nuevos agentes» propios (Grok): lo resuelto para este repo rellena modelo, esfuerzo y permisos.
  const ownDefaultsProvider = providerSettings && isDefaultsProvider(provider) ? provider : null
  useEffect(() => {
    if (!ownDefaultsProvider) return
    let cancelled = false
    machineApi(machineId)
      .providerDefaults.get(ownDefaultsProvider, { kind: 'repo', projectPath })
      .then((view) => {
        if (cancelled || providerRef.current !== ownDefaultsProvider) return
        setProviderView(view)
        const choices = providerLaunchChoices(ownDefaultsProvider, view.resolved)
        const choice = modelChoiceOf([], choices.model)
        setModelChoice(choice)
        setCustomModel(choice === CUSTOM_MODEL_CHOICE ? (choices.model ?? '') : '')
        setEffort(choices.effort ?? '')
        setPermissionMode(choices.permissionMode ?? '')
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [machineId, projectPath, ownDefaultsProvider])

  useEffect(() => {
    let cancelled = false
    machineApi(machineId)
      .projects.inspect(projectPath)
      .then((result) => {
        if (!cancelled) setInspection(result)
      })
      .catch((err: unknown) => {
        if (!cancelled) setInspectError(errorMessage(err))
      })
    return () => {
      cancelled = true
    }
  }, [machineId, projectPath])

  // Con niveles: lo resuelto para este repo. Si falla, se queda con los de esta máquina (y main resuelve al lanzar).
  useEffect(() => {
    if (!levels) return
    let cancelled = false
    machineApi(machineId)
      .agentDefaults.get({ kind: 'repo', projectPath })
      .then((view) => {
        if (cancelled) return
        const resolved = view.resolved
        setLevelView(view)
        setPrefs(resolved)
        applyChoices(providerRef.current, resolved)
        setOrchestrate(resolved.orchestrate)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [levels, machineId, projectPath])

  const slug = useMemo(
    () => uniqueSlug(slugify(title), inspection?.takenWorktreeSlugs ?? []),
    [title, inspection]
  )

  const model = modelChoice === CUSTOM_MODEL_CHOICE ? customModel.trim() : modelChoice
  const canWorktree = caps.worktree && (inspection?.hasCommits ?? false)
  // Con un proveedor sin los «Nuevos agentes» de Claude (Grok), lo elegido va tal cual. Con ajustes por IA en el
  // anfitrión, Grok tiene los suyos: «Usar como predeterminado» los guarda en la máquina.
  const usesDefaults = caps.launchDefaults
  const providerDefaults = ownDefaultsProvider !== null && providerView?.provider === ownDefaultsProvider ? providerView : null
  const canSaveDefault = usesDefaults || ownDefaultsProvider !== null
  const canLaunch =
    inspection !== null &&
    title.trim() !== '' &&
    !launching &&
    !cliMissing &&
    !(modelChoice === CUSTOM_MODEL_CHOICE && model === '')

  async function launch(): Promise<void> {
    if (!canLaunch) return
    setLaunching(true)
    setLaunchError(null)
    const size = getLastTerminalSize()
    const useWorktree = worktree && canWorktree
    // Los de Claude (para la cascada y «Usar como predeterminado»): con su proveedor, siempre lo son.
    const chosen = {
      model: model || null,
      effort: isEffortLevel(effort) ? effort : null,
      permissionMode: isPermissionMode(permissionMode) ? permissionMode : null,
      orchestrate
    }
    const explicit = explicitLaunchFields({
      model: model || null,
      effort: effort || null,
      permissionMode: permissionMode || null,
      orchestrate
    })
    try {
      await launchAgent(machineId, {
        projectPath,
        title: title.trim(),
        kind,
        worktree: useWorktree,
        color,
        // Con niveles, solo lo cambiado respecto a lo resuelto; lo demás lo resuelve main.
        ...(levels && usesDefaults ? dialogLaunchFields(prefs, chosen) : explicit),
        ...(showAccount && accountValue ? { accountId: accountValue } : {}),
        ...launchProviderField(provider),
        ...(size ? { cols: size.cols, rows: size.rows } : {})
      })
    } catch (err) {
      setLaunchError(errorMessage(err))
      setLaunching(false)
      return
    }
    if (saveAsDefault && ownDefaultsProvider) {
      try {
        await machineApi(machineId).providerDefaults.set(
          ownDefaultsProvider,
          { kind: 'machine' },
          providerSaveAsDefault({
            model: model || null,
            effort: effort || null,
            permissionMode: permissionMode || null
          })
        )
      } catch (err) {
        setLaunchError(`El agente ya está en marcha, pero no se guardó como predeterminado: ${errorMessage(err)}`)
        setLaunched(true)
        return
      }
      closeNewAgent()
      return
    }
    if (saveAsDefault && usesDefaults && levels) {
      // Cada campo cambiado, en el nivel del que salía (el repo, su space o la máquina).
      const isolation = isolationToSave(defaultWorktree(inspection, prefs.isolation), useWorktree, prefs.isolation)
      const space = repoSpace(spaces, projectPath, windows)
      const view = levelView
      try {
        if (!view) throw new Error('No se pudieron leer los «Nuevos agentes» de este repo.')
        const saves = saveAsDefaultChanges(
          view,
          { model: chosen.model, effort: chosen.effort, permissionMode: chosen.permissionMode, isolation },
          space ? { kind: 'space', spaceId: space.id } : null
        )
        for (const { level, change } of saves) await machineApi(machineId).agentDefaults.set(level, change)
      } catch (err) {
        setLaunchError(`El agente ya está en marcha, pero no se guardó como predeterminado: ${errorMessage(err)}`)
        setLaunched(true)
        return
      }
      closeNewAgent()
      return
    }
    if (saveAsDefault && usesDefaults) {
      const current = useStore.getState().hostSettings.agentDefaults
      updateHostSettings({
        agentDefaults: {
          ...current,
          model: chosen.model,
          effort: chosen.effort,
          permissionMode: chosen.permissionMode,
          isolation: isolationToSave(defaultWorktree(inspection, current.isolation), useWorktree, current.isolation)
        }
      })
    }
    closeNewAgent()
  }

  // Con niveles, de dónde sale cada valor mientras no se cambie («del space self»).
  // Solo con un proveedor que usa los «Nuevos agentes» (Claude).
  const hint = (key: 'model' | 'effort' | 'permissionMode', value: string | null): string | null => {
    if (providerDefaults) {
      const resolved = providerDefaults.resolved[key]
      const origin = providerDefaults.origin[key]
      return origin !== 'cli' && value === resolved
        ? providerOriginText(provider, origin, providerDefaults.spaceName)
        : null
    }
    return usesDefaults && levelView && value === levelView.resolved[key]
      ? originText(levelView.origin[key], levelView.spaceName)
      : null
  }
  // Con niveles, «el de Claude Code» no se puede pedir si la cascada fija un valor (el diálogo no manda null).
  const fixed = (key: 'model' | 'effort' | 'permissionMode'): boolean => usesDefaults && levels && prefs[key] !== null

  const advancedSummary = [
    model ? `modelo ${model}` : null,
    effort ? `esfuerzo ${AGENT_EFFORT_LABELS[effort].toLowerCase()}` : null,
    permissionMode ? AGENT_PERMISSION_LABELS[permissionMode].split(' (')[0].toLowerCase() : null
  ]
    .filter(Boolean)
    .join(' · ')

  const base = inspection?.worktreeBase

  return (
    <Modal
      title="Nuevo agente"
      subtitle={
        <span className="flex w-full min-w-0">
          <span className="shrink-0 whitespace-pre">{projectName} · </span>
          <PathText path={projectPath} />
        </span>
      }
      onClose={closeNewAgent}
    >
      <form
        className={modalForm}
        onSubmit={(e) => {
          e.preventDefault()
          void launch()
        }}
      >
        <div className={`flex flex-col gap-5 px-5 py-5 ${modalBody}`}>
          <Field label="Título">
            <input
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              className={fieldClass}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="p. ej. Revisión UI home"
              maxLength={AGENT_TITLE_MAX}
              spellCheck={false}
            />
          </Field>

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] text-muted">Color</span>
            <ColorSwatches value={color} onChange={setColor} />
          </div>

          {showAccount && (
            <div className="flex flex-col gap-1.5">
              <Field label="Cuenta">
                <span className="flex items-center gap-2">
                  <ProviderLogo provider={provider} size={16} className="text-muted" />
                  <select
                    className={`${fieldClass} min-w-0 flex-1`}
                    value={accountValue}
                    onChange={(e) => setPickedAccount(e.target.value)}
                  >
                    {accountValue === '' && (
                      <option value="" disabled>
                        Ninguna cuenta con sesión
                      </option>
                    )}
                    {accountsState.accounts.map((account) => {
                      const plan = planLabel(account.auth?.plan ?? null)
                      return (
                        <option key={account.id} value={account.id} disabled={!hasSession(account)}>
                          {accountOptionLabel(account)}
                          {plan ? ` · plan ${plan}` : ''}
                          {hasSession(account) ? '' : ' — sin sesión'}
                        </option>
                      )
                    })}
                  </select>
                </span>
              </Field>
              <span className="text-[11px] leading-snug text-dim">
                {pickedAccount
                  ? 'Elegida para este agente.'
                  : resolvedAccount
                    ? `Preseleccionada: ${resolvedAccount.origin}${resolvedAccount.note ? ` ${resolvedAccount.note}` : ''}.`
                    : 'Ninguna cuenta tiene la sesión iniciada: inicia sesión en Ajustes → Cuentas de IA.'}{' '}
                Queda fija: no se cambia después.
              </span>
            </div>
          )}

          {cliMissing && (
            <p className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-danger">
              {missingCliMessage(provider)}
            </p>
          )}

          {inspectError ? (
            <p className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-danger">
              No se pudo inspeccionar el repo: {inspectError}
            </p>
          ) : !inspection ? (
            <p className="text-dim">Inspeccionando el repo…</p>
          ) : (
            <>
              <div className="flex flex-col gap-1.5">
                <span className="text-[11px] text-muted">Tipo</span>
                <div className="flex gap-2">
                  <KindOption
                    checked={kind === 'orchestrator'}
                    disabled={!inspection.orchestrator}
                    onSelect={() => setKind('orchestrator')}
                    title="Orquestador"
                    hint={
                      !inspection.orchestrator ? (
                        <>
                          Sin <code>.claude/agents/orquestador.md</code>
                        </>
                      ) : caps.orchestratorAgentFile ? (
                        <code>--agent {inspection.orchestrator.agentName}</code>
                      ) : (
                        <>
                          Sus instrucciones, por <code>--rules</code>
                        </>
                      )
                    }
                    hintTitle={
                      !inspection.orchestrator
                        ? 'Sin .claude/agents/orquestador.md'
                        : caps.orchestratorAgentFile
                          ? `--agent ${inspection.orchestrator.agentName}`
                          : 'Sus instrucciones, por --rules'
                    }
                  />
                  <KindOption
                    checked={kind === 'claude'}
                    onSelect={() => setKind('claude')}
                    title={`${shortName} normal`}
                    hint="Sesión estándar"
                    hintTitle="Sesión estándar"
                  />
                </div>
              </div>

              <div className={`flex flex-col gap-1 px-3 py-2.5 ${cardClass}`}>
                <span className="flex items-center gap-2">
                  <Switch label="Modo orquestador" checked={orchestrate} onChange={setOrchestrate}>
                    <span className="text-fg">Modo orquestador</span>
                  </Switch>
                  <HelpTip label="Más información: Modo orquestador">
                    {kind === 'orchestrator'
                      ? 'Mandan las instrucciones del orquestador del repo.'
                      : levels
                        ? 'Reparte el trabajo en subagentes con tus instrucciones.'
                        : 'Reparte el trabajo en subagentes con tus instrucciones.'}
                  </HelpTip>
                </span>
                <span className="pl-[38px] text-[11px] text-dim">
                  {kind === 'orchestrator' ? 'Mandan las instrucciones del orquestador del repo.' : 'Reparte el trabajo en subagentes.'}
                </span>
              </div>

              <div className={`flex flex-col gap-1.5 px-3 py-2.5 ${cardClass} ${canWorktree ? '' : 'opacity-70'}`}>
                <span className="flex items-center gap-2">
                  {/* Sin worktree propio en este proveedor (Grok): desactivado, con el porqué en el tooltip. */}
                  <Tooltip content={caps.worktree ? null : `${shortName} aún no admite worktree`}>
                    <span className="inline-flex">
                      <Switch
                        label="Aislar en worktree"
                        checked={worktree && canWorktree}
                        disabled={!canWorktree}
                        onChange={setWorktree}
                      >
                        <span className="text-fg">Aislar en worktree</span>
                      </Switch>
                    </span>
                  </Tooltip>
                  {canWorktree && (
                    <HelpTip label="Más información: Aislar en worktree" maxWidth={360}>
                      <span className="flex flex-col gap-1">
                        <span>
                          {provider === 'grok' ? 'Su propia carpeta, sin pisar a los demás' : 'Su propia carpeta y rama, sin pisar a los demás'}
                          {inspection.liveAgentCount > 0
                            ? ` (${inspection.liveAgentCount} ${inspection.liveAgentCount === 1 ? 'agente vivo' : 'agentes vivos'} ahora)`
                            : ''}
                          .
                        </span>
                        <span>
                          Carpeta:{' '}
                          <span className="font-mono">
                            {provider === 'grok' ? `worktrees/…/${slug} (en la carpeta de la cuenta de Grok)` : `.claude/worktrees/${slug}`}
                          </span>
                        </span>
                        {base && (
                          <span>
                            Rama base: <span className="font-mono">{base.ref ?? 'HEAD'}</span> (
                            <span className="font-mono">worktree.baseRef = {base.mode}</span>,{' '}
                            {BASE_SOURCE_LABELS[base.modeSource]})
                          </span>
                        )}
                      </span>
                    </HelpTip>
                  )}
                </span>

                {!caps.worktree ? null : !canWorktree ? (
                  <p className="text-[11px] leading-relaxed text-warn">{WORKTREE_NO_COMMITS_MESSAGE}</p>
                ) : (
                  <div className={`flex flex-col gap-1 pl-[38px] text-[11px] ${worktree ? 'text-muted' : 'text-dim'}`}>
                    <div className="flex min-w-0 items-center gap-1.5">
                      <BranchIcon className="size-3 shrink-0" />
                      {provider === 'grok' ? (
                        <span className="truncate text-fg">Sin rama propia (HEAD desacoplado)</span>
                      ) : (
                        <span className="truncate font-mono text-fg">{worktreeBranch(slug)}</span>
                      )}
                      {base && (
                        <span className="shrink-0 text-dim">
                          desde <span className="font-mono">{base.ref ?? 'HEAD'}</span>
                        </span>
                      )}
                    </div>
                    {base?.fellBackToLocal && (
                      <div className="text-warn">
                        Sin <span className="font-mono">origin/HEAD</span>: saldrá de la rama local actual.
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-3">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="flex items-center gap-1.5 self-start text-muted hover:text-fg"
                  aria-expanded={showAdvanced}
                >
                  <ChevronIcon className={`size-3 ${showAdvanced ? 'rotate-90' : ''}`} />
                  Opciones
                  {!showAdvanced && advancedSummary && (
                    <span className="text-[11px] text-dim">· {advancedSummary}</span>
                  )}
                </button>

                {showAdvanced && (
                  <div className="grid grid-cols-2 gap-4 pl-4">
                    <Field label="Modelo" hint={hint('model', model || null)}>
                      <select
                        className={fieldClass}
                        value={modelChoice}
                        onChange={(e) => setModelChoice(e.target.value)}
                      >
                        {options.map((option) => (
                          <option
                            key={option.value}
                            value={option.value}
                            disabled={option.value === '' && fixed('model')}
                          >
                            {option.label}
                          </option>
                        ))}
                      </select>
                      {modelsResult?.error && (
                        <OneLine className="text-[11px] text-dim" tip={modelsResult.error}>
                          {modelsResult.error}
                        </OneLine>
                      )}
                    </Field>
                    <Field label="Esfuerzo" hint={hint('effort', effort || null)}>
                      <select
                        className={fieldClass}
                        value={effort}
                        onChange={(e) => setEffort(e.target.value as AgentEffort | '')}
                      >
                        <option value="" disabled={fixed('effort')}>
                          {cliDefaultLabel(provider)}
                        </option>
                        {effortOptions(provider).map((level) => (
                          <option key={level} value={level}>
                            {AGENT_EFFORT_LABELS[level]}
                          </option>
                        ))}
                      </select>
                    </Field>
                    {modelChoice === CUSTOM_MODEL_CHOICE && (
                      <div className="col-span-2">
                        <Field label="ID del modelo">
                          <input
                            className={`${fieldClass} font-mono`}
                            value={customModel}
                            onChange={(e) => setCustomModel(e.target.value)}
                            placeholder={caps.dynamicModels ? 'p. ej. grok-4.7-build' : 'p. ej. claude-opus-5-5'}
                            spellCheck={false}
                          />
                        </Field>
                      </div>
                    )}
                    <div className="col-span-2">
                      <Field label="Modo de permisos" hint={hint('permissionMode', permissionMode || null)}>
                        <select
                          className={fieldClass}
                          value={permissionMode}
                          onChange={(e) => setPermissionMode(e.target.value as AgentPermissionMode | '')}
                        >
                          <option value="" disabled={fixed('permissionMode')}>
                            {usesDefaults ? 'Por defecto (según los settings del repo)' : cliDefaultLabel(provider)}
                          </option>
                          {permissionOptions(provider).map((mode) => (
                            <option key={mode} value={mode}>
                              {AGENT_PERMISSION_LABELS[mode]}
                            </option>
                          ))}
                        </select>
                      </Field>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {launchError && (
            <p className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-danger select-text">
              {launchError}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3.5">
          <Tooltip
            content={
              canSaveDefault
                ? usesDefaults
                  ? 'Guardar como valores por defecto'
                  : `Por defecto para ${shortName} en esta máquina`
                : `${shortName} no usa predeterminados`
            }
          >
            <label className={`mr-auto flex items-center gap-1.5 text-[11px] text-muted ${canSaveDefault ? '' : 'opacity-50'}`}>
              <input
                type="checkbox"
                checked={saveAsDefault && canSaveDefault}
                disabled={!canSaveDefault}
                onChange={(e) => setSaveAsDefault(e.target.checked)}
              />
              Usar como predeterminado
            </label>
          </Tooltip>
          <button type="button" className={buttonClass.ghost} onClick={closeNewAgent}>
            Cancelar
          </button>
          {launched ? (
            <button type="button" className={buttonClass.primary} onClick={closeNewAgent}>
              Cerrar
            </button>
          ) : (
            <button type="submit" className={buttonClass.primary} disabled={!canLaunch}>
              {launching ? 'Lanzando…' : 'Lanzar'}
            </button>
          )}
        </div>
      </form>
    </Modal>
  )
}
