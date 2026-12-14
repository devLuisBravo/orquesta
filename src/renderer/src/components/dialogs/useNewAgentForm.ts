// Lógica de «Nuevo agente»: valores por defecto (con la cascada de niveles y los de cada IA), cuenta, modelos de su
// CLI, inspección del repo y el lanzamiento con «Usar como predeterminado». La usan el diálogo y las fichas de la caja de
// Foco; cada uno pinta los controles a su manera.
import { useEffect, useMemo, useRef, useState } from 'react'
import { isDefaultsProvider, type AgentDefaultsView, type ProviderDefaultsView } from '@shared/cascade'
import {
  isEffortLevel,
  isPermissionMode,
  PROVIDER_INFO,
  type ProviderId,
  type ProviderModelsResult
} from '@shared/providers'
import type { AgentColor, AgentEffort, AgentKind, AgentPermissionMode, ProjectInspection } from '@shared/types'
import { slugify, uniqueSlug } from '@shared/slug'
import { agentsOfProject, useStore } from '@renderer/state/store'
import { agentDefaults, defaultWorktree } from '@renderer/lib/newAgent'
import { isolationToSave } from '@renderer/lib/agentDefaults'
import { dialogLaunchFields, originText, saveAsDefaultChanges } from '@renderer/lib/levelDefaults'
import { machineLevels } from '@renderer/lib/settings/levels'
import { providerLaunchChoices, providerOriginText, providerSaveAsDefault } from '@renderer/lib/settings/providerDefaults'
import { machineProviderSettings } from '@renderer/lib/settings/settingsProviders'
import { errorMessage, machineApi } from '@renderer/lib/api'
import type { MachineAgent, ProjectRef } from '@renderer/lib/machines'
import { getLastTerminalSize } from '@renderer/lib/terminalBus'
import { baseName, isAlive } from '@renderer/lib/format'
import { agentColor } from '@renderer/lib/agentColors'
import { findAccount, newAgentAccount, providerShortName, repoSpace } from '@renderer/lib/account'
import {
  CUSTOM_MODEL_CHOICE,
  explicitLaunchFields,
  initialLaunchChoices,
  launchProviderField,
  modelChoiceOf,
  modelOptions,
  providerCliFound,
  type LaunchChoices
} from '@renderer/lib/providers'

/** Opción del selector de modelo de Claude (lista fija) para un modelo guardado: alias, «otro» o el de su CLI. */
const CLAUDE_MODEL_OPTIONS = modelOptions('claude', null)

type DefaultsKey = 'model' | 'effort' | 'permissionMode'

/** Lo que devuelve `launch`: el agente lanzado (null si no se lanzó) y si «Usar como predeterminado» falló. */
export interface NewAgentLaunch {
  agent: MachineAgent | null
  /** Lanzado, pero sin guardar como predeterminado (el error ya está en `launchError`). */
  defaultsFailed: boolean
}

