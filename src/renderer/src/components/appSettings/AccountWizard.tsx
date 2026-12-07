import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AccountsState, SetupTaskInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { errorMessage, getApi } from '@renderer/lib/api'
import { findAccount, planLabel, validateAccountName } from '@renderer/lib/account'
import { loginTaskKey, setupStatusText } from '@renderer/lib/setup'
import { CheckIcon, CloseIcon, LockIcon } from '../icons'
import { useDialogFocus } from '../dialogs/useDialogFocus'
import { TerminalView } from '../terminal/TerminalView'
import { AccountChip, ClaudeLogo } from '../accounts/AccountChip'
import { buttonClass, iconButton, inputBase, Notice } from '../settings/ui'

/** Añadir una cuenta (3 pasos) o volver a iniciar sesión en una que ya existe (2 pasos). */
export type WizardTarget = { kind: 'add' } | { kind: 'login'; accountId: string }

/** idle: sin lanzar · starting: llamando a main · running: terminal en marcha · ok / error: terminó. */
type Phase = 'idle' | 'starting' | 'running' | 'ok' | 'error'

/** Tamaño inicial del PTY del inicio de sesión; la terminal lo ajusta al mostrarse. */
const LOGIN_SIZE = { cols: 100, rows: 14 }

function Steps({ steps, current }: { steps: string[]; current: number }): React.JSX.Element {
  return (
    <ol
      className="grid gap-1.5 border-b border-line px-4 pb-3"
      style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}
    >
      {steps.map((label, i) => {
        const state = i < current ? 'done' : i === current ? 'current' : 'todo'
        return (
          <li key={label} className="flex flex-col gap-1.5" aria-current={state === 'current' ? 'step' : undefined}>
            <span
              className={`h-[3px] rounded-full ${
                state === 'current' ? 'bg-accent' : state === 'done' ? 'bg-accent/50' : 'bg-raised'
              }`}
            />
            <span className={`text-[10px] ${state === 'current' ? 'text-fg' : 'text-dim'}`}>{label}</span>
          </li>
        )
      })}
    </ol>
  )
}

/**
 * Asistente «Añadir cuenta»: 1) nombre (obligatorio); 2) inicio de sesión del propio `claude` en una terminal,
 * con una carpeta de configuración solo para esa cuenta; 3) hecho (correo y plan). Con `kind: 'login'` empieza
 * en el paso 2 de una cuenta que ya existe (y, si su inicio de sesión ya está en marcha, muestra esa terminal).
 * Va encima del modal de ajustes.
 */
