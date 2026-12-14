// Lo heredado de los niveles de encima en las secciones de ajustes: un texto discreto de dónde sale (con la explicación
// en un tooltip), tachado si no se usa aquí, y sus acciones: «Cambiar solo aquí», «No usar aquí» y abrir su nivel.
import { useEffect, useState } from 'react'
import type { CascadeView, ConfigLevel, InheritedClaudeMd as InheritedClaudeMdInfo, InheritedItem } from '@shared/cascade'
import type { ConfigFileRef, ConfigFileSnapshot } from '@shared/config'
import { errorMessage, machineApi } from '@renderer/lib/api'
import {
  copyFileEdit,
  copyHereBlock,
  inheritedFileRef,
  inheritedLabel,
  inheritedState,
  inheritedTip,
  optOutAction,
  pendingApproval,
  type InheritedOf
} from '@renderer/lib/settings/inherited'
import { fromText } from '@renderer/lib/settings/levels'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { ChevronIcon, CopyIcon } from '../icons'
import { Tooltip } from '../ui/Tooltip'
import { ArrowLeftIcon, PauseIcon, PlayIcon } from './icons'
import { MarkdownPreview } from './MarkdownPreview'
import { buttonClass, cardClass, iconButton, Loading, Notice, smallButton } from './ui'

/** Abre en la vista otro nivel de la misma cascada (misma máquina, mismo repo de contexto y misma sección). */
export function openLevel(level: ConfigLevel): void {
  const s = useSettingsStore.getState()
  if (s.openFor) s.open({ ...s.openFor, level }, s.section)
}

/** «Abrir en el space self» / «Abrir en la máquina». */
function openTip(item: Pick<InheritedItem, 'from' | 'fromName'>): string {
  return `Abrir ${fromText(item.from, item.fromName).replace(/^de /, 'en ').replace(/^del /, 'en el ')}`
}

/** Texto discreto de dónde sale («heredado del space self»), «no se usa aquí» o «pendiente», con su explicación. */
export function InheritedNote({ item, level }: { item: InheritedItem; level: ConfigLevel }): React.JSX.Element {
  const state = inheritedState(item)
  const pending = state === 'used' && pendingApproval(item)
  const text = pending ? 'pendiente de aprobar' : state === 'optedOut' ? 'no se usa aquí' : inheritedLabel(item)
  return (
    <Tooltip content={inheritedTip(item, level.kind)}>
      <span className={`shrink-0 truncate text-[11px] ${pending ? 'text-warn' : 'text-dim'}`}>{text}</span>
    </Tooltip>
  )
}

/**
 * Acciones de un elemento heredado, en iconos (para filas de tabla: hooks y MCP): «Cambiar solo aquí» (si se puede),
 * «No usar aquí» / «Volver a usar» (en un space o un repo) y abrir su nivel.
 */
export function InheritedActions({
  item,
  level,
  onCopyHere
}: {
  item: InheritedItem
  level: ConfigLevel
  /** Sin él, no se ofrece copiar. */
  onCopyHere?: () => void
}): React.JSX.Element {
  const setOptOut = useSettingsStore((s) => s.setOptOut)
  const state = inheritedState(item)
  const action = optOutAction(item, level)
  const block = copyHereBlock(item)
  const copyTip = block ?? 'Cambiar solo aquí'
  return (
    <span className="flex shrink-0 gap-0.5">
      {onCopyHere && state !== 'overridden' && (
        <Tooltip content={copyTip}>
          <span className="inline-flex">
            <button
              type="button"
              aria-label={`Cambiar solo aquí: ${item.name}`}
              className={iconButton}
              disabled={block !== null}
              onClick={onCopyHere}
            >
              <CopyIcon className="size-3.5" />
            </button>
          </span>
        </Tooltip>
      )}
      {level.kind !== 'machine' && action.kind !== 'none' && (
        <Tooltip content={action.kind === 'off' ? 'No usar aquí (ni más abajo)' : 'Volver a usar aquí'}>
          <button
            type="button"
            aria-label={`${action.kind === 'off' ? 'No usar aquí' : 'Volver a usar'}: ${item.name}`}
            className={iconButton}
            onClick={() => void setOptOut(level, item.section, item.name, action.kind === 'off')}
          >
            {action.kind === 'off' ? <PauseIcon /> : <PlayIcon />}
          </button>
        </Tooltip>
      )}
      <Tooltip content={openTip(item)}>
        <button type="button" aria-label={openTip(item)} className={iconButton} onClick={() => openLevel(item.from)}>
          <ArrowLeftIcon className="size-3.5 rotate-180" />
        </button>
      </Tooltip>
    </span>
  )
}

