import type { MachineIconId } from '@shared/types'
import { MachineIcon } from './MachineIcon'
import { FolderIcon } from '../icons'

/** Dónde vive algo: máquina (solo si hay más de una), space (si lo hay) y repo. */
export interface WhereAddress {
  machine: string | null
  /** Icono de la máquina (solo con más de una). */
  machineIcon: MachineIconId | null
  space: string | null
  repo: string
}

/**
 * Dirección de un agente o un repo, máquina › space › repo › rama, con cada nivel distinto: la máquina con su icono y su
 * nombre en gris, el space con una carpeta en gris, el repo en peso medio y la rama en una cápsula monoespaciada (y «en
 * worktree» si lo está). `nowrap`: en una sola línea (filas, cápsulas).
 */
export function Where({
  address,
  branch = null,
  worktree = false,
  nowrap = false,
  className = ''
}: {
  address: WhereAddress
  branch?: string | null
  worktree?: boolean
  nowrap?: boolean
  className?: string
}): React.JSX.Element {
  return (
    <span className={`ui-where${nowrap ? ' ui-where--nowrap' : ''}${className ? ` ${className}` : ''}`}>
      {address.machine && (
        <span className="ui-where-m">
          <MachineIcon icon={address.machineIcon ?? 'desktop'} size={12} />
          {address.machine}
        </span>
      )}
      {address.space && (
        <span className="ui-where-s">
          <FolderIcon className="ui-where-i" />
          {address.space}
        </span>
      )}
      <span className="ui-where-r">{address.repo}</span>
      {branch && <code className="ui-where-b">{branch}</code>}
      {branch && worktree && <span className="ui-where-wt">en worktree</span>}
    </span>
  )
}