export function AccountWizard({
  target,
  onClose,
  onDone
}: {
  target: WizardTarget
  onClose(): void
  /** «Listo»: la cuenta añadida o con la sesión iniciada. */
  onDone(accountId: string): void
}): React.JSX.Element {
  const adding = target.kind === 'add'
  const steps = adding ? ['Nombre', 'Iniciar sesión', 'Hecho'] : ['Iniciar sesión', 'Hecho']
  const accounts = useStore((s) => s.accounts)
  const upsertSetupTask = useStore((s) => s.upsertSetupTask)
  const setAccounts = useStore((s) => s.setAccounts)
  const setGlobalAccount = useStore((s) => s.setGlobalAccount)

  const [accountId, setAccountId] = useState<string | null>(target.kind === 'login' ? target.accountId : null)
  const account = findAccount(accounts, accountId)
  // Si ya había un inicio de sesión en marcha (p. ej. «Ver terminal»), se sigue ese.
  const [initialTask] = useState<SetupTaskInfo | null>(() => {
    if (target.kind !== 'login') return null
    const task = useStore.getState().setupTasks[loginTaskKey(target.accountId)]
    return task?.status === 'running' ? task : null
  })
  const [step, setStep] = useState(adding ? 1 : 2)
  const [name, setName] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [taskId, setTaskId] = useState<string | null>(initialTask?.id ?? null)
  const [phase, setPhase] = useState<Phase>(initialTask ? 'running' : 'idle')
  const [failure, setFailure] = useState<string | null>(null)
  const [makeGlobal, setMakeGlobal] = useState(false)
  const task = useStore((s) => (accountId ? (s.setupTasks[loginTaskKey(accountId)] ?? null) : null))
  const ownTask = task !== null && task.id === taskId ? task : null

  const dialogRef = useRef<HTMLDivElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const onKeyDown = useDialogFocus(dialogRef, onClose)
  const titleId = useId()
  const nameId = useId()

  // Después de `useDialogFocus` (que al abrir lleva el foco al diálogo): el nombre recibe el teclado.
  useEffect(() => {
    if (step === 1) nameRef.current?.focus()
  }, [step])

  // Terminó la terminal: main vuelve a comprobar la sesión de la cuenta; se espera a esa comprobación.
  const exited = phase === 'running' && ownTask?.status === 'exited'
  useEffect(() => {
    if (!exited || !accountId) return
    let cancelled = false
    void (async () => {
      let state: AccountsState | null
      try {
        state = await getApi().accounts.refresh()
        setAccounts(state)
      } catch {
        state = useStore.getState().accounts
      }
      if (cancelled) return
      setPhase(findAccount(state, accountId)?.auth?.loggedIn === true ? 'ok' : 'error')
    })()
    return () => {
      cancelled = true
    }
  }, [exited, accountId, setAccounts])

  const shownPhase: Phase | 'checking' = exited ? 'checking' : phase
  const busy = shownPhase === 'starting' || shownPhase === 'running' || shownPhase === 'checking'
  const displayName = account?.name ?? (name.trim() || 'Nombre')

  function next(): void {
    const problem = validateAccountName(name, accounts?.accounts ?? [])
    if (problem) {
      setNameError(problem)
      return
    }
    setName(name.trim())
    setStep(2)
  }

  async function startLogin(): Promise<void> {
    setFailure(null)
    setPhase('starting')
    try {
      let info: SetupTaskInfo
      if (accountId === null) {
        const created = await getApi().accounts.create(name.trim(), LOGIN_SIZE.cols, LOGIN_SIZE.rows)
        setAccountId(created.account.id)
        info = created.login
      } else {
        info = await getApi().accounts.login(accountId, LOGIN_SIZE.cols, LOGIN_SIZE.rows)
      }
      upsertSetupTask(info)
      setTaskId(info.id)
      setPhase('running')
    } catch (err) {
      setFailure(errorMessage(err))
      setPhase('idle')
    }
  }

  async function finish(): Promise<void> {
    if (!accountId) return
    if (makeGlobal) {
      try {
        await setGlobalAccount(accountId)
      } catch (err) {
        setFailure(`No se pudo usar como cuenta global: ${errorMessage(err)}`)
        return
      }
    }
    onDone(accountId)
  }

  const stepIndex = adding ? step - 1 : step - 2
  const title = adding ? 'Añadir cuenta' : `Iniciar sesión · ${account?.name ?? 'cuenta'}`

  let body: React.ReactNode
  let footer: React.ReactNode
  if (step === 1) {
    body = (
      <>
        <div className="flex items-center gap-3 rounded-md border border-line px-3 py-2.5">
          <ClaudeLogo size={30} />
          <span className="flex min-w-0 flex-col gap-px">
            <span className="text-[13px] text-fg">Cuenta de Claude</span>
            <span className="text-[11px] text-dim">
              Con tu suscripción (Pro, Max, Team o Enterprise). El inicio de sesión lo hace Claude Code.
            </span>
          </span>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameId} className="text-muted">
            Nombre de la cuenta <span className="text-dim">(obligatorio)</span>
          </label>
          <span className="flex max-w-[380px] items-center gap-2.5">
            <input
              id={nameId}
              ref={nameRef}
              aria-required="true"
              className={`${inputBase} min-w-0 flex-1 ${nameError ? 'border-danger/70' : ''}`}
              value={name}
              placeholder="p. ej. Personal o Trabajo"
              maxLength={60}
              spellCheck={false}
              onChange={(e) => {
                setName(e.target.value)
                setNameError(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  next()
                }
              }}
            />
            <AccountChip name={displayName} />
          </span>
          {nameError ? (
            <span role="alert" className="text-[11px] text-danger">
              {nameError}
            </span>
          ) : (
            <span className="text-[11px] text-dim">
              Solo para ti: es lo que verás en el chip de cada agente y abajo a la izquierda.
            </span>
          )}
        </div>
        <p className="mt-2 text-[11px] leading-snug text-dim">
          Las skills, el CLAUDE.md y los ajustes de cada repositorio valen para todas las cuentas que trabajen en él.
        </p>
      </>
    )
    footer = (
      <>
        <span className="flex-1" />
        <button type="button" className={buttonClass.ghost} onClick={onClose}>
          Cancelar
        </button>
        <button type="button" className={buttonClass.primary} onClick={next}>
          Siguiente
        </button>
      </>
    )
  } else if (step === 2) {
    const terminalState =
      shownPhase === 'idle' || shownPhase === 'starting'
        ? 'sin empezar'
        : ownTask
          ? setupStatusText(ownTask)
          : 'en curso'
    body = (
      <>
        <p className="leading-relaxed text-muted">
          Orquesta abre el inicio de sesión del propio <code>claude</code> en una terminal, con la carpeta de
          configuración de esta cuenta. Tú terminas en el navegador, como siempre.
        </p>
        <dl className="grid grid-cols-[max-content_1fr] items-center gap-x-3.5 gap-y-1 rounded-md bg-raised px-3 py-2">
          <dt className="text-dim">Cuenta</dt>
          <dd className="flex min-w-0 items-center gap-2">
            <AccountChip name={displayName} />
            <span className="text-dim">cuenta de Claude</span>
          </dd>
          <dt className="text-dim">Equipo</dt>
          <dd>Este equipo</dd>
        </dl>
        <div className="overflow-hidden rounded-md border border-line bg-bg">
          <div className="flex items-center gap-1.5 border-b border-line px-2.5 py-1 text-[11px] text-muted">
            <span>Terminal · Este equipo</span>
            <span className="ml-auto text-dim">{shownPhase === 'checking' ? 'comprobando la sesión…' : terminalState}</span>
          </div>
          <div className="h-48">
            {taskId ? (
              <TerminalView kind="proc" id={taskId} visible focused alive={ownTask?.status === 'running'} inline />
            ) : (
              <p className="px-3 py-2 text-dim">
                {shownPhase === 'starting'
                  ? 'Abriendo la terminal…'
                  : 'Pulsa «Iniciar sesión» para abrir aquí el inicio de sesión de Claude Code.'}
              </p>
            )}
          </div>
        </div>
        {shownPhase === 'ok' && account?.auth && (
          <p className="flex items-center gap-1.5 text-status-done">
            <CheckIcon className="size-3.5" />
            Sesión iniciada{account.auth.email ? ` como ${account.auth.email}` : ''}
            {planLabel(account.auth.plan) ? ` · plan ${planLabel(account.auth.plan)}` : ''}
          </p>
        )}
        {shownPhase === 'error' && (
          <Notice tone="error">
            <span className="text-fg">No se completó el inicio de sesión. </span>
            Se canceló en el navegador o pasó demasiado tiempo. No se ha guardado nada; puedes reintentarlo.
          </Notice>
        )}
        {failure && <Notice tone="error">{failure}</Notice>}
        <Notice>
          <span className="flex items-start gap-2">
            <LockIcon className="mt-0.5 size-3 shrink-0" />
            <span>
              <span className="text-fg">Orquesta no ve tu contraseña: el inicio de sesión lo hace Claude Code. </span>
              Las credenciales se quedan en la carpeta de la cuenta, en este equipo.
            </span>
          </span>
        </Notice>
      </>
    )
    const mainLabel =
      shownPhase === 'ok'
        ? 'Continuar'
        : busy
          ? 'Esperando…'
          : shownPhase === 'error' || failure
            ? 'Reintentar'
            : 'Iniciar sesión'
    footer = (
      <>
        <span className="flex-1 text-[11px] text-dim">
          {busy && shownPhase !== 'starting' ? 'Termina el inicio de sesión en el navegador.' : ''}
        </span>
        {adding && accountId === null && (
          <button type="button" className={buttonClass.ghost} disabled={busy} onClick={() => setStep(1)}>
            Atrás
          </button>
        )}
        <button
          type="button"
          className={buttonClass.primary}
          disabled={busy}
          onClick={() => (shownPhase === 'ok' ? setStep(3) : void startLogin())}
        >
          {mainLabel}
        </button>
      </>
    )
  } else {
    const plan = planLabel(account?.auth?.plan ?? null)
    const isGlobal = accounts?.defaultAccountId === accountId
    body = (
      <>
        <div className="flex items-center gap-4">
          <span className="relative flex">
            <ClaudeLogo size={46} />
            <span className="absolute -right-1 -bottom-1 flex size-[18px] items-center justify-center rounded-full border-2 border-panel bg-status-done text-bg">
              <CheckIcon className="size-2.5" />
            </span>
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-[11px] text-dim">{adding ? 'Cuenta añadida' : 'Sesión iniciada de nuevo'}</span>
            <span className="flex items-center gap-2 text-[13px]">
              <AccountChip name={displayName} />
              <span className="text-[11px] text-dim">cuenta de Claude</span>
            </span>
            <span className="text-[11px] text-muted select-text" data-account-result>
              {[account?.auth?.email, plan ? `plan ${plan}` : null, 'sesión iniciada en este equipo']
                .filter(Boolean)
                .join(' · ')}
            </span>
          </span>
        </div>
        {adding && !isGlobal && (
          <label className="flex cursor-pointer items-center gap-2 text-fg">
            <input
              type="checkbox"
              className="accent-accent"
              checked={makeGlobal}
              onChange={(e) => setMakeGlobal(e.target.checked)}
            />
            Usarla como cuenta global para nuevos agentes
          </label>
        )}
        {failure && <Notice tone="error">{failure}</Notice>}
        <p className="text-[11px] leading-snug text-dim">
          Ya aparece en Ajustes → Cuentas y abajo a la izquierda. Para que un agente la use, elígela en «Nuevo agente
          con opciones…» o ponla por defecto en un repositorio (sus Ajustes) o en un space (su ⋯ en la columna
          izquierda).
        </p>
      </>
    )
    footer = (
      <>
        <span className="flex-1" />
        <button type="button" className={buttonClass.primary} onClick={() => void finish()}>
          Listo
        </button>
      </>
    )
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/30 pt-[9vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        // Las teclas no siguen hasta el modal de ajustes de debajo (su Tab y su Esc son los suyos).
        onKeyDown={(e) => {
          onKeyDown(e)
          e.stopPropagation()
        }}
        className="floating flex max-h-[84vh] w-[620px] max-w-[92vw] flex-col rounded-lg border border-line bg-panel outline-none"
      >
        <div className="flex items-start gap-3 px-4 pt-3 pb-2.5">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="truncate text-[13px] font-medium tracking-wide text-fg">
              {title}
            </h2>
            <p className="text-[11px] text-dim">
              Paso {stepIndex + 1} de {steps.length} · {steps[stepIndex]}
            </p>
          </div>
          <button type="button" className={iconButton} aria-label="Cerrar" title="Cerrar (Esc)" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <Steps steps={steps} current={stepIndex} />
        <div className="flex min-h-[260px] flex-col gap-3.5 overflow-y-auto px-4 py-4">{body}</div>
        <div className="flex items-center gap-2 border-t border-line px-4 py-2.5">{footer}</div>
      </div>
    </div>,
    document.body
  )
}
