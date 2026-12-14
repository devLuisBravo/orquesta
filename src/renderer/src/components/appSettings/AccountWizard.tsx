import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PROVIDER_INFO, type ProviderDeviceLogin, type ProviderId } from '@shared/providers'
import type { AccountsState, AgentDataEvent, SetupTaskInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { errorMessage, getApi, machineApi } from '@renderer/lib/api'
import { findAccount, globalAccount, planLabel, providerShortName, validateAccountName } from '@renderer/lib/account'
import { addableProviders, notInstalledText, providerInstallTask, providerName } from '@renderer/lib/providers'
import { findLoginUrl, LOGIN_OUTPUT_TAIL, loginTaskKey, setupStatusText } from '@renderer/lib/setup'
import { machineKey } from '@renderer/lib/machines'
import { terminalSource } from '@renderer/lib/terminalBus'
import { CheckIcon, LockIcon } from '../icons'
import { useDialogFocus } from '../dialogs/useDialogFocus'
import '../dialogs/dialogs.css'
import { TerminalView } from '../terminal/TerminalView'
import { AccountChip } from '../accounts/AccountChip'
import { inputBase, Notice } from '../settings/ui'
import { Button, IconButton } from '../ui/Button'
import { CloseSmall } from '../ui/UiIcons'
import { ProviderLogo } from '../ui/ProviderLogo'
import { HelpTip, Tooltip } from '../ui/Tooltip'

/**
 * La IA elegida no está en esa máquina: «Instalar» con su instalador oficial y la terminal debajo (al terminar, el store
 * vuelve a buscar las CLIs y el aviso desaparece). Sin la tarea en su anfitrión (uno anterior), solo el aviso.
 */
function MissingProvider({ machineId, provider }: { machineId: string; provider: ProviderId }): React.JSX.Element {
  const remote = useStore((s) => machineId !== s.localMachineId)
  const installTask = useStore((s) =>
    providerInstallTask(provider, s.machines.find((m) => m.machineId === machineId)?.hostCaps)
  )
  const install = useStore((s) => (installTask ? (setupTasksOn(s, machineId)[installTask] ?? null) : null))
  const upsertSetupTask = useStore((s) => s.upsertSetupTask)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const running = install?.status === 'running'

  async function run(): Promise<void> {
    if (!installTask) return
    setBusy(true)
    setError(null)
    try {
      upsertSetupTask(await machineApi(machineId).setup.run(installTask, LOGIN_SIZE.cols, LOGIN_SIZE.rows), machineId)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Notice tone="warn">
        <span className="flex items-center gap-2.5">
          <span className="min-w-0 flex-1">{notInstalledText(provider)}</span>
          {installTask && (
            <Button size="sm" disabled={busy || running} onClick={() => void run()}>
              {running ? 'Instalando…' : 'Instalar'}
            </Button>
          )}
        </span>
      </Notice>
      {error && <Notice tone="error">{error}</Notice>}
      {install && (
        <div className="overflow-hidden rounded-row border border-hairline bg-bg">
          <div className="flex items-center gap-1.5 border-b border-hairline px-3 py-1.5 text-[12px] text-muted">
            <span>Instalar {providerName(provider)}</span>
            <span className="ml-auto text-dim">{setupStatusText(install)}</span>
          </div>
          <div className="h-40">
            <TerminalView
              kind="proc"
              id={remote ? machineKey(machineId, install.id) : install.id}
              visible
              alive={running}
              inline
            />
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * Añadir una cuenta (3 pasos) o volver a iniciar sesión en una que ya existe (2 pasos). Con `provider`, añadir empieza
 * con esa IA elegida y su nombre como nombre de la cuenta (p. ej. desde la bienvenida).
 */
export type WizardTarget = { kind: 'add'; provider?: ProviderId } | { kind: 'login'; accountId: string }

/** idle: sin lanzar · starting: llamando a main · running: terminal en marcha · ok / error: terminó. */
type Phase = 'idle' | 'starting' | 'running' | 'ok' | 'error'

/** Tamaño inicial del PTY del inicio de sesión; la terminal lo ajusta al mostrarse. */
const LOGIN_SIZE = { cols: 100, rows: 14 }

function Steps({ steps, current }: { steps: string[]; current: number }): React.JSX.Element {
  return (
    <ol
      className="grid gap-2 px-6 pt-2"
      style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}
    >
      {steps.map((label, i) => {
        const state = i < current ? 'done' : i === current ? 'current' : 'todo'
        return (
          <li key={label} className="flex flex-col gap-1.5" aria-current={state === 'current' ? 'step' : undefined}>
            <span
              className={`h-[3px] rounded-pill ${
                state === 'current' ? 'bg-fg' : state === 'done' ? 'bg-fg opacity-40' : 'bg-track'
              }`}
            />
            <span className={`text-[12px] ${state === 'current' ? 'font-semibold text-fg' : 'text-dim'}`}>{label}</span>
          </li>
        )
      })}
    </ol>
  )
}

type OrquestaState = ReturnType<typeof useStore.getState>

/** Cuentas de una máquina en el store: las de esta ventana o las de otra conectada. */
export function accountsOn(state: OrquestaState, machineId: string): AccountsState | null {
  return machineId === state.localMachineId ? state.accounts : (state.remoteAccounts[machineId] ?? null)
}

/** Tareas de bienvenida (instalar, inicios de sesión) de una máquina en el store. */
export function setupTasksOn(state: OrquestaState, machineId: string): Record<string, SetupTaskInfo> {
  return machineId === state.localMachineId ? state.setupTasks : (state.remoteSetupTasks[machineId] ?? EMPTY_TASKS)
}

const EMPTY_TASKS: Record<string, SetupTaskInfo> = {}

/**
 * La URL del inicio de sesión que `claude` escribe en la terminal `key` de otra máquina. Allí intenta abrir el
 * navegador de esa máquina, que no es la tuya: la primera que aparece se abre sola aquí (solo https de los dominios de
 * su proveedor, ver `findLoginUrl`). Devuelve la última encontrada, para el botón «Abrir en el navegador».
 */
function useRemoteLoginUrl(key: string | null, provider: ProviderId): string | null {
  const [found, setFound] = useState<{ key: string; url: string } | null>(null)
  useEffect(() => {
    if (!key) return
    const source = terminalSource('proc', key)
    let alive = true
    let tail = ''
    let seq = -1
    let ready = false
    let opened = false
    const pending: AgentDataEvent[] = []
    const scan = (): void => {
      const url = findLoginUrl(tail, provider)
      if (!url) return
      setFound((prev) => (prev?.key === key && prev.url === url ? prev : { key, url }))
      if (opened) return
      opened = true
      getApi()
        .shell.openExternal(url)
        .catch(() => undefined)
    }
    const apply = (event: AgentDataEvent): void => {
      if (event.reset) tail = event.data
      else if (event.seq <= seq) return
      else tail += event.data
      seq = event.seq
      tail = tail.slice(-LOGIN_OUTPUT_TAIL)
      scan()
    }
    const off = source.subscribe((event) => {
      if (!alive) return
      if (ready) apply(event)
      else pending.push(event)
    })
    source
      .getBuffer()
      .then((snapshot) => {
        if (!alive) return
        tail = snapshot.data.slice(-LOGIN_OUTPUT_TAIL)
        seq = snapshot.seq
        ready = true
        scan()
        for (const event of pending.splice(0)) apply(event)
      })
      .catch(() => {
        ready = true
      })
    return () => {
      alive = false
      off()
    }
  }, [key, provider])
  return found?.key === key ? found.url : null
}

/**
 * Código y página del inicio de sesión por código de dispositivo (Grok) de una cuenta: lo último de `account:device`
 * o, si aún no llegó nada por ahí (p. ej. al abrir «Ver terminal»), lo que trae la lista de cuentas.
 */
export function useAccountDevice(
  machineId: string,
  accountId: string | null,
  fallback: ProviderDeviceLogin | null | undefined
): ProviderDeviceLogin {
  const [live, setLive] = useState<(ProviderDeviceLogin & { accountId: string }) | null>(null)
  useEffect(() => {
    if (!accountId) return
    return machineApi(machineId).accounts.onDevice((event) => {
      if (event.accountId === accountId) setLive({ accountId, code: event.code, url: event.url })
    })
  }, [machineId, accountId])
  const own = live?.accountId === accountId ? live : null
  return { code: own?.code ?? fallback?.code ?? null, url: own?.url ?? fallback?.url ?? null }
}

/**
 * Asistente «Añadir cuenta»: 1) qué IA (entre las que anuncia la máquina) y nombre (obligatorio); 2) inicio de sesión
 * de su propia CLI en una terminal, con una carpeta de configuración solo para esa cuenta (en Grok, con un código que
 * se aprueba en una página); 3) hecho (correo y plan). Con `kind: 'login'` empieza
 * en el paso 2 de una cuenta que ya existe (y, si su inicio de sesión ya está en marcha, muestra esa terminal).
 * Todo en la máquina `machineId` (la terminal también es de allí). Va encima del modal de ajustes.
 */
export function AccountWizard({
  target,
  machineId,
  onClose,
  onDone
}: {
  target: WizardTarget
  machineId: string
  onClose(): void
  /** «Listo»: la cuenta añadida o con la sesión iniciada. */
  onDone(accountId: string): void
}): React.JSX.Element {
  const adding = target.kind === 'add'
  const steps = adding ? ['Nombre', 'Iniciar sesión', 'Hecho'] : ['Iniciar sesión', 'Hecho']
  const remote = useStore((s) => machineId !== s.localMachineId)
  const machineName = useStore((s) =>
    machineId === s.localMachineId
      ? 'Este equipo'
      : (s.machines.find((m) => m.machineId === machineId)?.name ?? 'otra máquina')
  )
  const accounts = useStore((s) => accountsOn(s, machineId))
  const hostInfo = useStore((s) => (machineId === s.localMachineId ? s.appInfo : (s.remoteHostInfo[machineId] ?? null)))
  const upsertSetupTask = useStore((s) => s.upsertSetupTask)
  const setAccounts = useStore((s) => s.setAccounts)
  const setGlobalAccount = useStore((s) => s.setGlobalAccount)
  const api = machineApi(machineId)

  const [accountId, setAccountId] = useState<string | null>(target.kind === 'login' ? target.accountId : null)
  const account = findAccount(accounts, accountId)
  // La IA: la de la cuenta si ya existe; si no, la elegida o la primera instalada de las que anuncia la máquina.
  // Versión de Orquesta de la máquina: la que manda su anfitrión o, si no, la de la conexión.
  const machineHostVersion = useStore((s) => s.machines.find((m) => m.machineId === machineId)?.hostVersion ?? null)
  const addable = addableProviders(hostInfo, {
    machineName,
    hostVersion: hostInfo?.appVersion || machineHostVersion
  })
  const [pickedProvider, setPickedProvider] = useState<ProviderId | null>(
    target.kind === 'add' ? (target.provider ?? null) : null
  )
  const provider: ProviderId =
    account?.provider ??
    pickedProvider ??
    addable.find((p) => p.unavailable === null && p.installed !== false)?.id ??
    'claude'
  const chosen = addable.find((p) => p.id === provider)
  // Una IA que su anfitrión no admite (antiguo): ni se instala ni se sigue; solo el motivo.
  const providerUnavailable = account ? null : (chosen?.unavailable ?? null)
  const providerMissing = providerUnavailable === null && chosen?.installed === false
  const toolName = providerName(provider)
  const shortName = providerShortName(provider)
  const deviceLogin = PROVIDER_INFO[provider].capabilities.login === 'device-code'
  // Si ya había un inicio de sesión en marcha (p. ej. «Ver terminal»), se sigue ese.
  const [initialTask] = useState<SetupTaskInfo | null>(() => {
    if (target.kind !== 'login') return null
    const task = setupTasksOn(useStore.getState(), machineId)[loginTaskKey(target.accountId)]
    return task?.status === 'running' ? task : null
  })
  const [step, setStep] = useState(adding ? 1 : 2)
  // Con la IA ya elegida, su nombre («Grok»), si ninguna cuenta se llama así.
  const [name, setName] = useState(() => {
    if (target.kind !== 'add' || !target.provider) return ''
    const suggested = providerShortName(target.provider)
    return validateAccountName(suggested, accounts?.accounts ?? []) ? '' : suggested
  })
  const [nameError, setNameError] = useState<string | null>(null)
  const [taskId, setTaskId] = useState<string | null>(initialTask?.id ?? null)
  const [phase, setPhase] = useState<Phase>(initialTask ? 'running' : 'idle')
  const [failure, setFailure] = useState<string | null>(null)
  // Si la global no tiene sesión, la nueva se ofrece ya marcada como global.
  const [makeGlobal, setMakeGlobal] = useState(() => globalAccount(accounts)?.auth?.loggedIn === false)
  const task = useStore((s) => (accountId ? (setupTasksOn(s, machineId)[loginTaskKey(accountId)] ?? null) : null))
  const ownTask = task !== null && task.id === taskId ? task : null
  // En otra máquina, la terminal se identifica con su clave (`machineId|id`).
  const terminalKey = taskId ? (remote ? machineKey(machineId, taskId) : taskId) : null
  const loginUrl = useRemoteLoginUrl(
    remote && !deviceLogin && ownTask?.status === 'running' ? terminalKey : null,
    provider
  )
  const device = useAccountDevice(machineId, deviceLogin ? accountId : null, account?.device)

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
        state = await machineApi(machineId).accounts.refresh()
        setAccounts(state, machineId)
      } catch {
        state = accountsOn(useStore.getState(), machineId)
      }
      if (cancelled) return
      setPhase(findAccount(state, accountId)?.auth?.loggedIn === true ? 'ok' : 'error')
    })()
    return () => {
      cancelled = true
    }
  }, [exited, accountId, machineId, setAccounts])

  const shownPhase: Phase | 'checking' = exited ? 'checking' : phase
  const busy = shownPhase === 'starting' || shownPhase === 'running' || shownPhase === 'checking'
  const displayName = account?.name ?? (name.trim() || 'Nombre')

  function next(): void {
    if (providerMissing || providerUnavailable) return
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
        // Claude, con el canal de siempre (vale con cualquier anfitrión); los demás, con el de su proveedor.
        const created =
          provider === 'claude'
            ? await api.accounts.create(name.trim(), LOGIN_SIZE.cols, LOGIN_SIZE.rows)
            : await api.accounts.createFor(provider, name.trim(), LOGIN_SIZE.cols, LOGIN_SIZE.rows)
        setAccountId(created.account.id)
        info = created.login
      } else {
        info = await api.accounts.login(accountId, LOGIN_SIZE.cols, LOGIN_SIZE.rows)
      }
      upsertSetupTask(info, machineId)
      setTaskId(info.id)
      setPhase('running')
    } catch (err) {
      setFailure(errorMessage(err))
      setPhase('idle')
    }
  }

  function openDevicePage(): void {
    if (!device.url) return
    getApi()
      .accounts.openDevice(device.url)
      .catch((err: unknown) => setFailure(errorMessage(err)))
  }

  async function finish(): Promise<void> {
    if (!accountId) return
    if (makeGlobal) {
      try {
        await setGlobalAccount(accountId, machineId)
      } catch (err) {
        setFailure(`No se pudo usar como cuenta global: ${errorMessage(err)}`)
        return
      }
    }
    onDone(accountId)
  }

  const stepIndex = adding ? step - 1 : step - 2
  const where = remote ? ` en «${machineName}»` : ''
  const title = adding ? `Añadir cuenta${where}` : `Iniciar sesión · ${account?.name ?? 'cuenta'}${where}`

  let body: React.ReactNode
  let footer: React.ReactNode
  if (step === 1) {
    body = (
      <>
        {addable.length > 1 ? (
          <div role="radiogroup" aria-label="IA de la cuenta" className="flex flex-wrap gap-2">
            {addable.map((option) => {
              const missing = option.installed === false
              const disabled = missing || option.unavailable !== null
              const checked = option.id === provider
              return (
                <Tooltip
                  key={option.id}
                  content={option.unavailable ?? (missing ? notInstalledText(option.id) : null)}
                >
                  <label
                    className={`flex min-w-[150px] items-center gap-2.5 rounded-row border px-3 py-2.5 ${
                      checked ? 'border-accent bg-selected' : 'border-hairline bg-fill-soft'
                    } ${disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-fill'}`}
                  >
                    <input
                      type="radio"
                      name="account-provider"
                      className="accent-accent"
                      checked={checked}
                      disabled={disabled}
                      onChange={() => setPickedProvider(option.id)}
                    />
                    <ProviderLogo provider={option.id} size={20} className="text-muted" />
                    <span className="text-[13px] text-fg">{option.name}</span>
                    {option.unavailable !== null ? (
                      <span className="text-[12px] text-dim">no disponible</span>
                    ) : (
                      missing && <span className="text-[12px] text-dim">no instalado</span>
                    )}
                  </label>
                </Tooltip>
              )
            })}
          </div>
        ) : (
          <div className="flex items-center gap-2.5 rounded-row bg-fill-soft px-3 py-2.5">
            <ProviderLogo provider={provider} size={22} className="text-muted" />
            <span className="text-[13px] text-fg">Cuenta de {shortName}</span>
            <HelpTip label={`Más información: cuenta de ${shortName}`}>
              {provider === 'claude'
                ? 'Con tu suscripción de Claude. El inicio de sesión lo hace Claude Code.'
                : `Con tu cuenta de ${shortName}. El inicio de sesión lo hace ${toolName}.`}
            </HelpTip>
          </div>
        )}
        {addable
          .filter((option) => option.unavailable !== null)
          .map((option) => (
            <p key={option.id} className="text-[12px] text-dim" data-provider-unavailable={option.id}>
              {option.unavailable}
            </p>
          ))}
        {providerMissing && <MissingProvider machineId={machineId} provider={provider} />}
        <div className="flex flex-col gap-1.5">
          <span className="flex items-center gap-1.5">
            <label htmlFor={nameId} className="text-muted">
              Nombre de la cuenta <span className="text-dim">(obligatorio)</span>
            </label>
            <HelpTip label="Más información: nombre de la cuenta">
              Solo para ti: lo verás en el chip de cada agente.
            </HelpTip>
          </span>
          <span className="flex max-w-[380px] items-center gap-2.5">
            <input
              id={nameId}
              ref={nameRef}
              aria-required="true"
              className={`${inputBase} min-w-0 flex-1 ${nameError ? 'border-error' : ''}`}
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
            <AccountChip name={displayName} provider={provider} />
          </span>
          {nameError && (
            <span role="alert" className="text-[12px] text-error">
              {nameError}
            </span>
          )}
        </div>
      </>
    )
    footer = (
      <>
        <Button onClick={onClose}>Cancelar</Button>
        <Button variant="primary" disabled={providerMissing || providerUnavailable !== null} onClick={next}>
          Siguiente
        </Button>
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
        <p className="flex items-center gap-1.5 text-muted">
          {deviceLogin
            ? 'Abre la página, escribe el código y aprueba el acceso.'
            : 'Inicia sesión en la terminal y termina en el navegador, como siempre.'}
          <HelpTip label="Más información: inicio de sesión">
            Orquesta abre el inicio de sesión de <code>{PROVIDER_INFO[provider].cli}</code> en una terminal.
          </HelpTip>
        </p>
        <dl className="grid grid-cols-[max-content_1fr] items-center gap-x-3.5 gap-y-1 rounded-row bg-fill-soft px-4 py-2.5">
          <dt className="text-dim">Cuenta</dt>
          <dd className="flex min-w-0 items-center gap-2">
            <AccountChip name={displayName} provider={provider} />
            <span className="text-dim">cuenta de {shortName}</span>
          </dd>
          <dt className="text-dim">Equipo</dt>
          <dd>{machineName}</dd>
        </dl>
        <div className="overflow-hidden rounded-row border border-hairline bg-bg">
          <div className="flex items-center gap-1.5 border-b border-hairline px-3 py-1.5 text-[12px] text-muted">
            <span>Terminal · {machineName}</span>
            <span className="ml-auto text-dim">{shownPhase === 'checking' ? 'comprobando la sesión…' : terminalState}</span>
          </div>
          <div className="h-48">
            {terminalKey ? (
              <TerminalView
                kind="proc"
                id={terminalKey}
                visible
                focused
                alive={ownTask?.status === 'running'}
                inline
              />
            ) : (
              <p className="px-3 py-2 text-dim">
                {shownPhase === 'starting'
                  ? 'Abriendo la terminal…'
                  : `Pulsa «Iniciar sesión» para abrir aquí el inicio de sesión de ${toolName}.`}
              </p>
            )}
          </div>
        </div>
        {deviceLogin && busy && shownPhase !== 'starting' && (
          <div className="flex items-center gap-3 rounded-row bg-code-bg px-4 py-3" data-device-login>
            <span className="text-[12px] text-dim">Código</span>
            <span className="min-w-0 truncate font-mono text-[18px] tracking-[0.18em] text-fg select-text">
              {device.code ?? '…'}
            </span>
            <span className="flex-1" />
            <Button variant="primary" className="shrink-0" disabled={!device.url} onClick={openDevicePage}>
              Abrir página
            </Button>
          </div>
        )}
        {remote && !deviceLogin && busy && shownPhase !== 'starting' && (
          <div className="flex flex-col gap-1.5 rounded-row bg-fill-soft px-4 py-2.5 leading-relaxed text-muted">
            <span>
              El navegador se abre en este equipo, no en «{machineName}». Si al terminar te da un código, pégalo en la
              terminal de arriba y pulsa Enter.
            </span>
            {loginUrl ? (
              <span className="flex items-center gap-2">
                <Button size="sm" onClick={() => void getApi().shell.openExternal(loginUrl).catch(() => undefined)}>
                  Abrir en el navegador
                </Button>
                <Tooltip content={loginUrl}>
                  <span className="min-w-0 truncate text-dim select-text">{new URL(loginUrl).host}</span>
                </Tooltip>
              </span>
            ) : (
              <span className="text-dim">Esperando la dirección de inicio de sesión…</span>
            )}
          </div>
        )}
        {shownPhase === 'ok' && account?.auth && (
          <p className="flex items-center gap-1.5 text-done">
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
        <p className="flex items-center gap-2 text-muted">
          <LockIcon className="size-3 shrink-0" />
          <span className="min-w-0">Orquesta no ve tu contraseña: el inicio de sesión lo hace {toolName}.</span>
          <HelpTip label="Más información: credenciales">
            Las credenciales se quedan en la carpeta de la cuenta, en {remote ? `«${machineName}»` : 'este equipo'}.
          </HelpTip>
        </p>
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
        <span className="flex-1 text-[12px] text-dim">
          {busy && shownPhase !== 'starting'
            ? deviceLogin
              ? 'Esperando la aprobación…'
              : 'Termina el inicio de sesión en el navegador.'
            : ''}
        </span>
        {adding && accountId === null && (
          <Button variant="text" disabled={busy} onClick={() => setStep(1)}>
            Atrás
          </Button>
        )}
        <Button variant="primary" disabled={busy} onClick={() => (shownPhase === 'ok' ? setStep(3) : void startLogin())}>
          {mainLabel}
        </Button>
      </>
    )
  } else {
    const plan = planLabel(account?.auth?.plan ?? null)
    const isGlobal = accounts?.defaultAccountId === accountId
    body = (
      <>
        <div className="flex items-center gap-4">
          <span className="relative flex size-[46px] items-center justify-center rounded-pill bg-fill-soft">
            <ProviderLogo provider={provider} size={26} className="text-muted" />
            <span className="absolute -right-1 -bottom-1 flex size-[18px] items-center justify-center rounded-pill bg-done text-bg">
              <CheckIcon className="size-2.5" />
            </span>
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="flex items-center gap-1.5 text-[12px] text-dim">
              {adding ? 'Cuenta añadida' : 'Sesión iniciada de nuevo'}
              <HelpTip label="Más información: dónde usarla">
                Elígela en «Nuevo agente con opciones…» o ponla por defecto en un repo o un space.
              </HelpTip>
            </span>
            <span className="flex items-center gap-2 text-[13px]">
              <AccountChip name={displayName} provider={provider} />
              <span className="text-[12px] text-dim">cuenta de {shortName}</span>
            </span>
            <span className="text-[12px] text-muted select-text" data-account-result>
              {[
                account?.auth?.email,
                plan ? `plan ${plan}` : null,
                `sesión iniciada en ${remote ? `«${machineName}»` : 'este equipo'}`
              ]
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
      </>
    )
    footer = (
      <>
        <Button variant="primary" onClick={() => void finish()}>
          Listo
        </Button>
      </>
    )
  }

  return createPortal(
    <div
      className="dlg-scrim fixed inset-0 z-[60] flex items-start justify-center pt-[9vh]"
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
        className="ui-glass dlg flex max-h-[84vh] w-[620px] max-w-[92vw] flex-col outline-none"
      >
        <div className="dlg-head">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="dlg-title">
              {title}
            </h2>
            <p className="dlg-sub">
              Paso {stepIndex + 1} de {steps.length} · {steps[stepIndex]}
            </p>
          </div>
          <IconButton label="Cerrar" tip="Cerrar (Esc)" onClick={onClose}>
            <CloseSmall />
          </IconButton>
        </div>
        <Steps steps={steps} current={stepIndex} />
        <div className="flex min-h-[200px] flex-col gap-3.5 overflow-y-auto px-6 py-4">{body}</div>
        <div className="dlg-foot">{footer}</div>
      </div>
    </div>,
    document.body
  )
}
