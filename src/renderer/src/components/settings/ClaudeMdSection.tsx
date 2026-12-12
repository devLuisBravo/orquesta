import { useEffect, useState } from 'react'
import type { ClaudeMdFile, ConfigFileSnapshot, ProjectConfigOverview } from '@shared/config'
import { mainClaudeMdFile } from '@renderer/lib/settings/sections'
import { fromEditorText, toEditorText } from '@renderer/lib/settings/text'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { CodeTextarea } from './CodeTextarea'
import { MarkdownPreview } from './MarkdownPreview'
import { useConfigFile } from './useConfigFile'
import { cardClass, ExternalChangeBanner, Loading, SaveBar, SectionHeader, Segmented } from './ui'

type Which = 'main' | 'local'
type Layout = 'edit' | 'split' | 'preview'

export function ClaudeMdSection({
  projectPath,
  overview
}: {
  projectPath: string
  overview: ProjectConfigOverview
}): React.JSX.Element {
  const [which, setWhich] = useState<Which>('main')
  const [layout, setLayout] = useState<Layout>('split')
  const mainFile = mainClaudeMdFile(overview)
  const file: ClaudeMdFile = which === 'main' ? mainFile : 'CLAUDE.local.md'

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title="CLAUDE.md"
        tip={
          which === 'main'
            ? 'Instrucciones del proyecto que Claude carga en cada sesión. Se versiona: las ve todo el equipo.'
            : 'Instrucciones solo tuyas para este proyecto, además de las de CLAUDE.md. No se versiona.'
        }
        subtitle={which === 'main' ? 'Se versiona' : 'Solo tuyo: no se versiona'}
      >
        <Segmented
          label="Archivo"
          value={which}
          onChange={setWhich}
          options={[
            { value: 'main', label: mainFile, mono: true },
            { value: 'local', label: 'CLAUDE.local.md', mono: true }
          ]}
        />
        <Segmented
          label="Vista"
          value={layout}
          onChange={setLayout}
          options={[
            { value: 'edit', label: 'Editar' },
            { value: 'split', label: 'Dividida' },
            { value: 'preview', label: 'Vista previa' }
          ]}
        />
      </SectionHeader>
      <ClaudeMdEditor key={file} projectPath={projectPath} file={file} layout={layout} />
    </div>
  )
}

function ClaudeMdEditor({
  projectPath,
  file,
  layout
}: {
  projectPath: string
  file: ClaudeMdFile
  layout: Layout
}): React.JSX.Element {
  const state = useConfigFile(projectPath, { kind: 'claudeMd', file })
  if (!state.snap) return <Loading error={state.error} />
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {state.external && <ExternalChangeBanner onReload={() => void state.reload()} onKeep={state.keepMine} />}
      <ClaudeMdInner
        key={state.version}
        projectPath={projectPath}
        snap={state.snap}
        layout={layout}
        onDirty={state.setDirty}
        onReload={state.reload}
      />
    </div>
  )
}

function ClaudeMdInner({
  projectPath,
  snap,
  layout,
  onDirty,
  onReload
}: {
  projectPath: string
  snap: ConfigFileSnapshot
  layout: Layout
  onDirty(dirty: boolean): void
  onReload(): Promise<void>
}): React.JSX.Element {
  const requestSave = useSettingsStore((s) => s.requestSave)
  const [initial] = useState(() => toEditorText(snap.content))
  const [draft, setDraft] = useState(initial.text)
  const dirty = draft !== initial.text

  useEffect(() => onDirty(dirty), [dirty, onDirty])

  async function save(): Promise<void> {
    const outcome = await requestSave(
      projectPath,
      { kind: 'text', ref: snap.ref, content: fromEditorText(draft, initial.meta) },
      { title: snap.exists ? `Guardar ${snap.relPath}` : `Crear ${snap.relPath}` }
    )
    if (outcome !== 'cancelled') await onReload()
  }

  return (
    <>
      <div className="px-6 pt-4 text-[11px] text-dim select-text">
        <span className="font-mono">{snap.relPath}</span>
        {!snap.exists && ' · no existe: se creará al guardar'}
      </div>
      <div className={`grid min-h-0 flex-1 gap-4 px-6 pt-2 pb-5 ${layout === 'split' ? 'grid-cols-2' : 'grid-cols-1'}`}>
        {layout !== 'preview' && (
          <CodeTextarea
            ariaLabel={`Contenido de ${snap.relPath}`}
            value={draft}
            onChange={setDraft}
            placeholder="# Proyecto…"
            className="h-full min-h-[240px]"
          />
        )}
        {layout !== 'edit' && (
          <div
            role="region"
            aria-label="Vista previa"
            className={`min-h-[240px] overflow-y-auto px-5 py-3 ${cardClass}`}
          >
            {draft.trim() ? <MarkdownPreview text={draft} /> : <p className="py-2 text-dim">Vacío.</p>}
          </div>
        )}
      </div>
      <SaveBar dirty={dirty} disabled={!dirty} onDiscard={() => setDraft(initial.text)} onSave={() => void save()} />
    </>
  )
}
