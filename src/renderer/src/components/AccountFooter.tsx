import type { AccountProvider, AccountsState, RateLimitWindow } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useNow } from '@renderer/lib/clock'
import { footerRows, type FooterRow } from '@renderer/lib/account'
import { limitLoad, limitTooltip, limitView, type LimitLoad } from '@renderer/lib/limits'
import { isMachineOffline, parseMachineKey, showMachineGroups } from '@renderer/lib/machines'
import { ProviderLogo } from './ui/ProviderLogo'
import { Tooltip } from './ui/Tooltip'

/** Logo, nombre y las dos columnas de límites (5 h y 7 d). */
const GRID = 'grid grid-cols-[12px_minmax(0,1fr)_56px_56px] items-center gap-x-1.5'

const BAR_COLOR: Record<LimitLoad, string> = { ok: 'bg-accent/60', warm: 'bg-warn', hot: 'bg-danger' }
const TEXT_COLOR: Record<LimitLoad, string> = { ok: 'text-muted', warm: 'text-warn', hot: 'text-danger' }

/** Los tooltips del bloque salen a la derecha (abajo no hay sitio). */
const TIP_SIDE = 'right'

/** Barra fina y «32%». Atenuada si los datos son viejos; sin datos, vacía con el motivo en el tooltip. */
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
    <Tooltip content={title} side={TIP_SIDE}>
      <span
        role="img"
        aria-label={title}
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
    </Tooltip>
  )
}

function AccountRow({
  row,
  provider,
  now
}: {
  row: FooterRow
  provider: AccountProvider
  now: number
}): React.JSX.Element {
  const updatedAt = row.limits?.updatedAt ?? null
  const dimmed = row.state !== 'on'
  return (
    <li className={`${GRID} h-[22px]`} data-account-id={row.id}>
      <ProviderLogo provider={provider} size={12} className={dimmed ? 'opacity-50' : ''} />
      <Tooltip content={row.title} side={TIP_SIDE}>
        <span className={`min-w-0 truncate ${dimmed ? 'text-dim' : 'text-fg'}`}>{row.name}</span>
      </Tooltip>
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
        <Tooltip content={row.title} side={TIP_SIDE}>
          <span className="col-span-2 truncate text-right text-[10px] text-dim">
            {row.state === 'off' ? 'sin sesión' : 'comprobando…'}
          </span>
        </Tooltip>
      )}
    </li>
  )
}

/** Lo que enseña el bloque: las cuentas de una máquina, o por qué no. */
type Shown =
  | { kind: 'rows'; state: AccountsState; claudeFound: boolean | null }
  | { kind: 'loading' }
  | { kind: 'offline' }

/**
 * Bloque «Cuentas» al pie de la columna izquierda: una fila por cuenta de Claude con su uso de 5 h y 7 d. Con varias
 * máquinas, las de la máquina del repo seleccionado (o, sin repo, la del space activo; si no, este equipo), y el
 * título dice cuál: «Cuentas · Portátil».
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
  const selectedMachineId = useStore((s) => s.selectedProject?.machineId ?? null)
  const activeSpaceMachineId = useStore((s) =>
    s.activeSpaceKey ? (parseMachineKey(s.activeSpaceKey)?.machineId ?? null) : null
  )
  const openAppSettings = useStore((s) => s.openAppSettings)
  const now = useNow()

  const grouped = showMachineGroups(machines)
  const machineId = grouped ? (selectedMachineId ?? activeSpaceMachineId ?? localMachineId) : localMachineId
  const machine = grouped ? machines.find((m) => m.machineId === machineId) : undefined
  const local = !machine || machine.isLocal

  let shown: Shown
  if (local) {
    shown = accounts === null ? { kind: 'loading' } : { kind: 'rows', state: accounts, claudeFound }
  } else if (isMachineOffline(machine)) {
    shown = { kind: 'offline' }
  } else {
    const state = remoteAccounts[machine.machineId] ?? null
    const host = remoteHostInfo[machine.machineId]
    const found = host ? host.claudePath !== null : null
    shown = state === null ? { kind: 'loading' } : { kind: 'rows', state, claudeFound: found }
  }
  const rows = shown.kind === 'rows' ? footerRows(shown.state, shown.claudeFound) : []
  const providerOf = (id: string): AccountProvider =>
    (shown.kind === 'rows' ? shown.state.accounts.find((a) => a.id === id)?.provider : undefined) ?? 'claude'
  const label = machine ? `Cuentas · ${machine.name}` : 'Cuentas'
  // El título abre Ajustes de la app → Cuentas de IA.
  const title = (
    <Tooltip
      content={
        machine ? `Cuentas de ${machine.name}\nAjustes de la app → Cuentas de IA` : 'Ajustes de la app → Cuentas de IA'
      }
      side={TIP_SIDE}
    >
      <button
        type="button"
        className="col-span-2 -ml-1 flex max-w-full min-w-0 items-center gap-1 justify-self-start rounded px-1 py-0.5 text-left text-[12px] hover:bg-hover [&:hover>span:first-child]:text-fg"
        onClick={() => openAppSettings('accounts')}
      >
        <span className="shrink-0 text-muted">Cuentas</span>
        {machine && (
          <>
            <span className="shrink-0 text-dim" aria-hidden>
              ·
            </span>
            <span className="min-w-0 truncate font-medium text-fg">{machine.name}</span>
          </>
        )}
      </button>
    </Tooltip>
  )

  return (
    <section aria-label={label} className="shrink-0 border-t border-line bg-panel px-3 pt-1.5 pb-2">
      {/* Con varias máquinas, el título va en su línea (el nombre de la máquina no cabe junto a «5 h» y «7 d»). */}
      {machine && <div className="flex h-6 min-w-0 items-center">{title}</div>}
      <div className={`${GRID} ${machine ? 'h-4' : 'h-6'}`}>
        {machine ? <span className="col-span-2" /> : title}
        <Tooltip content="Uso de las últimas 5 horas" side={TIP_SIDE}>
          <span className="text-right text-[10px] text-dim">5 h</span>
        </Tooltip>
        <Tooltip content="Uso de los últimos 7 días" side={TIP_SIDE}>
          <span className="text-right text-[10px] text-dim">7 d</span>
        </Tooltip>
      </div>
      {shown.kind === 'loading' ? (
        <p className="flex h-[22px] items-center pl-[18px] text-dim">Cargando…</p>
      ) : shown.kind === 'offline' ? (
        <p className="flex h-[22px] items-center pl-[18px] text-dim">Sin conexión.</p>
      ) : (
        <ul className="max-h-[132px] overflow-y-auto">
          {rows.map((row) => (
            <AccountRow key={row.id} row={row} provider={providerOf(row.id)} now={now} />
          ))}
        </ul>
      )}
    </section>
  )
}
