import { useEffect, useState } from 'react'
import type { ConfigLevel } from '@shared/cascade'
import type { ConfigFileRef, ConfigFileSnapshot } from '@shared/config'
import { fromEditorText, parseJsonObject, toEditorText } from '@renderer/lib/settings/text'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { CodeTextarea } from './CodeTextarea'
import { useConfigFile } from './useConfigFile'
import { ExternalChangeBanner, Loading, Notice, SaveBar } from './ui'

/** Vista «JSON / texto crudo»: edita el archivo completo y lo guarda con `{kind:'text'}`. */
export function RawFileEditor({
  level,
  fileRef,
  json = false
}: {
  level: ConfigLevel
  fileRef: ConfigFileRef
  json?: boolean
}): React.JSX.Element {
  const file = useConfigFile(level, fileRef)
  if (!file.snap) return <Loading error={file.error} />
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {file.external && <ExternalChangeBanner onReload={() => void file.reload()} onKeep={file.keepMine} />}
      <RawInner
        key={file.version}
        level={level}
        snap={file.snap}
        json={json}
        onDirty={file.setDirty}
        onReload={file.reload}
      />
    </div>
  )
}

function RawInner({
  level,
  snap,
  json,
  onDirty,
  onReload
}: {
  level: ConfigLevel
  snap: ConfigFileSnapshot
  json: boolean
  onDirty(dirty: boolean): void
  onReload(): Promise<void>
}): React.JSX.Element {
  const requestSave = useSettingsStore((s) => s.requestSave)
  const [initial] = useState(() => toEditorText(snap.content))
  const [draft, setDraft] = useState(initial.text)
  const dirty = draft !== initial.text
  const jsonError = json && draft.trim() !== '' ? (() => {
    const r = parseJsonObject(draft)
    return r.ok ? null : r.error
  })() : null

  useEffect(() => onDirty(dirty), [dirty, onDirty])

  async function save(): Promise<void> {
    const outcome = await requestSave(
      level,
      { kind: 'text', ref: snap.ref, content: fromEditorText(draft, initial.meta) },
      { title: `Guardar ${snap.relPath}` }
    )
    if (outcome !== 'cancelled') await onReload()
  }

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 px-6 py-5">
        <div className="text-[11px] text-dim select-text">
          <span className="font-mono">{snap.relPath}</span>
          {!snap.exists && ' · no existe: se creará al guardar'}
        </div>
        <CodeTextarea
          ariaLabel={`Contenido de ${snap.relPath}`}
          value={draft}
          onChange={setDraft}
          className="min-h-[240px] flex-1"
        />
        {jsonError && <Notice tone="error">{jsonError} No se puede guardar un JSON inválido.</Notice>}
      </div>
      <SaveBar
        dirty={dirty}
        disabled={!dirty || jsonError !== null}
        onDiscard={() => setDraft(initial.text)}
        onSave={() => void save()}
      />
    </>
  )
}
