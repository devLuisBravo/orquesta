import { Tooltip } from '../ui/Tooltip'
import { navItemClass } from './ui'

export interface ListItem {
  id: string
  title: string
  detail?: string
  error?: boolean
  /**
   * Heredado de un nivel de encima: atenuado, con `detail` («heredado del space self») discreto y la explicación en
   * `tip`. `struck`: no se usa aquí (lo sustituye uno de abajo o «No usar aquí»), tachado.
   */
  inherited?: { tip: string; struck: boolean }
  /** Botones de la fila (siempre visibles), a la derecha. */
  actions?: React.ReactNode
}

/**
 * Lista seleccionable (agentes, skills). Va dentro de un `@container`: si su sección es ancha, a la izquierda del
 * editor; si es estrecha (menos de 42rem), encima, con poca altura y su propio scroll, y el editor ocupa todo el ancho.
 */
export function ItemList({
  label,
  items,
  selected,
  onSelect,
  empty
}: {
  label: string
  items: ListItem[]
  selected: string | null
  onSelect(id: string): void
  empty: string
}): React.JSX.Element {
  return (
    <nav
      aria-label={label}
      className="max-h-36 shrink-0 overflow-y-auto border-b border-hairline bg-panel px-2 py-2 @2xl:max-h-none @2xl:w-60 @2xl:border-r @2xl:border-b-0 @2xl:py-3"
    >
      {items.length === 0 ? (
        <p className="px-2 py-2 text-dim">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((item) => {
            const active = item.id === selected
            const inherited = item.inherited
            const button = (
              <button
                type="button"
                aria-current={active ? 'true' : undefined}
                onClick={() => onSelect(item.id)}
                className={`${navItemClass(active)} flex-col items-start gap-0.5`}
              >
                <span
                  className={`w-full truncate ${inherited ? 'text-muted' : ''} ${inherited?.struck ? 'line-through decoration-dim' : ''}`}
                >
                  {item.title}
                </span>
                {item.detail && (
                  <span className={`w-full truncate text-[12px] ${item.error ? 'text-error' : 'text-dim'}`}>
                    {item.detail}
                  </span>
                )}
              </button>
            )
            const row = inherited ? (
              <Tooltip content={inherited.tip} side="right">
                {button}
              </Tooltip>
            ) : (
              button
            )
            return (
              <li key={item.id} className={inherited && !active ? 'opacity-75' : undefined}>
                {item.actions ? (
                  <div className="flex items-center gap-1">
                    <div className="min-w-0 flex-1">{row}</div>
                    <span className="flex shrink-0 items-center gap-0.5">{item.actions}</span>
                  </div>
                ) : (
                  row
                )}
              </li>
            )
          })}
        </ul>
      )}
    </nav>
  )
}
