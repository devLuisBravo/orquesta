import type { RateLimitWindow } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useNow } from '@renderer/lib/clock'
import { accountName, accountTooltip } from '@renderer/lib/account'
import { limitLoad, limitTooltip, limitView, noLimitsTooltip, type LimitLoad } from '@renderer/lib/limits'

/** Marca, nombre y las dos columnas de límites (5 h y 7 d). */
const GRID = 'grid grid-cols-[12px_minmax(0,1fr)_56px_56px] items-center gap-x-1.5'

const BAR_COLOR: Record<LimitLoad, string> = { ok: 'bg-accent/60', warm: 'bg-warn', hot: 'bg-danger' }
const TEXT_COLOR: Record<LimitLoad, string> = { ok: 'text-muted', warm: 'text-warn', hot: 'text-danger' }

/** Barra fina y «32%». Atenuada si los datos son viejos; sin datos, vacía con el motivo en el `title`. */
function LimitMini({
  longLabel,
  limit,
  updatedAt,
  now,
  noData
}: {
  longLabel: string
  limit: RateLimitWindow | null
  updatedAt: string | null
  now: number
  noData: string
}): React.JSX.Element {
  const view = limitView(limit, updatedAt, now)
  const load = limitLoad(view.percent)
  const title = limitTooltip(longLabel, view, noData)
  return (
    <span
      role="img"
      aria-label={title}
      title={title}
      className={`flex min-w-0 items-center gap-1 text-[10px] ${view.stale ? 'opacity-50' : ''}`}
    >
      <span className="h-[3px] min-w-0 flex-1 overflow-hidden rounded-full bg-line">
        {view.percent !== null && (
          <span className={`block h-full rounded-full ${BAR_COLOR[load]}`} style={{ width: `${view.percent}%` }} />
        )}
      </span>
      <span className={`min-w-[26px] text-right tabular-nums ${TEXT_COLOR[load]}`}>
        {view.percent === null ? '—' : `${view.percent}%`}
      </span>
    </span>
  )
}

/**
 * Bloque «Cuentas» al pie de la columna izquierda: la cuenta de Claude Code (hoy una, la de
 * `claude auth status`) con su uso de 5 h y 7 d. Sin sesión, el botón para iniciarla.
 */
export function AccountFooter(): React.JSX.Element {
  const authStatus = useStore((s) => s.authStatus)
  const claudePath = useStore((s) => s.appInfo?.claudePath ?? null)
  const claudeFound = useStore((s) => (s.appInfo ? s.appInfo.claudePath !== null : null))
  const limits = useStore((s) => s.limits)
  const loginTask = useStore((s) => s.setupTasks.login)
  const runSetup = useStore((s) => s.runSetup)
  const showProc = useStore((s) => s.showProc)
  const hasSpaces = useStore((s) => s.spaces.length > 0)
  const now = useNow()
  const loggingIn = loginTask?.status === 'running'

  const header = (
    <div className={`${GRID} h-6`}>
      <span className="section-label col-span-2">Cuentas</span>
      <span className="text-right text-[10px] text-dim" title="Uso de las últimas 5 horas">
        5 h
      </span>
      <span className="text-right text-[10px] text-dim" title="Uso de los últimos 7 días">
        7 d
      </span>
    </div>
  )

  if (authStatus?.loggedIn) {
    const noData = noLimitsTooltip(claudeFound, authStatus.loggedIn)
    const updatedAt = limits?.updatedAt ?? null
    return (
      <section aria-label="Cuentas" className="shrink-0 border-t border-line bg-panel px-3 pt-1.5 pb-2">
        {header}
        <div className={`${GRID} h-[22px]`}>
          <span className="text-center text-[11px] leading-none text-claude" aria-hidden>
            ✻
          </span>
          <span className="min-w-0 truncate text-fg" title={accountTooltip(authStatus)}>
            {accountName(authStatus)}
          </span>
          <LimitMini
            longLabel="Límite de 5 horas"
            limit={limits?.fiveHour ?? null}
            updatedAt={updatedAt}
            now={now}
            noData={noData}
          />
          <LimitMini
            longLabel="Límite de 7 días"
            limit={limits?.sevenDay ?? null}
            updatedAt={updatedAt}
            now={now}
            noData={noData}
          />
        </div>
      </section>
    )
  }

  const status =
    authStatus === null
      ? 'Comprobando…'
      : authStatus.loggedIn === false
        ? 'Sin sesión'
        : 'No se pudo comprobar la sesión'

  return (
    <section aria-label="Cuentas" className="shrink-0 border-t border-line bg-panel px-3 pt-1.5 pb-2">
      {header}
      <div className="flex min-h-[22px] items-center gap-1.5">
        <span className="w-3 shrink-0 text-center text-[11px] leading-none text-dim" aria-hidden>
          ✻
        </span>
        <span className="min-w-0 flex-1 truncate text-dim">{status}</span>
        {claudePath && authStatus !== null && (
          <button
            type="button"
            className="shrink-0 rounded-md border border-line px-2 py-0.5 text-[11px] text-muted hover:bg-hover hover:text-fg"
            title={loggingIn ? 'Ver terminal de inicio de sesión' : 'Iniciar sesión en Claude Code'}
            onClick={() =>
              loggingIn && loginTask ? showProc({ kind: 'setup', id: loginTask.id }) : void runSetup('login', hasSpaces)
            }
          >
            {loggingIn ? 'Ver terminal' : 'Iniciar sesión'}
          </button>
        )}
      </div>
    </section>
  )
}
