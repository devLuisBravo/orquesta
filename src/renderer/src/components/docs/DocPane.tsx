import { useEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_DOCS_FONT,
  DOCS_FONT_SIZE_MAX,
  DOCS_FONT_SIZE_MIN,
  DOCS_FONT_STACKS,
  DOCS_WIDTH_CH,
  docDirOf,
  openTaskCount
} from '@shared/docs'
import type { DocsFont, DocsFontFamily, DocsFontWidth, DocsRootInfo } from '@shared/docs'
import { lineDiff } from '@shared/lineDiff'
import { errorMessage, getApi } from '@renderer/lib/api'
import { docText, isDirty, linesLost, shouldAutosave } from '@renderer/lib/docs/editor'
import { offsetOfLine, renderDocMarkdown } from '@renderer/lib/docs/markdown'
import { docsFiles } from '@renderer/lib/docs/tree'
import { agoText } from '@renderer/lib/machines'
import { useStore } from '@renderer/state/store'
import { docTitle, rootId, useDocsStore, useOpenRoot } from '@renderer/state/docsStore'
import { Popover } from '../Popover'
import { ChangeDiff } from '../settings/SavePreviewDialog'
import { Button } from '../ui/Button'
import { DocReader, sanitizeDocHtml } from './DocReader'
import { useDocsMachines } from './DocsSidebar'

const AUTOSAVE_MS = 1000

const FAMILY_LABEL: Record<DocsFontFamily, string> = { sans: 'Sans', serif: 'Serif', mono: 'Mono' }
const WIDTH_LABEL: Record<DocsFontWidth, string> = { narrow: 'Estrecho', medium: 'Medio', full: 'Completo' }

export function useDocsFont(): DocsFont {
  return useStore((s) => s.clientPrefs.docsFont) ?? DEFAULT_DOCS_FONT
}

/** Estilo de la columna de lectura y edición según el tipo de letra elegido. */
export function fontStyle(font: DocsFont): React.CSSProperties {
  const width = DOCS_WIDTH_CH[font.width]
  return {
    fontFamily: DOCS_FONT_STACKS[font.family],
    fontSize: `${font.size}px`,
    maxWidth: width === null ? 'none' : `${width}ch`
  }
}

function FontPopover(): React.JSX.Element {
  const font = useDocsFont()
  const update = useStore((s) => s.updateClientPrefs)
  const set = (patch: Partial<DocsFont>): void => update({ docsFont: { ...font, ...patch } })
  return (
    <Popover trigger={<span className="text-[13px] font-semibold">Aa</span>} triggerTitle="Tipo de letra" label="Tipo de letra" triggerClassName="ui-icon-btn" triggerAriaLabel="Tipo de letra">
      <div className="dx-font">
        <span>Letra</span>
        <div className="dx-seg" role="group" aria-label="Letra">
          {(Object.keys(FAMILY_LABEL) as DocsFontFamily[]).map((f) => (
            <button key={f} type="button" aria-pressed={font.family === f} onClick={() => set({ family: f })}>
              {FAMILY_LABEL[f]}
            </button>
          ))}
        </div>
        <span>Tamaño</span>
        <div className="flex items-center gap-2">
          <button type="button" className="ui-icon-btn" aria-label="Más pequeña" disabled={font.size <= DOCS_FONT_SIZE_MIN} onClick={() => set({ size: font.size - 1 })}>
            −
          </button>
          <span className="tabular-nums">{font.size} px</span>
          <button type="button" className="ui-icon-btn" aria-label="Más grande" disabled={font.size >= DOCS_FONT_SIZE_MAX} onClick={() => set({ size: font.size + 1 })}>
            +
          </button>
        </div>
        <span>Ancho</span>
        <div className="dx-seg" role="group" aria-label="Ancho">
          {(Object.keys(WIDTH_LABEL) as DocsFontWidth[]).map((w) => (
            <button key={w} type="button" aria-pressed={font.width === w} onClick={() => set({ width: w })}>
              {WIDTH_LABEL[w]}
            </button>
          ))}
        </div>
      </div>
    </Popover>
  )
}

