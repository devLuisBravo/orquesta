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
import { BranchIcon } from '../icons'
import { ColorSwatches } from '../AgentColorPicker'
import { Button } from '../ui/Button'
import { Field, Input } from '../ui/Field'
import { OneLine, PathText } from '../ui/OneLine'
import { ProviderLogo } from '../ui/ProviderLogo'
import { Select } from '../ui/Select'
import { Chevron } from '../ui/UiIcons'
import { Modal, ModalFooter, modalBody, modalForm } from './Modal'
import { useNewAgentForm } from './useNewAgentForm'

/**
 * «Nuevo agente» con todas las opciones (desde Terminales): el nombre y el color, y las fichas de la caja de Foco
 * (cuenta, tipo, rama, modo orquestador y, en «Detalles», modelo, esfuerzo y permisos). Misma lógica que Foco
 * (`useNewAgentForm`).
 */
export function NewAgentDialog({ project: target }: { project: ProjectRef }): React.JSX.Element {
  const closeNewAgent = useStore((s) => s.closeNewAgent)
  const form = useNewAgentForm(target)
  const {
    projectPath,
    projectName,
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
  const [details, setDetails] = useState(false)
  // Lanzado, pero sin guardar como predeterminado: queda el aviso y «Cerrar».
  const [launched, setLaunched] = useState(false)

  async function launch(): Promise<void> {
    const result = await form.launch()
    if (!result) return
    if (result.defaultsFailed) setLaunched(true)
    else closeNewAgent()
  }

  const detailsSummary = [
    model ? model : null,
    effort ? `esfuerzo ${AGENT_EFFORT_LABELS[effort].toLowerCase()}` : null,
    permissionMode ? AGENT_PERMISSION_LABELS[permissionMode].split(' (')[0].toLowerCase() : null
  ]
    .filter(Boolean)
    .join(' · ')

  // De dónde sale cada valor (con niveles): «Modelo del space self».
  const origins = [
    ['Modelo', hint('model', model || null)],
    ['Esfuerzo', hint('effort', effort || null)],
    ['Permisos', hint('permissionMode', permissionMode || null)]
  ]
    .filter(([, text]) => text)
    .map(([name, text]) => `${name} ${text}`)
    .join(' · ')

  const base = inspection?.worktreeBase
  const isolated = worktree && canWorktree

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
      width="w-[580px]"
    >
      <form
        className={modalForm}
        onSubmit={(e) => {
          e.preventDefault()
          void launch()
        }}
      >
        <div className={`flex flex-col gap-4 px-6 pt-3 pb-2 ${modalBody}`}>
          <Field label="Título">
            <Input
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="p. ej. Revisión UI home"
              maxLength={AGENT_TITLE_MAX}
              spellCheck={false}
            />
          </Field>

          <Field as="div" label="Color">
            <ColorSwatches value={color} onChange={setColor} />
          </Field>

          {cliMissing && <p className="dlg-box is-error">{missingCliMessage(provider)}</p>}

          {inspectError ? (
            <p className="dlg-box is-error select-text">No se pudo inspeccionar el repo: {inspectError}</p>
          ) : !inspection ? (
            <p className="dlg-note">Inspeccionando el repo…</p>
          ) : (
            <Field as="div" label="Cómo trabaja">
              <div className="dlg-chips">
                {showAccount && accountsState && (
                  <Select
                    label="Cuenta"
                    value={accountValue}
                    options={[
                      ...(accountValue === '' ? [{ value: '', label: 'Ninguna cuenta con sesión', disabled: true }] : []),
                      ...accountsState.accounts.map((account) => {
                        const plan = planLabel(account.auth?.plan ?? null)
                        const text = `${accountOptionLabel(account)}${plan ? ` · plan ${plan}` : ''}${hasSession(account) ? '' : ' — sin sesión'}`
                        return {
                          value: account.id,
                          label: text,
                          disabled: !hasSession(account),
                          node: (
                            <span className="inline-flex min-w-0 items-center gap-1.5">
                              <ProviderLogo provider={provider} size={14} className="shrink-0 text-muted" />
                              <span className="truncate">{text}</span>
                            </span>
                          )
                        }
                      })
                    ]}
                    onChange={setPickedAccount}
                  />
                )}
                <Select
                  label="Tipo"
                  value={kind}
                  options={[
                    {
                      value: 'orchestrator',
                      label: inspection.orchestrator ? 'Orquestador del repo' : 'Orquestador (el repo no tiene)',
                      disabled: !inspection.orchestrator
                    },
                    { value: 'claude', label: `${shortName} normal` }
                  ]}
                  onChange={(v) => setKind(v === 'orchestrator' ? 'orchestrator' : 'claude')}
                />
                <Select
                  label="Rama"
                  value={isolated ? 'worktree' : 'actual'}
                  options={[
                    { value: 'worktree', label: 'Worktree nuevo', disabled: !canWorktree },
                    { value: 'actual', label: 'Rama actual' }
                  ]}
                  onChange={(v) => setWorktree(v === 'worktree')}
                />
                <Select
                  label="Modo orquestador"
                  value={orchestrate ? 'on' : 'off'}
                  options={[
                    { value: 'on', label: 'Sí' },
                    { value: 'off', label: 'No' }
                  ]}
                  onChange={(v) => setOrchestrate(v === 'on')}
                />
                <button type="button" className="dlg-tg" aria-expanded={details} onClick={() => setDetails((v) => !v)}>
                  Detalles
                  {!details && detailsSummary && <span className="text-dim">· {detailsSummary}</span>}
                  <Chevron dir={details ? 'up' : 'down'} />
                </button>
              </div>

              {details && (
                <div className="dlg-chips">
                  <Select
                    label="Modelo"
                    value={modelChoice}
                    options={options.map((o) => ({
                      value: o.value,
                      label: o.label,
                      disabled: o.value === '' && fixed('model')
                    }))}
                    onChange={setModelChoice}
                  />
                  <Select
                    label="Esfuerzo"
                    value={effort}
                    options={[
                      { value: '', label: cliDefaultLabel(provider), disabled: fixed('effort') },
                      ...effortOptions(provider).map((level) => ({ value: level, label: AGENT_EFFORT_LABELS[level] }))
                    ]}
                    onChange={(v) => setEffort(v as AgentEffort | '')}
                  />
                  <Select
                    label="Permisos"
                    value={permissionMode}
                    options={[
                      {
                        value: '',
                        label: usesDefaults ? 'Por defecto (según los settings del repo)' : cliDefaultLabel(provider),
                        disabled: fixed('permissionMode')
                      },
                      ...permissionOptions(provider).map((mode) => ({ value: mode, label: AGENT_PERMISSION_LABELS[mode] }))
                    ]}
                    onChange={(v) => setPermissionMode(v as AgentPermissionMode | '')}
                  />
                </div>
              )}
              {details && modelChoice === CUSTOM_MODEL_CHOICE && (
                <Field label="ID del modelo">
                  <Input
                    mono
                    value={customModel}
                    onChange={(e) => setCustomModel(e.target.value)}
                    placeholder={caps.dynamicModels ? 'p. ej. grok-4.7-build' : 'p. ej. claude-opus-5-5'}
                    spellCheck={false}
                  />
                </Field>
              )}
              {details && modelsResult?.error && (
                <OneLine className="dlg-note" tip={modelsResult.error}>
                  {modelsResult.error}
                </OneLine>
              )}
              {details && origins && <p className="dlg-note">{origins}</p>}

              <div className="dlg-wt">
                {showAccount && accountsState && (
                  <span>
                    {pickedAccount
                      ? 'Cuenta elegida para este agente.'
                      : resolvedAccount
                        ? `Preseleccionada: ${resolvedAccount.origin}${resolvedAccount.note ? ` ${resolvedAccount.note}` : ''}.`
                        : 'Ninguna cuenta tiene la sesión iniciada: inicia sesión en Ajustes → Cuentas de IA.'}{' '}
                    Queda fija: no se cambia después.
                  </span>
                )}
                {kind === 'orchestrator' && inspection.orchestrator && (
                  <span>
                    {caps.orchestratorAgentFile ? (
                      <>
                        Arranca con <code className="font-mono">--agent {inspection.orchestrator.agentName}</code>.
                      </>
                    ) : (
                      <>
                        Sus instrucciones van por <code className="font-mono">--rules</code>.
                      </>
                    )}
                  </span>
                )}
                <span>
                  {orchestrate
                    ? kind === 'orchestrator'
                      ? 'Modo orquestador: mandan las instrucciones del orquestador del repo.'
                      : 'Modo orquestador: reparte el trabajo en subagentes con tus instrucciones.'
                    : 'Sin modo orquestador: trabaja él solo.'}
                </span>
                {!caps.worktree ? (
                  <span>{shortName} aún no admite worktree: trabaja en la rama actual.</span>
                ) : !canWorktree ? (
                  <span className="text-needs">{WORKTREE_NO_COMMITS_MESSAGE}</span>
                ) : isolated ? (
                  <>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <BranchIcon className="size-3.5 shrink-0" />
                      {provider === 'grok' ? (
                        <span className="truncate text-fg">Sin rama propia (HEAD desacoplado)</span>
                      ) : (
                        <span className="truncate font-mono text-fg">{worktreeBranch(slug)}</span>
                      )}
                      {base && (
                        <span className="shrink-0">
                          desde <span className="font-mono">{base.ref ?? 'HEAD'}</span>
                        </span>
                      )}
                    </span>
                    <span>
                      {provider === 'grok' ? 'Su propia carpeta, sin pisar a los demás' : 'Su propia carpeta y rama, sin pisar a los demás'}
                      {inspection.liveAgentCount > 0
                        ? ` (${inspection.liveAgentCount} ${inspection.liveAgentCount === 1 ? 'agente vivo' : 'agentes vivos'} ahora)`
                        : ''}
                      : <span className="font-mono">{provider === 'grok' ? `worktrees/…/${slug}` : `.claude/worktrees/${slug}`}</span>
                      {base && (
                        <>
                          {' '}
                          · base <span className="font-mono">worktree.baseRef = {base.mode}</span> ({BASE_SOURCE_LABELS[base.modeSource]})
                        </>
                      )}
                    </span>
                    {base?.fellBackToLocal && (
                      <span className="text-needs">
                        Sin <span className="font-mono">origin/HEAD</span>: saldrá de la rama local actual.
                      </span>
                    )}
                  </>
                ) : null}
              </div>
            </Field>
          )}

          {launchError && <p className="dlg-box is-error select-text">{launchError}</p>}
        </div>

        <ModalFooter
          lead={
            <label className={`dlg-check ${canSaveDefault ? '' : 'is-off'}`}>
              <input
                type="checkbox"
                checked={saveAsDefault && canSaveDefault}
                disabled={!canSaveDefault}
                onChange={(e) => setSaveAsDefault(e.target.checked)}
              />
              {canSaveDefault ? 'Usar como predeterminado' : `${shortName} no usa predeterminados`}
            </label>
          }
        >
          <Button variant="text" onClick={closeNewAgent}>
            Cancelar
          </Button>
          {launched ? (
            <Button variant="primary" onClick={closeNewAgent}>
              Cerrar
            </Button>
          ) : (
            <Button type="submit" variant="primary" disabled={!canLaunch}>
              {launching ? 'Lanzando…' : 'Lanzar'}
            </Button>
          )}
        </ModalFooter>
      </form>
    </Modal>
  )
}
