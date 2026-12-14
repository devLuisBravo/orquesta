import { useState } from 'react'
import { PROVIDER_INFO } from '@shared/providers'
import type { SetupTaskInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { providerInstallCommand, providerInstallTask } from '@renderer/lib/providers'
import { providerNotices, type ProviderNotice } from '@renderer/lib/providerNotices'
import { loginTaskKey } from '@renderer/lib/setup'
import { AccountWizard, type WizardTarget } from './appSettings/AccountWizard'
import { Banner } from './ui/Banner'
import { Button, buttonClass } from './ui/Button'
import { CopyCommandButton } from './ui/CopyCommandButton'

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
      <Button size="sm" onClick={() => showProc({ kind: 'setup', machineId, id: info.id })}>
        Ver terminal
      </Button>
    )
  }
  return (
    <Button size="sm" variant="primary" onClick={onRun}>
      {label}
    </Button>
  )
}

/** Botón con su propio «Buscando…»/«Comprobando…» mientras dura. */
function CheckButton({ label, busyLabel, onCheck }: { label: string; busyLabel: string; onCheck(): Promise<void> }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  return (
    <Button
      size="sm"
      disabled={busy}
      onClick={() => {
        setBusy(true)
        void onCheck().finally(() => setBusy(false))
      }}
    >
      {busy ? busyLabel : label}
    </Button>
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
      <Banner
        tone="needs"
        actions={
          <>
            <CheckButton label="Buscar de nuevo" busyLabel="Buscando…" onCheck={recheckClaude} />
            {installTask ? (
              <SetupButton info={install} label="Instalar" onRun={() => void runSetup(installTask, true)} />
            ) : (
              <CopyCommandButton
                command={providerInstallCommand(notice.provider, platform)}
                className={buttonClass('primary', { size: 'sm' })}
              />
            )}
          </>
        }
      >
        No se encontró {info.name} (<code className="font-mono">{info.cli}</code>): sin él no se lanzan sus agentes.
      </Banner>
    )
  }

  const { account } = notice
  // Con código de dispositivo (Grok), el asistente enseña el código y abre la página; si no, la terminal en el centro.
  const signIn =
    info.capabilities.login === 'device-code' ? (
      <Button size="sm" variant="primary" onClick={() => onWizard({ kind: 'login', accountId: account.id })}>
        {login?.status === 'running' ? 'Ver' : 'Iniciar sesión'}
      </Button>
    ) : (
      <SetupButton info={login} label="Iniciar sesión" onRun={() => void loginAccount(account.id, true)} />
    )

  return (
    <Banner
      tone="needs"
      note={notice.kind === 'global-signed-out' ? 'Los agentes nuevos usarán otra cuenta con sesión, si la hay.' : undefined}
      actions={
        <>
          <CheckButton label="Comprobar de nuevo" busyLabel="Comprobando…" onCheck={refreshAccounts} />
          {signIn}
        </>
      }
    >
      {notice.kind === 'global-signed-out'
        ? `La cuenta global («${account.name}») no tiene la sesión iniciada.`
        : notice.several
          ? `Ninguna cuenta de ${info.name} tiene la sesión iniciada («${account.name}», entre otras).`
          : `No hay sesión de ${info.name} iniciada. Sus agentes no podrán trabajar.`}
    </Banner>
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
