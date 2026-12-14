import { useEffect, useMemo, useRef } from 'react'
import DOMPurify from 'dompurify'
import { docHrefKind } from '@shared/docs'
import type { DocsLevel } from '@shared/docs'
import { getApi, machineApi } from '@renderer/lib/api'
import { blockLine, renderDocMarkdown } from '@renderer/lib/docs/markdown'
import type { DocProperty } from '@renderer/lib/docs/markdown'

/**
 * Saneado de las notas: perfil HTML (sin SVG ni MathML), sin estilos, formularios, iframes ni objetos. Instancia
 * propia de DOMPurify (su gancho no toca `MarkdownPreview`): una `img` solo conserva un `src` `data:image/…`, que pone
 * la vista tras pedir el adjunto a main; nunca una URL externa (avisaría a un tercero de que se ha leído la nota).
 */
const purifier = DOMPurify(window)
purifier.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'IMG') {
    const src = node.getAttribute('src') ?? ''
    if (!/^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,/i.test(src)) node.removeAttribute('src')
  }
  if (node.tagName === 'A') {
    const href = node.getAttribute('href') ?? ''
    if (href !== '#' && docHrefKind(href) !== 'external' && docHrefKind(href) !== 'anchor') node.setAttribute('href', '#')
  }
})

const PURIFY = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'video', 'audio', 'source', 'picture', 'link', 'meta', 'base'],
  FORBID_ATTR: ['style', 'srcset']
}

export function sanitizeDocHtml(html: string): string {
  return purifier.sanitize(html, PURIFY)
}

/** Imágenes ya pedidas (`máquina\nnivel\nruta` → data URL). */
const assetCache = new Map<string, Promise<string | null>>()

function assetUrl(machineId: string, level: DocsLevel, levelKey: string, rel: string, version: number | null): Promise<string | null> {
  const key = `${machineId}\n${levelKey}\n${rel}\n${version ?? ''}`
  let cached = assetCache.get(key)
  if (!cached) {
    cached = machineApi(machineId)
      .docs.readAsset(level, rel)
      .then((a) => `data:${a.mime};base64,${a.base64}`)
      .catch(() => null)
    if (assetCache.size > 200) assetCache.clear()
    assetCache.set(key, cached)
  }
  return cached
}

export interface DocReaderProps {
  machineId: string
  level: DocsLevel
  levelKey: string
  rel: string
  text: string
  files: readonly string[]
  /** Hay un borrador: las casillas no se tocan aquí (se marcan en el editor). */
  tasksLocked: boolean
  version: number | null
  onToggleTask(index: number): void
  onOpenDoc(rel: string, heading: string | null): void
  onCreateMissing(name: string): void
  onEditAt(line: number): void
  /** Se llama con el HTML saneado (con las imágenes ya como `data:`) para el PDF. */
  htmlRef?: React.MutableRefObject<(() => string) | null>
  style?: React.CSSProperties
}

function Properties({ properties }: { properties: DocProperty[] }): React.JSX.Element {
  return (
    <details className="dx-props">
      <summary>Propiedades ({properties.length})</summary>
      <dl>
        {properties.map((p, i) => (
          <div key={i} className="contents">
            <dt>{p.key}</dt>
            <dd>{p.value}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

/** Lectura de una nota: Markdown saneado, casillas activas, enlaces dentro de la raíz y doble clic para editar. */
export function DocReader(props: DocReaderProps): React.JSX.Element {
  const { machineId, level, levelKey, rel, text, files, tasksLocked, version } = props
  const ref = useRef<HTMLDivElement>(null)
  const rendered = useMemo(() => renderDocMarkdown(text, { rel, files }), [text, rel, files])
  const html = useMemo(() => sanitizeDocHtml(rendered.html), [rendered])
  // Sin la misma cuenta de casillas que de tareas no se sabría qué línea tocar: se dejan quietas.
  const tasksUsable = !tasksLocked && rendered.renderedTasks === rendered.tasks.length

  useEffect(() => {
    const root = ref.current
    if (!root) return
    let alive = true
    for (const img of root.querySelectorAll<HTMLImageElement>('img[data-doc-asset]')) {
      const assetRel = img.dataset['docAsset']
      if (!assetRel) continue
      void assetUrl(machineId, level, levelKey, assetRel, version).then((url) => {
        if (alive && url) img.src = url
      })
    }
    return () => {
      alive = false
    }
  }, [html, machineId, level, levelKey, version])

  const { htmlRef } = props
  useEffect(() => {
    if (!htmlRef) return
    htmlRef.current = () => {
      const clone = ref.current?.cloneNode(true) as HTMLElement | undefined
      if (!clone) return html
      // Las imágenes que aún no han llegado no van.
      for (const img of clone.querySelectorAll('img:not([src])')) img.remove()
      return clone.innerHTML
    }
  })

  function taskIndexOf(target: HTMLElement): number | null {
    const box = target.closest<HTMLElement>('.doc-task')
    if (!box) return null
    const n = Number(box.dataset['task'])
    return Number.isInteger(n) ? n : null
  }

  function onClick(e: React.MouseEvent<HTMLDivElement>): void {
    const target = e.target as HTMLElement
    const task = taskIndexOf(target)
    if (task !== null) {
      e.preventDefault()
      if (tasksUsable) props.onToggleTask(task)
      return
    }
    const anchor = target.closest('a')
    if (!anchor) return
    e.preventDefault()
    const docTarget = anchor.dataset['docTarget']
    if (docTarget) {
      props.onOpenDoc(docTarget, anchor.dataset['docHeading'] ?? null)
      return
    }
    const missing = anchor.dataset['docMissing']
    if (missing) {
      props.onCreateMissing(missing)
      return
    }
    const href = anchor.getAttribute('href') ?? ''
    const kind = docHrefKind(href)
    if (kind === 'external') void getApi().shell.openExternal(href)
    else if (kind === 'anchor') ref.current?.querySelector(`[id="${CSS.escape(href.slice(1))}"]`)?.scrollIntoView()
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    if (e.key !== ' ' && e.key !== 'Enter') return
    const task = taskIndexOf(e.target as HTMLElement)
    if (task === null) return
    e.preventDefault()
    if (tasksUsable) props.onToggleTask(task)
  }

  function onDoubleClick(e: React.MouseEvent<HTMLDivElement>): void {
    const target = e.target as HTMLElement
    if (target.closest('a, .doc-task')) return
    const line = blockLine(target.closest<HTMLElement>('[data-line]')?.dataset['line'])
    if (line !== null) props.onEditAt(line)
  }

  return (
    <div style={props.style}>
      {rendered.properties && rendered.properties.length > 0 && <Properties properties={rendered.properties} />}
      <div
        ref={ref}
        className="dx-prose"
        data-tasks-locked={!tasksUsable}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onDoubleClick={onDoubleClick}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  )
}
