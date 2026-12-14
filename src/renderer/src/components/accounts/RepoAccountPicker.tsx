import { useState } from 'react'
import { useStore } from '@renderer/state/store'
import { errorMessage } from '@renderer/lib/api'
import { accountOptionLabel, hasSession, inheritRepoLabel, repoAccountId, repoSpace } from '@renderer/lib/account'
import { Select } from '../ui/Select'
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

  if (!accounts) return null
  const current = repoAccountId(accounts, projectPath, windows)
  if (accounts.accounts.length < 2 && current === null) return null
  const space = repoSpace(spaces, projectPath, windows)

  return (
    <div className="mx-2 mt-3 flex flex-col gap-1.5 border-b border-hairline px-2 pb-3">
      <span className="flex items-center gap-1.5">
        <span className="text-[12px] text-muted">Cuenta para nuevos agentes</span>
        <HelpTip label="Más información: Cuenta para nuevos agentes" side="left">
          {`Cuenta de los agentes nuevos de este repo.\n${NEW_AGENTS_ONLY}`}
        </HelpTip>
      </span>
      <Select
        label="Cuenta para nuevos agentes"
        showLabel={false}
        className="w-full max-w-none"
        value={current ?? ''}
        onChange={(value) => {
          setError(null)
          setRepoAccount(projectPath, value || null).catch((err: unknown) => setError(errorMessage(err)))
        }}
        options={[
          { value: '', label: inheritRepoLabel(accounts, space) },
          ...accounts.accounts.map((account) => ({
            value: account.id,
            label: `${accountOptionLabel(account)}${hasSession(account) ? '' : ' — sin sesión'}`
          }))
        ]}
      />
      {error && (
        <p role="alert" className="text-[12px] text-error">
          {error}
        </p>
      )}
    </div>
  )
}
