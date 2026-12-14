import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AgentRequest } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useAgentsViewStore } from '@renderer/state/agentsViewStore'
import { useNow } from '@renderer/lib/clock'
import { seenState, waitingDetail, type VisibleState } from '@renderer/lib/agentState'
import { placeUnder, rowTime, stateDetail } from '@renderer/lib/agentsList'
import { focusShape, SHAPE_WORD, stateTone } from '@renderer/lib/focus'
import { accountChipTitle } from '@renderer/lib/account'
import { agentKey, findAgent, type MachineAgent } from '@renderer/lib/machines'
import { peekBody, placePeek } from '@renderer/lib/peek'
import { replyText } from '@renderer/lib/reply'
import { VOICE_REMOTE_HELP, voiceVia } from '@renderer/lib/voice'
import { agentFeatures, agentProviderOf } from '@renderer/lib/providers'
import { AccountChip } from '../accounts/AccountChip'
import { VoiceButton } from '../VoiceButton'
import { FocusIcon, TerminalIcon } from '../icons'
import { AgentGlyph } from '../ui/AgentGlyph'
import { Button } from '../ui/Button'
import { Chip } from '../ui/Chip'
import { CheckSmall } from '../ui/UiIcons'
import { HelpTip, Tooltip } from '../ui/Tooltip'
import { Where } from '../ui/Where'
import { StateShape } from '../focus/StateShape'
import { RequestActions } from './RequestActions'
import { openAgentInFocus, openAgentTerminal } from './openTerminal'
import { useAgentAccountChip } from './useAgentAccountChip'
import { useAgentAddress } from './useAgentAddress'

/** Separación entre el agente y el minimodal (y margen con los bordes de la ventana). */
const POP_GAP = 10
const POP_WIDTH = 440

/** El agente (tarjeta o fila) en el campo. */
export function cardElement(root: ParentNode | null, agentId: string | null): HTMLElement | null {
  if (!root || agentId === null) return null
  return root.querySelector<HTMLElement>(`[data-card="${CSS.escape(agentId)}"]`)
}

/** Pone el foco del teclado en ese agente (su parte que abre el minimodal). */
export function focusCard(root: ParentNode | null, agentId: string, options?: FocusOptions): void {
  const card = cardElement(root, agentId)
  ;(card?.querySelector<HTMLElement>('[data-card-main]') ?? card)?.focus(options)
}

function closeAndFocusCard(agentId: string): void {
  useAgentsViewStore.getState().close()
  focusCard(document, agentId, { preventScroll: true })
}

/**
 * Minimodal de un agente, flotando junto a su tarjeta o fila (a la derecha si cabe; si no, a la izquierda), de cristal
 * como todo lo que flota. Va ligado al id: si cambia de estado sigue siendo el mismo agente, y si deja de estar vivo se
 * cierra (nunca salta a otro). Al abrirse el foco va al minimodal, no al cuadro de texto. Se cierra con Esc (el foco
 * vuelve al agente), con un clic fuera o con otro clic en el agente.
 */
export function AgentPopover({ agentId }: { agentId: string }): React.JSX.Element | null {
  const title = useStore((s) => findAgent(s.agents, agentId)?.record.title)
  // Contorno de color solo si te quiere decir algo (te necesita, error o listo).
  const tone = useStore((s) => {
    const agent = findAgent(s.agents, agentId)
    return agent ? stateTone(focusShape(seenState(agent.runtime, s.seenDone[agentId]))) : null
  })
  const exists = title !== undefined
  const panelRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)

  // Se mide ya pintado (invisible) y se coloca junto al agente (o bajo su fila); se recoloca al cambiar de alto, con el scroll del campo
  // y al cambiar el tamaño de la ventana.
  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const place = (): void => {
      const card = cardElement(document, agentId)
      if (!card) return
      const rect = card.getBoundingClientRect()
      const size = { width: panel.offsetWidth, height: panel.offsetHeight }
      const viewport = { width: window.innerWidth, height: window.innerHeight }
      // En la lista (filas anchas) a su lado no cabe: va debajo (o encima), alineado con su borde derecho.
      const next =
        card.dataset.layout === 'list'
          ? placeUnder(rect, size, viewport, POP_GAP)
          : placePeek(rect, size, viewport, 'right', POP_GAP)
      setPosition((prev) => (prev && prev.top === next.top && prev.left === next.left ? prev : next))
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(panel)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
    }
  }, [agentId, exists])

  // El foco, una vez colocado: mientras está invisible (sin medir) no se puede enfocar y se quedaría en el agente, donde
  // Enter lo cerraría y J/K moverían la selección por debajo.
  const placed = position !== null
  useEffect(() => {
    if (placed) panelRef.current?.focus({ preventScroll: true })
  }, [agentId, exists, placed])

  // Un clic fuera lo cierra; en su propio agente no (ese clic ya lo cierra o es un doble clic). Esc lo cierra esté
  // donde esté el foco (salvo con un diálogo modal delante) y devuelve el foco al agente.
  useEffect(() => {
    const onMouseDown = (e: MouseEvent): void => {
      const target = e.target
      if (!(target instanceof Element)) return
      if (panelRef.current?.contains(target)) return
      if (target.closest(`[data-card="${CSS.escape(agentId)}"]`)) return
      // Los menús y tooltips que salen del minimodal no lo cierran.
      if (target.closest('.ui-menu')) return
      useAgentsViewStore.getState().close()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
      if (document.querySelector('[aria-modal="true"]')) return
      e.preventDefault()
      closeAndFocusCard(agentId)
    }
    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [agentId])

  if (!exists) return null

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={`Agente ${title}`}
      tabIndex={-1}
      data-agent-id={agentId}
      data-pop={agentId}
      data-tone={tone ?? undefined}
      className={`av-pop ui-glass${position ? '' : ' invisible'}`}
      style={{
        top: position?.top ?? 0,
        left: position?.left ?? 0,
        width: POP_WIDTH,
        maxHeight: `min(76vh, calc(100vh - ${2 * POP_GAP}px))`
      }}
    >
      <PopoverContent agentId={agentId} />
    </div>,
    document.body
  )
}