/** Ruta de la cabecera: dueño › carpeta › subcarpetas › archivo. */
function DocPath({ root, rel, machineName }: { root: DocsRootInfo; rel: string | null; machineName: string | null }): React.JSX.Element {
  const parts = rel ? rel.split('/') : []
  // La carpeta del equipo va tras el nombre de su máquina (no «Este equipo»).
  const owner = root.level.kind === 'machine' ? 'Carpeta del equipo' : root.name
  return (
    <nav className="dx-path" aria-label="Ruta">
      {machineName && (
        <>
          <span>{machineName}</span>
          <span className="dx-sep">›</span>
        </>
      )}
      <span>{owner}</span>
      {root.dirLabel && (
        <>
          <span className="dx-sep">·</span>
          <span className="font-mono text-[12px]">{root.dirLabel}</span>
        </>
      )}
      {parts.map((p, i) => (
        <span key={i} className="contents">
          <span className="dx-sep">›</span>
          {i === parts.length - 1 ? <b>{p}</b> : <span>{p}</span>}
        </span>
      ))}
    </nav>
  )
}

function MoreMenu({ local, root }: { local: boolean; root: DocsRootInfo }): React.JSX.Element {
  const open = useDocsStore((s) => s.open)
  const editor = useDocsStore((s) => s.editor)
  const setNotice = useDocsStore((s) => s.setNotice)
  if (!open || !editor) return <span />
  const run = (close: () => void, fn: () => Promise<unknown>): void => {
    close()
    fn().catch((err: unknown) => setNotice(errorMessage(err)))
  }
  const text = docText(editor)
  return (
    <Popover trigger={<span aria-hidden="true">⋯</span>} triggerTitle="Más" label="Más" triggerClassName="ui-icon-btn" triggerAriaLabel="Más" panelClassName="w-60 p-1">
      {(close) => (
        <div className="dx-menu static flex flex-col" role="menu">
          {local && (
            <button type="button" role="menuitem" onClick={() => run(close, () => getApi().docs.showInFolder(open.machineId, open.level, open.rel))}>
              Mostrar en la carpeta
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              run(close, async () => {
                const saved = await getApi().docs.saveCopy(docTitle(open.rel), text)
                if (saved) setNotice(`Copia guardada: ${saved}`)
              })
            }
          >
            Guardar una copia…
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              run(close, async () => {
                await getApi().clipboard.writeText(text)
                setNotice('Markdown copiado.')
              })
            }
          >
            Copiar Markdown
          </button>
          {local && root.hasObsidian && (
            <button type="button" role="menuitem" onClick={() => run(close, () => getApi().docs.openObsidian(open.machineId, open.level))}>
              Abrir en Obsidian
            </button>
          )}
        </div>
      )}
    </Popover>
  )
}

/** Cabecera de conflicto, de archivo borrado o de «cambió en disco». */
function StatusBanner(): React.JSX.Element | null {
  const editor = useDocsStore((s) => s.editor)
  const resolveKeepMine = useDocsStore((s) => s.resolveKeepMine)
  const resolveUseDisk = useDocsStore((s) => s.resolveUseDisk)
  const saveAgain = useDocsStore((s) => s.saveAgain)
  const setNotice = useDocsStore((s) => s.setNotice)
  const askConfirm = useStore((s) => s.askConfirm)
  const [showDiff, setShowDiff] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  if (!editor) return null

  if (editor.status === 'conflict' && editor.disk) {
    const disk = editor.disk
    return (
      <div className="flex flex-col gap-2">
        <div className="dx-banner dx-banner--needs" role="alert">
          <p>Este archivo cambió en disco mientras lo editabas.</p>
          <Button size="sm" onClick={() => setShowDiff((v) => !v)} aria-expanded={showDiff}>
            {showDiff ? 'Ocultar cambios' : 'Ver cambios'}
          </Button>
          <Button
            size="sm"
            onClick={() =>
              void (async () => {
                const n = linesLost(editor)
                const ok = await askConfirm({
                  title: 'Quedarme con lo mío',
                  message: `Se perderán los cambios del disco: ${n} ${n === 1 ? 'línea' : 'líneas'}.`,
                  confirmLabel: 'Quedarme con lo mío',
                  danger: true
                })
                if (ok) resolveKeepMine()
              })()
            }
          >
            Quedarme con lo mío
          </Button>
          <Button
            size="sm"
            onClick={() =>
              void (async () => {
                await getApi().clipboard.writeText(docText(editor)).catch(() => undefined)
                resolveUseDisk()
                setNotice('Tu borrador está en el portapapeles.')
              })()
            }
          >
            Usar el del disco
          </Button>
        </div>
        {showDiff && (
          <ChangeDiff change={{ relPath: disk.rel, action: 'modify', before: editor.base.content, after: disk.content, diff: lineDiff(editor.base.content, disk.content) }} />
        )}
      </div>
    )
  }
  if (editor.status === 'missing') {
    return (
      <div className="dx-banner dx-banner--needs" role="alert">
        <p>Este archivo ya no está.</p>
        <Button size="sm" onClick={() => void saveAgain()}>
          Guardar de nuevo
        </Button>
      </div>
    )
  }
  if (editor.changedAt !== null && now - editor.changedAt < 60 * 60 * 1000) {
    return <p className="dx-status">cambió en disco {agoText(editor.changedAt, now)}</p>
  }
  return null
}

