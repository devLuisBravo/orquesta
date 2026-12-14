import { useEffect, useMemo, useRef, useState } from 'react'
import type { AgentRequest, AgentRequestQuestion, AgentRequestResponse } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { getApi } from '@renderer/lib/api'
import { findAgent } from '@renderer/lib/machines'
import { visibleState } from '@renderer/lib/agentState'
import { agentFeatures, agentProviderOf, providerName } from '@renderer/lib/providers'
import { findAccount } from '@renderer/lib/account'
import { baseName } from '@renderer/lib/format'
import { spawnAiText, spawnWorktreeText } from '@renderer/lib/agentLinks'
import {
  REQUEST_EXPIRED_TEXT,
  REQUEST_STALE_TEXT,
  REQUEST_TEXT_MAX,
  answersResponse,
  denyResponse,
  emptyDrafts,
  pickOption,
  pickOther,
  planChangesResponse,
  requestHeading,
  requestMessage,
  setOtherText,
  subagentNote,
  unansweredCount,
  type QuestionDraft
} from '@renderer/lib/agentRequest'
import { renderMarkdown } from '../settings/MarkdownPreview'
import { openAgentInFocus, openAgentTerminal } from './openTerminal'
import { HelpTip, Tooltip } from '../ui/Tooltip'
import { buttonClass } from '../ui/Button'
import { useRequestResponder, type RequestPhase as Phase } from './useRequestResponder'

type Respond = (response: AgentRequestResponse) => void

/** La acción principal (Permitir, Aprobar plan, Responder): la del sistema (`cta`), una por bloque. */
const BTN_PRIMARY = buttonClass('primary', { size: 'sm' })
const BTN_DEFAULT = buttonClass('secondary', { size: 'sm' })
const BTN_QUIET = buttonClass('text', { size: 'sm' })
/** Abre el campo del mensaje («Rechazar con mensaje…», «Pedir cambios…»): marcado mientras está abierto. */
const BTN_TOGGLE = `${BTN_QUIET} aria-expanded:bg-fill aria-expanded:text-fg`

/**
 * Lo que pide el agente (permiso, pregunta o plan) con sus botones, arriba del minimodal. Va por el id de la
 * petición: si llega otra o desaparece, el formulario empieza de cero (nada se arrastra de una a otra). Nada
 * se aprueba con Enter: el foco del minimodal no cae en ningún botón y los campos de texto solo rechazan o
 * piden cambios.
 */
export function RequestActions({ agentId }: { agentId: string }): React.JSX.Element | null {
  const request = useStore((s) => {
    const agent = findAgent(s.agents, agentId)
    return agent?.runtime.status === 'running' ? (agent.runtime.request ?? null) : null
  })
  // Su proveedor no deja responder desde aquí (Grok): te necesita, pero se responde en su terminal.
  const inTerminal = useStore((s) => {
    const agent = findAgent(s.agents, agentId)
    if (!agent || agent.runtime.status !== 'running' || agent.runtime.request) return false
    return visibleState(agent.runtime) === 'needs-input' && !agentFeatures(agentProviderOf(agent.record)).answerHere
  })
  if (request) return <RequestPanel key={request.id} agentId={agentId} request={request} />
  if (inTerminal) return <TerminalAnswerPanel agentId={agentId} />
  return null
}

/** «Te necesita» de un agente cuyo proveedor no retiene permisos: sin Aceptar ni Rechazar, solo ir a su terminal. */
function TerminalAnswerPanel({ agentId }: { agentId: string }): React.JSX.Element {
  return (
    <section
      aria-label="Te necesita"
      data-request="terminal"
      className="av-req flex shrink-0 items-center gap-2"
    >
      <h3 className="av-req-h min-w-0 flex-1 truncate">
        Te necesita
      </h3>
      <Tooltip content="Se responde en su terminal">
        <button type="button" className={BTN_PRIMARY} onClick={() => openAgentTerminal(agentId)}>
          Responder en la terminal
        </button>
      </Tooltip>
    </section>
  )
}

