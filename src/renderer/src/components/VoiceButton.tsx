import { useStore } from '@renderer/state/store'
import { VOICE_TOOLTIP } from '@renderer/lib/voice'
import { findAgent } from '@renderer/lib/machines'
import { agentFeatures, agentProviderOf } from '@renderer/lib/providers'
import { MicIcon } from './icons'
import { Tooltip } from './ui/Tooltip'

interface VoiceButtonProps {
  agentId: string
  agentTitle: string
  /** Tamaño del botón (clases de Tailwind). */
  sizeClass?: string
  /** Texto junto al icono (p. ej. en el popover del resumen). */
  label?: string
}

/**
 * 🎤 Dictado por voz de un agente vivo, sin tenerlo abierto: un clic empieza a grabar y otro para y envía.
 * Solo se pinta con el agente en marcha y si su proveedor tiene dictado (Grok no).
 */
export function VoiceButton({ agentId, agentTitle, sizeClass = 'size-5', label }: VoiceButtonProps): React.JSX.Element | null {
  const alive = useStore((s) => findAgent(s.agents, agentId)?.runtime.status === 'running')
  const voice = useStore((s) => {
    const agent = findAgent(s.agents, agentId)
    return agent ? agentFeatures(agentProviderOf(agent.record)).voice : false
  })
  const recording = useStore((s) => s.recordingAgentId === agentId)
  const toggleVoice = useStore((s) => s.toggleVoice)
  if (!alive || !voice) return null

  const action = recording ? 'Parar y enviar el dictado' : 'Dictar'
  return (
    <Tooltip content={recording ? 'Parar y enviar' : VOICE_TOOLTIP}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          void toggleVoice(agentId)
        }}
        aria-pressed={recording}
        aria-label={`${action}: ${agentTitle}`}
        className={`flex shrink-0 items-center justify-center gap-1 rounded ${label ? 'px-2 py-1' : sizeClass} ${
          recording
            ? 'bg-danger/20 text-danger ring-1 ring-danger/60 hover:bg-danger/30'
            : 'text-dim hover:bg-hover hover:text-fg'
        }`}
      >
        <MicIcon className="size-3" />
        {label && <span>{recording ? 'Parar y enviar' : label}</span>}
      </button>
    </Tooltip>
  )
}
