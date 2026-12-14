import { useState } from 'react'
import { missingCliMessage } from '@shared/providers'
import { WORKTREE_NO_COMMITS_MESSAGE } from '@shared/types'
import type { AgentEffort, AgentPermissionMode } from '@shared/types'
import { worktreeBranch } from '@shared/slug'
import { useStore } from '@renderer/state/store'
import { AGENT_TITLE_MAX } from '@renderer/lib/newAgent'
import type { ProjectRef } from '@renderer/lib/machines'
import { AGENT_EFFORT_LABELS, AGENT_PERMISSION_LABELS, BASE_SOURCE_LABELS } from '@renderer/lib/format'
import { accountOptionLabel, hasSession, planLabel } from '@renderer/lib/account'
import { cliDefaultLabel, CUSTOM_MODEL_CHOICE, effortOptions, permissionOptions } from '@renderer/lib/providers'
import { BranchIcon, ChevronIcon } from '../icons'
import { ColorSwatches } from '../AgentColorPicker'
import { Switch } from '../appSettings/parts'
import { buttonClass, cardClass, inputClass } from '../settings/ui'
import { OneLine, PathText } from '../ui/OneLine'
import { ProviderLogo } from '../ui/ProviderLogo'
import { HelpTip, Tooltip } from '../ui/Tooltip'
import { Modal, modalBody, modalForm } from './Modal'
import { useNewAgentForm } from './useNewAgentForm'

const fieldClass = inputClass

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
  const closeNewAgent = useStore((s) => s.closeNewAgent)
  const form = useNewAgentForm(target)
  const {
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
    hint,
    fixed
  } = form
  const [showAdvanced, setShowAdvanced] = useState(false)
  // Lanzado, pero sin guardar como predeterminado: queda el aviso y «Cerrar».
  const [launched, setLaunched] = useState(false)

  async function launch(): Promise<void> {
    const result = await form.launch()
    if (!result) return
    if (result.defaultsFailed) setLaunched(true)
    else closeNewAgent()
  }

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

          {showAccount && accountsState && (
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
