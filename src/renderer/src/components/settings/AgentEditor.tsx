import { useEffect, useState } from 'react'
import type { ConfigLevel } from '@shared/cascade'
import type { ConfigFileRef, ConfigFileSnapshot, JsonValue } from '@shared/config'
import { KNOWN_TOOLS, SUBAGENT_FRONTMATTER_COLORS, SUBAGENT_MEMORY_SCOPES } from '@shared/config'
import {
  agentFileFor,
  agentFormFromData,
  buildAgentFrontmatter,
  GROK_AGENT_FORM_KEYS,
  sameValues,
  validateAgentForm,
  type AgentFormValues
} from '@renderer/lib/settings/agentForm'
import { bodyForFile, parseMarkdownDoc } from '@renderer/lib/settings/frontmatter'
import type { EditorTextMeta } from '@renderer/lib/settings/text'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { Block, Switch } from '../appSettings/parts'
import { CodeTextarea } from './CodeTextarea'
import { RawFileEditor } from './RawFileEditor'
import { useConfigFile } from './useConfigFile'
import {
  EffortSelect,
  ErrorList,
  ExternalChangeBanner,
  Field,
  FieldGroup,
  inputClass,
  Loading,
  ModelPicker,
  Notice,
  SaveBar,
  Segmented,
  smallButton,
  VIEW_MODES,
  type ViewMode
} from './ui'

export interface AgentTemplate {
  frontmatter: Readonly<Record<string, JsonValue>>
  body: string
}

interface AgentEditorProps {
  level: ConfigLevel
  /** Archivo existente (sin `.md`); null = nuevo desde `template`. */
  file: string | null
  template?: AgentTemplate
  /** El archivo no se elige (orquestador). */
  fixedFile?: string
  /** Archivos de agentes que ya existen (para no pisar uno al crear o renombrar). */
  takenFiles: string[]
  /** Se guardó con este archivo (nuevo o renombrado). */
  onSaved?(file: string): void
  /** Permite borrar; se llama tras borrar. */
  onDeleted?(): void
  /** Al crear: cancelar. */
  onCancelNew?(): void
  /**
   * Rellena el formulario con nombre, descripción, modelo e instrucciones de esta plantilla, sobre lo que
   * haya en el archivo (el resto de campos se conserva). Se guarda con el flujo de siempre (diff).
   */
  prefill?: AgentTemplate
  /** De quién es el subagente: Claude (`.claude/agents`, por defecto) o Grok (`.grok/agents`: nombre, descripción, modelo). */
  flavor?: AgentFlavor
}

export type AgentFlavor = 'claude' | 'grok'

const AGENT_DIRS: Record<AgentFlavor, string> = { claude: '.claude/agents', grok: '.grok/agents' }

function agentRef(flavor: AgentFlavor, file: string): ConfigFileRef {
  return flavor === 'grok' ? { kind: 'grokAgent', file } : { kind: 'agent', file }
}

const NEW_META: EditorTextMeta = { eol: '\n', bom: false }

function withPrefill(values: AgentFormValues, prefill: AgentTemplate | undefined): AgentFormValues {
  if (!prefill) return values
  const filled = agentFormFromData({ ...prefill.frontmatter } as Record<string, unknown>, prefill.body)
  return { ...values, name: filled.name, description: filled.description, model: filled.model, body: filled.body }
}

/** Editor de un subagente: formulario del frontmatter + cuerpo, o la vista cruda del archivo. */
export function AgentEditor(props: AgentEditorProps): React.JSX.Element {
  const [mode, setMode] = useState<ViewMode>('form')
  const { file, template } = props

  if (file === null) {
    const data = { ...(template?.frontmatter ?? {}) } as Record<string, unknown>
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <AgentForm
          {...props}
          currentFile={null}
          original={{}}
          initialValues={agentFormFromData(data, template?.body ?? '')}
          meta={NEW_META}
          relPath={null}
        />
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-end gap-2 px-6 pt-4">
        <Segmented label="Vista" value={mode} onChange={setMode} options={VIEW_MODES} />
      </div>
      <div className={mode === 'form' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <AgentFileForm {...props} file={file} />
      </div>
      <div className={mode === 'raw' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <RawFileEditor level={props.level} fileRef={agentRef(props.flavor ?? 'claude', file)} />
      </div>
    </div>
  )
}

function AgentFileForm(props: AgentEditorProps & { file: string }): React.JSX.Element {
  const state = useConfigFile(props.level, agentRef(props.flavor ?? 'claude', props.file))
  if (!state.snap) return <Loading error={state.error} />
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {state.external && <ExternalChangeBanner onReload={() => void state.reload()} onKeep={state.keepMine} />}
      <ParsedAgentForm key={state.version} {...props} snap={state.snap} onDirty={state.setDirty} onReload={state.reload} />
    </div>
  )
}

function ParsedAgentForm(
  props: AgentEditorProps & {
    file: string
    snap: ConfigFileSnapshot
    onDirty(dirty: boolean): void
    onReload(): Promise<void>
  }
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
        <Notice tone="error">
          {doc.error} Corrígelo en la vista «JSON / texto crudo» para usar el formulario.
        </Notice>
      </div>
    )
  }
  return (
    <AgentForm
      {...props}
      currentFile={props.file}
      original={doc.data}
      initialValues={agentFormFromData(doc.data, doc.body)}
      meta={doc.meta}
      relPath={props.snap.relPath}
    />
  )
}

