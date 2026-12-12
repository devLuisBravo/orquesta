import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { errorMessage, getApi } from '@renderer/lib/api'
import {
  newestDevice,
  pairCodeGroups,
  pairCodeOutcome,
  pairCountdown,
  pairedText
} from '@renderer/lib/thisMachine'
import { CheckIcon, CloseIcon, CopyIcon, RestartIcon } from '../icons'
import { useDialogFocus } from '../dialogs/useDialogFocus'
import { buttonClass, iconButton, Notice, smallButton } from '../settings/ui'
import { Tooltip } from '../ui/Tooltip'

type View =
  | { kind: 'loading' }
  | { kind: 'code'; display: string; expiresAt: number }
  | { kind: 'expired'; display: string }
  | { kind: 'ended'; message: string }
  | { kind: 'paired'; name: string | null }
  | { kind: 'error'; message: string }

/** Lo que se ve el aviso de «emparejado» antes de cerrarse solo (con el nombre; sin él, algo más). */
const PAIRED_CLOSE_MS = 1500
const PAIRED_NO_NAME_CLOSE_MS = 4000

/**
 * «Código para emparejar»: pide un código al anfitrión de este equipo y lo enseña con su cuenta atrás (solo texto).
 * «Otro código» anula el anterior; «Cancelar» (o Esc, o clic fuera) lo anula y cierra. Cuando un dispositivo lo usa,
 * dice cuál y se cierra solo. Va encima de los ajustes (o de la bienvenida).
 */
