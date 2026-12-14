import { useEffect, useState } from 'react'
import type { CascadeView, ConfigLevel } from '@shared/cascade'
import type { ClaudeMdFile, ConfigFileRef, ConfigFileSnapshot, ConfigOverview } from '@shared/config'
import { levelHasClaudeMd, mainClaudeMdFile } from '@renderer/lib/settings/sections'
import { fromEditorText, toEditorText } from '@renderer/lib/settings/text'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { CodeTextarea } from './CodeTextarea'
import { InheritedClaudeMd } from './Inherited'
import { MarkdownPreview } from './MarkdownPreview'
import { useConfigFile } from './useConfigFile'
import { cardClass, ExternalChangeBanner, Loading, SaveBar, SectionHeader, Segmented } from './ui'

type Which = 'main' | 'local'
export type MarkdownLayout = 'edit' | 'split' | 'preview'
type Layout = MarkdownLayout

/** «Editar · Dividida · Vista previa». */
export function LayoutSegmented({ value, onChange }: { value: Layout; onChange(value: Layout): void }): React.JSX.Element {
  return (
    <Segmented
      label="Vista"
      value={value}
      onChange={onChange}
      options={[
        { value: 'edit', label: 'Editar' },
        { value: 'split', label: 'Dividida' },
        { value: 'preview', label: 'Vista previa' }
      ]}
    />
  )
}

/** Qué es el CLAUDE.md de cada nivel (tooltip y subtítulo). */
const MAIN_TIP: Record<ConfigLevel['kind'], { tip: string; subtitle: string }> = {
  repo: {
    tip: 'Instrucciones que Claude carga en cada sesión. Se versiona.',
    subtitle: 'Se versiona'
  },
  space: {
    tip: 'Instrucciones para todos los repos de este space.',
    subtitle: 'En la carpeta del space'
  },
  machine: {
    tip: 'Instrucciones para todos los agentes de esta máquina.',
    subtitle: 'Para todos los agentes de esta máquina'
  }
}

export function ClaudeMdSection({
  level,
  overview,
  cascade,
  bridge = false
}: {
  level: ConfigLevel
  overview: ConfigOverview
  cascade: CascadeView | null
  /** El CLAUDE.md principal solo remite a AGENTS.md (se dice en corto). */
  bridge?: boolean
}): React.JSX.Element {
  const [which, setWhich] = useState<Which>('main')
  const [layout, setLayout] = useState<Layout>('split')
  const mainFile = level.kind === 'repo' ? mainClaudeMdFile(overview) : 'CLAUDE.md'
  // CLAUDE.local.md solo existe en un repo (lo personal no se hereda).
  const hasLocal = levelHasClaudeMd(level.kind, 'CLAUDE.local.md')
  const current: Which = hasLocal ? which : 'main'
  const file: ClaudeMdFile = current === 'main' ? mainFile : 'CLAUDE.local.md'
  const main = MAIN_TIP[level.kind]

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title="CLAUDE.md"
        tip={
          current === 'main'
            ? main.tip
            : 'Instrucciones solo tuyas para este proyecto. No se versiona.'
        }
        subtitle={current === 'main' ? main.subtitle : 'Solo tuyo: no se versiona'}
      >
        {hasLocal && (
          <Segmented
            label="Archivo"
            value={current}
            onChange={setWhich}
            options={[
              { value: 'main', label: mainFile, mono: true },
              { value: 'local', label: 'CLAUDE.local.md', mono: true }
            ]}
          />
        )}
        <LayoutSegmented value={layout} onChange={setLayout} />
      </SectionHeader>
      {current === 'main' && bridge && file === 'CLAUDE.md' && (
        <p className="px-8 pt-3 text-[12px] text-dim">
          Remite a <span className="font-mono">AGENTS.md</span> con <span className="font-mono">@AGENTS.md</span>.
        </p>
      )}
      {current === 'main' && <InheritedClaudeMd cascade={cascade} />}
      <MarkdownFileEditor key={file} level={level} fileRef={{ kind: 'claudeMd', file }} layout={layout} />
    </div>
  )
}

/** Editor de un archivo Markdown de un nivel (CLAUDE.md, AGENTS.md) con su vista previa y el guardado con diff. */
export function MarkdownFileEditor({
  level,
  fileRef,
  layout
}: {
  level: ConfigLevel
  fileRef: ConfigFileRef
  layout: Layout
}): React.JSX.Element {
  const state = useConfigFile(level, fileRef)
  if (!state.snap) return <Loading error={state.error} />
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {state.external && <ExternalChangeBanner onReload={() => void state.reload()} onKeep={state.keepMine} />}
      <ClaudeMdInner
        key={state.version}
        level={level}
        snap={state.snap}
        layout={layout}
        onDirty={state.setDirty}
        onReload={state.reload}
      />
    </div>
  )
}

function ClaudeMdInner({
  level,
  snap,
  layout,
  onDirty,
  onReload
}: {
  level: ConfigLevel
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
      level,
      { kind: 'text', ref: snap.ref, content: fromEditorText(draft, initial.meta) },
      { title: snap.exists ? `Guardar ${snap.relPath}` : `Crear ${snap.relPath}` }
    )
    if (outcome !== 'cancelled') await onReload()
  }

  return (
    <>
      <div className="px-8 pt-4 text-[12px] text-dim select-text">
        <span className="font-mono">{snap.relPath}</span>
        {!snap.exists && ' · no existe: se creará al guardar'}
      </div>
      <div className={`grid min-h-0 flex-1 gap-4 px-8 pt-2 pb-5 ${layout === 'split' ? 'grid-cols-2' : 'grid-cols-1'}`}>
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
