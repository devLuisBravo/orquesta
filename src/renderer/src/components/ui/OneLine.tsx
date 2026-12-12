// Texto en una línea que, si no cabe, se corta con «…» y se ve entero en un tooltip.
import { useState } from 'react'
import type { TooltipSide } from '@renderer/lib/tooltip'
import { Tooltip } from './Tooltip'

/** ¿El texto no cabe entero en su caja? */
function overflows(element: HTMLElement): boolean {
  return element.scrollWidth > element.clientWidth + 1
}

/**
 * Una línea con «…» al final; si no cabe entera, su contenido completo (o `tip`) sale en un tooltip al pasar el
 * ratón. Para títulos, subtítulos y nombres que pueden ser largos.
 */
export function OneLine({
  children,
  tip,
  className = '',
  side
}: {
  children: React.ReactNode
  /** Lo que enseña el tooltip si se corta (por defecto, el mismo contenido). */
  tip?: React.ReactNode
  className?: string
  side?: TooltipSide
}): React.JSX.Element {
  const [cut, setCut] = useState(false)
  return (
    <Tooltip content={cut ? (tip ?? children) : null} side={side} maxWidth={420}>
      <div className={`min-w-0 truncate ${className}`} onMouseEnter={(event) => setCut(overflows(event.currentTarget))}>
        {children}
      </div>
    </Tooltip>
  )
}

/**
 * Una ruta en mono que, si no cabe, se corta por el principio («…\Temp\orquesta\repo»): el final es lo que la
 * distingue. Con el ratón encima, la ruta entera en un tooltip (siempre: el principio no se ve). `children` sustituye
 * al texto pintado (p. ej. con el final resaltado); el tooltip es siempre `path`.
 */
export function PathText({
  path,
  children,
  className = '',
  side
}: {
  path: string
  children?: React.ReactNode
  className?: string
  side?: TooltipSide
}): React.JSX.Element {
  return (
    <Tooltip content={<span className="font-mono text-[11px]">{path}</span>} side={side} maxWidth={480}>
      {/* `rtl` deja el «…» a la izquierda; el `<bdi>` mantiene la ruta de izquierda a derecha. */}
      <span dir="rtl" className={`block min-w-0 truncate text-left font-mono ${className}`}>
        <bdi dir="ltr">{children ?? path}</bdi>
      </span>
    </Tooltip>
  )
}
