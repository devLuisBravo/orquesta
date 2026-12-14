import { useEffect, useRef, useState } from 'react'
import type { FolderEntry, FolderListing } from '@shared/types'
import { useStore, type FolderPicker } from '@renderer/state/store'
import { errorMessage, machineApi } from '@renderer/lib/api'
import { spaceKey } from '@renderer/lib/machines'
import { BranchIcon, FolderIcon } from '@renderer/components/icons'
import { Button } from '../ui/Button'
import { PathText } from '../ui/OneLine'
import { Modal, ModalFooter, modalBody } from './Modal'

/** Explorador de carpetas de otra máquina, abierto desde el store (`folderPicker`). */
export function RemoteFolderDialog(): React.JSX.Element | null {
  const picker = useStore((s) => s.folderPicker)
  if (!picker) return null
  const key = picker.purpose === 'space' ? `${picker.machineId}|space` : `${picker.machineId}|${picker.spaceKey}`
  return <FolderBrowserDialog key={key} picker={picker} />
}

function entryLabel(entry: FolderEntry): string {
  return entry.kind === 'home' ? 'Carpeta personal' : entry.name
}

/**
 * Se navega con los handles que da el anfitrión de esa máquina (`fs:browse`): aquí nunca se escribe ni se manda una
 * ruta. Las carpetas ocultas, las de sistema y las de las cuentas de Claude no aparecen.
 */
function FolderBrowserDialog({ picker }: { picker: FolderPicker }): React.JSX.Element {
  const machineName = useStore((s) => s.machines.find((m) => m.machineId === picker.machineId)?.name ?? 'otra máquina')
  const spaceName = useStore((s) =>
    picker.purpose === 'project' ? (s.spaces.find((sp) => spaceKey(sp) === picker.spaceKey)?.name ?? null) : null
  )
  const pickRemoteFolder = useStore((s) => s.pickRemoteFolder)
  const closeFolderPicker = useStore((s) => s.closeFolderPicker)
  const [listing, setListing] = useState<FolderListing | null>(null)
  const [loading, setLoading] = useState(true)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // La última navegación pedida: una respuesta de otra anterior que llegue tarde no la pisa.
  const request = useRef(0)

  async function open(handle: string | null): Promise<void> {
    const id = ++request.current
    setLoading(true)
    setError(null)
    try {
      const next = await machineApi(picker.machineId).folders.browse(handle)
      if (id !== request.current) return
      setListing(next)
    } catch (err) {
      if (id !== request.current) return
      setError(errorMessage(err))
    } finally {
      if (id === request.current) setLoading(false)
    }
  }

  // Al abrir, las raíces; después navega el usuario (y una navegación suya gana a esta).
  useEffect(() => {
    let alive = true
    const first = (): boolean => alive && request.current === 0
    machineApi(picker.machineId)
      .folders.browse(null)
      .then(
        (next) => {
          if (!first()) return
          setListing(next)
          setLoading(false)
        },
        (err: unknown) => {
          if (!first()) return
          setError(errorMessage(err))
          setLoading(false)
        }
      )
    return () => {
      alive = false
    }
  }, [picker.machineId])

  async function add(): Promise<void> {
    const current = listing?.current
    if (!current || adding) return
    setAdding(true)
    setError(null)
    try {
      await pickRemoteFolder(current.handle)
    } catch (err) {
      setError(errorMessage(err))
      setAdding(false)
    }
  }

  const current = listing?.current ?? null
  const title = picker.purpose === 'space' ? `Añadir space en «${machineName}»` : `Añadir carpeta en «${machineName}»`
  const subtitle =
    picker.purpose === 'space'
      ? 'Una carpeta con varios repos'
      : spaceName
        ? `Al space ${spaceName}`
        : 'Al space activo'
  const addLabel = picker.purpose === 'space' ? 'Añadir como space' : 'Añadir al space'

  return (
    <Modal title={title} subtitle={subtitle} onClose={closeFolderPicker} width="w-[560px]">
      <div className={`flex flex-col gap-2.5 px-6 pt-3 pb-2 ${modalBody}`}>
        <div className="flex items-center gap-2">
          <Button size="sm" disabled={loading || adding || current === null} onClick={() => void open(listing?.parent ?? null)}>
            Subir
          </Button>
          <Button size="sm" disabled={loading || adding} onClick={() => void open(null)}>
            Inicio
          </Button>
          {current ? (
            <PathText path={current.path} className="flex-1 text-[12px] text-muted select-text" />
          ) : (
            <span className="min-w-0 flex-1 truncate text-[12px] text-muted">
              Carpeta personal y unidades de «{machineName}»
            </span>
          )}
        </div>
        <ul
          aria-label="Carpetas"
          aria-busy={loading}
          className="dlg-list"
        >
          {listing && listing.entries.length === 0 && !loading && (
            <li className="px-3 py-2 text-dim">No hay carpetas que se puedan elegir aquí.</li>
          )}
          {listing?.entries.map((entry) => (
            <li key={entry.handle}>
              <button
                type="button"
                className="dlg-list-item"
                disabled={loading || adding}
                onClick={() => void open(entry.handle)}
              >
                <FolderIcon className="shrink-0 text-dim" />
                <span className="min-w-0 truncate">{entryLabel(entry)}</span>
                {entry.path && entry.kind === 'home' && (
                  <span className="min-w-0 truncate font-mono text-[12px] text-dim">{entry.path}</span>
                )}
                {entry.isRepo && (
                  <span className="ml-auto flex shrink-0 items-center gap-1 text-[12px] text-muted">
                    <BranchIcon />
                    repo
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
        {listing?.truncated && (
          <p className="dlg-note">Hay más carpetas de las que se muestran aquí.</p>
        )}
        {loading && !listing && <p className="dlg-note">Cargando carpetas…</p>}
        {error && (
          <p role="alert" className="dlg-box is-error select-text">
            {error}
          </p>
        )}
      </div>
      <ModalFooter
        lead={
          current && (
            <span className="min-w-0 truncate">{current.isRepo ? `«${current.name}» es un repo.` : `«${current.name}»`}</span>
          )
        }
      >
        <Button variant="text" autoFocus onClick={closeFolderPicker}>
          Cancelar
        </Button>
        <Button variant="primary" disabled={!current || loading || adding} onClick={() => void add()}>
          {adding ? 'Añadiendo…' : addLabel}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
