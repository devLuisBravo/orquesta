// «Activa Assist» (Foco, la primera vez) y su configuración en Ajustes › Assist: IA, cuenta, modelo, máquina casa y
// nivel. Al cambiar de casa, se apaga en la anterior (`enableAssist`).
import { useState } from 'react'
import { ASSIST_FAST_MODEL, ASSIST_LEVELS, type AssistConfig, type AssistLevel } from '@shared/assist'
import { PROVIDERS, type ProviderId } from '@shared/providers'
import type { AccountsState, HostInfo } from '@shared/types'
import { ASSIST_LEVEL_HELP, ASSIST_LEVEL_LABEL } from '@renderer/lib/assist'
import { accountOptionLabel, hasSession } from '@renderer/lib/account'
import { CUSTOM_MODEL_CHOICE, DEFAULT_MODEL_CHOICE, modelOptions, providerCliFound, providerName } from '@renderer/lib/providers'
import { assistCall, assistCapableMachines, enableAssist, useAssistStore } from '@renderer/state/assistStore'
import { useStore } from '@renderer/state/store'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { Select } from '../ui/Select'

/** Las cuentas y la información de una máquina (las de esta ventana o las de una remota conectada). */
function useMachineBits(machineId: string): { accounts: AccountsState | null; host: HostInfo | null } {
  const accounts = useStore((s) => (machineId === s.localMachineId ? s.accounts : (s.remoteAccounts[machineId] ?? null)))
  const host = useStore((s) => (machineId === s.localMachineId ? s.appInfo : (s.remoteHostInfo[machineId] ?? null)))
  return { accounts, host }
}

export const LIMIT_NOTE =
  'Gasta del límite de 5 h de la cuenta que elijas, solo cuando le escribes: en reposo no gasta nada.'

export function AssistSetupForm({
  config,
  homeId,
  submitLabel,
  onDone
}: {
  /** La configuración de la casa (null = aún no se ha activado en ninguna máquina). */
  config: AssistConfig | null
  homeId: string | null
  submitLabel: string
  onDone?: () => void
}): React.JSX.Element {
  const machines = useStore((s) => s.machines)
  const localId = useStore((s) => s.localMachineId)
  const capable = assistCapableMachines(machines)
  const busy = useAssistStore((s) => s.busy)
  const error = useAssistStore((s) => s.error)

  const defaultHome = homeId ?? (capable.some((m) => m.machineId === localId) ? localId : (capable[0]?.machineId ?? ''))
  const [home, setHome] = useState(defaultHome)
  const [provider, setProvider] = useState<ProviderId>(config?.provider ?? 'claude')
  const [accountId, setAccountId] = useState(config?.accountId ?? '')
  const [model, setModel] = useState(config?.model ?? '')
  const [level, setLevel] = useState<AssistLevel>(config?.level ?? 'propose')
  const { accounts, host } = useMachineBits(home)

  const providerOptions = PROVIDERS.map((p) => {
    const found = providerCliFound(host, p)
    return { value: p, label: found === false ? `${providerName(p)} — no está en esa máquina` : providerName(p), disabled: found === false }
  })
  const accountOptions = [
    { value: '', label: `La de siempre de ${providerName(provider)}` },
    ...(accounts?.accounts ?? [])
      .filter((a) => (a.provider ?? 'claude') === provider)
      .map((a) => ({
        value: a.id,
        label: `${accountOptionLabel(a)}${hasSession(a) ? '' : ' — sin sesión'}`,
        disabled: !hasSession(a)
      }))
  ]
  const models = [
    { value: '', label: `Rápido (${ASSIST_FAST_MODEL[provider]})` },
    ...modelOptions(provider, null)
      .filter((o) => o.value !== DEFAULT_MODEL_CHOICE && o.value !== CUSTOM_MODEL_CHOICE && o.value !== ASSIST_FAST_MODEL[provider])
      .map((o) => ({ value: o.value, label: o.label }))
  ]
  // Lo guardado puede no estar en la lista (otro proveedor, un id completo): se enseña tal cual.
  if (model && !models.some((m) => m.value === model)) models.push({ value: model, label: model })
  const cliMissing = providerCliFound(host, provider) === false

  const submit = async (): Promise<void> => {
    if (!home || cliMissing) return
    const patch = { provider, accountId: accountId || null, model: model || null, level }
    const ok =
      config?.enabled && homeId === home
        ? (await assistCall(home, (api) => api.configure(patch))) !== null
        : await enableAssist(home, patch)
    if (ok) onDone?.()
  }

  if (capable.length === 0) {
    return (
      <p className="text-[13px] text-muted" data-testid="assist-setup-unavailable">
        Ninguna máquina conectada tiene una versión de Orquesta con Assist. Actualiza Orquesta en este equipo.
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-3" data-testid="assist-setup">
      <div className="flex flex-wrap gap-3">
        <Field label="Máquina casa" as="div">
          <Select
            label="Máquina casa"
            showLabel={false}
            value={home}
            options={capable.map((m) => ({ value: m.machineId, label: m.isLocal ? `${m.name} (este equipo)` : m.name }))}
            onChange={(v) => {
              setHome(v)
              setAccountId('')
            }}
          />
        </Field>
        <Field label="IA" as="div">
          <Select
            label="IA"
            showLabel={false}
            value={provider}
            options={providerOptions}
            onChange={(v) => {
              setProvider(v as ProviderId)
              setAccountId('')
              setModel('')
            }}
          />
        </Field>
        <Field label="Cuenta" as="div">
          <Select label="Cuenta" showLabel={false} value={accountId} options={accountOptions} onChange={setAccountId} />
        </Field>
        <Field label="Modelo" as="div">
          <Select label="Modelo" showLabel={false} value={model} options={models} onChange={setModel} />
        </Field>
        <Field label="Qué puede hacer" as="div">
          <Select
            label="Qué puede hacer"
            showLabel={false}
            value={level}
            options={ASSIST_LEVELS.map((l) => ({ value: l, label: ASSIST_LEVEL_LABEL[l] }))}
            onChange={(v) => setLevel(v as AssistLevel)}
          />
        </Field>
      </div>
      <p className="text-[12px] leading-4 text-muted">{ASSIST_LEVEL_HELP[level]}</p>
      <p className="text-[12px] leading-4 text-muted">
        Vive en una máquina (mejor una que esté siempre encendida) y desde ella ve todas las que marques en esta ventana.{' '}
        {LIMIT_NOTE}
      </p>
      {error && (
        <p role="alert" className="text-[12px] leading-4 text-error">
          {error}
        </p>
      )}
      <div>
        <Button variant="primary" disabled={busy || !home || cliMissing} onClick={() => void submit()} data-testid="assist-setup-submit">
          {busy ? 'Guardando…' : submitLabel}
        </Button>
      </div>
    </div>
  )
}
