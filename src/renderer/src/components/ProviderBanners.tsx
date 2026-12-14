import { useState } from 'react'
import { PROVIDER_INFO } from '@shared/providers'
import type { SetupTaskInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { providerInstallCommand, providerInstallTask } from '@renderer/lib/providers'
import { providerNotices, type ProviderNotice } from '@renderer/lib/providerNotices'
import { loginTaskKey } from '@renderer/lib/setup'
import { AccountWizard, type WizardTarget } from './appSettings/AccountWizard'
import { CopyCommandButton } from './ui/CopyCommandButton'
import { HelpTip } from './ui/Tooltip'

const bannerButton = 'rounded border border-warn/40 px-2 py-0.5 hover:bg-warn/15 disabled:opacity-50'
const bannerClass = 'flex shrink-0 flex-wrap items-center gap-3 border-b border-warn/30 bg-warn/10 px-4 py-2 text-warn'

/** Botón que lanza una tarea de bienvenida en el centro; si ya está en marcha, muestra su terminal. */
function SetupButton({
  info,
  label,
  onRun
}: {
  info: SetupTaskInfo | null | undefined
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

/** Botón con su propio «Buscando…»/«Comprobando…» mientras dura. */
function CheckButton({ label, busyLabel, onCheck }: { label: string; busyLabel: string; onCheck(): Promise<void> }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      className={bannerButton}
      disabled={busy}
      onClick={() => {
        setBusy(true)
        void onCheck().finally(() => setBusy(false))
      }}
    >
      {busy ? busyLabel : label}
    </button>
  )
}

/** Un aviso de una IA. Se instala aquí (con un anfitrión que no sepa instalarla, su comando para copiar). */
function ProviderBanner({
  notice,
  onWizard
}: {
  notice: ProviderNotice
  onWizard(target: WizardTarget): void
}): React.JSX.Element {
  const platform = useStore((s) => s.appInfo?.platform ?? null)
  const installTask = useStore((s) => providerInstallTask(notice.provider, s.machines.find((m) => m.isLocal)?.hostCaps))
  const install = useStore((s) => (installTask ? s.setupTasks[installTask] : undefined))
  const login = useStore((s) => (notice.kind === 'missing' ? undefined : s.setupTasks[loginTaskKey(notice.account.id)]))
  const runSetup = useStore((s) => s.runSetup)
  const loginAccount = useStore((s) => s.loginAccount)
  const recheckClaude = useStore((s) => s.recheckClaude)
  const refreshAccounts = useStore((s) => s.refreshAccounts)
  const info = PROVIDER_INFO[notice.provider]

  if (notice.kind === 'missing') {
    return (
      <div className={bannerClass}>
        <span className="flex-1">
          No se encontró {info.name} (<code>{info.cli}</code>): sin él no se lanzan sus agentes.
        </span>
        {installTask ? (
          <SetupButton info={install} label="Instalar" onRun={() => void runSetup(installTask, true)} />
        ) : (
          <CopyCommandButton command={providerInstallCommand(notice.provider, platform)} className={bannerButton} />
        )}
        <CheckButton label="Buscar de nuevo" busyLabel="Buscando…" onCheck={recheckClaude} />
      </div>
    )
  }

  const { account } = notice
  // Con código de dispositivo (Grok), el asistente enseña el código y abre la página; si no, la terminal en el centro.
  const signIn =
    info.capabilities.login === 'device-code' ? (
      <button type="button" className={bannerButton} onClick={() => onWizard({ kind: 'login', accountId: account.id })}>
        {login?.status === 'running' ? 'Ver' : 'Iniciar sesión'}
      </button>
    ) : (
      <SetupButton info={login} label="Iniciar sesión" onRun={() => void loginAccount(account.id, true)} />
    )

  return (
    <div className={bannerClass}>
      {notice.kind === 'global-signed-out' ? (
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="min-w-0 truncate">La cuenta global («{account.name}») no tiene la sesión iniciada.</span>
          <HelpTip label="Más información: cuenta sin sesión">
            Los agentes nuevos usarán otra cuenta con sesión, si la hay.
          </HelpTip>
        </span>
      ) : notice.several ? (
        <span className="min-w-0 flex-1 truncate">
          Ninguna cuenta de {info.name} tiene la sesión iniciada («{account.name}», entre otras).
        </span>
      ) : (
        <span className="flex-1">No hay sesión de {info.name} iniciada. Sus agentes no podrán trabajar.</span>
      )}
      {signIn}
      <CheckButton label="Comprobar de nuevo" busyLabel="Comprobando…" onCheck={refreshAccounts} />
    </div>
  )
}

/**
 * Avisos con spaces ya creados, de las IAs que usas (con cuenta o agentes): falta su CLI o ninguna de sus cuentas tiene
 * sesión. Uno por IA, con su nombre. Las terminales se abren en el centro; el código de dispositivo, en el asistente.
 */
export function ProviderBanners(): React.JSX.Element | null {
  const appInfo = useStore((s) => s.appInfo)
  const accounts = useStore((s) => s.accounts)
  const machineId = useStore((s) => s.localMachineId)
  const [wizard, setWizard] = useState<WizardTarget | null>(null)
  const notices = providerNotices(appInfo, accounts)

  if (notices.length === 0 && !wizard) return null
  return (
    <>
      {notices.map((notice) => (
        <ProviderBanner key={notice.provider} notice={notice} onWizard={setWizard} />
      ))}
      {wizard && (
        <AccountWizard
          target={wizard}
          machineId={machineId}
          onClose={() => setWizard(null)}
          onDone={() => setWizard(null)}
        />
      )}
    </>
  )
}