export function PairCodeDialog({ onClose }: { onClose(): void }): React.JSX.Element {
  const [view, setView] = useState<View>({ kind: 'loading' })
  const [now, setNow] = useState(() => Date.now())
  const [copied, setCopied] = useState(false)
  const viewRef = useRef(view)
  /** Peticiones de código en vuelo: mientras tanto, los avisos `pair:changed` son de ellas (el anterior se anula). */
  const pending = useRef(0)
  const dialogRef = useRef<HTMLDivElement>(null)
  const titleId = useId()

  function show(next: View): void {
    viewRef.current = next
    setView(next)
  }

  /** Pide un código al anfitrión (el anterior, si lo había, queda anulado). */
  function requestCode(): Promise<View> {
    pending.current++
    return getApi()
      .thisMachine.createPairCode()
      .then(
        (info): View => ({ kind: 'code', display: info.display, expiresAt: info.expiresAt }),
        (err: unknown): View => ({ kind: 'error', message: errorMessage(err) })
      )
      .finally(() => {
        pending.current--
      })
  }

  function showCode(next: View): void {
    setNow(Date.now())
    show(next)
  }

  /** «Otro código» / «Generar otro código». */
  function create(): void {
    setCopied(false)
    show({ kind: 'loading' })
    void requestCode().then(showCode)
  }

  async function cancel(): Promise<void> {
    if (viewRef.current.kind !== 'paired') await getApi().thisMachine.cancelPairCode().catch(() => false)
    onClose()
  }

  const onKeyDown = useDialogFocus(dialogRef, () => void cancel())
  const requestOnOpen = useEffectEvent(() => requestCode())
  const showOnOpen = useEffectEvent((next: View) => showCode(next))
  const closeLater = useEffectEvent(() => onClose())

  // Al abrir, un código; al cerrar sin usarlo (p. ej. se cierran los ajustes), se anula.
  useEffect(() => {
    void requestOnOpen().then((next) => showOnOpen(next))
    return () => {
      if (viewRef.current.kind === 'code') void getApi().thisMachine.cancelPairCode().catch(() => false)
    }
  }, [])

  useEffect(() => {
    const api = getApi().thisMachine
    const offPair = api.onPairChanged((event) => {
      if (pending.current > 0) return
      const current = viewRef.current
      if (current.kind !== 'code') return
      const outcome = pairCodeOutcome(event)
      if (outcome.kind === 'paired') show({ kind: 'paired', name: null })
      else if (outcome.kind === 'expired') show({ kind: 'expired', display: current.display })
      else if (outcome.kind === 'ended') show({ kind: 'ended', message: outcome.message })
    })
    // El dispositivo llega a la lista justo después de gastar el código.
    const offDevices = api.onDevicesChanged((devices) => {
      const current = viewRef.current
      if (current.kind === 'paired' && current.name === null) {
        show({ kind: 'paired', name: newestDevice(devices)?.name ?? null })
      }
    })
    return () => {
      offPair()
      offDevices()
    }
  }, [])

  // Cuenta atrás: cada segundo, solo el texto.
  useEffect(() => {
    if (view.kind !== 'code') return
    const timer = setInterval(() => {
      const current = viewRef.current
      const t = Date.now()
      setNow(t)
      if (current.kind === 'code' && pairCountdown(current.expiresAt, t).expired) {
        show({ kind: 'expired', display: current.display })
      }
    }, 1000)
    return () => clearInterval(timer)
  }, [view.kind])

  // Emparejado: se cierra solo.
  const pairedName = view.kind === 'paired' ? view.name : undefined
  useEffect(() => {
    if (pairedName === undefined) return
    const timer = setTimeout(() => closeLater(), pairedName === null ? PAIRED_NO_NAME_CLOSE_MS : PAIRED_CLOSE_MS)
    return () => clearTimeout(timer)
  }, [pairedName])

  async function copy(display: string): Promise<void> {
    try {
      await getApi().clipboard.writeText(display)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  let body: React.ReactNode
  let footer: React.ReactNode
  const help = (
    <p className="text-[11px] leading-snug text-dim">En el otro ordenador: Ajustes → Máquinas → Conectar máquina.</p>
  )
  const cancelButton = (
    <button type="button" className={buttonClass.ghost} onClick={() => void cancel()}>
      Cancelar
    </button>
  )
  const anotherButton = (
    <button type="button" className={buttonClass.primary} autoFocus onClick={create}>
      Generar otro código
    </button>
  )

  switch (view.kind) {
    case 'loading':
      body = <span className="text-dim">Generando código…</span>
      footer = (
        <>
          <span className="flex-1" />
          {cancelButton}
        </>
      )
      break
    case 'code': {
      const countdown = pairCountdown(view.expiresAt, now)
      body = (
        <>
          <div className="flex items-center gap-3">
            <output
              aria-label="Código de emparejamiento"
              className="font-mono text-[26px] tracking-[.18em] text-fg tabular-nums select-text"
            >
              {pairCodeGroups(view.display)}
            </output>
            <button
              type="button"
              className={`${smallButton} flex items-center gap-1.5`}
              autoFocus
              onClick={() => void copy(view.display)}
            >
              <CopyIcon className="size-3" />
              {copied ? 'Copiado' : 'Copiar'}
            </button>
          </div>
          <p className="text-muted tabular-nums">Caduca en {countdown.text} · vale una sola vez</p>
          {help}
        </>
      )
      footer = (
        <>
          <button type="button" className={`${buttonClass.ghost} flex items-center gap-1.5`} onClick={create}>
            <RestartIcon className="size-3" />
            Otro código
          </button>
          <span className="flex-1" />
          {cancelButton}
        </>
      )
      break
    }
    case 'expired':
      body = (
        <>
          <span className="font-mono text-[26px] tracking-[.18em] text-dim line-through tabular-nums opacity-50">
            {pairCodeGroups(view.display)}
          </span>
          <p className="text-warn">Caducó</p>
          {help}
        </>
      )
      footer = (
        <>
          {anotherButton}
          <span className="flex-1" />
          {cancelButton}
        </>
      )
      break
    case 'ended':
    case 'error':
      body = <Notice tone={view.kind === 'error' ? 'error' : 'warn'}>{view.message}</Notice>
      footer = (
        <>
          {anotherButton}
          <span className="flex-1" />
          {cancelButton}
        </>
      )
      break
    case 'paired':
      body = (
        <p role="status" className="flex items-center gap-2 text-fg">
          <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-status-done/20 text-status-done">
            <CheckIcon className="size-3" />
          </span>
          {pairedText(view.name)}
        </p>
      )
      footer = (
        <>
          <span className="flex-1" />
          <button type="button" className={buttonClass.primary} autoFocus onClick={onClose}>
            Cerrar
          </button>
        </>
      )
      break
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/30 pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) void cancel()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        // Las teclas no siguen hasta el modal de ajustes de debajo (su Tab y su Esc son los suyos).
        onKeyDown={(e) => {
          onKeyDown(e)
          e.stopPropagation()
        }}
        className="floating flex max-h-[84vh] w-[420px] max-w-[92vw] flex-col rounded-lg border border-line bg-panel outline-none"
      >
        <div className="accent-hairline flex items-center gap-3 border-b border-line py-3 pr-2.5 pl-4">
          <h2 id={titleId} className="flex-1 truncate text-[13px] font-medium tracking-wide text-fg">
            Código para emparejar
          </h2>
          <Tooltip content="Cerrar (Esc)">
            <button
              type="button"
              className={iconButton}
              aria-label={view.kind === 'paired' ? 'Cerrar' : 'Cancelar y cerrar'}
              onClick={() => void cancel()}
            >
              <CloseIcon />
            </button>
          </Tooltip>
        </div>
        <div className="flex min-h-[120px] flex-col gap-2.5 overflow-y-auto px-4 py-4">{body}</div>
        <div className="flex items-center gap-2 border-t border-line px-4 py-2.5">{footer}</div>
      </div>
    </div>,
    document.body
  )
}