function AgentForm({
  level,
  fixedFile,
  takenFiles,
  currentFile,
  original,
  initialValues,
  meta,
  relPath,
  onSaved,
  onDeleted,
  onCancelNew,
  onDirty,
  onReload,
  prefill,
  flavor = 'claude'
}: AgentEditorProps & {
  currentFile: string | null
  original: Record<string, unknown>
  initialValues: AgentFormValues
  meta: EditorTextMeta
  relPath: string | null
  onDirty?(dirty: boolean): void
  onReload?(): Promise<void>
}): React.JSX.Element {
  const requestSave = useSettingsStore((s) => s.requestSave)
  const grok = flavor === 'grok'
  const dir = AGENT_DIRS[flavor]
  const isNew = currentFile === null
  const [initial] = useState(initialValues)
  const [values, setValues] = useState(() => withPrefill(initialValues, prefill))
  const [fileName, setFileName] = useState(currentFile ?? fixedFile ?? agentFileFor(initialValues.name))
  const [fileTouched, setFileTouched] = useState(!isNew)
  const [errors, setErrors] = useState<string[]>([])
  const file = fixedFile ?? (fileTouched ? fileName : agentFileFor(values.name))
  const dirty = isNew || !sameValues(initial, values) || file !== currentFile

  useEffect(() => onDirty?.(dirty), [dirty, onDirty])

  function update(patch: Partial<AgentFormValues>): void {
    setValues((v) => ({ ...v, ...patch }))
  }

  function toggleTool(tool: string, on: boolean): void {
    setValues((v) => ({
      ...v,
      knownTools: on ? [...v.knownTools.filter((t) => t !== tool), tool] : v.knownTools.filter((t) => t !== tool)
    }))
  }

  async function save(): Promise<void> {
    const problems = validateAgentForm(values, { file, takenFiles, currentFile })
    setErrors(problems)
    if (problems.length > 0) return
    const renamed = currentFile !== null && currentFile !== file
    const outcome = await requestSave(
      level,
      {
        kind: grok ? 'grokAgentSave' : 'agentSave',
        file,
        ...(renamed ? { previousFile: currentFile } : {}),
        frontmatter: grok
          ? buildAgentFrontmatter(isNew ? null : initial, values, original, GROK_AGENT_FORM_KEYS)
          : buildAgentFrontmatter(isNew ? null : initial, values, original),
        body: bodyForFile(values.body, meta)
      },
      { title: isNew ? `Crear ${dir}/${file}.md` : `Guardar ${relPath ?? `${file}.md`}` }
    )
    if (outcome === 'applied' && (isNew || renamed)) onSaved?.(file)
    else if (outcome !== 'cancelled') await onReload?.()
  }

  async function remove(): Promise<void> {
    if (currentFile === null) return
    const outcome = await requestSave(
      level,
      { kind: 'delete', ref: grok ? { kind: 'grokAgent', file: currentFile } : { kind: 'agent', file: currentFile } },
      { title: `Borrar ${relPath ?? `${currentFile}.md`}`, confirmLabel: 'Borrar', danger: true }
    )
    if (outcome === 'applied') onDeleted?.()
  }

  const otherKnown = KNOWN_TOOLS as readonly string[]

  return (
    <>
      {/* `@container`: en un hueco estrecho (p. ej. a 1100 px), los campos van uno debajo de otro. */}
      <div className="@container min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="flex max-w-3xl flex-col gap-4">
          {isNew && <Notice>Agente nuevo: revisa los campos y guarda para crearlo.</Notice>}
          <Block title="Identidad" tip="Cómo se llama, dónde vive y cuándo se usa.">
            <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
              <Field
                label="Nombre"
                tip={
                  <>
                    Lo que usa <span className="font-mono">--agent</span> y el orquestador para llamarlo. Sin «:».
                  </>
                }
              >
                <input
                  className={inputClass}
                  value={values.name}
                  onChange={(e) => update({ name: e.target.value })}
                  autoFocus={isNew}
                />
              </Field>
              {fixedFile ? (
                <Field label="Archivo">
                  <input className={`${inputClass} font-mono`} value={`${dir}/${fixedFile}.md`} disabled />
                </Field>
              ) : (
                <Field
                  label="Archivo"
                  tip={isNew && !fileTouched ? 'Sale del nombre; puedes cambiarlo.' : 'Si lo cambias, el archivo se renombra.'}
                >
                  <div className="flex min-w-0 items-center gap-1">
                    <span className="shrink-0 font-mono text-dim">{dir}/</span>
                    <input
                      className={`${inputClass} min-w-0 font-mono`}
                      value={file}
                      onChange={(e) => {
                        setFileTouched(true)
                        setFileName(e.target.value)
                      }}
                    />
                    <span className="shrink-0 font-mono text-dim">.md</span>
                  </div>
                </Field>
              )}
            </div>
            <Field label="Descripción" tip="Cuándo debe usarlo el orquestador y para qué.">
              <textarea
                className={`${inputClass} resize-y`}
                rows={2}
                value={values.description}
                onChange={(e) => update({ description: e.target.value })}
              />
            </Field>
          </Block>
          {grok ? (
            <Block title="Modelo" tip="Vacío: el del agente que lo llama.">
              <Field label="Modelo">
                <input
                  className={`${inputClass} font-mono`}
                  value={values.model}
                  placeholder="Por defecto"
                  spellCheck={false}
                  onChange={(e) => update({ model: e.target.value })}
                />
              </Field>
            </Block>
          ) : (
            <Block title="Modelo y herramientas" tip="Con qué piensa y qué puede hacer.">
              <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
                <FieldGroup label="Modelo">
                  <ModelPicker
                    ariaLabel="Modelo"
                    value={values.model}
                    onChange={(model) => update({ model })}
                    defaultLabel="Sin definir (inherit)"
                  />
                </FieldGroup>
                <Field label="Esfuerzo">
                  <EffortSelect
                    value={values.effort}
                    onChange={(effort) => update({ effort })}
                    defaultLabel="Sin definir"
                  />
                </Field>
              </div>
              <FieldGroup label="Herramientas" tip="Ninguna marcada y sin otras = todas las herramientas.">
                <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                  {otherKnown.map((tool) => (
                    <label key={tool} className="flex items-center gap-1.5 text-muted">
                      <input
                        type="checkbox"
                        checked={values.knownTools.includes(tool)}
                        onChange={(e) => toggleTool(tool, e.target.checked)}
                      />
                      {tool}
                    </label>
                  ))}
                </div>
                <input
                  aria-label="Otras herramientas"
                  className={inputClass}
                  value={values.otherTools}
                  placeholder="Otras, separadas por comas (p. ej. mcp__github__search_code)"
                  onChange={(e) => update({ otherTools: e.target.value })}
                />
              </FieldGroup>
              <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2 @3xl:grid-cols-3">
                <Field label="Memoria">
                  <select className={inputClass} value={values.memory} onChange={(e) => update({ memory: e.target.value })}>
                    <option value="">Sin memoria</option>
                    {SUBAGENT_MEMORY_SCOPES.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Color">
                  <select className={inputClass} value={values.color} onChange={(e) => update({ color: e.target.value })}>
                    <option value="">Sin color</option>
                    {SUBAGENT_FRONTMATTER_COLORS.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </Field>
                <FieldGroup label="Opciones">
                  <div className="flex flex-col gap-2 py-0.5">
                    <Switch label="worktree (trabaja aislado)" checked={values.isolation} onChange={(isolation) => update({ isolation })}>
                      <span className="text-muted">worktree (trabaja aislado)</span>
                    </Switch>
                    <Switch label="en segundo plano" checked={values.background} onChange={(background) => update({ background })}>
                      <span className="text-muted">en segundo plano</span>
                    </Switch>
                  </div>
                </FieldGroup>
              </div>
            </Block>
          )}
          <Block title="Instrucciones" tip="El prompt de sistema del agente: el cuerpo del archivo.">
            <CodeTextarea
              ariaLabel="Instrucciones del agente"
              value={values.body}
              onChange={(body) => update({ body })}
              className="min-h-[260px]"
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
          onDeleted && !isNew ? (
            <button type="button" className={smallButton} onClick={() => void remove()}>
              Borrar agente…
            </button>
          ) : undefined
        }
        onDiscard={
          isNew
            ? onCancelNew
            : () => {
                setValues(initial)
                setFileName(currentFile ?? '')
                setFileTouched(true)
                setErrors([])
              }
        }
      />
    </>
  )
}
