export interface ListItem {
  id: string
  title: string
  detail?: string
  error?: boolean
}

/** Lista lateral seleccionable (agentes, skills). */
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
    <nav aria-label={label} className="w-60 shrink-0 overflow-y-auto border-r border-line py-1">
      {items.length === 0 ? (
        <p className="px-3 py-2 text-dim">{empty}</p>
      ) : (
        <ul>
          {items.map((item) => {
            const active = item.id === selected
            return (
              <li key={item.id}>
                <button
                  type="button"
                  aria-current={active ? 'true' : undefined}
                  onClick={() => onSelect(item.id)}
                  className={`flex w-full flex-col items-start gap-0.5 px-3 py-1.5 text-left ${
                    active ? 'bg-hover text-fg' : 'text-muted hover:bg-hover hover:text-fg'
                  }`}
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
