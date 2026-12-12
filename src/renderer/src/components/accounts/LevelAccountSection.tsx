// «Cuenta» en los ajustes de la máquina, de un space o de un repo: con qué cuenta nacen sus agentes nuevos. Es un
// ajuste de Orquesta (en `orquesta.json`): no se escribe nada en el repo. Las cuentas son de esta máquina.
import { useId, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ConfigLevel } from '@shared/cascade'
import { errorMessage } from '@renderer/lib/api'
import { hasSession, levelAccount, spaceExceptions } from '@renderer/lib/account'
import { useStore } from '@renderer/state/store'
import { Block, SectionFrame, SettingRow } from '../appSettings/parts'
import { inputBase } from '../settings/ui'
import { Tooltip } from '../ui/Tooltip'
import { NEW_AGENTS_ONLY } from './SpaceMenu'

const ACCOUNT_TIP: Record<ConfigLevel['kind'], string> = {
  machine: `La cuenta global: la de los agentes nuevos de esta máquina, salvo en los spaces o repos que tienen la suya.\n${NEW_AGENTS_ONLY}`,
  space: `La de los agentes nuevos de este space (sus repos la heredan, salvo los que tienen la suya).\n${NEW_AGENTS_ONLY}`,
  repo: `La de los agentes nuevos de este repo, salvo que elijas otra al crearlos. No se escribe nada en el repo.\n${NEW_AGENTS_ONLY}`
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
  const id = useId()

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
    body = <p className="text-[11px] text-dim">Las cuentas de otra máquina se eligen en esa máquina.</p>
  } else if (!accounts) {
    body = <p className="text-dim">Cargando las cuentas…</p>
  } else {
    const state = levelAccount(accounts, level, { spaces, windows })
    const exceptions = level.kind === 'space' ? spaceExceptions(accounts, level.spaceId, spaces, windows) : []
    const single = accounts.accounts.length < 2 && (state.current === null || level.kind === 'machine')
    body = single ? (
      <p className="text-[11px] leading-snug text-dim">
        Una sola cuenta: la usan todos.{' '}
        <button type="button" className="text-accent hover:underline" onClick={() => openAppSettings('accounts')}>
          Añadir otra
        </button>
      </p>
    ) : (
      <>
        <SettingRow title={<label htmlFor={id}>Para nuevos agentes</label>} tip={ACCOUNT_TIP[level.kind]} tipLabel="Más información: Cuenta">
          <select
            id={id}
            aria-label="Cuenta para nuevos agentes"
            className={`${inputBase} w-80 max-w-full`}
            value={state.current ?? ''}
            onChange={(e) => pick(e.target.value || null)}
          >
            {state.inheritLabel !== null && <option value="">{state.inheritLabel}</option>}
            {state.inheritLabel === null && state.current === null && <option value="">Ninguna</option>}
            {accounts.accounts.map((account) => (
              <option
                key={account.id}
                value={account.id}
                // Como antes en el ⋯ del space y en la global: sin sesión no se elige (en el repo, sí).
                disabled={level.kind !== 'repo' && !hasSession(account) && account.id !== state.current}
              >
                ✻ {account.name}
                {hasSession(account) ? '' : ' — sin sesión'}
              </option>
            ))}
          </select>
        </SettingRow>
        {exceptions.length > 0 && (
          <Tooltip content="No heredan la del space: se cambia en los ajustes de cada repo.">
            <p className="self-start text-[11px] leading-snug text-dim">Con cuenta propia: {exceptions.join(', ')}.</p>
          </Tooltip>
        )}
      </>
    )
  }

  return (
    <SectionFrame title="Cuenta">
      <Block title="Cuenta de Claude">
        {body}
        {error && (
          <p role="alert" className="text-[11px] text-danger">
            {error}
          </p>
        )}
      </Block>
    </SectionFrame>
  )
}
