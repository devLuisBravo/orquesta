import { StateShape } from '../focus/StateShape'
import { IconButton } from './Button'
import { CloseSmall } from './UiIcons'

export type BannerTone = 'neutral' | 'needs' | 'error'

/**
 * Aviso a lo ancho bajo la barra de título: el mensaje (y una nota debajo, p. ej. el error de la última vez), sus
 * botones y, si se puede ocultar, la ×. Neutro por defecto; `needs` (te toca hacer algo) y `error` llevan su tono y su
 * forma delante, nunca solo color. `icon` sustituye a la forma.
 */
export function Banner({
  tone = 'neutral',
  icon,
  note,
  noteError = false,
  actions,
  onDismiss,
  dismissLabel = 'Cerrar aviso',
  dismissTip,
  dismissDisabled = false,
  role,
  children
}: {
  tone?: BannerTone
  icon?: React.ReactNode
  note?: React.ReactNode
  /** La nota es un fallo (en rojo). */
  noteError?: boolean
  actions?: React.ReactNode
  onDismiss?: () => void
  dismissLabel?: string
  /** Tooltip de la × (por defecto, `dismissLabel`). */
  dismissTip?: string
  dismissDisabled?: boolean
  role?: 'status' | 'alert'
  children: React.ReactNode
}): React.JSX.Element {
  const lead = icon ?? (tone === 'neutral' ? null : <StateShape shape={tone} size={16} />)
  return (
    <div role={role} className={tone === 'neutral' ? 'ui-banner' : `ui-banner ui-banner--${tone}`}>
      {lead && <span className="ui-banner-icon">{lead}</span>}
      <div className="ui-banner-text">
        <span className="min-w-0">{children}</span>
        {note && <span className={noteError ? 'ui-banner-note ui-banner-note--error select-text' : 'ui-banner-note'}>{note}</span>}
      </div>
      {(actions || onDismiss) && (
        <div className="ui-banner-actions">
          {actions}
          {onDismiss && (
            <IconButton label={dismissLabel} tip={dismissTip} disabled={dismissDisabled} onClick={onDismiss}>
              <CloseSmall />
            </IconButton>
          )}
        </div>
      )}
    </div>
  )
}
