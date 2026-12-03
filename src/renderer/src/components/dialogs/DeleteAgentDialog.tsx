import { useState } from 'react'
import type { WorktreeStatus } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { errorMessage, getApi } from '@renderer/lib/api'
import { buttonClass, Modal } from './Modal'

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
 * Archivar un agente con worktree. Opcionalmente borra también el worktree (la rama se conserva):
 * antes se mira su estado y, si tiene trabajo sin guardar, hace falta el botón rojo «Borrar igualmente».
 */
export function ArchiveDialog(): React.JSX.Element | null {
  const agentId = useStore((s) => s.archiveFor)
  if (!agentId) return null
  return <ArchiveDialogContent key={agentId} agentId={agentId} />
}

function ArchiveDialogContent({ agentId }: { agentId: string }): React.JSX.Element | null {
  const record = useStore(
    (s) => s.history.find((r) => r.id === agentId) ?? s.agents.find((a) => a.record.id === agentId)?.record ?? null
  )
  const closeArchive = useStore((s) => s.closeArchive)
  const archiveAgent = useStore((s) => s.archiveAgent)
  const removeWorktree = useStore((s) => s.removeWorktree)
  const [removeToo, setRemoveToo] = useState(false)
  const [status, setStatus] = useState<StatusState>({ phase: 'idle' })
  const [busy, setBusy] = useState(false)

  if (!record) return null
  const worktreePath = record.worktree?.path ?? ''

  async function toggleRemove(checked: boolean): Promise<void> {
    setRemoveToo(checked)
    if (!checked || status.phase === 'ready' || status.phase === 'loading') return
    setStatus({ phase: 'loading' })
    try {
      setStatus({ phase: 'ready', status: await getApi().agents.worktreeStatus(agentId) })
    } catch (err) {
      setStatus({ phase: 'error', message: errorMessage(err) })
    }
  }

  const ready = status.phase === 'ready' ? status.status : null
  const dirty = ready !== null && ready.exists && isDirty(ready)
  const willRemove = removeToo && ready !== null && ready.exists
  const waiting = removeToo && status.phase === 'loading'

  async function confirm(): Promise<void> {
    setBusy(true)
    // Primero se archiva; el worktree, después (si falla, el agente ya está archivado y se avisa).
    const ok = await archiveAgent(agentId)
    if (ok && willRemove) await removeWorktree(agentId, dirty)
    setBusy(false)
    closeArchive()
  }

  return (
    <Modal title={`Archivar "${record.title}"`} subtitle={worktreePath} onClose={closeArchive} width="w-[520px]">
      <div className="flex flex-col gap-3 px-4 py-4 text-muted">
        <p>Deja de aparecer entre los dormidos. Puedes restaurarlo desde «Archivados».</p>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={removeToo}
            disabled={busy}
            onChange={(e) => void toggleRemove(e.target.checked)}
          />
          <span>
            Borrar también su worktree (<code className="break-all text-fg select-text">{worktreePath}</code>)
          </span>
        </label>

        {removeToo && (
          <div className="flex flex-col gap-2 pl-6">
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
              <div className="flex flex-col gap-1.5 rounded border border-danger/40 bg-danger/10 px-3 py-2 text-danger">
                {!ready.checked && <span>No se pudo comprobar el estado del worktree.</span>}
                {ready.uncommitted.length > 0 && (
                  <>
                    <span>Cambios sin commitear ({ready.uncommitted.length}):</span>
                    <pre className="max-h-40 overflow-auto font-mono text-[11px] whitespace-pre text-fg select-text">
                      {ready.uncommitted.join('\n')}
                    </pre>
                  </>
                )}
                {(ready.unpushed ?? 0) > 0 && (
                  <span>
                    {ready.unpushed} {ready.unpushed === 1 ? 'commit sin subir' : 'commits sin subir'}
                  </span>
                )}
                {ready.ignored.length > 0 && (
                  <>
                    <span>
                      Archivos ignorados por git que también se borrarán (p. ej. <code>.env</code>) ({ready.ignored.length}):
                    </span>
                    <pre className="max-h-32 overflow-auto font-mono text-[11px] whitespace-pre text-fg select-text">
                      {ready.ignored.join('\n')}
                    </pre>
                  </>
                )}
                <span>Si lo borras, lo que no esté en commits subidos se pierde.</span>
              </div>
            )}
            <span className="text-[11px] text-dim">
              La rama{ready?.branch ? ` ${ready.branch}` : ''} se conserva: solo se borra la carpeta del worktree.
            </span>
          </div>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t border-line px-4 py-3">
        <button type="button" className={buttonClass.ghost} disabled={busy} onClick={closeArchive}>
          Cancelar
        </button>
        <button
          type="button"
          autoFocus={!dirty}
          className={dirty ? buttonClass.danger : buttonClass.primary}
          disabled={busy || waiting || (removeToo && status.phase === 'error')}
          onClick={() => void confirm()}
        >
          {busy ? 'Archivando…' : dirty ? 'Borrar igualmente' : willRemove ? 'Archivar y borrar worktree' : 'Archivar'}
        </button>
      </div>
    </Modal>
  )
}
