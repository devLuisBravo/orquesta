import { useId, useState } from 'react'
import { useStore } from '@renderer/state/store'
import { useSettingsStore } from '@renderer/state/settingsStore'
import type { MachineSpace } from '@renderer/lib/machines'
import { errorMessage } from '@renderer/lib/api'
import { hasSession, inheritSpaceLabel, spaceAccountId, spaceExceptions } from '@renderer/lib/account'
import { machineLevels } from '@renderer/lib/settings/levels'
import { DotsIcon, FolderIcon, GearIcon } from '../icons'
import { Popover } from '../Popover'
import { HelpTip, Tooltip } from '../ui/Tooltip'
import { AccountChip } from './AccountChip'

export const NEW_AGENTS_ONLY =
  'Solo afecta a los agentes que crees a partir de ahora; los que ya existen siguen con su cuenta.'

const MENU_ITEM = 'block w-full rounded-md px-2.5 py-1.5 text-left text-muted hover:bg-hover hover:text-danger'

function AccountOption({
  name,
  checked,
  disabled = false,
  note,
  onSelect,
  children
}: {
  name: string
  checked: boolean
  disabled?: boolean
  note?: string | null
  onSelect(): void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <label
      className={`flex min-w-0 items-center gap-2 rounded px-1.5 py-1 ${
        disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-hover'
      }`}
    >
      <input
        type="radio"
        name={name}
        className="shrink-0 accent-accent"
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
      />
      <span className="flex min-w-0 flex-1 items-center gap-1.5 leading-snug">{children}</span>
      {note && <span className="shrink-0 text-[10px] text-dim">{note}</span>}
    </label>
  )
}

/**
 * Con ajustes por nivel: el ⋯ lleva a los ajustes del space (Claude Code, «Nuevos agentes» y su cuenta) y a quitarlo.
 */
function SpaceLevelsMenuBody({ space, close }: { space: MachineSpace; close(): void }): React.JSX.Element {
  const removeSpace = useStore((s) => s.removeSpace)
  return (
    <div role="menu" aria-label={`Opciones del space ${space.name}`} className="flex flex-col p-1.5">
      <button
        type="button"
        role="menuitem"
        className={`${MENU_ITEM} flex items-center gap-2 hover:text-fg`}
        onClick={() => {
          close()
          useSettingsStore.getState().open({
            machineId: space.machineId,
            level: { kind: 'space', spaceId: space.id },
            levels: true,
            context: useStore.getState().selectedProject
          })
        }}
      >
        <GearIcon className="size-3.5 shrink-0" />
        Ajustes del space
      </button>
      <button
        type="button"
        role="menuitem"
        className={MENU_ITEM}
        onClick={() => {
          close()
          void removeSpace(space)
        }}
      >
        Quitar space de Orquesta…
      </button>
    </div>
  )
}

