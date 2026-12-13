import { useEffect, useRef, useState } from 'react'
import { PROVIDER_INFO } from '@shared/providers'
import type { AccountInfo, AccountsState, MachineInfo, RateLimitWindow } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { errorMessage, machineApi } from '@renderer/lib/api'
import { machineKey } from '@renderer/lib/machines'
import { setupStatusText } from '@renderer/lib/setup'
import { useNow } from '@renderer/lib/clock'
import {
  accountSubtitle,
  accountTooltip,
  authOverrideText,
  hasSession,
  isLoggingIn,
  planLabel,
  removeBlockReason,
  sessionView,
  validateAccountName,
  type SessionTone
} from '@renderer/lib/account'
import { limitLoad, limitTooltip, limitView, noLimitsTooltip, type LimitLoad } from '@renderer/lib/limits'
import { machineTone } from '@renderer/lib/machineIcons'
import { LockIcon, PencilIcon, PlusIcon, TrashIcon } from '../icons'
import { AccountChip } from '../accounts/AccountChip'
import { buttonClass, iconButton, inputBase, Notice, smallButton } from '../settings/ui'
import { TerminalView } from '../terminal/TerminalView'
import { MachineIcon } from '../ui/MachineIcon'
import { providerCliFound } from '@renderer/lib/providers'
import { ProviderLogo } from '../ui/ProviderLogo'
import { HelpTip, Tooltip } from '../ui/Tooltip'
import { Block, SectionFrame } from './parts'
import { AccountWizard, accountsOn, setupTasksOn, type WizardTarget } from './AccountWizard'

const BAR_COLOR: Record<LimitLoad, string> = { ok: 'bg-accent/60', warm: 'bg-warn', hot: 'bg-danger' }
const TEXT_COLOR: Record<LimitLoad, string> = { ok: 'text-muted', warm: 'text-warn', hot: 'text-danger' }
const SESSION_DOT: Record<SessionTone, string> = {
  on: 'bg-status-done/85',
  off: 'shadow-[inset_0_0_0_1px_var(--color-muted)]',
  pending: 'bg-status-working/85',
  unknown: 'shadow-[inset_0_0_0_1px_var(--color-warn)]'
}
const SESSION_TEXT: Record<SessionTone, string> = {
  on: 'text-status-done',
  off: 'text-warn',
  pending: 'text-status-working',
  unknown: 'text-warn'
}

/** Columnas de la lista: logo, cuenta, límites y acciones. */
const ROW_GRID = 'grid grid-cols-[22px_minmax(0,1fr)_minmax(0,1fr)_auto] gap-x-4'

/** «5h ▬▬── 42 % ↻ en 2 h 10 min». */
function LimitLine({
  label,
  longLabel,
  limit,
  updatedAt,
  now,
  noData
}: {
  label: string
  longLabel: string
  limit: RateLimitWindow | null
  updatedAt: string | null
  now: number
  noData: string
}): React.JSX.Element {
  const view = limitView(limit, updatedAt, now)
  const load = limitLoad(view.percent)
  const title = limitTooltip(longLabel, view, noData)
  // La renovación («↻ en 2 h 10 min») cabe entera: la barra es lo que encoge.
  return (
    <Tooltip content={title}>
      <div
        role="img"
        aria-label={title}
        className={`grid grid-cols-[18px_minmax(32px,1fr)_36px_max-content] items-center gap-2 text-[11px] ${view.stale ? 'opacity-50' : ''}`}
      >
        <span className="text-dim">{label}</span>
        <span className="h-[5px] overflow-hidden rounded-full bg-hover">
          {view.percent !== null && (
            <span className={`block h-full rounded-full ${BAR_COLOR[load]}`} style={{ width: `${view.percent}%` }} />
          )}
        </span>
        <span className={`text-right tabular-nums ${TEXT_COLOR[load]}`}>
          {view.percent === null ? '—' : `${view.percent} %`}
        </span>
        <span className="min-w-[84px] whitespace-nowrap text-dim">{view.countdown ? `↻ en ${view.countdown}` : ''}</span>
      </div>
    </Tooltip>
  )
}

/** Nombre de la cuenta: doble clic (o el lápiz) para renombrarla en el sitio. */
function NameCell({
  account,
  accounts,
  machineId,
  editing,
  onEdit,
  onDone
}: {
  account: AccountInfo
  accounts: AccountInfo[]
  machineId: string
  editing: boolean
  onEdit(): void
  onDone(): void
}): React.JSX.Element {
  if (editing) return <NameEditor account={account} accounts={accounts} machineId={machineId} onDone={onDone} />
  return (
    <Tooltip content="Doble clic para renombrar">
      <span className="min-w-0 truncate text-[13px] text-fg" onDoubleClick={onEdit}>
        {account.name}
      </span>
    </Tooltip>
  )
}

