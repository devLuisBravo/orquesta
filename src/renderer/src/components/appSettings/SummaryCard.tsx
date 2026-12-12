import { accountWord, type SessionTone } from '@renderer/lib/account'
import { useNow } from '@renderer/lib/clock'
import { machineStatusText, machineTone } from '@renderer/lib/machineIcons'
import { orderMachines } from '@renderer/lib/machines'
import { useStore } from '@renderer/state/store'
import { GithubConnect } from '../github/GithubConnect'
import { ThisMachinePill } from '../machines/YourMachinesCard'
import { cardClass } from '../settings/ui'
import { MachineIcon } from '../ui/MachineIcon'
import { ProviderLogo } from '../ui/ProviderLogo'
import { Tooltip } from '../ui/Tooltip'
import { SettingRow } from './parts'

const GITHUB_HELP =
  'Con GitHub CLI (gh) de cada equipo: «Conectar GitHub» la instala si falta y abre el inicio de sesión. Orquesta nunca ve ni guarda tus credenciales.'

const WORD_CLASS: Record<SessionTone, string> = {
  on: 'text-status-done',
  off: 'text-warn',
  pending: 'text-status-working',
  unknown: 'text-warn'
}

/** Enlace a otra sección de los ajustes. */
const sectionLink = 'text-[12px] text-accent hover:underline'

/** «GitHub»: el de este equipo; con varias máquinas, una fila por máquina (las sin conexión, sin preguntar). */
function GithubRow(): React.JSX.Element {
  const machines = useStore((s) => s.machines)
  const localMachineId = useStore((s) => s.localMachineId)
  const list = orderMachines(machines)

  if (list.length <= 1) {
    return (
      <SettingRow title="GitHub" tip={GITHUB_HELP} tipBesideTitle>
        <GithubConnect machineId={localMachineId} />
      </SettingRow>
    )
  }
  return (
    <SettingRow title="GitHub" tip={GITHUB_HELP} tipBesideTitle>
      <ul aria-label="GitHub de cada máquina" className="flex w-full flex-col gap-2">
        {list.map((machine) => (
          <li key={machine.machineId} aria-label={machine.name} className="flex min-w-0">
            <GithubConnect
              machineId={machine.machineId}
              online={machine.isLocal || machine.status === 'online'}
              label={
                <span className="flex w-40 min-w-0 shrink-0 items-center gap-2">
                  <MachineIcon icon={machine.icon} tone={machineTone(machine)} />
                  <span className="truncate text-fg">{machine.name}</span>
                </span>
              }
            />
          </li>
        ))}
      </ul>
    </SettingRow>
  )
}

/** «Cuentas de IA»: las de este equipo, cada una con su estado en una palabra, y el enlace a la sección. */
function AccountsRow(): React.JSX.Element {
  const accounts = useStore((s) => s.accounts)
  const openAppSettings = useStore((s) => s.openAppSettings)
  return (
    <SettingRow title="Cuentas de IA">
      {accounts === null ? (
        <span className="text-dim">Cargando…</span>
      ) : (
        <ul aria-label="Cuentas de IA" className="flex w-full flex-col gap-1">
          {accounts.accounts.map((account) => {
            const state = accountWord(account)
            return (
              <li key={account.id} aria-label={account.name} className="flex min-h-[22px] min-w-0 items-center gap-2">
                <ProviderLogo provider={account.provider} />
                <span className="truncate text-fg">{account.name}</span>
                <Tooltip content={state.tip}>
                  <span tabIndex={0} className={`shrink-0 text-[11px] ${WORD_CLASS[state.tone]}`}>
                    {state.word}
                  </span>
                </Tooltip>
              </li>
            )
          })}
        </ul>
      )}
      <button type="button" className={sectionLink} onClick={() => openAppSettings('accounts')}>
        Ver cuentas
      </button>
    </SettingRow>
  )
}

/** «Máquinas»: icono (del color de su conexión), nombre y «Este equipo», y el enlace a la sección. */
function MachinesRow(): React.JSX.Element {
  const machines = useStore((s) => s.machines)
  const openAppSettings = useStore((s) => s.openAppSettings)
  const now = useNow()
  return (
    <SettingRow title="Máquinas">
      {machines.length === 0 ? (
        <span className="text-dim">Cargando…</span>
      ) : (
        <ul aria-label="Máquinas" className="flex w-full flex-col gap-1">
          {orderMachines(machines).map((machine) => (
            <li key={machine.machineId} aria-label={machine.name} className="flex min-h-[22px] min-w-0 items-center gap-2">
              <Tooltip content={machineStatusText(machine, now)}>
                <span tabIndex={0} className="flex">
                  <MachineIcon icon={machine.icon} tone={machineTone(machine)} />
                </span>
              </Tooltip>
              <span className="truncate text-fg">{machine.name}</span>
              {machine.isLocal && <ThisMachinePill />}
            </li>
          ))}
        </ul>
      )}
      <button type="button" className={sectionLink} onClick={() => openAppSettings('machines')}>
        Ver máquinas
      </button>
    </SettingRow>
  )
}

/**
 * Ajustes de la app → General, arriba: un resumen, sin cuenta de Orquesta ni servidor. GitHub de cada máquina (con
 * «Conectar GitHub»), las cuentas de IA y las máquinas, con enlaces a sus secciones.
 */
export function SummaryCard(): React.JSX.Element {
  return (
    <section aria-label="Resumen" className={`${cardClass} flex flex-col gap-3.5 p-4`}>
      <GithubRow />
      <AccountsRow />
      <MachinesRow />
    </section>
  )
}
