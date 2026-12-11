import { useEffect, useState } from 'react'
import type { ConfigFileSnapshot, ProjectConfigOverview, SkillSummary } from '@shared/config'
import { SKILL_TEMPLATE } from '@shared/config'
import { sameValues } from '@renderer/lib/settings/agentForm'
import { bodyForFile, parseMarkdownDoc } from '@renderer/lib/settings/frontmatter'
import {
  buildSkillFrontmatter,
  skillFormFromData,
  validateSkillForm,
  type SkillFormValues
} from '@renderer/lib/settings/skillForm'
import type { EditorTextMeta } from '@renderer/lib/settings/text'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { PlusIcon } from '../icons'
import { CodeTextarea } from './CodeTextarea'
import { ItemList } from './ItemList'
import { RawFileEditor } from './RawFileEditor'
import { useConfigFile } from './useConfigFile'
import {
  Card,
  ErrorList,
  ExternalChangeBanner,
  Field,
  inputClass,
  Loading,
  Notice,
  SaveBar,
  SectionHeader,
  Segmented,
  smallButton,
  VIEW_MODES,
  type ViewMode
} from './ui'

type Selection = { kind: 'dir'; dir: string } | { kind: 'new' } | null

export function SkillsSection({
  projectPath,
  overview
}: {
  projectPath: string
  overview: ProjectConfigOverview
}): React.JSX.Element {
  const [selected, setSelected] = useState<Selection>(null)
  const skills = overview.skills
  const takenDirs = skills.map((s) => s.dir)
  const current = selected?.kind === 'dir' ? skills.find((s) => s.dir === selected.dir) : undefined

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title="Skills"
        subtitle={
          <>
            <span className="font-mono">.claude/skills/&lt;nombre&gt;/SKILL.md</span> · instrucciones que Claude carga
            cuando hacen falta
          </>
        }
      >
        <button type="button" className={smallButton} onClick={() => setSelected({ kind: 'new' })}>
          <span className="flex items-center gap-1">
            <PlusIcon className="h-3 w-3" /> Nueva skill
          </span>
        </button>
      </SectionHeader>
      <div className="flex min-h-0 flex-1">
        <ItemList
          label="Skills del proyecto"
          empty="Aún no hay skills."
          selected={current?.dir ?? null}
          onSelect={(dir) => setSelected({ kind: 'dir', dir })}
          items={skills.map((s) => ({
            id: s.dir,
            title: s.name ?? s.dir,
            detail: s.error ?? s.description ?? s.relPath,
            error: s.error !== null
          }))}
        />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {selected?.kind === 'new' ? (
            <SkillForm
              key="new"
              projectPath={projectPath}
              skill={null}
              takenDirs={takenDirs}
              original={{}}
              initialValues={{ ...SKILL_TEMPLATE.frontmatter, body: SKILL_TEMPLATE.body }}
              meta={{ eol: '\n', bom: false }}
              onSaved={(dir) => setSelected({ kind: 'dir', dir })}
              onCancelNew={() => setSelected(null)}
            />
          ) : current ? (
            <SkillEditor
              key={current.dir}
              projectPath={projectPath}
              skill={current}
              takenDirs={takenDirs}
              onSaved={(dir) => setSelected({ kind: 'dir', dir })}
              onDeleted={() => setSelected(null)}
            />
          ) : (
            <p className="px-6 py-6 text-dim">Elige una skill de la lista o crea una nueva.</p>
          )}
        </div>
      </div>
    </div>
  )
}

interface SkillEditorProps {
  projectPath: string
  skill: SkillSummary
  takenDirs: string[]
  onSaved(dir: string): void
  onDeleted(): void
}

function SkillEditor(props: SkillEditorProps): React.JSX.Element {
  const [mode, setMode] = useState<ViewMode>('form')
  const { projectPath, skill } = props
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-end gap-2 px-6 pt-4">
        <Segmented label="Vista" value={mode} onChange={setMode} options={VIEW_MODES} />
      </div>
      <div className={mode === 'form' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <SkillFileForm {...props} />
      </div>
      <div className={mode === 'raw' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <RawFileEditor projectPath={projectPath} fileRef={{ kind: 'skill', dir: skill.dir }} />
      </div>
    </div>
  )
}

function SkillFileForm(props: SkillEditorProps): React.JSX.Element {
  const state = useConfigFile(props.projectPath, { kind: 'skill', dir: props.skill.dir })
  if (!state.snap) return <Loading error={state.error} />
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {state.external && <ExternalChangeBanner onReload={() => void state.reload()} onKeep={state.keepMine} />}
      <ParsedSkillForm key={state.version} {...props} snap={state.snap} onDirty={state.setDirty} onReload={state.reload} />
    </div>
  )
}

