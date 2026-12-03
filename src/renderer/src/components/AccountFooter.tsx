import type { ClaudeAuthStatus } from '@shared/types'
import { useStore } from '@renderer/state/store'

/** Inicial para el círculo: la del email (o la organización); «?» si no hay nada. */
function initial(auth: ClaudeAuthStatus): string {
  const source = auth.email ?? auth.orgName ?? ''
  const ch = source.trim().charAt(0)
  return ch ? ch.toUpperCase() : '?'
}

function accountTooltip(auth: ClaudeAuthStatus): string {
  return [
    auth.email ?? 'Cuenta sin email',
    auth.orgName ? `Organización: ${auth.orgName}` : null,
    auth.method ? `Método: ${auth.method}` : null,
    auth.plan ? `Plan: ${auth.plan}` : null
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * Cuenta de Claude Code al pie de la barra izquierda. Hoy una sola (la de `claude auth status`);
 * la fila está pensada para convertirse en selector cuando haya varias.
 */
export function AccountFooter(): React.JSX.Element {
  const authStatus = useStore((s) => s.authStatus)
  const claudePath = useStore((s) => s.appInfo?.claudePath ?? null)
  const loginTask = useStore((s) => s.setupTasks.login)
  const runSetup = useStore((s) => s.runSetup)
  const showProc = useStore((s) => s.showProc)
  const hasSpaces = useStore((s) => s.spaces.length > 0)
  const loggingIn = loginTask?.status === 'running'

  if (authStatus?.loggedIn) {
    const name = authStatus.email ?? authStatus.orgName ?? authStatus.method ?? 'Cuenta'
    return (
      <div
        className="flex h-11 shrink-0 items-center gap-2.5 border-t border-line bg-panel px-3"
        title={accountTooltip(authStatus)}
      >
        <span
          className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent/15 text-[11px] font-semibold text-accent ring-1 ring-accent/35"
          aria-hidden
        >
          {initial(authStatus)}
        </span>
        <span className="min-w-0 flex-1 truncate text-muted select-text">{name}</span>
        {authStatus.plan && (
          <span className="shrink-0 rounded border border-line px-1.5 text-[10px] leading-4 tracking-wider text-muted uppercase">{authStatus.plan}</span>
        )}
      </div>
    )
  }

  const status =
    authStatus === null
      ? 'Comprobando…'
      : authStatus.loggedIn === false
        ? 'Sin sesión'
        : 'No se pudo comprobar la sesión'

  return (
    <div className="flex h-11 shrink-0 items-center gap-2.5 border-t border-line bg-panel px-3">
      <span
        className="flex size-6 shrink-0 items-center justify-center rounded-full border border-dashed border-line text-[11px] text-dim"
        aria-hidden
      >
        ?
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
  )
}