/** Lee un archivo de otro nivel de la máquina de la vista abierta (null mientras carga). */
function useLevelFile(level: ConfigLevel, ref: ConfigFileRef): { snap: ConfigFileSnapshot | null; error: string | null } {
  const machineId = useSettingsStore((s) => s.openFor?.machineId ?? null)
  const changeTick = useSettingsStore((s) => s.changeTick)
  const key = JSON.stringify([level, ref])
  const [state, setState] = useState<{ snap: ConfigFileSnapshot | null; error: string | null }>({ snap: null, error: null })
  useEffect(() => {
    if (!machineId) return
    let cancelled = false
    const [lvl, r] = JSON.parse(key) as [ConfigLevel, ConfigFileRef]
    machineApi(machineId)
      .configLevels.read(lvl, r)
      .then((snap) => !cancelled && setState({ snap, error: null }))
      .catch((err: unknown) => !cancelled && setState({ snap: null, error: errorMessage(err) }))
    return () => {
      cancelled = true
    }
  }, [machineId, key, changeTick])
  return state
}

/**
 * Un agente o una skill heredados, elegidos en la lista: de dónde salen, sus acciones y el archivo (solo lectura). Se
 * editan en su nivel.
 */
export function InheritedFilePanel({
  item,
  level,
  onCopied
}: {
  item: InheritedOf<'agents'> | InheritedOf<'skills'>
  level: ConfigLevel
  /** Se copió aquí: el archivo o la carpeta nuevos de este nivel. */
  onCopied(id: string): void
}): React.JSX.Element {
  const requestSave = useSettingsStore((s) => s.requestSave)
  const setOptOut = useSettingsStore((s) => s.setOptOut)
  const ref = inheritedFileRef(item)
  const file = useLevelFile(item.from, ref)
  const state = inheritedState(item)
  const action = optOutAction(item, level)
  const block = copyHereBlock(item)
  const summary = item.section === 'agents' ? item.agent : item.skill
  const title = summary.name ?? (item.section === 'agents' ? item.agent.file : item.skill.dir)

  async function copyHere(): Promise<void> {
    if (!file.snap) return
    const outcome = await requestSave(level, copyFileEdit(item, file.snap.content), {
      title: `Copiar ${file.snap.relPath} a este nivel`,
      confirmLabel: 'Copiar'
    })
    if (outcome === 'applied') onCopied(item.section === 'agents' ? item.agent.file : item.skill.dir)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-5">
      <div className="flex max-w-3xl flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h3 className={`text-[13px] font-medium text-fg ${state === 'used' ? '' : 'line-through decoration-dim'}`}>
            {title}
          </h3>
          <InheritedNote item={item} level={level} />
          <span className="ml-auto flex flex-wrap gap-2">
            {state !== 'overridden' && (
              <Tooltip content={block ?? 'Copiar a este nivel'}>
                <span className="inline-flex">
                  <button
                    type="button"
                    className={smallButton}
                    disabled={block !== null || !file.snap}
                    onClick={() => void copyHere()}
                  >
                    Cambiar solo aquí
                  </button>
                </span>
              </Tooltip>
            )}
            {level.kind !== 'machine' && action.kind !== 'none' && (
              <Tooltip content={action.kind === 'off' ? 'No se usa aquí ni más abajo' : null}>
                <button
                  type="button"
                  className={smallButton}
                  onClick={() => void setOptOut(level, item.section, item.name, action.kind === 'off')}
                >
                  {action.kind === 'off' ? 'No usar aquí' : 'Volver a usar'}
                </button>
              </Tooltip>
            )}
            <button type="button" className={buttonClass.ghost} onClick={() => openLevel(item.from)}>
              {openTip(item)}
            </button>
          </span>
        </div>
        {summary.description && <p className="text-muted">{summary.description}</p>}
        {file.snap ? (
          <section aria-label={`Contenido de ${file.snap.relPath}`} className={`overflow-hidden ${cardClass}`}>
            <div className="border-b border-line/70 px-4 py-2 font-mono text-[11px] text-dim select-text">
              {file.snap.relPath} · solo lectura
            </div>
            <pre className="max-h-[60vh] overflow-auto px-4 py-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-muted select-text">
              {file.snap.content || ' '}
            </pre>
          </section>
        ) : file.error ? (
          <Notice tone="error">{file.error}</Notice>
        ) : (
          <Loading />
        )}
      </div>
    </div>
  )
}