/** Editor: textarea con la letra de lectura; guardado automático 1 s después de dejar de escribir, y Ctrl+S. */
function DocEditor({ style }: { style: React.CSSProperties }): React.JSX.Element | null {
  const editor = useDocsStore((s) => s.editor)
  const cursorLine = useDocsStore((s) => s.cursorLine)
  const edit = useDocsStore((s) => s.edit)
  const save = useDocsStore((s) => s.save)
  const ref = useRef<HTMLTextAreaElement>(null)
  const text = editor ? docText(editor) : ''

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    if (cursorLine !== null) {
      const at = offsetOfLine(el.value, cursorLine)
      el.setSelectionRange(at, at)
      // Que la línea quede a la vista.
      const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 24
      el.closest('.dx-scroll')?.scrollTo({ top: Math.max(0, cursorLine * lineHeight - 120) })
    }
  }, [cursorLine])

  useEffect(() => {
    if (!editor || !shouldAutosave(editor)) return
    const t = setTimeout(() => void save(), AUTOSAVE_MS)
    return () => clearTimeout(t)
  }, [editor, save])

  if (!editor) return null
  return (
    <textarea
      ref={ref}
      aria-label="Editar nota"
      className="dx-editor"
      style={style}
      spellCheck
      value={text}
      onChange={(e) => edit(e.target.value)}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault()
          void save()
        }
      }}
    />
  )
}

