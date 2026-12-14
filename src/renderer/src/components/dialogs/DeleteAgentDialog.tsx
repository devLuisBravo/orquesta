import { useState } from 'react'
import type { WorktreeStatus } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { apiFor, errorMessage } from '@renderer/lib/api'
import { agentKey, findAgent, recordKey } from '@renderer/lib/machines'
import { cascadeCloseLabel, liveChildren } from '@renderer/lib/agentLinks'
import { isAlive } from '@renderer/lib/format'
import { agentProviderOf, providerName } from '@renderer/lib/providers'
import { Button } from '../ui/Button'
import { PathText } from '../ui/OneLine'
import { Modal, ModalFooter, modalBody } from './Modal'

type StatusState =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'ready'; status: WorktreeStatus }
  | { phase: 'error'; message: string }

/**
 * Borrar exige confirmarlo a propósito (`force`): no se pudo comprobar, hay cambios sin commitear,
 * commits sin subir o archivos ignorados que se perderían.
 */
function isDirty(status: WorktreeStatus): boolean {
  return (
    !status.checked ||
    status.uncommitted.length > 0 ||
    (status.unpushed ?? 0) > 0 ||
    status.ignored.length > 0
  )
}

/**
 * Eliminar un agente de Orquesta (su conversación sigue en Claude Code). Si tiene worktree, se puede borrar
 * también (la rama se conserva): antes se mira su estado y, si tiene trabajo sin guardar, hace falta el
 * botón rojo «Borrar igualmente». Si el agente está vivo, antes se cierra (lo hace `deleteAgent`).
 */
export function DeleteAgentDialog(): React.JSX.Element | null {
  const agentId = useStore((s) => s.deleteFor)
  if (!agentId) return null
  return <DeleteAgentDialogContent key={agentId} agentId={agentId} />
}

