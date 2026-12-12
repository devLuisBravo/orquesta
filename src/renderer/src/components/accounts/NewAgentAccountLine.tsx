import { useStore } from '@renderer/state/store'
import { newAgentAccount } from '@renderer/lib/account'
import { machineLevels } from '@renderer/lib/settings/levels'
import { Tooltip } from '../ui/Tooltip'
import { AccountChip } from './AccountChip'

/**
 * Bajo «Nuevo agente»: con qué cuenta se lanzaría y de dónde sale («con [logo] Trabajo · del space «x»»), con la
 * misma cascada que main. Con una sola cuenta no se muestra, salvo si no tiene sesión. Solo para repos de esta
 * máquina (las cuentas son suyas).
 */
export function NewAgentAccountLine({
  projectPath,
  className = ''
}: {
  projectPath: string | null
  className?: string
}): React.JSX.Element | null {
  const accounts = useStore((s) => s.accounts)
  const localMachineId = useStore((s) => s.localMachineId)
  const spaces = useStore((s) => s.spaces).filter((sp) => sp.machineId === localMachineId)
  const windows = useStore((s) => s.isWindows())
  const levels = useStore((s) => machineLevels(s.machines, s.localMachineId))
  if (!accounts || !projectPath) return null
  const resolved = newAgentAccount(accounts, {
    projectPath,
    spaces,
    windows,
    spaceName: (id) => spaces.find((s) => s.id === id)?.name ?? null,
    levels
  })
  if (!resolved) {
    // Mientras se comprueban las sesiones (al arrancar) no se avisa.
    if (accounts.accounts.some((a) => a.auth === null)) return null
    return (
      <Tooltip content="Inicia sesión en Ajustes → Cuentas de IA">
        <p className={`truncate text-center text-[11px] text-danger ${className}`}>Ninguna cuenta tiene la sesión iniciada</p>
      </Tooltip>
    )
  }
  if (accounts.accounts.length < 2) return null
  return (
    <Tooltip content={resolved.title}>
      <p
        className={`flex min-w-0 items-center justify-center gap-1.5 text-[11px] whitespace-nowrap text-dim ${className}`}
        data-new-agent-account={resolved.account.id}
      >
        <span className="shrink-0">con</span>
        <AccountChip name={resolved.account.name} provider={resolved.account.provider} size="xs" />
        <span className="min-w-0 truncate">
          · {resolved.origin}
          {resolved.note ? ` ${resolved.note}` : ''}
        </span>
      </p>
    </Tooltip>
  )
}