export function useNewAgentForm(target: ProjectRef) {
  const { machineId, path: projectPath } = target
  const launchAgent = useStore((s) => s.launchAgent)
  const updateHostSettings = useStore((s) => s.updateHostSettings)
  const project = useStore((s) => s.projects.find((p) => p.machineId === machineId && p.path === projectPath))
  const projectName = project?.name ?? baseName(projectPath)

  // Valores por defecto (los mismos que el lanzamiento con un clic), calculados al abrir.
  const [projectAgents] = useState(() => {
    const state = useStore.getState()
    return agentsOfProject(state.agents, target, state.windowsOf(machineId)).map((a) => a.record)
  })
  // Con ajustes por nivel, main resuelve «Nuevos agentes» (máquina → space → repo y el settings del repo): se parte de
  // lo resuelto y solo se manda lo que se cambie. Sin ellos, los de Ajustes de la app, como siempre.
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
  const applyChoices = (to: ProviderId, from: LaunchChoices): void => {
    const choices = initialLaunchChoices(to, from)
    const choice = modelChoiceOf(to === 'claude' ? CLAUDE_MODEL_OPTIONS : [], choices.model)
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

  const slug = useMemo(() => uniqueSlug(slugify(title), inspection?.takenWorktreeSlugs ?? []), [title, inspection])

  const model = modelChoice === CUSTOM_MODEL_CHOICE ? customModel.trim() : modelChoice
  const canWorktree = caps.worktree && (inspection?.hasCommits ?? false)
  // Con un proveedor sin los «Nuevos agentes» de Claude (Grok), lo elegido va tal cual. Con ajustes por IA en el
  // anfitrión, Grok tiene los suyos: «Usar como predeterminado» los guarda en la máquina.
  const usesDefaults = caps.launchDefaults
  const providerDefaults =
    ownDefaultsProvider !== null && providerView?.provider === ownDefaultsProvider ? providerView : null
  const canSaveDefault = usesDefaults || ownDefaultsProvider !== null
  const ready = inspection !== null && !launching && !cliMissing && !(modelChoice === CUSTOM_MODEL_CHOICE && model === '')
  const canLaunch = ready && title.trim() !== ''

  /**
   * Lanza el agente (con `titleOverride`, ese título en lugar del del formulario) y, si se pidió, guarda lo elegido
   * como predeterminado. null si no se pudo lanzar (el error queda en `launchError`).
   */
  /**
   * `initialPrompt`: la primera tarea; la entrega el anfitrión (prompt inicial de la CLI o pegada por él), nunca se
   * teclea desde aquí. Solo se manda si ese anfitrión la entiende (`hasInitialPrompt`).
   */
  async function launch(titleOverride?: string, initialPrompt?: string): Promise<NewAgentLaunch | null> {
    const finalTitle = (titleOverride ?? title).trim()
    if (!ready || finalTitle === '') return null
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
    let agent: MachineAgent
    try {
      agent = await launchAgent(machineId, {
        projectPath,
        title: finalTitle,
        kind,
        worktree: useWorktree,
        color,
        // Con niveles, solo lo cambiado respecto a lo resuelto; lo demás lo resuelve main.
        ...(levels && usesDefaults ? dialogLaunchFields(prefs, chosen) : explicit),
        ...(showAccount && accountValue ? { accountId: accountValue } : {}),
        ...launchProviderField(provider),
        ...(size ? { cols: size.cols, rows: size.rows } : {}),
        ...(initialPrompt ? { initialPrompt } : {}),
        // El título sacado de la tarea (Foco) es de la app: el anfitrión lo cambiará por el tema de la sesión.
        ...(titleOverride !== undefined ? { autoTitle: true } : {})
      })
    } catch (err) {
      setLaunchError(errorMessage(err))
      setLaunching(false)
      return null
    }
    const failed = (err: unknown): NewAgentLaunch => {
      setLaunchError(`El agente ya está en marcha, pero no se guardó como predeterminado: ${errorMessage(err)}`)
      setLaunching(false)
      return { agent, defaultsFailed: true }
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
        return failed(err)
      }
    } else if (saveAsDefault && usesDefaults && levels) {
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
        return failed(err)
      }
    } else if (saveAsDefault && usesDefaults) {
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
    setLaunching(false)
    return { agent, defaultsFailed: false }
  }

  // Con niveles, de dónde sale cada valor mientras no se cambie («del space self»).
  // Solo con un proveedor que usa los «Nuevos agentes» (Claude).
  const hint = (key: DefaultsKey, value: string | null): string | null => {
    if (providerDefaults) {
      const resolved = providerDefaults.resolved[key]
      const origin = providerDefaults.origin[key]
      return origin !== 'cli' && value === resolved ? providerOriginText(provider, origin, providerDefaults.spaceName) : null
    }
    return usesDefaults && levelView && value === levelView.resolved[key]
      ? originText(levelView.origin[key], levelView.spaceName)
      : null
  }
  // Con niveles, «el de su CLI» no se puede pedir si la cascada fija un valor (no se manda null).
  const fixed = (key: DefaultsKey): boolean => usesDefaults && levels && prefs[key] !== null

  return {
    machineId,
    projectPath,
    projectName,
    levels,
    title,
    setTitle,
    color,
    setColor,
    inspection,
    inspectError,
    kind,
    setKind,
    worktree,
    setWorktree,
    canWorktree,
    modelChoice,
    setModelChoice,
    customModel,
    setCustomModel,
    model,
    effort,
    setEffort,
    permissionMode,
    setPermissionMode,
    orchestrate,
    setOrchestrate,
    saveAsDefault,
    setSaveAsDefault,
    canSaveDefault,
    usesDefaults,
    launching,
    launchError,
    accountsState,
    showAccount,
    accountValue,
    pickedAccount,
    setPickedAccount,
    resolvedAccount,
    provider,
    caps,
    shortName,
    cliMissing,
    modelsResult,
    options,
    slug,
    canLaunch,
    launch,
    hint,
    fixed
  }
}

export type NewAgentForm = ReturnType<typeof useNewAgentForm>
