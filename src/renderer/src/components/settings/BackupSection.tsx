// «Copia en GitHub» en los ajustes de un repo: activarla, su estado (remoto, última copia por rama, excluidos y avisos),
// «Copiar ahora», «Crear repo privado» y «Recuperar» (copias de cualquier máquina como rama nueva). Todo lo hace el
// anfitrión de la máquina del repo; aquí solo van la ruta del repo y la ref elegida.
import { useState } from 'react'
import { BACKUP_EXCLUDE_TEXT, agoText, backupProblemText } from '@shared/backup'
import type { BackupCopy, BackupRepoStatus } from '@shared/backup'
import { errorMessage, machineApi } from '@renderer/lib/api'
import { BACKUP_TONE_CLASS, backupSummary, groupCopies, targetLine } from '@renderer/lib/backup'
import { useNow } from '@renderer/lib/clock'
import { useStore } from '@renderer/state/store'
import { Block, SectionFrame, SettingRow, helpLine } from '../appSettings/parts'
import { useBackupStatus } from '../backup/useBackupStatus'
import { Tooltip } from '../ui/Tooltip'
import { Notice, smallButton } from './ui'

const BACKUP_TIP =
  'Cada 5 min y al terminar un agente, si algo cambió. Solo repos privados. Sube lo que no está commiteado a una ref propia del mismo repo, sin tocar tu rama ni tu carpeta. Lo que no deba salir de la máquina, en .gitignore.'