/** `agentId`: clave del agente (`agentKey`). */
function DeleteAgentDialogContent({ agentId }: { agentId: string }): React.JSX.Element | null {
  const record = useStore(
    (s) => s.history.find((r) => recordKey(r) === agentId) ?? findAgent(s.agents, agentId)?.record ?? null
  )
  const agentStatus = useStore((s) => findAgent(s.agents, agentId)?.runtime.status ?? null)
  const alive = agentStatus !== null && isAlive(agentStatus)
  const closeDelete = useStore((s) => s.closeDelete)
  const deleteAgent = useStore((s) => s.deleteAgent)
  const closeAgentsNow = useStore((s) => s.closeAgentsNow)
  // Hijos vivos (los agentes que creó, en su máquina): se cierran también solo si se marca la casilla.
  const childrenText = useStore((s) => liveChildren(s.agents, agentId).map(agentKey).join('\n'))
  const children = childrenText ? childrenText.split('\n') : []
  const [closeChildren, setCloseChildren] = useState(false)
  const [removeToo, setRemoveToo] = useState(false)
  const [status, setStatus] = useState<StatusState>({ phase: 'idle' })
  const [busy, setBusy] = useState(false)

  if (!record) return null
  const worktreePath = record.worktree?.path ?? null
  const provider = agentProviderOf(record)

  async function toggleRemove(checked: boolean): Promise<void> {
    setRemoveToo(checked)
    if (!checked || status.phase === 'ready' || status.phase === 'loading') return
    setStatus({ phase: 'loading' })
    try {
      const { api, id } = apiFor(agentId)
      setStatus({ phase: 'ready', status: await api.agents.worktreeStatus(id) })
    } catch (err) {
      setStatus({ phase: 'error', message: errorMessage(err) })
    }
  }

  const ready = status.phase === 'ready' ? status.status : null
  const detached = ready?.branch === 'HEAD'
  const dirty = ready !== null && ready.exists && isDirty(ready)
  const willRemove = removeToo && ready !== null && ready.exists
  const waiting = removeToo && status.phase === 'loading'

  async function confirm(): Promise<void> {
    setBusy(true)
    if (closeChildren && children.length > 0) await closeAgentsNow(children)
    await deleteAgent(agentId, { remove: willRemove, force: dirty })
    setBusy(false)
    closeDelete()
  }

  return (
    <Modal
      title={`Eliminar "${record.title}"`}
      subtitle={worktreePath === null ? undefined : <PathText path={worktreePath} />}
      onClose={closeDelete}
      width="w-[520px]"
    >
      <div className={`flex flex-col gap-4 px-6 pt-3 pb-2 text-muted ${modalBody}`}>
        <p className="text-base">Se quita de Orquesta. Su conversación sigue en {provider ? providerName(provider) : 'su IA'}.</p>
        {alive && (
          <p className="dlg-box">
            {agentStatus === 'closing' ? 'Se está cerrando' : 'Está abierto'}: primero se cerrará. Si no responde, se
            termina el proceso.
          </p>
        )}
        {children.length > 0 && (
          <label className="dlg-check">
            <input
              type="checkbox"
              checked={closeChildren}
              disabled={busy}
              onChange={(e) => setCloseChildren(e.target.checked)}
            />
            <span>{cascadeCloseLabel(children.length)}</span>
          </label>
        )}
        {worktreePath !== null && (
          <label className="dlg-check">
            <input
              type="checkbox"
              checked={removeToo}
              disabled={busy}
              onChange={(e) => void toggleRemove(e.target.checked)}
            />
            <span>Borrar también su worktree</span>
          </label>
        )}

        {removeToo && (
          <div className="flex flex-col gap-2 pl-6 text-[12px]">
            {status.phase === 'loading' && <span className="text-dim">Comprobando el worktree…</span>}
            {status.phase === 'error' && (
              <span className="text-danger select-text">No se pudo comprobar el worktree: {status.message}</span>
            )}
            {ready && !ready.exists && <span className="text-dim">El worktree ya no existe: no hay nada que borrar.</span>}
            {ready && ready.exists && !dirty && (
              <span className="text-dim">
                Sin cambios sin commitear{ready.unpushed === null ? '' : ' ni commits sin subir'}.
                {ready.unpushed === null && ' No se pudo saber si hay commits sin subir.'}
              </span>
            )}
            {dirty && ready && (
              <div className="dlg-box is-error flex flex-col gap-1.5">
                {!ready.checked && <span>No se pudo comprobar el estado del worktree.</span>}
                {ready.uncommitted.length > 0 && (
                  <>
                    <span>Cambios sin commitear ({ready.uncommitted.length}):</span>
                    <pre className="dlg-pre">
                      {ready.uncommitted.join('\n')}
                    </pre>
                  </>
                )}
                {(ready.unpushed ?? 0) > 0 && (
                  <span>
                    {ready.unpushed}{' '}
                    {detached
                      ? ready.unpushed === 1
                        ? 'commit que no está en ninguna rama'
                        : 'commits que no están en ninguna rama'
                      : ready.unpushed === 1
                        ? 'commit sin subir'
                        : 'commits sin subir'}
                  </span>
                )}
                {ready.ignored.length > 0 && (
                  <>
                    <span>
                      Archivos ignorados por git que también se borrarán (p. ej. <code>.env</code>) ({ready.ignored.length}):
                    </span>
                    <pre className="dlg-pre max-h-32">
                      {ready.ignored.join('\n')}
                    </pre>
                  </>
                )}
                <span>Si lo borras, lo que no esté en commits subidos se pierde.</span>
              </div>
            )}
            {detached ? (
              // Los worktrees de Grok no tienen rama: lo commiteado solo ahí se pierde con la carpeta.
              <span className="dlg-note">
                No está en ninguna rama (HEAD desacoplado): se borra la carpeta y, con ella, los commits que solo estén ahí.
              </span>
            ) : (
              <span className="dlg-note">
                La rama{ready?.branch ? <> <span className="font-mono">{ready.branch}</span></> : ''} se conserva: solo se
                borra la carpeta del worktree.
              </span>
            )}
          </div>
        )}
      </div>
      <ModalFooter>
        <Button variant="text" disabled={busy} onClick={closeDelete}>
          Cancelar
        </Button>
        <Button
          autoFocus={!dirty}
          danger
          disabled={busy || waiting || (removeToo && status.phase === 'error')}
          onClick={() => void confirm()}
        >
          {busy ? (alive ? 'Cerrando…' : 'Eliminando…') : dirty ? 'Borrar igualmente' : willRemove ? 'Eliminar y borrar worktree' : 'Eliminar'}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