/** Campo de renombrar (se monta al empezar: cada vez con el nombre actual). Enter guarda, Esc cancela. */
function NameEditor({
  account,
  accounts,
  machineId,
  onDone
}: {
  account: AccountInfo
  accounts: AccountInfo[]
  machineId: string
  onDone(): void
}): React.JSX.Element {
  const renameAccount = useStore((s) => s.renameAccount)
  const [value, setValue] = useState(account.name)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const done = useRef(false)

  async function commit(): Promise<void> {
    if (done.current || saving) return
    if (value.trim() === account.name) {
      done.current = true
      onDone()
      return
    }
    const problem = validateAccountName(value, accounts, account.id)
    if (problem) {
      setError(problem)
      return
    }
    setSaving(true)
    try {
      await renameAccount(account.id, value, machineId)
      done.current = true
      onDone()
    } catch (err) {
      setError(errorMessage(err))
      setSaving(false)
    }
  }

  return (
    <span className="flex min-w-0 flex-col gap-1">
      <input
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        aria-label={`Nuevo nombre de la cuenta «${account.name}»`}
        className={`${inputBase} w-full max-w-[220px] px-2 py-1 text-[12px] ${error ? 'border-danger/70' : ''}`}
        value={value}
        disabled={saving}
        maxLength={60}
        spellCheck={false}
        onChange={(e) => {
          setValue(e.target.value)
          setError(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void commit()
          } else if (e.key === 'Escape') {
            // Solo cancela el renombrado: el modal sigue abierto.
            e.preventDefault()
            e.stopPropagation()
            done.current = true
            onDone()
          }
        }}
        onBlur={() => {
          // Al salir con un nombre no válido, se descarta (el aviso ya se vio al pulsar Enter).
          if (validateAccountName(value, accounts, account.id) && value.trim() !== account.name) {
            done.current = true
            onDone()
          } else void commit()
        }}
      />
      {error && (
        <span role="alert" className="text-[11px] text-danger">
          {error}
        </span>
      )}
    </span>
  )
}

/** Acción de la fila: icono con tooltip. Deshabilitada con `aria-disabled` para que el tooltip explique por qué. */
function RowAction({
  label,
  title,
  disabled = false,
  danger = false,
  onClick,
  children
}: {
  label: string
  title: string
  disabled?: boolean
  danger?: boolean
  onClick(): void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip content={title}>
      <button
        type="button"
        aria-label={label}
        aria-disabled={disabled || undefined}
        onClick={() => {
          if (!disabled) onClick()
        }}
        className={`${iconButton} ${
          disabled ? 'cursor-not-allowed opacity-35 hover:bg-transparent hover:text-dim' : danger ? 'hover:text-danger' : ''
        }`}
      >
        {children}
      </button>
    </Tooltip>
  )
}

