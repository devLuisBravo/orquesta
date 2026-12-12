import { useEffect, useState } from 'react'
import type { CascadeView, ConfigLevel } from '@shared/cascade'
import type { ConfigFileSnapshot, ConfigOverview, SkillSummary } from '@shared/config'
import { SKILL_TEMPLATE } from '@shared/config'
import {
  inheritedIn,
  inheritedKey,
  inheritedLabel,
  inheritedState,
  inheritedTip
} from '@renderer/lib/settings/inherited'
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
import { Block } from '../appSettings/parts'
import { Tooltip } from '../ui/Tooltip'
import { CodeTextarea } from './CodeTextarea'
import { InheritedFilePanel } from './Inherited'
import { ItemList, type ListItem } from './ItemList'
import { RawFileEditor } from './RawFileEditor'
import { useConfigFile } from './useConfigFile'
import {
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

type Selection = { kind: 'dir'; dir: string } | { kind: 'new' } | { kind: 'inherited'; key: string } | null

const SKILLS_TIP: Record<ConfigLevel['kind'], string> = {
  repo: 'Instrucciones que Claude carga cuando hacen falta: una carpeta por skill, con su SKILL.md.',
  space: 'Skills para todos los repos de este space: una carpeta por skill, con su SKILL.md. Un repo con una del mismo nombre usa la suya.',
  machine: 'Skills para todos los agentes de esta máquina: una carpeta por skill, con su SKILL.md. Un space o un repo con una del mismo nombre usa la suya.'
}

export function SkillsSection({
  level,
  overview,
  cascade
}: {
  level: ConfigLevel
  overview: ConfigOverview
  cascade: CascadeView | null
}): React.JSX.Element {
  const [selected, setSelected] = useState<Selection>(null)
  const skills = overview.skills
  const inherited = inheritedIn(cascade, 'skills')
  const takenDirs = skills.map((s) => s.dir)
  const current = selected?.kind === 'dir' ? skills.find((s) => s.dir === selected.dir) : undefined
  const currentInherited =
    selected?.kind === 'inherited' ? inherited.find((i) => inheritedKey(i) === selected.key) : undefined
  const items: ListItem[] = [
    ...skills.map((s) => ({
      id: s.dir,
      title: s.name ?? s.dir,
      detail: s.error ?? s.description ?? s.relPath,
      error: s.error !== null
    })),
    ...inherited.map((i) => ({
      id: inheritedKey(i),
      title: i.skill.name ?? i.skill.dir,
      detail: inheritedState(i) === 'optedOut' ? 'no se usa aquí' : inheritedLabel(i),
      inherited: { tip: inheritedTip(i, level.kind), struck: inheritedState(i) !== 'used' }
    }))
  ]

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title="Skills"
        tip={SKILLS_TIP[level.kind]}
        subtitle={<span className="font-mono">.claude/skills/&lt;nombre&gt;/SKILL.md</span>}
      >
        <button type="button" className={smallButton} onClick={() => setSelected({ kind: 'new' })}>
          <span className="flex items-center gap-1">
            <PlusIcon className="h-3 w-3" /> Nueva skill
          </span>
        </button>
      </SectionHeader>
      {/* Ancha: lista a la izquierda y editor; estrecha (p. ej. a 1100 px): lista encima y editor a todo el ancho. */}
      <div className="@container flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col @2xl:flex-row">
          <ItemList
            label={level.kind === 'repo' ? 'Skills del proyecto' : 'Skills de este nivel'}
            empty="Aún no hay skills."
            selected={current?.dir ?? (currentInherited ? inheritedKey(currentInherited) : null)}
            onSelect={(id) =>
              setSelected(skills.some((s) => s.dir === id) ? { kind: 'dir', dir: id } : { kind: 'inherited', key: id })
            }
            items={items}
          />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {selected?.kind === 'new' ? (
              <SkillForm
                key="new"
                level={level}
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
                level={level}
                skill={current}
                takenDirs={takenDirs}
                onSaved={(dir) => setSelected({ kind: 'dir', dir })}
                onDeleted={() => setSelected(null)}
              />
            ) : currentInherited ? (
              <InheritedFilePanel
                key={inheritedKey(currentInherited)}
                item={currentInherited}
                level={level}
                onCopied={(dir) => setSelected({ kind: 'dir', dir })}
              />
            ) : (
              <p className="px-6 py-6 text-dim">Elige una skill de la lista o crea una nueva.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

interface SkillEditorProps {
  level: ConfigLevel
  skill: SkillSummary
  takenDirs: string[]
  onSaved(dir: string): void
  onDeleted(): void
}

function SkillEditor(props: SkillEditorProps): React.JSX.Element {
  const [mode, setMode] = useState<ViewMode>('form')
  const { level, skill } = props
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-end gap-2 px-6 pt-4">
        <Segmented label="Vista" value={mode} onChange={setMode} options={VIEW_MODES} />
      </div>
      <div className={mode === 'form' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <SkillFileForm {...props} />
      </div>
      <div className={mode === 'raw' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <RawFileEditor level={level} fileRef={{ kind: 'skill', dir: skill.dir }} />
      </div>
    </div>
  )
}

function SkillFileForm(props: SkillEditorProps): React.JSX.Element {
  const state = useConfigFile(props.level, { kind: 'skill', dir: props.skill.dir })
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
  level,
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
  level: ConfigLevel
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
      level,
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
      level,
      { kind: 'delete', ref: { kind: 'skill', dir: skill.dir } },
      { title: `Borrar la skill ${skill.dir}`, confirmLabel: 'Borrar', danger: true }
    )
    if (outcome === 'applied') onDeleted?.()
  }

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="flex max-w-3xl flex-col gap-4">
          {isNew && <Notice>Skill nueva: el nombre es también la carpeta. Guarda para crearla.</Notice>}
          <Block title="Skill" tip="Nombre, carpeta y cuándo la carga Claude.">
            <Field
              label="Nombre"
              tip="Minúsculas, números y guiones. Es también el nombre de su carpeta."
              help={
                <>
                  Carpeta: <span className="font-mono">.claude/skills/{values.name.trim() || '…'}/</span>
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
            <Field label="Descripción" tip="Qué hace y cuándo usarla: Claude la lee para decidir si la carga.">
              <textarea
                className={`${inputClass} resize-y`}
                rows={2}
                value={values.description}
                onChange={(e) => update({ description: e.target.value })}
              />
            </Field>
          </Block>
          <Block
            title="Instrucciones"
            tip={
              <>
                El contenido de <span className="font-mono">SKILL.md</span> (el cuerpo, tras el frontmatter).
              </>
            }
          >
            <CodeTextarea
              ariaLabel="Instrucciones de la skill"
              value={values.body}
              onChange={(body) => update({ body })}
              className="min-h-[300px]"
            />
          </Block>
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
          ) : skill ? (
            // Su carpeta tiene más archivos: no se borra desde aquí (el botón, desactivado, dice por qué).
            <Tooltip
              content={
                <>
                  No se puede borrar desde aquí: la carpeta tiene más archivos que{' '}
                  <span className="font-mono">SKILL.md</span>. Bórrala a mano si quieres.
                </>
              }
            >
              <span className="inline-flex">
                <button type="button" className={smallButton} disabled>
                  Borrar skill…
                </button>
              </span>
            </Tooltip>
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
