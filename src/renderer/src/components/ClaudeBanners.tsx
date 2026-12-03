import { useState } from 'react'
import type { SetupTask } from '@shared/types'
import { useStore } from '@renderer/state/store'

const bannerButton = 'rounded border border-warn/40 px-2 py-0.5 hover:bg-warn/15 disabled:opacity-50'

/** Botón que lanza una tarea de bienvenida en el centro; si ya está en marcha, muestra su terminal. */
function SetupButton({ task, label }: { task: SetupTask; label: string }): React.JSX.Element {
  const info = useStore((s) => s.setupTasks[task])
  const runSetup = useStore((s) => s.runSetup)
  const showProc = useStore((s) => s.showProc)
  if (info?.status === 'running') {
    return (
      <button type="button" className={bannerButton} onClick={() => showProc({ kind: 'setup', id: info.id })}>
        Ver terminal
      </button>
    )
  }
  return (
    <button type="button" className={bannerButton} onClick={() => void runSetup(task, true)}>
      {label}
    </button>
  )
}

/** Avisos con spaces ya creados: falta `claude` o no hay sesión. Sus terminales se abren en el centro. */
export function ClaudeBanners(): React.JSX.Element | null {
  const appInfo = useStore((s) => s.appInfo)
  const authStatus = useStore((s) => s.authStatus)
  const recheckClaude = useStore((s) => s.recheckClaude)
  const refreshAuth = useStore((s) => s.refreshAuth)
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
          No se encontró Claude Code (<code>claude</code>). Sin él no se pueden lanzar agentes.
        </span>
        <SetupButton task="install-claude" label="Instalar" />
        <button type="button" className={bannerButton} disabled={checking} onClick={() => void check(recheckClaude)}>
          {checking ? 'Buscando…' : 'Buscar de nuevo'}
        </button>
      </div>
    )
  }

  if (authStatus?.loggedIn === false) {
    return (
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-warn/30 bg-warn/10 px-4 py-2 text-warn">
        <span className="flex-1">No hay sesión de Claude iniciada. Los agentes no podrán trabajar.</span>
        <SetupButton task="login" label="Iniciar sesión" />
        <button type="button" className={bannerButton} disabled={checking} onClick={() => void check(refreshAuth)}>
          {checking ? 'Comprobando…' : 'Comprobar de nuevo'}
        </button>
      </div>
    )
  }

  return null
}