/** Instrucciones heredadas: los `CLAUDE.md` o los `AGENTS.md` de encima. */
type InstructionsFile = 'CLAUDE.md' | 'AGENTS.md'

function instructionsRef(file: InstructionsFile): ConfigFileRef {
  return file === 'AGENTS.md' ? { kind: 'agentsMd' } : { kind: 'claudeMd', file: 'CLAUDE.md' }
}

/** Un CLAUDE.md (o AGENTS.md) de un nivel de encima, desplegado: su texto en vista previa. */
function InheritedClaudeMdPreview({
  info,
  fileName
}: {
  info: InheritedClaudeMdInfo
  fileName: InstructionsFile
}): React.JSX.Element {
  const file = useLevelFile(info.from, instructionsRef(fileName))
  return (
    <section aria-label={`${fileName} ${fromText(info.from, info.fromName)}`} className={`overflow-hidden ${cardClass}`}>
      <div className="flex items-center gap-2 border-b border-line/70 px-4 py-1.5 text-[11px] text-dim">
        <span className="min-w-0 flex-1 truncate">
          {fileName} {fromText(info.from, info.fromName)}
        </span>
        <button type="button" className="text-accent hover:underline" onClick={() => openLevel(info.from)}>
          Abrir
        </button>
      </div>
      <div className="max-h-64 overflow-y-auto px-4 py-2">
        {file.snap ? (
          file.snap.content.trim() ? (
            <MarkdownPreview text={file.snap.content} />
          ) : (
            <p className="py-1 text-dim">Vacío.</p>
          )
        ) : file.error ? (
          <p className="py-1 text-danger">{file.error}</p>
        ) : (
          <p className="py-1 text-dim">Cargando…</p>
        )}
      </div>
    </section>
  )
}

/** «máquina (12 líneas)» / «space self (30)». */
function claudeMdPart(info: InheritedClaudeMdInfo, first: boolean): string {
  const who = info.from.kind === 'machine' ? 'máquina' : `space ${info.fromName ?? ''}`.trim()
  return `${who} (${info.lines}${first ? (info.lines === 1 ? ' línea' : ' líneas') : ''})`
}

/**
 * Encima del editor de CLAUDE.md (o de AGENTS.md, con `file`), plegada: «Antes se lee: máquina (12 líneas) · space self
 * (30)». Al desplegarla, cada uno en vista previa. Nada si no hay ninguno.
 */
export function InheritedClaudeMd({
  cascade,
  file = 'CLAUDE.md'
}: {
  cascade: CascadeView | null
  file?: InstructionsFile
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const items = (file === 'AGENTS.md' ? cascade?.agentsMd : cascade?.claudeMd) ?? []
  if (items.length === 0) return null
  return (
    <div className="flex flex-col gap-2 px-6 pt-3">
      <Tooltip content="Mandan estos si dicen otra cosa.">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 self-start text-[11px] text-dim hover:text-fg"
        >
          <ChevronIcon className={`size-3 ${open ? 'rotate-90' : ''}`} />
          Antes se lee: {items.map((info, i) => claudeMdPart(info, i === 0)).join(' · ')}
        </button>
      </Tooltip>
      {open &&
        items.map((info) => <InheritedClaudeMdPreview key={JSON.stringify(info.from)} info={info} fileName={file} />)}
    </div>
  )
}
