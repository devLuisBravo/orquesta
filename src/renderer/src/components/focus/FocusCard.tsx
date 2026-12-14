import { useEffect, useMemo, useState } from 'react'
import type { AgentRequest, AgentRequestQuestion } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useFocusStore } from '@renderer/state/focusStore'
import { getApi } from '@renderer/lib/api'
import { useNow } from '@renderer/lib/clock'
import { agentColor } from '@renderer/lib/agentColors'
import { agentProviderOf, providerName } from '@renderer/lib/providers'
import { isTextField } from '@renderer/lib/shortcuts'
import {
  REQUEST_EXPIRED_TEXT,
  REQUEST_STALE_TEXT,
  answersResponse,
  denyResponse,
  emptyDrafts,
  pickOption,
  setOtherText,
  subagentNote,
  type QuestionDraft
} from '@renderer/lib/agentRequest'
import {
  askKind,
  askLabel,
  plural,
  SHAPE_WORD,
  waitText,
  type AskKind,
  type FocusSubject
} from '@renderer/lib/focus'
import { renderMarkdown } from '../settings/MarkdownPreview'
import { useRequestResponder, type RequestPhase } from '../agentsView/useRequestResponder'
import { AgentAvatar } from './AgentAvatar'
import { StateShape } from './StateShape'
import { DotsH, LaterIcon, TermIcon } from './FocusIcons'
import { useAgentTurn } from './useAgentTurn'
import { TurnTimelineList } from './TurnTimelineList'
import { turnTimelineOn } from './useTurnWatch'
import { advance, noteInfo, noteOk, openTerminal, resumeSubject, sleepSubject } from './focusActions'
import type { FocusModel } from './useFocusModel'

/** Lleva el foco a la caja (Rechazar con mensaje, Pedir cambios, Otra respuesta). */
export function focusComposer(): void {
  document.getElementById('fx-ta')?.focus()
}

