import { useId, useState } from 'react'
import { useStore } from '@renderer/state/store'
import { errorMessage } from '@renderer/lib/api'
import { hasSession, inheritRepoLabel, repoAccountId, repoSpace } from '@renderer/lib/account'
import { inputClass } from '../settings/ui'
import { HelpTip } from '../ui/Tooltip'
import { NEW_AGENTS_ONLY } from './SpaceMenu'

/**
 * Ajustes del repo (panel derecho): cuenta para sus agentes nuevos. Es un ajuste de Orquesta (en
 * `orquesta.json`): no se escribe nada en el repo. Con una sola cuenta no se muestra (no hay qué elegir).
 */
export function RepoAccountPicker({ projectPath }: { projectPath: string }): React.JSX.Element | null {
  const accounts = useStore((s) => s.accounts)
  // Las cuentas (y este ajuste) son de esta máquina: solo sus spaces.
  const localMachineId = useStore((s) => s.localMachineId)
  const spaces = useStore((s) => s.spaces).filter((sp) => sp.machineId === localMachineId)
  const windows = useStore((s) => s.isWindows())
  const setRepoAccount = useStore((s) => s.setRepoAccount)
  const [error, setError] = useState<string | null>(null)
  const id = useId()

  if (!accounts) return null
  const current = repoAccountId(accounts, projectPath, windows)
  if (accounts.accounts.length < 2 && current === null) return null
  const space = repoSpace(spaces, projectPath, windows)

  return (
    <div className="mx-2 mt-3 flex flex-col gap-1.5 border-b border-line px-2 pb-3">
      <span className="flex items-center gap-1.5">
        <label htmlFor={id} className="text-[11px] text-muted">
          Cuenta para nuevos agentes
        </label>
        <HelpTip label="Más información: Cuenta para nuevos agentes" side="left">
          {`Con ella se lanzan los agentes nuevos de este repositorio, salvo que elijas otra al crearlos. Es un ajuste de Orquesta: no se escribe nada en el repo.\n${NEW_AGENTS_ONLY}`}
        </HelpTip>
      </span>
      <select
        id={id}
        className={`${inputClass} py-1`}
        value={current ?? ''}
        onChange={(e) => {
          setError(null)
          setRepoAccount(projectPath, e.target.value || null).catch((err: unknown) => setError(errorMessage(err)))
        }}
      >
        <option value="">{inheritRepoLabel(accounts, space)}</option>
        {accounts.accounts.map((account) => (
          <option key={account.id} value={account.id}>
            ✻ {account.name}
            {hasSession(account) ? '' : ' — sin sesión'}
          </option>
        ))}
      </select>
      {error && (
        <p role="alert" className="text-[11px] text-danger">
          {error}
        </p>
      )}
    </div>
  )
}
