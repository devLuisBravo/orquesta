import { navItemClass } from './ui'

export interface ListItem {
  id: string
  title: string
  detail?: string
  error?: boolean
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
      className="max-h-36 shrink-0 overflow-y-auto border-b border-line bg-panel/40 px-2 py-2 @2xl:max-h-none @2xl:w-60 @2xl:border-r @2xl:border-b-0 @2xl:py-3"
    >
      {items.length === 0 ? (
        <p className="px-2 py-2 text-dim">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((item) => {
            const active = item.id === selected
            return (
              <li key={item.id}>
                <button
                  type="button"
                  aria-current={active ? 'true' : undefined}
                  onClick={() => onSelect(item.id)}
                  className={`${navItemClass(active)} flex-col items-start gap-0.5`}
                >
                  <span className="w-full truncate">{item.title}</span>
                  {item.detail && (
                    <span className={`w-full truncate text-[11px] ${item.error ? 'text-danger' : 'text-dim'}`}>
                      {item.detail}
                    </span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </nav>
  )
}