function ParsedSkillForm(
  props: SkillEditorProps & { snap: ConfigFileSnapshot; onDirty(dirty: boolean): void; onReload(): Promise<void> }
): React.JSX.Element {
  const [doc] = useState(() => parseMarkdownDoc(props.snap.content))
  if (!props.snap.exists) {
    return (
      <div className="px-6 py-5">
        <Notice tone="warn">
          <code>{props.snap.relPath}</code> ya no existe.
        </Notice>
      </div>
    )
  }
  if (!doc.ok) {
    return (
      <div className="px-6 py-5">
        <Notice tone="error">{doc.error} Corrígelo en la vista «JSON / texto crudo» para usar el formulario.</Notice>
      </div>
    )
  }
  return (
    <SkillForm
      {...props}
      original={doc.data}
      initialValues={skillFormFromData(props.skill.dir, doc.data, doc.body)}
      meta={doc.meta}
    />
  )
}

function SkillForm({
  projectPath,
  skill,
  takenDirs,
  original,
  initialValues,
  meta,
  onSaved,
  onDeleted,
  onCancelNew,
  onDirty,
  onReload
}: {
  projectPath: string
  skill: SkillSummary | null
  takenDirs: string[]
  original: Record<string, unknown>
  initialValues: SkillFormValues
  meta: EditorTextMeta
  onSaved(dir: string): void
  onDeleted?(): void
  onCancelNew?(): void
  onDirty?(dirty: boolean): void
  onReload?(): Promise<void>
}): React.JSX.Element {
  const requestSave = useSettingsStore((s) => s.requestSave)
  const isNew = skill === null
  const [initial] = useState(initialValues)
  const [values, setValues] = useState(initialValues)
  const [errors, setErrors] = useState<string[]>([])
  const dirty = isNew || !sameValues(initial, values)

  useEffect(() => onDirty?.(dirty), [dirty, onDirty])

  function update(patch: Partial<SkillFormValues>): void {
    setValues((v) => ({ ...v, ...patch }))
  }

  async function save(): Promise<void> {
    const currentDir = skill?.dir ?? null
    const problems = validateSkillForm(values, takenDirs, currentDir)
    setErrors(problems)
    if (problems.length > 0) return
    const dir = values.name.trim()
    const renamed = currentDir !== null && currentDir !== dir
    const outcome = await requestSave(
      projectPath,
      {
        kind: 'skillSave',
        dir,
        ...(renamed ? { previousDir: currentDir } : {}),
        frontmatter: buildSkillFrontmatter(isNew ? null : initial, values, original),
        body: bodyForFile(values.body, meta)
      },
      { title: isNew ? `Crear .claude/skills/${dir}/SKILL.md` : `Guardar ${skill.relPath}` }
    )
    if (outcome === 'applied' && (isNew || renamed)) onSaved(dir)
    else if (outcome !== 'cancelled') await onReload?.()
  }

  async function remove(): Promise<void> {
    if (!skill) return
    const outcome = await requestSave(
      projectPath,
      { kind: 'delete', ref: { kind: 'skill', dir: skill.dir } },
      { title: `Borrar la skill ${skill.dir}`, confirmLabel: 'Borrar', danger: true }
    )
    if (outcome === 'applied') onDeleted?.()
  }

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="flex max-w-3xl flex-col gap-6">
          {isNew && <Notice>Skill nueva: el nombre es también la carpeta. Guarda para crearla.</Notice>}
          <Card title="Skill" help="Nombre, carpeta y cuándo la carga Claude.">
            <Field
              label="Nombre"
              help={
                <>
                  Minúsculas, números y guiones. Carpeta: <code>.claude/skills/{values.name.trim() || '…'}/</code>
                  {!isNew && values.name.trim() !== skill.dir ? ' (se renombra)' : ''}
                </>
              }
            >
              <input
                className={inputClass}
                value={values.name}
                autoFocus={isNew}
                onChange={(e) => update({ name: e.target.value })}
              />
            </Field>
            <Field label="Descripción" help="Qué hace y cuándo usarla: Claude la lee para decidir si la carga.">
              <textarea
                className={`${inputClass} resize-y`}
                rows={2}
                value={values.description}
                onChange={(e) => update({ description: e.target.value })}
              />
            </Field>
          </Card>
          <Card
            title="Instrucciones"
            help={
              <>
                El contenido de <code>SKILL.md</code>.
              </>
            }
          >
            <Field label="Instrucciones (cuerpo)">
              <CodeTextarea
                ariaLabel="Instrucciones de la skill"
                value={values.body}
                onChange={(body) => update({ body })}
                className="min-h-[300px]"
              />
            </Field>
          </Card>
          {skill && !skill.onlySkillMd && (
            <p className="text-[11px] text-dim">
              No se puede borrar desde aquí: la carpeta tiene más archivos que <code>SKILL.md</code>. Bórrala a mano si
              quieres.
            </p>
          )}
          <ErrorList errors={errors} />
        </div>
      </div>
      <SaveBar
        dirty={dirty}
        disabled={!dirty}
        saveLabel={isNew ? 'Crear…' : 'Guardar…'}
        onSave={() => void save()}
        hint={
          skill?.onlySkillMd ? (
            <button type="button" className={smallButton} onClick={() => void remove()}>
              Borrar skill…
            </button>
          ) : undefined
        }
        onDiscard={
          isNew
            ? onCancelNew
            : () => {
                setValues(initial)
                setErrors([])
              }
        }
      />
    </>
  )
}