/** Ficha de un agente: cabecera con su dirección, Pediste, Hizo y lo que pide (o lo que hace). */
export function FocusCard({ subject, model }: { subject: FocusSubject; model: FocusModel }): React.JSX.Element {
  const seenSince = useStore((s) => s.seenDone[subject.key])
  const setSheet = useFocusStore((s) => s.setSheet)
  const now = useNow()
  const turn = useAgentTurn(subject)
  const [moreAsked, setMoreAsked] = useState(false)
  const [moreDid, setMoreDid] = useState(false)
  const shape = model.shapeOf(subject)
  const kind = askKind(subject, seenSince)
  const { record, runtime } = subject
  const provider = agentProviderOf(record) ?? 'claude'
  const address = model.addressOf({ machineId: subject.machineId, path: record.projectPath })
  const waited = runtime && model.inQueue ? waitText(runtime.activitySince, now) : null
  const tail = waited ?? (turn.runningSubagents > 0 ? plural(turn.runningSubagents, 'subagente', 'subagentes') : null)
  const longAsk =
    (turn.asked?.length ?? 0) > 190 || (turn.asked?.split('\n').length ?? 0) > 3 || turn.followUps.length > 0
  const moreDidAvailable = turn.facts.length > 0 || turn.didFull !== null
  const showLater = model.inQueue && model.queue.length > 1
  const timelineOn = subject.runtime !== null && turnTimelineOn(subject.machineId)

  return (
    <article aria-label={`Ficha de ${record.title}`} data-agent={subject.key}>
      <header className="fx-card-head">
        <AgentAvatar provider={provider} color={agentColor(record)} size="lg" />
        <div style={{ minWidth: 0 }}>
          <div className="fx-head-row">
            <h1 className="fx-name">{record.title}</h1>
            <span className={`fx-tag fx-st-${shape}`}>
              <StateShape shape={shape} />
              {SHAPE_WORD[shape]}
              {tail && <span className="fx-t">· {tail}</span>}
            </span>
            <span className="fx-head-tools">
              {model.multiProvider && <span className="fx-ia">{providerName(provider)}</span>}
              <button
                type="button"
                className="fx-icon-btn"
                title={`Opciones de ${record.title}`}
                aria-label="Opciones del agente"
                onClick={() => setSheet({ kind: 'agent', key: subject.key })}
              >
                <DotsH />
              </button>
            </span>
          </div>
          <div className="fx-addr">
            {[address.machine, address.space, address.repo].filter(Boolean).map((part, i) => (
              <span key={i}>
                {i > 0 && <span className="fx-sep"> › </span>}
                {part}
              </span>
            ))}
            {record.branch && (
              <>
                {' · '}
                <code>{record.branch}</code>
                {record.worktree && <span className="fx-wt"> en worktree</span>}
              </>
            )}
          </div>
        </div>
      </header>

      <div className="fx-secs">
        <section className="fx-sec">
          <div className="fx-lab">Pediste</div>
          <div className="fx-bd">
            {turn.asked ? (
              <>
                <p className={`fx-pre-wrap ${longAsk && !moreAsked ? 'fx-clamp' : ''}`}>{turn.asked}</p>
                {moreAsked && turn.followUps.length > 0 && (
                  <ol className="fx-timeline">
                    {turn.followUps.map((text, i) => (
                      <li key={i}>
                        <span className="fx-tm">Después</span>
                        {text}
                      </li>
                    ))}
                  </ol>
                )}
                {longAsk && (
                  <button type="button" className="fx-more" onClick={() => setMoreAsked((v) => !v)}>
                    {moreAsked ? 'Menos' : 'Más'}
                  </button>
                )}
              </>
            ) : (
              <p className="fx-none">—</p>
            )}
          </div>
        </section>
        <section className="fx-sec">
          <div className="fx-lab">Hizo</div>
          <div className="fx-bd">
            {turn.did ? <p>{turn.did}</p> : <p className="fx-none">—</p>}
            {moreDid && turn.facts.length > 0 && (
              <ul className="fx-facts">
                {turn.facts.map((fact, i) => (
                  <li key={i}>{fact}</li>
                ))}
              </ul>
            )}
            {moreDid && turn.didFull && <div className="fx-full">{turn.didFull}</div>}
            {moreDid && (
              <TurnTimelineList subject={subject} rev={turn.digest ? `${turn.digest.turn}.${turn.digest.rev}` : ''} />
            )}
            {(moreDidAvailable || (turn.digest !== null && timelineOn)) && (
              <button type="button" className="fx-more" onClick={() => setMoreDid((v) => !v)}>
                {moreDid ? 'Menos' : 'Más'}
              </button>
            )}
          </div>
        </section>
        <section className="fx-sec fx-ask">
          <div className="fx-lab">{askLabel(kind)}</div>
          <div className="fx-bd">
            <AskBlock
              subject={subject}
              kind={kind}
              model={model}
              now={turn.now}
              failure={turn.failure}
              provider={providerName(provider)}
            />
          </div>
        </section>
      </div>

      {showLater && (
        <footer className="fx-card-foot">
          <span className="fx-grow" />
          <button type="button" className="fx-btn fx-quiet" onClick={() => deferCurrent(subject, model)}>
            <LaterIcon /> Más tarde
          </button>
        </footer>
      )}
    </article>
  )
}

/** «Más tarde» (Alt+↓): el agente pasa al final de la cola y entra el siguiente. */
export function deferCurrent(subject: FocusSubject, model: FocusModel): void {
  if (!model.inQueue || model.queue.length < 2) return
  const focus = useFocusStore.getState()
  const next = model.queue.find((k) => k !== subject.key) ?? null
  focus.guard(
    () => {
      const f = useFocusStore.getState()
      f.defer(subject.key, model.pending)
      f.pin(next, 'queue')
      noteInfo('', subject.record.title, ' pasa al final de la cola')
    },
    next ? (model.subjects.get(next)?.record.title ?? 'el siguiente') : 'la cola',
    subject.record.title
  )
}

function TermButton({ subject, primary }: { subject: FocusSubject; primary?: boolean }): React.JSX.Element {
  return (
    <button type="button" className={`fx-btn ${primary ? 'fx-primary' : 'fx-quiet'}`} onClick={() => void openTerminal(subject)}>
      <TermIcon /> {primary ? 'Responder en su terminal' : 'Abrir terminal'}
    </button>
  )
}