function RequestPanel({ agentId, request }: { agentId: string; request: AgentRequest }): React.JSX.Element {
  const responder = useRequestResponder(agentId, request)
  const { phase, expired, busy } = responder
  const note = useStore((s) =>
    subagentNote(request.subagentId, findAgent(s.agents, agentId)?.runtime.subagents ?? [])
  )
  const heading = requestHeading(request)
  const status = <RequestStatus phase={phase} />
  const respond: Respond = (response) => void responder.respond(response)

  return (
    <section
      aria-label={heading}
      data-request={request.kind}
      data-request-state={expired ? 'expired' : 'pending'}
      className="av-req shrink-0"
    >
      <div className="mb-2 flex min-w-0 items-baseline gap-2">
        <h3 className="av-req-h shrink-0">
          {heading}
        </h3>
        {note && (
          <Tooltip content={note}>
            <span className="min-w-0 truncate text-caption text-muted">{note}</span>
          </Tooltip>
        )}
      </div>

      {request.kind === 'permission' && (
        <PermissionBody request={request} expired={expired} disabled={busy} respond={respond} status={status} />
      )}
      {request.kind === 'question' && (
        <QuestionBody request={request} expired={expired} disabled={busy} respond={respond} status={status} />
      )}
      {request.kind === 'plan' && (
        <PlanBody request={request} expired={expired} disabled={busy} respond={respond} status={status} />
      )}
      {request.kind === 'spawn' && (
        <SpawnBody
          agentId={agentId}
          request={request}
          expired={expired}
          disabled={busy}
          respond={respond}
          status={status}
        />
      )}

      {expired && (
        <div className="mt-3 flex items-center gap-2 rounded-row bg-fill py-1.5 pr-1.5 pl-3">
          <p role="status" className="min-w-0 flex-1 text-caption text-muted">
            {phase.kind === 'stale' ? REQUEST_STALE_TEXT : REQUEST_EXPIRED_TEXT}
          </p>
          <button type="button" className={BTN_DEFAULT} onClick={() => openAgentTerminal(agentId)}>
            Abrir terminal
          </button>
        </div>
      )}
    </section>
  )
}

/** «Enviando…», «Respuesta enviada» o el error de main (en español). */
function RequestStatus({ phase }: { phase: Phase }): React.JSX.Element {
  return (
    <>
      <p
        role="status"
        className={`mt-2 text-caption empty:hidden ${phase.kind === 'sent' ? 'text-done' : 'text-dim'}`}
      >
        {phase.kind === 'sending' ? 'Enviando…' : phase.kind === 'sent' ? 'Respuesta enviada' : ''}
      </p>
      {phase.kind === 'error' && (
        <p role="alert" className="mt-2 text-caption text-error select-text">
          {phase.message}
        </p>
      )}
    </>
  )
}

/**
 * Botones (con el campo del mensaje y el estado del envío) pegados abajo mientras se desplaza lo que pide: con
 * varias preguntas o un plan largo siguen a la vista. Fondo opaco con el mismo tinte que la sección.
 */
function ActionBar({ children, status }: { children: React.ReactNode; status: React.ReactNode }): React.JSX.Element {
  return (
    <div className="av-req-bar sticky bottom-0">
      {children}
      {status}
    </div>
  )
}

interface BodyProps {
  request: AgentRequest
  /** Vencida o ya no se puede: solo se enseña qué pedía, sin botones. */
  expired: boolean
  /** Enviando (o enviada): botones y campos desactivados. */
  disabled: boolean
  respond: Respond
  /** Estado del envío, bajo los botones. */
  status: React.ReactNode
}

// ── Permiso ───────────────────────────────────────────────────────────────────────────────────────

function PermissionBody({ request, expired, disabled, respond, status }: BodyProps): React.JSX.Element {
  const [writing, setWriting] = useState(false)
  const toggleRef = useRef<HTMLButtonElement>(null)

  return (
    <>
      <p className="text-base wrap-anywhere text-fg select-text">{request.title}</p>
      {request.detail && (
        <pre
          tabIndex={0}
          role="region"
          aria-label="Detalle"
          className="mt-2 max-h-40 overflow-auto rounded-control bg-code-bg px-3 py-2 font-mono text-caption whitespace-pre-wrap wrap-anywhere text-fg select-text"
        >
          {request.toolName === 'Bash' && <span className="text-dim">$ </span>}
          {request.detail}
        </pre>
      )}
      {!expired && (
        <ActionBar status={status}>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={BTN_PRIMARY}
              disabled={disabled}
              onClick={() => respond({ decision: 'allow' })}
            >
              Permitir
            </button>
            <button type="button" className={BTN_DEFAULT} disabled={disabled} onClick={() => respond(denyResponse(null))}>
              Rechazar
            </button>
            <button
              ref={toggleRef}
              type="button"
              aria-expanded={writing}
              className={BTN_TOGGLE}
              disabled={disabled}
              onClick={() => setWriting((v) => !v)}
            >
              Rechazar con mensaje…
            </button>
          </div>
          {writing && (
            <MessageField
              label="Mensaje para el agente al rechazar"
              placeholder="Por qué no, o qué debería hacer en su lugar…"
              submitLabel="Rechazar y enviar"
              disabled={disabled}
              onSubmit={(message) => respond(denyResponse(message))}
              onCancel={() => {
                setWriting(false)
                toggleRef.current?.focus()
              }}
            />
          )}
        </ActionBar>
      )}
    </>
  )
}