/** Contenido del ⋯ de un space: cuenta por defecto de sus agentes nuevos y quitar el space. */
function SpaceMenuBody({ space, close }: { space: MachineSpace; close(): void }): React.JSX.Element {
  // Las cuentas son de esta máquina: en un space de otra no se elige cuenta.
  const local = useStore((s) => space.machineId === s.localMachineId)
  const machineName = useStore((s) => s.machines.find((m) => m.machineId === space.machineId)?.name ?? null)
  const accounts = useStore((s) => (local ? s.accounts : null))
  const localMachineId = useStore((s) => s.localMachineId)
  const spaces = useStore((s) => s.spaces).filter((sp) => sp.machineId === localMachineId)
  const windows = useStore((s) => s.isWindows())
  const setSpaceAccount = useStore((s) => s.setSpaceAccount)
  const removeSpace = useStore((s) => s.removeSpace)
  const openAppSettings = useStore((s) => s.openAppSettings)
  const [error, setError] = useState<string | null>(null)
  const labelId = useId()

  const current = accounts ? spaceAccountId(accounts, space.id) : null
  const exceptions = accounts ? spaceExceptions(accounts, space.id, spaces, windows) : []

  function pick(accountId: string | null): void {
    setError(null)
    setSpaceAccount(space.id, accountId).catch((err: unknown) => setError(errorMessage(err)))
  }

  return (
    <div className="flex min-h-0 flex-col overflow-y-auto">
      <div className="flex min-w-0 items-center gap-1.5 border-b border-line px-3 py-2.5 text-[12px]">
        <FolderIcon className="size-3.5 shrink-0 text-accent" />
        <Tooltip content={<span className="font-mono">{space.path}</span>} maxWidth={420}>
          <span className="truncate text-fg">{space.name}</span>
        </Tooltip>
        <span className="ml-auto shrink-0 text-[11px] text-dim">{local ? 'Este equipo' : machineName}</span>
      </div>

      <div className="flex flex-col gap-2 px-3 py-2.5">
        {!local ? (
          <span className="text-[11px] leading-snug text-dim">Las cuentas de otra máquina se eligen en esa máquina.</span>
        ) : accounts === null ? (
          <span className="text-dim">Cargando las cuentas…</span>
        ) : accounts.accounts.length < 2 && current === null ? (
          <p className="text-[11px] leading-snug text-dim">
            Una sola cuenta: la usan todos.{' '}
            <button
              type="button"
              className="text-accent hover:underline"
              onClick={() => {
                close()
                openAppSettings('accounts')
              }}
            >
              Añadir otra
            </button>
          </p>
        ) : (
          <>
            <span className="flex items-center gap-1.5">
              <span id={labelId} className="text-[11px] text-muted">
                Cuenta para nuevos agentes
              </span>
              <HelpTip label="Más información: Cuenta para nuevos agentes">
                {`La cuenta por defecto de los agentes nuevos de este space (sus repos la heredan, salvo los que tienen la suya).\n${NEW_AGENTS_ONLY}`}
              </HelpTip>
            </span>
            <div
              role="radiogroup"
              aria-labelledby={labelId}
              className="flex flex-col gap-px rounded-md border border-line bg-bg p-1"
            >
              <AccountOption name={`space-account-${space.id}`} checked={current === null} onSelect={() => pick(null)}>
                <span className="text-fg">{inheritSpaceLabel(accounts)}</span>
              </AccountOption>
              {accounts.accounts.map((account) => {
                const off = !hasSession(account)
                return (
                  <AccountOption
                    key={account.id}
                    name={`space-account-${space.id}`}
                    checked={current === account.id}
                    disabled={off && current !== account.id}
                    note={off ? 'sin sesión' : null}
                    onSelect={() => pick(account.id)}
                  >
                    <AccountChip name={account.name} />
                  </AccountOption>
                )
              })}
            </div>
            {exceptions.length > 0 && (
              <Tooltip content="No heredan la del space. Se cambia en los Ajustes de cada repositorio.">
                <p className="text-[11px] leading-snug text-dim">Con cuenta propia: {exceptions.join(', ')}.</p>
              </Tooltip>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-[11px] text-danger">
            {error}
          </p>
        )}
      </div>

      <div className="border-t border-line p-1.5">
        <button
          type="button"
          className={MENU_ITEM}
          onClick={() => {
            close()
            void removeSpace(space)
          }}
        >
          Quitar space de Orquesta…
        </button>
      </div>
    </div>
  )
}

/**
 * ⋯ de la cabecera de un space (columna izquierda): aparece al pasar el ratón o con el foco y abre, a la derecha, la
 * cuenta por defecto para sus agentes nuevos y «Quitar space». Si su anfitrión tiene ajustes por nivel, en su lugar
 * «Ajustes del space» (donde va también la cuenta) y «Quitar space».
 */
export function SpaceMenu({ space }: { space: MachineSpace }): React.JSX.Element {
  const levels = useStore((s) => machineLevels(s.machines, space.machineId))
  const label = levels ? `Opciones del space ${space.name}` : `Ajustes del space ${space.name}`
  return (
    <Popover
      label={label}
      triggerTitle={levels ? `Opciones del space «${space.name}»` : `Ajustes del space «${space.name}»`}
      triggerAriaLabel={label}
      side="right"
      rootClassName="absolute top-1/2 right-1.5 -translate-y-1/2"
      triggerClassName="hidden size-5 items-center justify-center rounded text-dim group-focus-within:flex group-hover:flex hover:bg-hover hover:text-fg aria-expanded:flex aria-expanded:bg-hover aria-expanded:text-fg"
      panelClassName={levels ? 'w-52' : 'w-72'}
      trigger={<DotsIcon className="size-3" />}
    >
      {(close) =>
        levels ? <SpaceLevelsMenuBody space={space} close={close} /> : <SpaceMenuBody space={space} close={close} />
      }
    </Popover>
  )
}