function AccountRow({
  account,
  accounts,
  machineId,
  cliFound,
  highlighted,
  onLogin,
  onError
}: {
  account: AccountInfo
  accounts: AccountInfo[]
  machineId: string
  /** La CLI de su proveedor está en la máquina (null = aún no se sabe). */
  cliFound: boolean | null
  highlighted: boolean
  onLogin(accountId: string): void
  onError(message: string | null): void
}): React.JSX.Element {
  const removeAccount = useStore((s) => s.removeAccount)
  const logoutAccount = useStore((s) => s.logoutAccount)
  const askConfirm = useStore((s) => s.askConfirm)
  const now = useNow()
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const rowRef = useRef<HTMLLIElement>(null)

  const session = sessionView(account)
  const loggingIn = isLoggingIn(account)
  const loggedIn = hasSession(account)
  const blocked = removeBlockReason(account)
  const updatedAt = account.limits?.updatedAt ?? null
  const noData = noLimitsTooltip(cliFound, account.auth === null ? undefined : account.auth.loggedIn, account.provider)
  const providerInfo = PROVIDER_INFO[account.provider]

  useEffect(() => {
    if (highlighted) rowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [highlighted])

  async function logout(): Promise<void> {
    const ok = await askConfirm({
      title: 'Cerrar sesión',
      message: `Se cerrará la sesión de «${account.name}» en ${providerInfo.name}. Los agentes que ya la usan pueden dejar de responder hasta que vuelvas a iniciarla.`,
      confirmLabel: 'Cerrar sesión',
      danger: true
    })
    if (!ok) return
    setBusy(true)
    onError(null)
    try {
      await logoutAccount(account.id, machineId)
    } catch (err) {
      onError(`No se pudo cerrar la sesión de «${account.name}»: ${errorMessage(err)}`)
    } finally {
      setBusy(false)
    }
  }

  async function remove(): Promise<void> {
    setBusy(true)
    onError(null)
    try {
      await removeAccount(account.id, machineId)
    } catch (err) {
      onError(`No se pudo quitar «${account.name}»: ${errorMessage(err)}`)
      setBusy(false)
      setConfirming(false)
    }
  }

  return (
    <li ref={rowRef} data-account-row={account.id} aria-label={account.name}>
      <div
        className={`${ROW_GRID} items-start px-2 py-3 ${
          highlighted ? 'bg-accent/7 shadow-[inset_2px_0_0_var(--color-accent)]' : 'hover:bg-hover/45'
        }`}
      >
        <ProviderLogo provider={account.provider} size={20} className="mt-px text-muted" label={providerInfo.name} />

        <div className="flex min-w-0 flex-col gap-1">
          <NameCell
            account={account}
            accounts={accounts}
            machineId={machineId}
            editing={editing}
            onEdit={() => setEditing(true)}
            onDone={() => setEditing(false)}
          />
          <Tooltip content={account.auth?.loggedIn ? accountTooltip(account.auth) : null}>
            <span className="truncate text-[11px] text-muted">{accountSubtitle(account)}</span>
          </Tooltip>
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px]">
            <span aria-hidden className={`inline-block size-1.5 shrink-0 rounded-full ${SESSION_DOT[session.tone]}`} />
            <Tooltip content={session.tone === 'off' ? 'No lanza agentes nuevos' : null}>
              <span className={`whitespace-nowrap ${SESSION_TEXT[session.tone]}`}>{session.text}</span>
            </Tooltip>
            {loggingIn ? (
              <button type="button" className={`${smallButton} px-1.5 py-0`} onClick={() => onLogin(account.id)}>
                Ver terminal
              </button>
            ) : (
              (session.tone === 'off' || session.tone === 'unknown') && (
                <button
                  type="button"
                  className={`${smallButton} border-accent/40 px-1.5 py-0 text-accent`}
                  disabled={cliFound === false}
                  onClick={() => onLogin(account.id)}
                >
                  Iniciar sesión
                </button>
              )
            )}
          </span>
        </div>

        <div className="flex min-w-0 flex-col gap-1.5 pt-[3px]">
          {!providerInfo.capabilities.rateLimits ? null : loggedIn ? (
            <>
              <LimitLine
                label="5h"
                longLabel={`Límite de 5 horas de ${account.name}`}
                limit={account.limits?.fiveHour ?? null}
                updatedAt={updatedAt}
                now={now}
                noData={noData}
              />
              <LimitLine
                label="7d"
                longLabel={`Límite de 7 días de ${account.name}`}
                limit={account.limits?.sevenDay ?? null}
                updatedAt={updatedAt}
                now={now}
                noData={noData}
              />
            </>
          ) : (
            <Tooltip content={noData}>
              <span className="self-start text-[11px] text-dim">
                {account.auth === null ? 'Comprobando…' : 'Sin datos hasta que inicies sesión.'}
              </span>
            </Tooltip>
          )}
        </div>

        <div className="flex items-center gap-0.5">
          <RowAction
            label={`Renombrar «${account.name}»`}
            title={`Renombrar «${account.name}»`}
            onClick={() => setEditing(true)}
          >
            <PencilIcon className="size-3.5" />
          </RowAction>
          <RowAction
            label={`Cerrar sesión de «${account.name}»`}
            title={loggedIn ? `Cerrar la sesión de «${account.name}»` : 'No tiene la sesión iniciada'}
            disabled={!loggedIn || busy}
            onClick={() => void logout()}
          >
            <LockIcon className="size-3.5" />
          </RowAction>
          <RowAction
            label={`Quitar «${account.name}»`}
            title={blocked ?? `Quitar «${account.name}»`}
            disabled={blocked !== null || busy}
            danger
            onClick={() => setConfirming(true)}
          >
            <TrashIcon className="size-3.5" />
          </RowAction>
        </div>
      </div>

      {confirming && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2.5 bg-danger/7 py-2.5 pr-3 pl-[46px] leading-relaxed text-muted"
        >
          <span className="min-w-0 flex-1">
            ¿Quitar «<span className="text-fg">{account.name}</span>»? Se cierra su sesión y se borra su carpeta de
            configuración.
          </span>
          <button type="button" className={buttonClass.danger} disabled={busy} onClick={() => void remove()}>
            {busy ? 'Quitando…' : 'Quitar'}
          </button>
          <button type="button" className={buttonClass.ghost} disabled={busy} onClick={() => setConfirming(false)}>
            Cancelar
          </button>
        </div>
      )}
    </li>
  )
}