// ── Crear un agente ───────────────────────────────────────────────────────────────────────────────

/** Un agente pide crear otro: lo que pide, Crear, Rechazar con mensaje y, para cambiarlo antes, «Editar en Foco». */
function SpawnBody({ agentId, request, expired, disabled, respond, status }: BodyProps & { agentId: string }): React.JSX.Element {
  const [writing, setWriting] = useState(false)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const detail = request.spawn
  const accountName = useStore((s) => {
    const agent = findAgent(s.agents, agentId)
    return agent?.machineId === s.localMachineId ? (findAccount(s.accounts, detail?.accountId)?.name ?? null) : null
  })
  if (!detail) return <p className="text-base wrap-anywhere text-fg select-text">{request.title}</p>
  return (
    <>
      <p className="max-h-32 overflow-y-auto text-base wrap-anywhere whitespace-pre-wrap text-fg select-text">{detail.task}</p>
      <p className="mt-1.5 text-caption text-muted">
        {[detail.name, baseName(detail.projectPath), spawnAiText(providerName(detail.provider), accountName, detail.model), spawnWorktreeText(detail.worktree)]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {!expired && (
        <ActionBar status={status}>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={BTN_PRIMARY} disabled={disabled} onClick={() => respond({ decision: 'allow' })}>
              Crear
            </button>
            <button type="button" className={BTN_DEFAULT} disabled={disabled} onClick={() => openAgentInFocus(agentId)}>
              Editar en Foco
            </button>
            <button
              ref={toggleRef}
              type="button"
              aria-expanded={writing}
              className={BTN_TOGGLE}
              disabled={disabled}
              onClick={() => setWriting((v) => !v)}
            >
              Rechazar con mensaje…
            </button>
          </div>
          {writing && (
            <MessageField
              label="Mensaje para el agente al rechazar"
              placeholder="Por qué no crearlo, o qué debería hacer en su lugar…"
              submitLabel="Rechazar y enviar"
              disabled={disabled}
              onSubmit={(message) => respond(denyResponse(message))}
              onCancel={() => {
                setWriting(false)
                toggleRef.current?.focus()
              }}
            />
          )}
        </ActionBar>
      )}
    </>
  )
}

// ── Plan ──────────────────────────────────────────────────────────────────────────────────────────

function PlanBody({ request, expired, disabled, respond, status }: BodyProps): React.JSX.Element {
  const [writing, setWriting] = useState(false)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const plan = request.plan?.trim() || request.title

  return (
    <>
      <div
        tabIndex={0}
        role="region"
        aria-label="Plan"
        className="max-h-[min(40vh,320px)] overflow-y-auto rounded-row bg-fill px-3.5 py-2.5"
      >
        {plan ? <PlanMarkdown text={plan} /> : <p className="text-dim">El plan llegó vacío.</p>}
      </div>
      {!expired && (
        <ActionBar status={status}>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={BTN_PRIMARY}
              disabled={disabled}
              onClick={() => respond({ decision: 'allow' })}
            >
              Aprobar plan
            </button>
            <button
              ref={toggleRef}
              type="button"
              aria-expanded={writing}
              className={BTN_TOGGLE}
              disabled={disabled}
              onClick={() => setWriting((v) => !v)}
            >
              Pedir cambios…
            </button>
          </div>
          {writing && (
            <MessageField
              label="Qué cambiar del plan"
              placeholder="Qué quieres que cambie del plan…"
              submitLabel="Enviar cambios"
              disabled={disabled}
              onSubmit={(message) => {
                const response = planChangesResponse(message)
                if (response) respond(response)
              }}
              onCancel={() => {
                setWriting(false)
                toggleRef.current?.focus()
              }}
            />
          )}
        </ActionBar>
      )}
    </>
  )
}

/** Markdown compacto para el minimodal: `marked` + `dompurify` como en Ajustes. Los enlaces se abren fuera. */
const PLAN_PROSE = [
  'text-body wrap-anywhere text-fg select-text',
  '[&>:first-child]:mt-0 [&>:last-child]:mb-0',
  '[&_h1]:mt-3 [&_h1]:mb-1.5 [&_h1]:text-base [&_h1]:font-semibold',
  '[&_h2]:mt-3 [&_h2]:mb-1.5 [&_h2]:text-body [&_h2]:font-semibold',
  '[&_h3]:mt-2.5 [&_h3]:mb-1 [&_h3]:font-semibold [&_h4]:mt-2 [&_h4]:mb-1 [&_h4]:font-semibold',
  '[&_p]:my-1.5 [&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-4 [&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-4',
  '[&_li]:my-0.5 [&_li::marker]:text-dim',
  '[&_a]:text-accent [&_a]:underline [&_a]:cursor-pointer',
  '[&_code]:rounded [&_code]:bg-code-bg [&_code]:px-1 [&_code]:text-caption',
  '[&_pre]:my-1.5 [&_pre]:overflow-x-auto [&_pre]:rounded-control [&_pre]:bg-code-bg [&_pre]:p-2 [&_pre_code]:bg-transparent [&_pre_code]:p-0',
  '[&_blockquote]:my-1.5 [&_blockquote]:border-l-2 [&_blockquote]:border-line [&_blockquote]:pl-2.5 [&_blockquote]:text-muted',
  '[&_hr]:my-3 [&_hr]:border-line',
  '[&_table]:my-1.5 [&_table]:border-collapse [&_td]:border [&_td]:border-line [&_td]:px-1.5 [&_td]:py-0.5 [&_th]:border [&_th]:border-line [&_th]:px-1.5 [&_th]:py-0.5'
].join(' ')

function PlanMarkdown({ text }: { text: string }): React.JSX.Element {
  const html = useMemo(() => renderMarkdown(text), [text])
  const onClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    const anchor = (e.target as HTMLElement).closest('a')
    if (!anchor) return
    e.preventDefault()
    const href = anchor.getAttribute('href') ?? ''
    if (/^(https?:|mailto:)/i.test(href)) void getApi().shell.openExternal(href)
  }
  return <div className={PLAN_PROSE} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
}

