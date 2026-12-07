import type { RateLimitWindow } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useNow } from '@renderer/lib/clock'
import { footerRowsAcross, type FooterRow, type MachineAccounts } from '@renderer/lib/account'
import { limitLoad, limitTooltip, limitView, type LimitLoad } from '@renderer/lib/limits'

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

function AccountRow({ row, now }: { row: FooterRow; now: number }): React.JSX.Element {
  const updatedAt = row.limits?.updatedAt ?? null
  const dimmed = row.state !== 'on'
  return (
    <li className={`${GRID} h-[22px]`} data-account-id={row.id}>
      <span className={`text-center text-[11px] leading-none text-claude ${dimmed ? 'opacity-50' : ''}`} aria-hidden>
        ✻
      </span>
      <span className={`min-w-0 truncate ${dimmed ? 'text-dim' : 'text-fg'}`} title={row.title}>
        {row.name}
        {row.where && <span className="ml-1.5 text-[10px] text-dim">{row.where}</span>}
      </span>
      {row.state === 'on' ? (
        <>
          <LimitMini
            longLabel={`Límite de 5 horas de ${row.name}`}
            limit={row.limits?.fiveHour ?? null}
            updatedAt={updatedAt}
            now={now}
            noData={row.noData}
          />
          <LimitMini
            longLabel={`Límite de 7 días de ${row.name}`}
            limit={row.limits?.sevenDay ?? null}
            updatedAt={updatedAt}
            now={now}
            noData={row.noData}
          />
        </>
      ) : (
        <span className="col-span-2 truncate text-right text-[10px] text-dim" title={row.title}>
          {row.state === 'off' ? 'sin sesión' : 'comprobando…'}
        </span>
      )}
    </li>
  )
}

/**
 * Bloque «Cuentas» al pie de la columna izquierda: una fila por cuenta de Claude con su uso de 5 h y 7 d, de esta
 * máquina y de las otras conectadas (la misma cuenta en varias, una sola vez y con dónde está).
 * Sin botones: las cuentas se añaden y se inician en Ajustes de la app → Cuentas, que abre el título.
 * Con muchas cuentas, la lista hace scroll (no come los repositorios).
 */
export function AccountFooter(): React.JSX.Element {
  const accounts = useStore((s) => s.accounts)
  const claudeFound = useStore((s) => (s.appInfo ? s.appInfo.claudePath !== null : null))
  const machines = useStore((s) => s.machines)
  const localMachineId = useStore((s) => s.localMachineId)
  const remoteAccounts = useStore((s) => s.remoteAccounts)
  const remoteHostInfo = useStore((s) => s.remoteHostInfo)
  const openAppSettings = useStore((s) => s.openAppSettings)
  const now = useNow()
  const groups: MachineAccounts[] = [{ machineId: localMachineId, machineName: 'Este equipo', state: accounts, claudeFound }]
  for (const machine of machines) {
    if (machine.isLocal || machine.status !== 'online') continue
    const state = remoteAccounts[machine.machineId] ?? null
    const host = remoteHostInfo[machine.machineId]
    groups.push({
      machineId: machine.machineId,
      machineName: machine.name,
      state,
      claudeFound: host ? host.claudePath !== null : null
    })
  }
  const rows = footerRowsAcross(groups)

  return (
    <section aria-label="Cuentas" className="shrink-0 border-t border-line bg-panel px-3 pt-1.5 pb-2">
      <div className={`${GRID} h-6`}>
        <button
          type="button"
          className="col-span-2 -ml-1 justify-self-start rounded px-1 py-0.5 text-left hover:bg-hover [&:hover>span]:text-fg!"
          title="Ajustes de la app → Cuentas"
          onClick={() => openAppSettings('accounts')}
        >
          <span className="section-label">Cuentas</span>
        </button>
        <span className="text-right text-[10px] text-dim" title="Uso de las últimas 5 horas">
          5 h
        </span>
        <span className="text-right text-[10px] text-dim" title="Uso de los últimos 7 días">
          7 d
        </span>
      </div>
      {accounts === null ? (
        <p className="flex h-[22px] items-center pl-[18px] text-dim">Cargando…</p>
      ) : (
        <ul className="max-h-[132px] overflow-y-auto">
          {rows.map((row) => (
            <AccountRow key={row.id} row={row} now={now} />
          ))}
        </ul>
      )}
    </section>
  )
}