const NO_SESSION_PICK = 'Sin sesión: inicia sesión para poder elegirla.'

/** «Para nuevos agentes»: la cuenta global (la última de la cascada). */
function GlobalAccountCard({
  state,
  machineId,
  onError
}: {
  state: AccountsState
  machineId: string
  onError(message: string | null): void
}): React.JSX.Element {
  const setGlobalAccount = useStore((s) => s.setGlobalAccount)
  return (
    <Block
      title="Para nuevos agentes"
      tip="La de los agentes nuevos si ni su repo ni su space tienen otra."
    >
      <div role="radiogroup" aria-label="Cuenta global para nuevos agentes" className="flex flex-col gap-0.5">
        {state.accounts.map((account) => {
          const checked = account.id === state.defaultAccountId
          const off = !hasSession(account) && !checked
          const plan = planLabel(account.auth?.plan ?? null)
          return (
            <Tooltip key={account.id} content={hasSession(account) ? null : NO_SESSION_PICK}>
              <label
                className={`flex items-center gap-2.5 self-start rounded-md px-2 py-1.5 ${
                  off ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-hover'
                }`}
              >
                <input
                  type="radio"
                  name="global-account"
                  className="accent-accent"
                  checked={checked}
                  disabled={off}
                  aria-label={account.name}
                  onChange={() => {
                    onError(null)
                    setGlobalAccount(account.id, machineId).catch((err: unknown) =>
                      onError(`No se pudo cambiar la cuenta global: ${errorMessage(err)}`)
                    )
                  }}
                />
                <span className="flex min-w-0 items-center gap-2">
                  <AccountChip name={account.name} provider={account.provider} />
                  {plan && <span className="text-[11px] text-dim">plan {plan}</span>}
                  {!hasSession(account) && <span className="text-[11px] text-dim">sin sesión</span>}
                </span>
              </label>
            </Tooltip>
          )
        })}
      </div>
    </Block>
  )
}