// ── Preguntas ─────────────────────────────────────────────────────────────────────────────────────

function QuestionBody({ request, expired, disabled, respond, status }: BodyProps): React.JSX.Element {
  const [drafts, setDrafts] = useState<QuestionDraft[]>(() => emptyDrafts(request.questions))
  const response = answersResponse(request.questions, drafts)
  const missing = unansweredCount(request.questions, drafts)
  const total = request.questions.length

  if (expired) {
    return (
      <ol className="flex flex-col gap-1.5">
        {request.questions.map((q, i) => (
          <li key={i} className="text-body text-fg select-text">
            {q.question}
            {q.options.length > 0 && (
              <span className="mt-0.5 block text-caption text-dim">{q.options.map((o) => o.label).join(' · ')}</span>
            )}
          </li>
        ))}
      </ol>
    )
  }

  return (
    <>
      <div className="flex flex-col gap-3">
        {request.questions.map((q, i) => (
          <QuestionField
            key={i}
            name={`request-${request.id}-${i}`}
            question={q}
            draft={drafts[i]}
            disabled={disabled}
            onChange={(next) => setDrafts((all) => all.map((d, j) => (j === i ? next : d)))}
          />
        ))}
      </div>
      <ActionBar status={status}>
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            className={BTN_PRIMARY}
            disabled={disabled || response === null}
            onClick={() => {
              if (response) respond(response)
            }}
          >
            Responder
          </button>
          {missing > 0 && (
            <span className="min-w-0 truncate text-caption text-dim">
              {total === 1
                ? 'Elige una opción o escribe otra'
                : missing === 1
                  ? 'Falta 1 pregunta por responder'
                  : `Faltan ${missing} preguntas por responder`}
            </span>
          )}
        </div>
      </ActionBar>
    </>
  )
}