export function BackupSection({ machineId, projectPath }: { machineId: string; projectPath: string }): React.JSX.Element {
  const { status, error: loadError, apply } = useBackupStatus(machineId, projectPath)
  const now = useNow()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copies, setCopies] = useState<BackupCopy[] | null>(null)
  const [restored, setRestored] = useState<string | null>(null)
  const api = machineApi(machineId)

  async function act(name: string, fn: () => Promise<BackupRepoStatus | void>): Promise<void> {
    setBusy(name)
    setError(null)
    try {
      const value = await fn()
      if (value) apply(value)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const loadCopies = (): Promise<void> =>
    act('list', async () => {
      setRestored(null)
      setCopies(await api.backup.list(projectPath))
    })

  if (!status) {
    return (
      <SectionFrame title="Copia en GitHub">
        <p className="text-dim">{loadError ?? 'Cargando…'}</p>
      </SectionFrame>
    )
  }

  const summary = backupSummary(status, now)
  const remote = status.remote
  const excluded = status.targets.flatMap((t) => t.excluded)

  return (
    <SectionFrame title="Copia en GitHub">
      <Block
        title="Copia en GitHub"
        tip={BACKUP_TIP}
        toggle={{
          checked: status.enabled,
          disabled: busy !== null,
          onChange: (enabled) => void act('set', () => api.backup.set(projectPath, { enabled }))
        }}
        actions={
          <span className={`text-[11px] ${BACKUP_TONE_CLASS[summary.tone]}`} data-testid="backup-state">
            {summary.text}
          </span>
        }
      >
        <SettingRow title="Remoto">
          {remote ? (
            <span className="font-mono text-[11.5px]">
              {remote.nameWithOwner}
              {remote.visibility && <span className="text-dim"> · {remote.visibility === 'PRIVATE' ? 'privado' : remote.visibility === 'PUBLIC' ? 'público' : 'interno'}</span>}
            </span>
          ) : (
            <span className="text-dim">Sin remoto de GitHub</span>
          )}
          {status.canCreateRepo && (
            <button
              type="button"
              className={smallButton}
              disabled={busy !== null}
              onClick={() => void act('create', () => api.backup.createRepo(projectPath))}
            >
              {busy === 'create' ? 'Creando…' : 'Crear repo privado'}
            </button>
          )}
        </SettingRow>

        {status.enabled && status.problem && (
          <Notice tone={status.problem === 'public' || status.problem === 'internal' ? 'error' : 'warn'}>
            <span className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1">
                <strong className="font-medium">{backupProblemText(status.problem)}.</strong> {status.message}
              </span>
              {status.problem === 'needs-confirm' && (
                <button
                  type="button"
                  className={smallButton}
                  disabled={busy !== null}
                  onClick={() => void act('confirm', () => api.backup.set(projectPath, { enabled: true, confirmShared: true }))}
                >
                  Copiar igualmente
                </button>
              )}
              {status.problem === 'public' && (
                <button
                  type="button"
                  className={smallButton}
                  disabled={busy !== null}
                  onClick={() => void act('delete', () => api.backup.delete(projectPath, 'this-machine'))}
                >
                  Borrar copias de este equipo
                </button>
              )}
            </span>
          </Notice>
        )}

        {status.targets.length > 0 && (
          <SettingRow title="Ramas">
            <ul className="flex flex-col gap-0.5 text-[11.5px]">
              {status.targets.map((t) => (
                <li key={t.label} className="truncate">
                  {targetLine(t, now)}
                </li>
              ))}
            </ul>
          </SettingRow>
        )}

        {excluded.length > 0 && (
          <SettingRow title="Excluidos">
            <details className="text-[11.5px]">
              <summary className="cursor-pointer text-muted">
                {excluded.length === 1 ? '1 archivo' : `${excluded.length} archivos`}
              </summary>
              <ul className="mt-1 flex flex-col gap-0.5">
                {excluded.map((e) => (
                  <li key={e.path} className="truncate">
                    <span className="font-mono">{e.path}</span> <span className="text-dim">· {BACKUP_EXCLUDE_TEXT[e.reason]}</span>
                  </li>
                ))}
              </ul>
            </details>
          </SettingRow>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={smallButton}
            disabled={!status.enabled || busy !== null}
            onClick={() => void act('run', () => api.backup.runNow(projectPath))}
          >
            {busy === 'run' ? 'Copiando…' : 'Copiar ahora'}
          </button>
          <button
            type="button"
            className={smallButton}
            disabled={!remote || busy !== null}
            onClick={() => void loadCopies()}
          >
            Recuperar…
          </button>
        </div>
        {error && (
          <p role="alert" className="text-[11px] text-danger">
            {error}
          </p>
        )}
      </Block>

      {copies && (
        <Block title="Recuperar" help="Crea una rama nueva con la copia. Tu carpeta y tu rama no cambian.">
          <RecoverList
            copies={copies}
            busy={busy !== null}
            now={now}
            onRestore={(ref) =>
              void act('restore', async () => {
                const result = await api.backup.restore(projectPath, ref)
                setRestored(result.branch)
              })
            }
          />
          {restored && (
            <p role="status" className={helpLine}>
              Rama creada: <span className="font-mono text-fg">{restored}</span>
            </p>
          )}
        </Block>
      )}
    </SectionFrame>
  )
}

function RecoverList({
  copies,
  busy,
  now,
  onRestore
}: {
  copies: BackupCopy[]
  busy: boolean
  now: number
  onRestore(ref: string): void
}): React.JSX.Element {
  const machines = useStore((s) => s.machines)
  if (copies.length === 0) return <p className="text-dim">No hay copias en GitHub.</p>
  const groups = groupCopies(copies, machines)
  return (
    <ul className="flex flex-col gap-3" aria-label="Copias">
      {groups.map((group) => (
        <li key={group.machineKey} className="flex flex-col gap-1">
          <span className="text-[11px] text-muted">{group.name}</span>
          <ul className="flex flex-col gap-1">
            {group.branches.map((branch) => {
              const [latest, ...older] = branch.copies
              return (
                <li key={branch.branch} className="flex flex-col gap-1">
                  <CopyRow copy={latest!} now={now} busy={busy} onRestore={onRestore} />
                  {older.length > 0 && (
                    <details>
                      <summary className="cursor-pointer text-[11px] text-dim">Anteriores ({older.length})</summary>
                      <ul className="mt-1 flex flex-col gap-1 pl-3">
                        {older.map((c) => (
                          <li key={c.ref}>
                            <CopyRow copy={c} now={now} busy={busy} onRestore={onRestore} />
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </li>
              )
            })}
          </ul>
        </li>
      ))}
    </ul>
  )
}

function CopyRow({
  copy,
  now,
  busy,
  onRestore
}: {
  copy: BackupCopy
  now: number
  busy: boolean
  onRestore(ref: string): void
}): React.JSX.Element {
  const when = new Date(copy.date)
  return (
    <span className="flex items-center gap-2 text-[11.5px]">
      <span className="min-w-0 flex-1 truncate">
        {copy.branch} <span className="text-dim">· {agoText(now - when.getTime())}</span>
      </span>
      <Tooltip content={when.toLocaleString()}>
        <button type="button" className={smallButton} disabled={busy} onClick={() => onRestore(copy.ref)}>
          Rama nueva
        </button>
      </Tooltip>
    </span>
  )
}