function PopoverContent({ agentId }: { agentId: string }): React.JSX.Element | null {
  const agent = useStore((s) => findAgent(s.agents, agentId))
  const seenSince = useStore((s) => s.seenDone[agentId])
  const markAgentSeen = useStore((s) => s.markAgentSeen)
  const state = agent ? seenState(agent.runtime, seenSince) : null
  const since = agent?.runtime.activitySince

  // Abrir el minimodal de un terminado sin ver lo deja «visto» (como enfocar su terminal); también si termina mientras
  // lo miras con la ventana enfocada.
  useEffect(() => {
    if (state === 'done' && document.hasFocus()) markAgentSeen(agentId)
  }, [state, since, agentId, markAgentSeen])

  if (!agent || !state) return null
  const alive = agent.runtime.status === 'running'
  const request = alive ? (agent.runtime.request ?? null) : null
  return (
    <>
      <PopoverHeader agent={agent} state={state} />
      <div className="av-pop-body">
        {/* Lo que pide (permiso, pregunta o plan) va primero, con sus botones; el resumen, debajo. */}
        <RequestActions agentId={agentId} />
        <PopoverSummary agent={agent} state={state} hasRequest={request !== null} />
      </div>
      <ReplyBox agentId={agentId} title={agent.record.title} state={state} alive={alive} request={request} />
    </>
  )
}

/** Cabecera inequívoca: glifo, nombre, estado con forma, palabra y tiempo, dirección completa y cuenta; ir a su terminal o a Foco. */
function PopoverHeader({ agent, state }: { agent: MachineAgent; state: VisibleState }): React.JSX.Element {
  const key = agentKey(agent)
  const address = useAgentAddress(key)
  const account = useAgentAccountChip(key)
  const now = useNow()
  const { record, runtime } = agent
  const shape = focusShape(state)
  const detail = state === 'waiting' ? waitingDetail(runtime.waiting) : stateDetail(state)
  const time = rowTime(state, runtime.activitySince, now)

  return (
    <div className="av-pop-head">
      <div className="av-pop-id">
        <AgentGlyph record={record} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="av-pop-title">
            <span className="av-pop-name">{record.title}</span>
            <Chip
              tone={stateTone(shape) ?? 'neutral'}
              icon={<StateShape shape={shape} size={14} />}
              meta={detail ? `· ${detail}` : undefined}
            >
              {SHAPE_WORD[shape]}
            </Chip>
            {time && <span className="av-time">{time}</span>}
          </div>
          {address && (
            <Where className="av-pop-where" address={address} branch={record.branch} worktree={record.worktree !== null} />
          )}
          {account && (
            <Tooltip content={accountChipTitle(account)}>
              <span className="mt-1.5 inline-flex min-w-0">
                <AccountChip name={account.name} provider={account.provider} />
              </span>
            </Tooltip>
          )}
        </div>
      </div>
      <div className="av-pop-go">
        <Button size="sm" onClick={() => openAgentTerminal(key)}>
          <TerminalIcon className="size-4" />
          Abrir terminal
        </Button>
        <Button size="sm" variant="text" onClick={() => openAgentInFocus(key)}>
          <FocusIcon className="size-4" />
          Ver en Foco
        </Button>
      </div>
    </div>
  )
}

/**
 * Resumen del hook Stop (o el último mensaje, o una línea según el estado) y «Ver mensaje completo». Con una petición
 * encima, la línea según el estado sobra y no se pinta.
 */
