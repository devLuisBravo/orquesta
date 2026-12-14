import { IconButton } from './Button'
import { CloseSmall } from './UiIcons'

/**
 * Hoja lateral: panel flotante de cristal a la derecha de su vista, con cabecera fija (lo que va delante, p. ej. el
 * glifo del agente; título; subtítulo, p. ej. su dirección; y cerrar) y el cuerpo con secciones (`SheetSection`). La
 * vista decide dónde va (en Foco, la segunda columna de su rejilla) y cómo se cierra con Esc.
 */
export function Sheet({
  label,
  title,
  sub,
  lead,
  onClose,
  closeLabel = 'Cerrar hoja',
  children
}: {
  /** Nombre accesible de la hoja («Opciones de docs-sync»). */
  label: string
  title: string
  sub?: React.ReactNode
  lead?: React.ReactNode
  onClose: () => void
  closeLabel?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <aside className="ui-glass ui-sheet" aria-label={label}>
      <div className="ui-sheet-head">
        {lead}
        <div className="ui-sheet-titles">
          <h2>{title}</h2>
          {sub && <div className="ui-sheet-sub">{sub}</div>}
        </div>
        <IconButton label={closeLabel} tip="Cerrar" onClick={onClose}>
          <CloseSmall />
        </IconButton>
      </div>
      <div className="ui-sheet-body">{children}</div>
    </aside>
  )
}

/** Sección de una hoja: un bloque con fondo propio y, si lo lleva, un `<h3>` de título dentro. */
export function SheetSection({ className = '', children }: { className?: string; children: React.ReactNode }): React.JSX.Element {
  return <section className={className ? `ui-sheet-sec ${className}` : 'ui-sheet-sec'}>{children}</section>
}

/** Fila clave-valor de una sección: la clave en gris a la izquierda y el valor (o su control) a la derecha. */
export function SheetRow({ label, children }: { label: React.ReactNode; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="ui-sheet-row">
      <span className="ui-sheet-k">{label}</span>
      <span className="ui-sheet-v">{children}</span>
    </div>
  )
}

/** Nota pequeña y gris bajo una fila o una sección. */
export function SheetNote({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <p className="ui-sheet-note">{children}</p>
}

/** Resultado de una acción («Renombrado…») o, con `error`, su fallo en rojo. */
export function SheetMessage({ error = false, children }: { error?: boolean; children: React.ReactNode }): React.JSX.Element {
  return <p className={error ? 'ui-sheet-msg ui-sheet-msg--error' : 'ui-sheet-msg'}>{children}</p>
}

/** Fila de botones de una sección. */
export function SheetActions({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="ui-sheet-actions">{children}</div>
}
