import { useState } from 'react'
import type { SetupTaskInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { globalAccount } from '@renderer/lib/account'
import { loginTaskKey } from '@renderer/lib/setup'
import { HelpTip } from './ui/Tooltip'

const bannerButton = 'rounded border border-warn/40 px-2 py-0.5 hover:bg-warn/15 disabled:opacity-50'

/** Botón que lanza una tarea de bienvenida en el centro; si ya está en marcha, muestra su terminal. */
function SetupButton({
  info,
  label,
  onRun
}: {
  info: SetupTaskInfo | undefined
  label: string
  onRun(): void
}): React.JSX.Element {
  const showProc = useStore((s) => s.showProc)
  const machineId = useStore((s) => s.localMachineId)
  if (info?.status === 'running') {
    return (
      <button type="button" className={bannerButton} onClick={() => showProc({ kind: 'setup', machineId, id: info.id })}>
        Ver terminal
      </button>
    )
  }
  return (
    <button type="button" className={bannerButton} onClick={onRun}>
      {label}
    </button>
  )
}

/**
 * Avisos con spaces ya creados: falta `claude` o la cuenta global no tiene sesión. Sus terminales se abren
 * en el centro.
 */
export function ClaudeBanners(): React.JSX.Element | null {
  const appInfo = useStore((s) => s.appInfo)
  const global = useStore((s) => globalAccount(s.accounts))
  const several = useStore((s) => (s.accounts?.accounts.length ?? 0) > 1)
  const install = useStore((s) => s.setupTasks['install-claude'])
  const login = useStore((s) => (global ? s.setupTasks[loginTaskKey(global.id)] : undefined))
  const runSetup = useStore((s) => s.runSetup)
  const loginAccount = useStore((s) => s.loginAccount)
  const recheckClaude = useStore((s) => s.recheckClaude)
  const refreshAccounts = useStore((s) => s.refreshAccounts)
  const [checking, setChecking] = useState(false)

  async function check(action: () => Promise<void>): Promise<void> {
    setChecking(true)
    await action()
    setChecking(false)
  }

  if (!appInfo) return null

  if (!appInfo.claudePath) {
    return (
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-warn/30 bg-warn/10 px-4 py-2 text-warn">
        <span className="flex-1">
          No se encontró Claude Code (<code>claude</code>): sin él no se lanzan agentes.
        </span>
        <SetupButton info={install} label="Instalar" onRun={() => void runSetup('install-claude', true)} />
        <button type="button" className={bannerButton} disabled={checking} onClick={() => void check(recheckClaude)}>
          {checking ? 'Buscando…' : 'Buscar de nuevo'}
        </button>
      </div>
    )
  }

  if (global?.auth?.loggedIn === false) {
    return (
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-warn/30 bg-warn/10 px-4 py-2 text-warn">
        {several ? (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="min-w-0 truncate">La cuenta global («{global.name}») no tiene la sesión iniciada.</span>
            <HelpTip label="Más información: cuenta sin sesión">
              Los agentes nuevos usarán otra cuenta con sesión, si la hay.
            </HelpTip>
          </span>
        ) : (
          <span className="flex-1">No hay sesión de Claude iniciada. Los agentes no podrán trabajar.</span>
        )}
        <SetupButton info={login} label="Iniciar sesión" onRun={() => void loginAccount(global.id, true)} />
        <button
          type="button"
          className={bannerButton}
          disabled={checking}
          onClick={() => void check(refreshAccounts)}
        >
          {checking ? 'Comprobando…' : 'Comprobar de nuevo'}
        </button>
      </div>
    )
  }

  return null
}