function AskBlock({
  subject,
  kind,
  model,
  now,
  failure,
  provider
}: {
  subject: FocusSubject
  kind: AskKind
  model: FocusModel
  now: string
  failure: { text: string; detail: string | null } | null
  provider: string
}): React.JSX.Element {
  const markAgentSeen = useStore((s) => s.markAgentSeen)
  const sendText = useStore((s) => s.sendText)
  const runtime = subject.runtime
  const request = runtime?.request ?? null
  const address = model.addressOf({ machineId: subject.machineId, path: subject.record.projectPath }).text
  const [busy, setBusy] = useState(false)

  if (request && (kind === 'permission' || kind === 'plan' || kind === 'question' || kind === 'expired')) {
    return <RequestBlock key={request.id} subject={subject} request={request} model={model} address={address} />
  }

  switch (kind) {
    case 'terminal':
      return (
        <>
          <p className="fx-q">Te necesita en su terminal.</p>
          <p className="fx-note">
            {provider === 'Claude Code' || provider === 'Claude'
              ? 'Lo que pide no se puede responder desde Orquesta. Contesta en su terminal y volverá a la cola si te necesita.'
              : `${provider} todavía no deja responder desde Orquesta. Contesta en su terminal y volverá a la cola si te necesita.`}
          </p>
          <div className="fx-actions">
            <TermButton subject={subject} primary />
          </div>
        </>
      )
    case 'error':
      return (
        <>
          <p className="fx-q">{failure ? `${failure.text}.` : 'Su último paso falló y se detuvo.'}</p>
          {(failure?.detail || runtime?.lastMessage?.trim() || runtime?.errorMessage) && (
            <pre className="fx-err">{failure?.detail || runtime?.lastMessage?.trim() || runtime?.errorMessage}</pre>
          )}
          <div className="fx-actions">
            <button
              type="button"
              className="fx-btn fx-primary"
              disabled={busy}
              onClick={() => {
                setBusy(true)
                void sendText(subject.key, 'Reinténtalo.').then((ok) => {
                  setBusy(false)
                  if (!ok) return
                  noteOk('Reintento pedido a', subject, address)
                  if (model.inQueue) advance(model.queue, subject.key)
                })
              }}
            >
              Reintentar
            </button>
            <TermButton subject={subject} />
          </div>
        </>
      )
    case 'done':
      return (
        <>
          <p className="fx-q">Terminó. Revisa lo que hizo y dale otro encargo o márcalo como visto.</p>
          <div className="fx-actions">
            <button
              type="button"
              className="fx-btn fx-primary"
              onClick={() => {
                markAgentSeen(subject.key)
                noteOk('Visto:', subject, address)
                if (model.inQueue) advance(model.queue, subject.key)
              }}
            >
              Visto
            </button>
            <TermButton subject={subject} />
          </div>
        </>
      )
    case 'working':
      return (
        <>
          <p className="fx-q-s">{now}</p>
          <p className="fx-note">Puedes escribirle aunque esté trabajando: lo leerá al acabar este paso.</p>
          <div className="fx-actions">
            <TermButton subject={subject} />
            <button type="button" className="fx-btn fx-quiet" onClick={() => void sleepSubject(subject)}>
              Dormir
            </button>
          </div>
        </>
      )
    case 'seen':
      return (
        <>
          <p className="fx-q-s">Terminó y ya lo viste. Dale otro encargo abajo.</p>
          <div className="fx-actions">
            <TermButton subject={subject} />
            <button type="button" className="fx-btn fx-quiet" onClick={() => void sleepSubject(subject)}>
              Dormir
            </button>
          </div>
        </>
      )
    case 'closed':
    case 'asleep':
      return (
        <>
          <p className="fx-q-s">Dormido. Al escribirle se reanuda con su conversación.</p>
          <div className="fx-actions">
            <button
              type="button"
              className="fx-btn fx-primary"
              disabled={busy}
              onClick={() => {
                setBusy(true)
                void resumeSubject(subject).then((ok) => {
                  setBusy(false)
                  if (ok) noteInfo('', subject.record.title, ' reanudado')
                })
              }}
            >
              {busy ? 'Reanudando…' : 'Reanudar'}
            </button>
            <TermButton subject={subject} />
          </div>
        </>
      )
    default:
      return <TermButton subject={subject} />
  }
}

