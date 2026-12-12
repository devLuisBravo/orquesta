import type { ConfigFileChange } from '@shared/config'
import { changeActionLabel, diffRows, diffStats } from '@renderer/lib/settings/diff'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { Modal } from '../dialogs/Modal'
import { buttonClass, cardClass, ErrorList, headerGradient, Notice } from './ui'

const ROW_CLASS = {
  context: 'text-muted',
  add: 'bg-status-done/10 text-status-done',
  remove: 'bg-danger/10 text-danger',
  skip: 'text-dim italic'
} as const

function ChangeDiff({ change }: { change: ConfigFileChange }): React.JSX.Element {
  const stats = diffStats(change.diff)
  const rows = diffRows(change.diff)
  return (
    <section className={`overflow-hidden ${cardClass}`}>
      <header className={`flex items-center gap-2 border-b border-line/70 px-3.5 py-2 ${headerGradient}`}>
        <span className="min-w-0 flex-1 truncate font-mono text-fg select-text">{change.relPath}</span>
        <span className="text-[11px] text-dim">{changeActionLabel(change.action)}</span>
        <span className="text-[11px] text-status-done">+{stats.added}</span>
        <span className="text-[11px] text-danger">−{stats.removed}</span>
      </header>
      {rows.length === 0 ? (
        <p className="px-3 py-2 text-dim">Archivo vacío.</p>
      ) : (
        <div className="overflow-x-auto font-mono text-[11.5px] leading-[1.55] select-text">
          {rows.map((row, i) =>
            row.kind === 'skip' ? (
              <div key={i} className={`px-3 py-0.5 ${ROW_CLASS.skip}`}>
                {row.text}
              </div>
            ) : (
              <div key={i} className={`flex min-w-max ${ROW_CLASS[row.kind]}`}>
                <span className="w-10 shrink-0 pr-1 text-right text-dim select-none">{row.oldLine}</span>
                <span className="w-10 shrink-0 pr-1 text-right text-dim select-none">{row.newLine}</span>
                <span className="w-4 shrink-0 text-center select-none" aria-hidden="true">
                  {row.marker}
                </span>
                <span className="pr-3 whitespace-pre">
                  {row.kind === 'add' && <span className="sr-only">Añadida: </span>}
                  {row.kind === 'remove' && <span className="sr-only">Quitada: </span>}
                  {row.text || ' '}
                </span>
              </div>
            )
          )}
        </div>
      )}
    </section>
  )
}

/** Vista previa del guardado: diff por archivo, errores (impiden guardar) y avisos. */
export function SavePreviewDialog(): React.JSX.Element | null {
  const save = useSettingsStore((s) => s.save)
  const confirmSave = useSettingsStore((s) => s.confirmSave)
  const finishSave = useSettingsStore((s) => s.finishSave)
  const retryPreview = useSettingsStore((s) => s.retryPreview)
  if (!save) return null

  const preview = save.preview
  const applying = save.phase === 'applying'
  const noChanges = preview !== null && preview.changes.length === 0
  const blocked = preview === null || preview.errors.length > 0 || noChanges

  // Los archivos, bajo el título, si el título no los dice ya («Guardar CLAUDE.md» no repite «CLAUDE.md»).
  const files = preview?.changes.map((c) => c.relPath) ?? []
  const filesInTitle = files.length === 1 && save.title.includes(files[0])

  return (
    <Modal
      title={save.title}
      subtitle={
        files.length > 0 && !filesInTitle ? <span className="font-mono">{files.join(' · ')}</span> : undefined
      }
      onClose={() => finishSave('cancelled')}
      width="w-[900px]"
    >
      <div className="flex max-h-[62vh] min-h-0 flex-col gap-4 overflow-y-auto px-5 py-5">
        {save.phase === 'previewing' && <span className="text-dim">Preparando la vista previa…</span>}
        {save.error && (
          <Notice tone="error">
            <p>{save.error}</p>
            <p className="mt-1 text-muted">
              Puedes volver a preparar la vista previa con lo que hay ahora en disco, o descartar tus cambios y recargar.
            </p>
          </Notice>
        )}
        {preview && (
          <>
            <ErrorList errors={preview.errors} />
            {/* En la máquina y en un space siempre hay aviso («los agentes abiertos no lo ven»): va discreto. */}
            {preview.warnings.length > 0 && (
              <Notice tone={save.level.kind === 'repo' ? 'warn' : 'info'}>
                <ul className="flex flex-col gap-0.5">
                  {preview.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </Notice>
            )}
            {noChanges ? (
              <p className="py-2 text-muted">No hay cambios.</p>
            ) : (
              preview.changes.map((change) => <ChangeDiff key={change.relPath} change={change} />)
            )}
          </>
        )}
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3.5">
        {save.phase === 'failed' && (
          <>
            <button type="button" className={buttonClass.ghost} onClick={() => finishSave('reload')}>
              Descartar y recargar
            </button>
            <button type="button" className={buttonClass.ghost} onClick={() => void retryPreview()}>
              Volver a previsualizar
            </button>
          </>
        )}
        <button
          type="button"
          autoFocus
          className={buttonClass.ghost}
          disabled={applying}
          onClick={() => finishSave('cancelled')}
        >
          {noChanges ? 'Cerrar' : 'Cancelar'}
        </button>
        {!noChanges && save.phase !== 'failed' && (
          <button
            type="button"
            className={save.danger ? buttonClass.danger : buttonClass.primary}
            disabled={blocked || applying || save.phase !== 'ready'}
            onClick={() => void confirmSave()}
          >
            {applying ? 'Guardando…' : (save.confirmLabel ?? 'Guardar')}
          </button>
        )}
      </div>
    </Modal>
  )
}