function PopoverSummary({
  agent,
  state,
  hasRequest
}: {
  agent: MachineAgent
  state: VisibleState
  hasRequest: boolean
}): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(false)
  const body = peekBody(state, agent.runtime)
  const full = body.kind === 'summary' ? body.fullMessage : body.kind === 'message' && body.long ? body.full : null
  if (hasRequest && body.kind === 'status') return null

  return (
    <div className="av-pop-sec">
      {body.kind !== 'status' && <h3 className="av-pop-label">{body.kind === 'summary' ? 'Resumen' : 'Último mensaje'}</h3>}
      {body.kind === 'summary' && !(expanded && full && body.includesSummary) && <p className="av-pop-text">{body.text}</p>}
      {body.kind === 'message' && !(expanded && full) && <p className="av-pop-text av-muted">{body.preview}</p>}
      {body.kind === 'status' && <p className="av-dim">{body.text}</p>}
      {full && (
        <Button variant="link" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)} className="mt-1">
          {expanded ? 'Ver menos' : 'Ver mensaje completo'}
        </Button>
      )}
      {expanded && full && <div className="av-pop-full">{full}</div>}
    </div>
  )
}

/** Cómo le llegará el texto según su estado (va en el «?» junto al micrófono); null si no hace falta. */
function replyNote(state: VisibleState, request: AgentRequest | null): string | null {
  if (request?.state === 'pending') return 'Se teclea en su terminal.'
  if (state === 'working') return 'Está trabajando: quedará en cola.'
  if (state === 'needs-input') return 'Responde en su terminal: el texto se teclea tal cual.'
  return null
}

/** Cómo se envía (va en el «?» junto al micrófono). */
const REPLY_KEYS_HELP = 'Ctrl+Enter envía · Enter, salto de línea.'

const MIN_INPUT_HEIGHT = 42
const MAX_INPUT_HEIGHT = 140

/**
 * Responder con texto o voz: lo teclea en el PTY del agente y pulsa Enter (`sendText`). Borrador por agente: se queda
 * al cerrar el minimodal y el agente muestra «Borrador». Ctrl+Enter envía (Enter solo no, para no enviar por
 * accidente); el botón nombra a quién va.
 */
function ReplyBox({
  agentId,
  title,
  state,
  alive,
  request
}: {
  agentId: string
  title: string
  state: VisibleState
  alive: boolean
  request: AgentRequest | null
}): React.JSX.Element {
  const draft = useAgentsViewStore((s) => s.drafts[agentId] ?? '')
  const setDraft = useAgentsViewStore((s) => s.setDraft)
  const sendText = useStore((s) => s.sendText)
  // Agente de otra máquina con dictado: el micro graba con el de este equipo.
  const remoteVoice = useStore((s) => {
    const agent = findAgent(s.agents, agentId)
    return (
      agent !== undefined &&
      agentFeatures(agentProviderOf(agent.record)).voice &&
      voiceVia(agentId, s.localMachineId) === 'dictation'
    )
  })
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  // Alto según el contenido, entre una línea y unas seis.
  useLayoutEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.style.height = 'auto'
    // Con el borde (la altura es la de la caja entera): sin él saldría una barra de desplazamiento.
    const content = input.scrollHeight + input.offsetHeight - input.clientHeight
    input.style.height = `${Math.min(MAX_INPUT_HEIGHT, Math.max(MIN_INPUT_HEIGHT, content))}px`
  }, [draft])

  const canSend = alive && !sending && replyText(draft) !== null
  const note = alive ? replyNote(state, request) : null
  const keysHelp = remoteVoice ? `${REPLY_KEYS_HELP}\n${VOICE_REMOTE_HELP}` : REPLY_KEYS_HELP
  const help = note ? `${note}\n${keysHelp}` : keysHelp
  const pending = request?.state === 'pending'

  const send = async (): Promise<void> => {
    if (!canSend) return
    const text = draft
    setSending(true)
    setDraft(agentId, '')
    // El foco sigue en el cuadro (el botón queda desactivado y lo perdería).
    inputRef.current?.focus()
    const ok = await sendText(agentId, text)
    setSending(false)
    setSent(ok)
    // Si no se pudo, el texto vuelve al cuadro (salvo que ya hayas escrito otra cosa).
    if (!ok && !useAgentsViewStore.getState().drafts[agentId]) setDraft(agentId, text)
  }

  return (
    <div className="av-reply">
      {!alive && <p className="av-dim pb-2">Se está cerrando: ya no se le puede escribir.</p>}
      <textarea
        ref={inputRef}
        rows={1}
        value={draft}
        disabled={!alive}
        spellCheck={false}
        aria-label={`Mensaje para ${title}`}
        placeholder={pending ? 'Escribir en su terminal…' : `Escribe a ${title}…`}
        onChange={(e) => {
          setSent(false)
          setDraft(agentId, e.target.value)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void send()
          }
        }}
        className="av-reply-input"
        style={{ minHeight: MIN_INPUT_HEIGHT, maxHeight: MAX_INPUT_HEIGHT }}
      />
      <div className="av-reply-bar">
        <VoiceButton agentId={agentId} agentTitle={title} sizeClass="av-mic" />
        <HelpTip label="Cómo se envía el mensaje" side="top">
          {help}
        </HelpTip>
        <span className="flex-1" />
        {sent && (
          <span role="status" className="av-sent">
            <CheckSmall size={14} />
            Enviado
          </span>
        )}
        <Button variant="primary" size="sm" disabled={!canSend} onClick={() => void send()}>
          Enviar a {title}
        </Button>
      </div>
    </div>
  )
}