function PhaseStatus({ phase }: { phase: RequestPhase }): React.JSX.Element | null {
  if (phase.kind === 'sending') return <p className="fx-status">Enviando…</p>
  if (phase.kind === 'error') return <p role="alert" className="fx-status fx-bad">{phase.message}</p>
  return null
}

/** Permiso, plan o preguntas: lo mismo que el minimodal de «Agentes» (`useRequestResponder` y `lib/agentRequest`). */
function RequestBlock({
  subject,
  request,
  model,
  address
}: {
  subject: FocusSubject
  request: AgentRequest
  model: FocusModel
  address: string
}): React.JSX.Element {
  const responder = useRequestResponder(subject.key, request)
  const note = subagentNote(request.subagentId, subject.runtime?.subagents ?? [])
  const { phase, busy } = responder
  const expired = responder.expired

  /** Responde y, si main lo acepta, lo apunta y pasa al siguiente. */
  const answer = (response: Parameters<typeof responder.respond>[0], verb: string, quote?: string): void => {
    void responder.respond(response).then((ok) => {
      if (!ok) return
      noteOk(verb, subject, address, quote)
      if (model.inQueue) advance(model.queue, subject.key)
    })
  }

  if (expired) {
    return (
      <>
        <p className="fx-q">{request.title}</p>
        <p className="fx-note">{phase.kind === 'stale' ? REQUEST_STALE_TEXT : REQUEST_EXPIRED_TEXT}</p>
        <div className="fx-actions">
          <TermButton subject={subject} primary />
        </div>
      </>
    )
  }

  if (request.kind === 'permission') {
    return (
      <>
        <p className="fx-q">¿Permitir esto?</p>
        <p className="fx-note" style={{ marginBottom: 8 }}>
          {request.title}
          {note ? ` · ${note}` : ''}
        </p>
        {request.detail && (
          <pre className="fx-cmd" tabIndex={0}>
            {request.toolName === 'Bash' && <span className="fx-prompt">$ </span>}
            {request.detail}
          </pre>
        )}
        <div className="fx-actions">
          <button type="button" className="fx-btn fx-primary" disabled={busy} onClick={() => answer({ decision: 'allow' }, 'Permitido a')}>
            Permitir
          </button>
          <button type="button" className="fx-btn" disabled={busy} onClick={() => answer(denyResponse(null), 'Rechazado a')}>
            Rechazar
          </button>
          <button type="button" className="fx-btn fx-quiet" disabled={busy} onClick={focusComposer}>
            Rechazar con mensaje
          </button>
          <TermButton subject={subject} />
        </div>
        <PhaseStatus phase={phase} />
      </>
    )
  }

  if (request.kind === 'plan') {
    const plan = request.plan?.trim() || request.title
    return (
      <>
        <p className="fx-q">¿Apruebas este plan?</p>
        {note && <p className="fx-note">{note}</p>}
        <PlanMarkdown text={plan} />
        <div className="fx-actions">
          <button
            type="button"
            className="fx-btn fx-primary"
            disabled={busy}
            onClick={() => answer({ decision: 'allow' }, 'Plan aprobado a')}
          >
            Aprobar plan
          </button>
          <button type="button" className="fx-btn" disabled={busy} onClick={focusComposer}>
            Pedir cambios
          </button>
          <TermButton subject={subject} />
        </div>
        <PhaseStatus phase={phase} />
      </>
    )
  }

  return <QuestionsBlock subject={subject} request={request} busy={busy} phase={phase} onAnswer={answer} />
}

function PlanMarkdown({ text }: { text: string }): React.JSX.Element {
  const html = useMemo(() => renderMarkdown(text), [text])
  const onClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    const anchor = (e.target as HTMLElement).closest('a')
    if (!anchor) return
    e.preventDefault()
    const href = anchor.getAttribute('href') ?? ''
    if (/^(https?:|mailto:)/i.test(href)) void getApi().shell.openExternal(href)
  }
  return <div className="fx-md" tabIndex={0} role="region" aria-label="Plan" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
}

