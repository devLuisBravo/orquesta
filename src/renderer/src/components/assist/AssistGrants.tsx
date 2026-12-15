// Permisos de Assist (nivel «Actúa en lo que le dejes»): la lista con «Revocar» y el formulario para crear uno con
// nombre, acción, acciones de control, ámbito (máquina, space, repo) y caducidad opcional.
import { useState } from 'react'
import { ASSIST_CONTROL_ACTIONS, ASSIST_GRANT_ACTIONS, type AssistControlAction, type AssistGrantAction, type AssistState } from '@shared/assist'
import { useNow } from '@renderer/lib/clock'
import {
  CONTROL_LABEL,
  GRANT_ACTION_LABEL,
  GRANT_EXPIRY_HOURS,
  GRANT_EXPIRY_LABEL,
  grantExpiryText,
  grantInputFrom,
  grantScopeText,
  grantWhatText,
  type GrantDraft
} from '@renderer/lib/assist'
import { orderMachines } from '@renderer/lib/machines'
import { assistCall, useAssistStore } from '@renderer/state/assistStore'
import { useStore } from '@renderer/state/store'
import { Button } from '../ui/Button'
import { Field, Input } from '../ui/Field'
import { Select } from '../ui/Select'

export function AssistGrants({ homeId, state }: { homeId: string; state: AssistState }): React.JSX.Element {
  const now = useNow()
  const busy = useAssistStore((s) => s.busy)
  const [adding, setAdding] = useState(false)
  const grants = state.config.grants

  return (
    <div className="flex flex-col gap-3" data-testid="assist-grants">
      {state.config.level !== 'act' && (
        <p className="text-[12px] leading-4 text-muted">
          Solo cuentan con «Actúa en lo que le dejes». Con «Propone», todo te llega como propuesta.
        </p>
      )}
      {state.config.paused && <p className="text-[12px] leading-4 text-muted">Assist está en pausa: sus permisos no cuentan.</p>}
      {grants.length === 0 ? (
        <p className="text-muted">Ningún permiso: todo lo que quiera hacer te lo propone.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {grants.map((grant) => (
            <li key={grant.id} className="flex items-center gap-3" data-testid="assist-grant">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-semibold text-fg">{grant.name}</span>
                <span className="truncate text-[12px] leading-4 text-muted">
                  {grantWhatText(grant)} · {grantScopeText(grant.scope)} · {grantExpiryText(grant.expiresAt, now)}
                </span>
              </span>
              <Button size="sm" disabled={busy} onClick={() => void assistCall(homeId, (api) => api.revokeGrant(grant.id))}>
                Revocar
              </Button>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <GrantForm homeId={homeId} onClose={() => setAdding(false)} />
      ) : (
        <div>
          <Button size="sm" onClick={() => setAdding(true)} data-testid="assist-grant-new">
            Nuevo permiso…
          </Button>
        </div>
      )}
    </div>
  )
}

function GrantForm({ homeId, onClose }: { homeId: string; onClose: () => void }): React.JSX.Element {
  const allMachines = useStore((s) => s.machines)
  const machines = orderMachines(allMachines)
  const spaces = useStore((s) => s.spaces)
  const localId = useStore((s) => s.localMachineId)
  const busy = useAssistStore((s) => s.busy)
  const first = machines.find((m) => m.machineId === homeId) ?? machines[0]
  const [draft, setDraft] = useState<GrantDraft>({
    name: '',
    action: 'control',
    controls: ['sleep', 'resume'],
    machineId: first?.machineId ?? localId,
    machineName: first ? (first.isLocal ? 'Este equipo' : first.name) : 'Este equipo',
    spaceId: null,
    spaceName: null,
    repo: '',
    maxNew: '',
    expiresHours: 0
  })
  const [error, setError] = useState<string | null>(null)
  const patch = (p: Partial<GrantDraft>): void => {
    setDraft((d) => ({ ...d, ...p }))
    setError(null)
  }
  const ownSpaces = spaces.filter((s) => s.machineId === draft.machineId)

  const create = async (): Promise<void> => {
    const result = grantInputFrom(draft, Date.now())
    if (!result.ok) {
      setError(result.error)
      return
    }
    if (await assistCall(homeId, (api) => api.addGrant(result.grant))) onClose()
  }

  const toggleControl = (c: AssistControlAction, on: boolean): void =>
    patch({ controls: on ? [...draft.controls, c] : draft.controls.filter((x) => x !== c) })

  return (
    <div className="flex flex-col gap-3 rounded-control border border-hairline p-3" data-testid="assist-grant-form">
      <Field label="Nombre">
        <Input value={draft.name} placeholder="Dormir y reanudar los de web" onChange={(e) => patch({ name: e.target.value })} />
      </Field>
      <div className="flex flex-wrap gap-3">
        <Field label="Qué puede hacer" as="div">
          <Select
            label="Qué puede hacer"
            showLabel={false}
            value={draft.action}
            options={ASSIST_GRANT_ACTIONS.map((a) => ({ value: a, label: GRANT_ACTION_LABEL[a] }))}
            onChange={(v) => patch({ action: v as AssistGrantAction })}
          />
        </Field>
        <Field label="Máquina" as="div">
          <Select
            label="Máquina"
            showLabel={false}
            value={draft.machineId}
            options={machines.map((m) => ({ value: m.machineId, label: m.isLocal ? 'Este equipo' : m.name }))}
            onChange={(v) => {
              const m = machines.find((x) => x.machineId === v)
              patch({ machineId: v, machineName: m ? (m.isLocal ? 'Este equipo' : m.name) : v, spaceId: null, spaceName: null })
            }}
          />
        </Field>
        <Field label="Space" as="div">
          <Select
            label="Space"
            showLabel={false}
            value={draft.spaceId ?? ''}
            options={[{ value: '', label: 'Cualquiera' }, ...ownSpaces.map((s) => ({ value: s.id, label: s.name }))]}
            onChange={(v) => patch({ spaceId: v || null, spaceName: ownSpaces.find((s) => s.id === v)?.name ?? null })}
          />
        </Field>
        <Field label="Repo (opcional)">
          <Input value={draft.repo} placeholder="Cualquiera" onChange={(e) => patch({ repo: e.target.value })} />
        </Field>
        <Field label="Caduca" as="div">
          <Select
            label="Caduca"
            showLabel={false}
            value={String(draft.expiresHours)}
            options={GRANT_EXPIRY_HOURS.map((h) => ({ value: String(h), label: GRANT_EXPIRY_LABEL[h] }))}
            onChange={(v) => patch({ expiresHours: Number(v) })}
          />
        </Field>
        {draft.action === 'new' && (
          <Field label="Como mucho (agentes vivos)">
            <Input value={draft.maxNew} inputMode="numeric" placeholder="Sin tope propio" onChange={(e) => patch({ maxNew: e.target.value })} />
          </Field>
        )}
      </div>
      {draft.action === 'control' && (
        <fieldset className="flex flex-wrap gap-x-4 gap-y-2">
          <legend className="mb-1 text-[12px] leading-4 text-muted">Acciones</legend>
          {ASSIST_CONTROL_ACTIONS.map((c) => (
            <label key={c} className="inline-flex items-center gap-2">
              <input type="checkbox" className="accent-accent" checked={draft.controls.includes(c)} onChange={(e) => toggleControl(c, e.target.checked)} />
              {CONTROL_LABEL[c]}
            </label>
          ))}
        </fieldset>
      )}
      <p className="text-[12px] leading-4 text-muted">
        Nunca responde permisos de tus agentes ni cierra uno que te necesita. Puedes revocarlo o pausar Assist cuando quieras.
      </p>
      {error && (
        <p role="alert" className="text-[12px] leading-4 text-error">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button variant="primary" disabled={busy} onClick={() => void create()} data-testid="assist-grant-create">
          Crear permiso
        </Button>
        <Button variant="text" onClick={onClose}>
          Cancelar
        </Button>
      </div>
    </div>
  )
}