/** Centro de Docs: la cabecera de la nota, sus avisos y la columna de lectura o edición. */
export function DocPane(): React.JSX.Element {
  const machines = useDocsMachines()
  const open = useDocsStore((s) => s.open)
  const editor = useDocsStore((s) => s.editor)
  const mode = useDocsStore((s) => s.mode)
  const notice = useDocsStore((s) => s.notice)
  const selectedRoot = useDocsStore((s) => s.selectedRoot)
  const setMode = useDocsStore((s) => s.setMode)
  const setNotice = useDocsStore((s) => s.setNotice)
  const toggleTask = useDocsStore((s) => s.toggleTask)
  const openDocAction = useDocsStore((s) => s.openDoc)
  const create = useDocsStore((s) => s.create)
  const createRoot = useDocsStore((s) => s.createRoot)
  const askConfirm = useStore((s) => s.askConfirm)
  const root = useOpenRoot()
  const font = useDocsFont()
  const htmlRef = useRef<(() => string) | null>(null)
  const machineId = open?.machineId ?? selectedRoot?.machineId ?? null
  const machine = machines.find((m) => m.machineId === machineId) ?? null
  const tree = useDocsStore((s) => (open ? s.trees[rootId(open.machineId, open.key)] : undefined))
  const files = useMemo(() => (tree ? docsFiles(tree.entries) : []), [tree])
  const [exporting, setExporting] = useState(false)
  const text = editor ? docText(editor) : ''
  const tasksOpen = useMemo(() => openTaskCount(text), [text])
  const style = fontStyle(font)

  // El arrastre necesita el archivo listo antes del `dragstart`.
  useEffect(() => {
    if (!open || !editor?.base.exists) return
    void getApi().docs.dragPrepare(open.machineId, open.level, open.rel).catch(() => undefined)
  }, [open, editor?.base.exists, editor?.base.hash])

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 6000)
    return () => clearTimeout(t)
  }, [notice, setNotice])

  if (!root || !machineId) {
    return (
      <main className="dx-main">
        <div className="dx-empty">
          <h2>Docs</h2>
          <p>Elige un repo, un space o una carpeta a la izquierda.</p>
          {notice && <p role="status">{notice}</p>}
        </div>
      </main>
    )
  }

  const machineName = machine?.name ?? null
  const local = machine?.isLocal ?? false

  if (!open || !editor) {
    return (
      <main className="dx-main">
        <header className="dx-head">
          <DocPath root={root} rel={null} machineName={machineName} />
        </header>
        <div className="dx-empty">
          {!root.exists && root.dirLabel !== null ? (
            <>
              <h2>{root.level.kind === 'repo' ? 'Este repo' : root.level.kind === 'space' ? 'Este space' : 'Este nivel'} aún no tiene {root.dirLabel}</h2>
              {root.level.kind === 'repo' || root.level.kind === 'space' ? (
                <Button variant="primary" onClick={() => void createRoot(machineId, root.level)}>
                  Crear {root.dirLabel}
                </Button>
              ) : (
                <p>Esa carpeta ya no existe.</p>
              )}
            </>
          ) : (
            <>
              <p>Elige una nota a la izquierda o crea una con «+ Nueva nota».</p>
            </>
          )}
          {notice && <p role="status">{notice}</p>}
        </div>
      </main>
    )
  }

  const dirty = isDirty(editor)
  const saving = editor.status === 'saving'
  const statusText = saving ? 'Guardando…' : dirty ? 'Sin guardar' : editor.base.exists ? 'Guardado' : ''

  async function exportPdf(): Promise<void> {
    if (!open || !editor) return
    setExporting(true)
    try {
      const html =
        mode === 'read' && htmlRef.current
          ? htmlRef.current()
          : sanitizeDocHtml(renderDocMarkdown(docText(editor), { rel: open.rel, files }).html)
      const saved = await getApi().docs.exportPdf({ title: docTitle(open.rel), html, font })
      if (saved) setNotice(`PDF guardado: ${saved}`)
    } catch (err) {
      setNotice(errorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  return (
    <main className="dx-main">
      <header className="dx-head">
        <DocPath root={root} rel={open.rel} machineName={machineName} />
        <div className="dx-tools">
          <div className="dx-seg" role="group" aria-label="Modo">
            <button type="button" aria-pressed={mode === 'read'} onClick={() => setMode('read')}>
              Leer
            </button>
            <button type="button" aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>
              Editar
            </button>
          </div>
          {tasksOpen > 0 && (
            <span className="dx-count">
              {tasksOpen} {tasksOpen === 1 ? 'tarea abierta' : 'tareas abiertas'}
            </span>
          )}
          <span className="dx-status" aria-live="polite">
            {statusText}
          </span>
          <span className="dx-spacer" />
          <Button size="sm" disabled={exporting} onClick={() => void exportPdf()}>
            {exporting ? 'Exportando…' : 'Exportar PDF'}
          </Button>
          {editor.base.exists && (
            <span
              className="dx-drag"
              draggable
              role="img"
              aria-label="Arrastrar el archivo"
              title="Arrastra para mandar el archivo"
              onDragStart={(e) => {
                e.preventDefault()
                void getApi().docs.dragStart()
              }}
            >
              ⠿ Arrastrar
            </span>
          )}
          <FontPopover />
          <MoreMenu local={local} root={root} />
        </div>
        <StatusBanner />
        {notice && (
          <p className="dx-status" role="status">
            {notice}
          </p>
        )}
      </header>
      <div className="dx-scroll">
        <div className="dx-column" style={{ maxWidth: style.maxWidth === 'none' ? undefined : `calc(${String(style.maxWidth)} + 64px)` }}>
          {mode === 'read' ? (
            <DocReader
              machineId={open.machineId}
              level={open.level}
              levelKey={open.key}
              rel={open.rel}
              text={text}
              files={files}
              tasksLocked={dirty || editor.status !== 'idle'}
              version={editor.base.mtimeMs}
              htmlRef={htmlRef}
              style={{ fontFamily: style.fontFamily, fontSize: style.fontSize }}
              onToggleTask={(i) => void toggleTask(i)}
              onOpenDoc={(rel, heading) => {
                void openDocAction(open.machineId, open.level, rel).then(() => {
                  if (heading) requestAnimationFrame(() => document.getElementById(heading)?.scrollIntoView())
                })
              }}
              onCreateMissing={(name) => {
                const leaf = name.replace(/\.md$/i, '').split('/').pop() ?? name
                const dir = docDirOf(open.rel)
                void askConfirm({
                  title: 'Crear nota',
                  message: `«${leaf}» no existe. Se creará en ${dir === '' ? 'la raíz de los docs' : dir}.`,
                  confirmLabel: 'Crear nota'
                }).then((ok) => (ok ? create(open.machineId, open.level, dir, leaf, 'note') : null))
              }}
              onEditAt={(line) => setMode('edit', line)}
            />
          ) : (
            <DocEditor style={{ fontFamily: style.fontFamily, fontSize: style.fontSize }} />
          )}
        </div>
      </div>
    </main>
  )
}
