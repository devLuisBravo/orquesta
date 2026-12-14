import type { AccountProvider, AgentColor } from '@shared/types'
import { agentColorVar } from '@renderer/lib/agentColors'
import { ProviderLogo } from '../ui/ProviderLogo'

/**
 * Icono de un agente en todas las vistas de Foco: el logo oficial de su IA, sin modificar, sobre el fondo neutro y con
 * un aro de 2 px del color del agente (variante B de `foco-c21.html`). 40 px en la ficha y 22 px en las filas. Es el
 * único sitio que decide cómo se ve: cambiar de variante (aro, relleno o monograma) es tocar solo este componente.
 */
export function AgentAvatar({
  provider,
  color,
  size
}: {
  provider: AccountProvider
  color: AgentColor
  size: 'lg' | 'sm'
}): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={`fx-av ${size === 'lg' ? 'fx-lg' : 'fx-sm'}`}
      style={{ '--fx-agent': agentColorVar(color) } as React.CSSProperties}
    >
      <ProviderLogo provider={provider} size={size === 'lg' ? 22 : 12} />
    </span>
  )
}