/** Fila de una opción: fondo de la página; elegida, en relieve y con un filo de acento. */
const OPTION_ROW =
  'grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 rounded-control bg-fill px-2.5 py-1.5 hover:bg-fill-hover has-checked:bg-selected has-checked:shadow-[inset_0_0_0_1px_var(--color-accent)] has-disabled:hover:bg-fill'

function QuestionField({
  name,
  question,
  draft,
  disabled,
  onChange
}: {
  name: string
  question: AgentRequestQuestion
  draft: QuestionDraft
  disabled: boolean
  onChange: (next: QuestionDraft) => void
}): React.JSX.Element {
  const type = question.multiSelect ? 'checkbox' : 'radio'
  const otherLabel = question.header ? `Otra respuesta para «${question.header}»` : 'Otra respuesta'

  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="mb-2 text-body text-fg select-text">
        {question.header && (
          <span className="mr-1.5 inline-block rounded-pill bg-chip px-2 text-caption text-muted">
            {question.header}
          </span>
        )}
        {question.question}
      </legend>
      {question.multiSelect && <p className="-mt-0.5 mb-2 text-caption text-dim">Puedes elegir varias.</p>}
      <div className="flex flex-col gap-1">
        {question.options.map((option, i) => (
          <label key={i} className={`${OPTION_ROW} cursor-pointer has-disabled:cursor-default`}>
            <input
              type={type}
              name={name}
              checked={draft.picked.includes(i)}
              onChange={() => onChange(pickOption(question, draft, i))}
              className="mt-[3px] accent-accent"
            />
            <span className="min-w-0">
              <span className="block font-semibold wrap-anywhere text-fg">{option.label}</span>
              {option.description && (
                <span className="mt-px block text-caption wrap-anywhere text-muted">
                  {option.description}
                </span>
              )}
            </span>
          </label>
        ))}
        <div className={`${OPTION_ROW} items-center`}>
          <input
            type={type}
            name={name}
            checked={draft.other}
            aria-label={otherLabel}
            onChange={() => onChange(pickOther(question, draft))}
            className="accent-accent"
          />
          <input
            type="text"
            value={draft.text}
            maxLength={REQUEST_TEXT_MAX}
            spellCheck={false}
            aria-label={`${otherLabel} (texto)`}
            placeholder="Otra respuesta…"
            onChange={(e) => onChange(setOtherText(question, draft, e.target.value))}
            className="min-w-0 rounded-control border border-hairline bg-well px-2.5 py-1 text-fg placeholder:text-dim disabled:opacity-50"
          />
        </div>
      </div>
    </fieldset>
  )
}

// ── Mensaje para Claude (rechazar con mensaje, pedir cambios) ─────────────────────────────────────

/**
 * Campo para el texto que le llega a Claude. Enter envía (rechaza o pide cambios: nunca aprueba);
 * Mayús+Enter, salto de línea; Esc lo cierra sin cerrar el minimodal.
 */
function MessageField({
  label,
  placeholder,
  submitLabel,
  disabled,
  onSubmit,
  onCancel
}: {
  label: string
  placeholder: string
  submitLabel: string
  disabled: boolean
  onSubmit: (message: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const [text, setText] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const message = requestMessage(text)
  const submit = (): void => {
    if (message !== null && !disabled) onSubmit(message)
  }

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  return (
    <div className="mt-2">
      <textarea
        ref={inputRef}
        rows={2}
        value={text}
        disabled={disabled}
        maxLength={REQUEST_TEXT_MAX}
        spellCheck={false}
        aria-label={label}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') {
            // Antes que el minimodal (que cierra con Esc en el documento).
            e.preventDefault()
            onCancel()
          } else if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            submit()
          }
        }}
        className="block max-h-[120px] min-h-[52px] w-full resize-y rounded-row border border-hairline bg-well px-3 py-2 text-body text-fg placeholder:text-dim disabled:opacity-50"
      />
      <div className="mt-2 flex items-center gap-2">
        <HelpTip label="Cómo se envía el mensaje" side="top">
          {'Enter envía · Mayús+Enter, salto de línea.\nEsc cierra el campo.'}
        </HelpTip>
        <span className="flex-1" />
        <button type="button" className={BTN_QUIET} onClick={onCancel}>
          Cancelar
        </button>
        <button type="button" className={BTN_DEFAULT} disabled={disabled || message === null} onClick={submit}>
          {submitLabel}
        </button>
      </div>
    </div>
  )
}