/** Una pestaña por máquina (con más de una): las desconectadas no se pueden elegir. */
function MachinePicker({
  machines,
  selectedId,
  onSelect
}: {
  machines: readonly MachineInfo[]
  selectedId: string
  onSelect(machineId: string): void
}): React.JSX.Element {
  return (
    <div
      role="radiogroup"
      aria-label="Máquina de las cuentas"
      className="flex flex-wrap gap-0.5 self-start rounded-md border border-line bg-bg p-0.5"
    >
      {machines.map((m) => {
        const checked = m.machineId === selectedId
        const offline = !m.isLocal && m.status !== 'online'
        return (
          <Tooltip key={m.machineId} content={offline ? `«${m.name}» no está conectada` : null}>
            <span className="flex">
              <button
                type="button"
                role="radio"
                aria-checked={checked}
                disabled={offline}
                onClick={() => onSelect(m.machineId)}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] disabled:cursor-not-allowed disabled:opacity-50 ${
                  checked ? 'bg-accent/15 text-accent' : 'text-muted hover:bg-hover hover:text-fg'
                }`}
              >
                <MachineIcon icon={m.icon} tone={machineTone(m)} size={12} />
                <span className="max-w-40 truncate">{m.isLocal ? 'Este equipo' : m.name}</span>
              </button>
            </span>
          </Tooltip>
        )
      })}
    </div>
  )
}

/**
 * Otra máquina sin `claude`: se instala allí, con su terminal aquí. Al terminar, el store vuelve a buscarlo y relee
 * sus cuentas.
 */
function RemoteInstallCard({ machineId, machineName }: { machineId: string; machineName: string }): React.JSX.Element {
  const install = useStore((s) => setupTasksOn(s, machineId)['install-claude'] ?? null)
  const upsertSetupTask = useStore((s) => s.upsertSetupTask)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const running = install?.status === 'running'

  async function run(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      upsertSetupTask(await machineApi(machineId).setup.run('install-claude', 100, 14), machineId)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Block
      title={`Claude Code no está en «${machineName}»`}
      tip="Las cuentas de esa máquina necesitan su propio Claude Code."
    >
      <div className="flex flex-col gap-2.5">
        <span className="flex items-center gap-2.5">
          <button type="button" className={buttonClass.primary} disabled={busy || running} onClick={() => void run()}>
            {running ? 'Instalando…' : `Instalar Claude Code en «${machineName}»`}
          </button>
          {install && <span className="text-[11px] text-dim">{setupStatusText(install)}</span>}
        </span>
        {error && <Notice tone="error">{error}</Notice>}
        {install && (
          <div className="h-40 overflow-hidden rounded-md border border-line bg-bg">
            <TerminalView kind="proc" id={machineKey(machineId, install.id)} visible alive={running} inline />
          </div>
        )}
      </div>
    </Block>
  )
}

/**
 * Ajustes de la app → Cuentas de IA: las cuentas de cada IA, su sesión y sus límites (si su IA los tiene), y la cuenta
 * global. Con varias
 * máquinas, las de la elegida (cada máquina tiene sus cuentas y su Claude Code).
 */
export function AccountsSection(): React.JSX.Element {
  const machines = useStore((s) => s.machines)
  const localMachineId = useStore((s) => s.localMachineId)
  const [chosenId, setChosenId] = useState<string | null>(null)
  // Una elegida que se desconecta o se quita vuelve a esta máquina.
  const chosen = machines.find((m) => m.machineId === chosenId && !m.isLocal && m.status === 'online') ?? null
  const machineId = chosen?.machineId ?? localMachineId
  const remote = chosen !== null
  const machineName = chosen?.name ?? 'Este equipo'
  const state = useStore((s) => accountsOn(s, machineId))
  const hostInfo = useStore((s) =>
    machineId === s.localMachineId ? s.appInfo : (s.remoteHostInfo[machineId] ?? null)
  )
  const claudeFound = hostInfo ? hostInfo.claudePath !== null : null
  const [wizard, setWizard] = useState<WizardTarget | null>(null)
  const [highlight, setHighlight] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const overrides = state ? authOverrideText(state.authOverrides) : null

  return (
    <SectionFrame
      title="Cuentas de IA"
      subtitle="Cada agente usa una, fija desde que se crea."
      actions={
        <button
          type="button"
          className={`${buttonClass.primary} flex items-center gap-1.5`}
          disabled={state === null}
          onClick={() => setWizard({ kind: 'add' })}
        >
          <PlusIcon className="size-3" />
          Añadir cuenta
        </button>
      }
    >
      {machines.length > 1 && (
        <MachinePicker
          machines={machines}
          selectedId={machineId}
          onSelect={(id) => {
            setChosenId(id)
            setHighlight(null)
            setError(null)
          }}
        />
      )}
      {overrides && <Notice tone="warn">{overrides}</Notice>}
      {state?.versionWarning && <Notice tone="warn">{state.versionWarning}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {remote && claudeFound === false && <RemoteInstallCard machineId={machineId} machineName={machineName} />}

      {state === null ? (
        <span className="text-dim">Cargando las cuentas…</span>
      ) : (
        <>
          <Block
            title="Tus cuentas"
            tip="Los límites de 5 h y 7 días son de cada cuenta."
          >
            <div className="-mx-2 -my-2">
              <ul aria-label="Tus cuentas" className="divide-y divide-line">
                {state.accounts.map((account) => (
                  <AccountRow
                    key={account.id}
                    account={account}
                    accounts={state.accounts}
                    machineId={machineId}
                    cliFound={providerCliFound(hostInfo, account.provider)}
                    highlighted={account.id === highlight}
                    onLogin={(id) => setWizard({ kind: 'login', accountId: id })}
                    onError={setError}
                  />
                ))}
              </ul>
            </div>
          </Block>

          <GlobalAccountCard state={state} machineId={machineId} onError={setError} />

          <p className="flex items-center gap-2 text-muted">
            <LockIcon className="size-3 shrink-0" />
            Orquesta nunca ve ni guarda tus credenciales.
            <HelpTip label="Más información: credenciales">
              Cada cuenta es una carpeta de configuración de su IA en{' '}
              {remote ? `«${machineName}»` : 'este equipo'}.
            </HelpTip>
          </p>
        </>
      )}

      {wizard && (
        <AccountWizard
          key={machineId}
          target={wizard}
          machineId={machineId}
          onClose={() => setWizard(null)}
          onDone={(accountId) => {
            setWizard(null)
            setHighlight(accountId)
          }}
        />
      )}
    </SectionFrame>
  )
}
