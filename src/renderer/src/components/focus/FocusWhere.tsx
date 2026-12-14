import { MachineIcon } from '../ui/MachineIcon'
import { FolderIcon } from '../icons'
import type { FocusAddress } from './useFocusModel'

/**
 * Dónde vive un agente o un repo, con cada nivel distinto: la máquina con su icono y su nombre en gris (solo si hay más
 * de una), el space con una carpeta en gris, el repo en peso medio y la rama en una cápsula monoespaciada.
 */
export function FocusWhere({
  address,
  branch = null,
  worktree = false,
  className = ''
}: {
  address: FocusAddress
  branch?: string | null
  worktree?: boolean
  className?: string
}): React.JSX.Element {
  return (
    <span className={`fx-where ${className}`}>
      {address.machine && (
        <span className="fx-w-m">
          <MachineIcon icon={address.machineIcon ?? 'desktop'} size={12} />
          {address.machine}
        </span>
      )}
      {address.space && (
        <span className="fx-w-s">
          <FolderIcon className="fx-w-i" />
          {address.space}
        </span>
      )}
      <span className="fx-w-r">{address.repo}</span>
      {branch && <code className="fx-w-b">{branch}</code>}
      {branch && worktree && <span className="fx-w-wt">en worktree</span>}
    </span>
  )
}