/**
 * Preguntas con opciones. Con una sola, «Otra respuesta» se escribe en la caja; con varias, cada una tiene su campo.
 * Las teclas 1–9 eligen opción en la primera pregunta (fuera de un campo de texto).
 */
function QuestionsBlock({
  subject,
  request,
  busy,
  phase,
  onAnswer
}: {
  subject: FocusSubject
  request: AgentRequest
  busy: boolean
  phase: RequestPhase
  onAnswer: (response: { decision: 'answer'; answers: string[][] }, verb: string, quote?: string) => void
}): React.JSX.Element {
  const [drafts, setDrafts] = useState<QuestionDraft[]>(() => emptyDrafts(request.questions))
  const response = answersResponse(request.questions, drafts)
  const single = request.questions.length === 1
  const update = (i: number, next: QuestionDraft): void => setDrafts((all) => all.map((d, j) => (j === i ? next : d)))

  useEffect(() => {
    const first = request.questions[0]
    if (!first) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.altKey || e.metaKey || isTextField(e.target as HTMLElement | null)) return
      if (document.querySelector('[aria-modal="true"]')) return
      const n = /^[1-9]$/.test(e.key) ? Number(e.key) : 0
      if (n === 0 || n > first.options.length) return
      e.preventDefault()
      setDrafts((all) => all.map((d, j) => (j === 0 ? pickOption(first, d, n - 1) : d)))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [request.questions])

  const answers = response?.decision === 'answer' ? response.answers.flat().join(', ') : ''
  return (
    <>
      {request.questions.map((q, i) => (
        <QuestionField key={i} question={q} draft={drafts[i]} single={single} disabled={busy} onChange={(d) => update(i, d)} />
      ))}
      <div className="fx-actions">
        <button
          type="button"
          className="fx-btn fx-primary"
          disabled={busy || response === null}
          onClick={() => {
            if (response?.decision === 'answer') onAnswer(response, 'Respondido a', answers)
          }}
        >
          Responder
        </button>
        {single && (
          <button type="button" className="fx-btn" disabled={busy} onClick={focusComposer}>
            Otra respuesta
          </button>
        )}
        <TermButton subject={subject} />
      </div>
      <PhaseStatus phase={phase} />
    </>
  )
}

function QuestionField({
  question,
  draft,
  single,
  disabled,
  onChange
}: {
  question: AgentRequestQuestion
  draft: QuestionDraft
  single: boolean
  disabled: boolean
  onChange: (next: QuestionDraft) => void
}): React.JSX.Element {
  const multi = question.multiSelect
  return (
    <div role="group" aria-label={question.question}>
      <p className={single ? 'fx-q' : 'fx-qhead'}>
        {question.header && <span className="fx-chip-h">{question.header}</span>}
        {question.question}
      </p>
      {multi && <p className="fx-note" style={{ marginTop: -8, marginBottom: 8 }}>Puedes elegir varias.</p>}
      <div className="fx-opts" role={multi ? 'group' : 'radiogroup'}>
        {question.options.map((option, i) => (
          <button
            key={i}
            type="button"
            role={multi ? 'checkbox' : 'radio'}
            aria-checked={draft.picked.includes(i)}
            disabled={disabled}
            className="fx-opt"
            onClick={() => onChange(pickOption(question, draft, i))}
          >
            <span className={`fx-radio ${multi ? 'fx-box' : ''}`} />
            <span>
              <span className="fx-ol">{option.label}</span>
              {option.description && <span className="fx-od">{option.description}</span>}
            </span>
            {single && i < 9 && <span className="fx-ok-n">{i + 1}</span>}
          </button>
        ))}
        {!single && (
          <input
            type="text"
            className="fx-other"
            value={draft.text}
            disabled={disabled}
            placeholder="Otra respuesta…"
            aria-label={`Otra respuesta: ${question.question}`}
            onChange={(e) => onChange(setOtherText(question, draft, e.target.value))}
          />
        )}
      </div>
    </div>
  )
}
