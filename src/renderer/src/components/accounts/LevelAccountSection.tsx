// «Cuenta» en los ajustes de la máquina, de un space o de un repo: con qué cuenta nacen sus agentes nuevos. Es un
// ajuste de Orquesta (en `orquesta.json`): no se escribe nada en el repo. Las cuentas son de esta máquina.
import { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ConfigLevel } from '@shared/cascade'
import { errorMessage } from '@renderer/lib/api'
import { accountOptionLabel, hasSession, levelAccount, spaceExceptions } from '@renderer/lib/account'
import { useStore } from '@renderer/state/store'
import { Block, SectionFrame, SettingRow } from '../appSettings/parts'
import { Button } from '../ui/Button'
import { Select } from '../ui/Select'
import { Tooltip } from '../ui/Tooltip'
import { NEW_AGENTS_ONLY } from './SpaceMenu'

const ACCOUNT_TIP: Record<ConfigLevel['kind'], string> = {
  machine: `Cuenta de los agentes nuevos de esta máquina.\n${NEW_AGENTS_ONLY}`,
  space: `Cuenta de los agentes nuevos de este space.\n${NEW_AGENTS_ONLY}`,
  repo: `Cuenta de los agentes nuevos de este repo.\n${NEW_AGENTS_ONLY}`
}

export function LevelAccountSection({ machineId, level }: { machineId: string; level: ConfigLevel }): React.JSX.Element {
  const local = useStore((s) => s.localMachineId === machineId)
  const accounts = useStore((s) => s.accounts)
  const spaces = useStore(useShallow((s) => s.spaces.filter((sp) => sp.machineId === machineId)))
  const windows = useStore((s) => s.windowsOf(machineId))
  const setGlobalAccount = useStore((s) => s.setGlobalAccount)
  const setSpaceAccount = useStore((s) => s.setSpaceAccount)
  const setRepoAccount = useStore((s) => s.setRepoAccount)
  const openAppSettings = useStore((s) => s.openAppSettings)
  const [error, setError] = useState<string | null>(null)

  function pick(accountId: string | null): void {
    setError(null)
    const done =
      level.kind === 'machine'
        ? accountId
          ? setGlobalAccount(accountId)
          : Promise.resolve()
        : level.kind === 'space'
          ? setSpaceAccount(level.spaceId, accountId)
          : setRepoAccount(level.projectPath, accountId)
    done.catch((err: unknown) => setError(errorMessage(err)))
  }

  let body: React.ReactNode
  if (!local) {
    body = <p className="text-[12px] text-dim">Las cuentas de otra máquina se eligen en esa máquina.</p>
  } else if (!accounts) {
    body = <p className="text-dim">Cargando las cuentas…</p>
  } else {
    const state = levelAccount(accounts, level, { spaces, windows })
    const exceptions = level.kind === 'space' ? spaceExceptions(accounts, level.spaceId, spaces, windows) : []
    const single = accounts.accounts.length < 2 && (state.current === null || level.kind === 'machine')
    body = single ? (
      <p className="text-[12px] leading-snug text-dim">
        Una sola cuenta: la usan todos.{' '}
        <Button variant="link" onClick={() => openAppSettings('accounts')}>
          Añadir otra
        </Button>
      </p>
    ) : (
      <>
        <SettingRow title="Para nuevos agentes" tip={ACCOUNT_TIP[level.kind]} tipLabel="Más información: Cuenta">
          <Select
            label="Cuenta para nuevos agentes"
            showLabel={false}
            className="max-w-full"
            value={state.current ?? ''}
            onChange={(value) => pick(value || null)}
            options={[
              ...(state.inheritLabel !== null
                ? [{ value: '', label: state.inheritLabel }]
                : state.current === null
                  ? [{ value: '', label: 'Ninguna' }]
                  : []),
              ...accounts.accounts.map((account) => ({
                value: account.id,
                label: `${accountOptionLabel(account)}${hasSession(account) ? '' : ' — sin sesión'}`,
                // Como antes en el ⋯ del space y en la global: sin sesión no se elige (en el repo, sí).
                disabled: level.kind !== 'repo' && !hasSession(account) && account.id !== state.current
              }))
            ]}
          />
        </SettingRow>
        {exceptions.length > 0 && (
          <Tooltip content="Se cambia en los ajustes de cada repo">
            <p className="self-start text-[12px] leading-snug text-dim">Con cuenta propia: {exceptions.join(', ')}.</p>
          </Tooltip>
        )}
      </>
    )
  }

  return (
    <SectionFrame title="Cuenta">
      <Block title="Cuenta de IA">
        {body}
        {error && (
          <p role="alert" className="text-[12px] text-error">
            {error}
          </p>
        )}
      </Block>
    </SectionFrame>
  )
}
