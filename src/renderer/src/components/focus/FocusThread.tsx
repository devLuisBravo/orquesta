import { useStore } from '@renderer/state/store'
import { useFocusStore, type FocusLogEntry } from '@renderer/state/focusStore'
import { useNow } from '@renderer/lib/clock'
import { askKind, clockText, plural, rowSummary, sinceText, stateTone, todayText } from '@renderer/lib/focus'
import { AgentGlyph } from '../ui/AgentGlyph'
import { Where } from '../ui/Where'
import { StateShape } from './StateShape'
import { BackIcon, InfoIcon } from './FocusIcons'
import { CheckSmall, Chevron } from '../ui/UiIcons'
import { FocusCard } from './FocusCard'
import { titleOf } from './focusActions'
import { defaultProject } from './FocusComposer'
import type { FocusModel } from './useFocusModel'
import { AssistActivityFold, AssistBlock, AssistProposals } from './FocusAssist'
import { Button } from '../ui/Button'
import { surfaceClass } from '../ui/Surface'

/** El tiempo de una fila del hilo, a la izquierda de la línea (como la columna de horas de una línea de tiempo). */
function When({ text }: { text: string | null }): React.JSX.Element | null {
  return text ? <span className="fx-when">{text}</span> : null
}

function LogText({ entry }: { entry: FocusLogEntry }): React.JSX.Element {
  return (
    <span>
      {entry.verb}
      {entry.verb && entry.name ? ' ' : ''}
      {entry.name && <b>{entry.name}</b>}
      {entry.after}
    </span>
  )
}

function ResolvedLine({ entry, latest }: { entry: FocusLogEntry; latest?: boolean }): React.JSX.Element {
  return (
    <div className={`fx-res ${latest ? 'fx-latest' : ''}`} role={latest ? 'status' : undefined}>
      <LogText entry={entry} />
      {entry.quote && <span className="fx-quote">{entry.quote}</span>}
      {entry.address && <span className="fx-addr-s">· {entry.address}</span>}
      <span className="fx-tm">{clockText(entry.at)}</span>
    </div>
  )
}

/** El hilo: resueltos de hoy (plegados), la última acción, el bloque activo y quién va después. */
export function FocusThread({ model }: { model: FocusModel }): React.JSX.Element {
  const now = useNow()
  const log = useFocusStore((s) => s.log)
  const sent = useFocusStore((s) => s.sent)
  const foldOpen = useFocusStore((s) => s.foldOpen)
  const toggleFold = useFocusStore((s) => s.toggleFold)
  const origin = useFocusStore((s) => s.origin)
  const setCenterMode = useStore((s) => s.setCenterMode)
  const seenDone = useStore((s) => s.seenDone)
  const { current, inQueue, queue, counts } = model

  // La última acción va aparte (arriba de la ficha), no repetida en los resueltos.
  const resolved = sent?.kind === 'ok' ? log.filter((e) => e.id !== sent.id) : log
  const rest = queue.filter((k) => k !== current?.key)

  const backToQueue = (): void => {
    const first = queue[0] ?? null
    useFocusStore
      .getState()
      .guard(() => useFocusStore.getState().pin(first, 'queue'), first ? titleOf(first) : 'la cola', titleOf(current?.key ?? null))
  }

  return (
    <>
      <div className="fx-top">
        <span className="fx-day">{todayText(now)}</span>
        <div className="fx-counts">
          <button type="button" className="fx-count" onClick={() => setCenterMode('agents')}>
            <StateShape shape="working" /> {counts.working} trabajando
          </button>
          <button type="button" className="fx-count" onClick={() => setCenterMode('agents')}>
            <StateShape shape="seen" /> {plural(counts.seen, 'visto', 'vistos')}
          </button>
          <button type="button" className="fx-count" onClick={() => setCenterMode('terminals')}>
            <StateShape shape="asleep" /> {plural(counts.asleep, 'dormido', 'dormidos')}
          </button>
        </div>
      </div>

      <div className="fx-thread">
        {resolved.length > 0 && (
          <div className="fx-ti">
            <span className="fx-node">
              <span className="fx-ok">
                <CheckSmall />
              </span>
            </span>
            <button type="button" className="fx-fold" aria-expanded={foldOpen} onClick={toggleFold}>
              <Chevron dir={foldOpen ? 'up' : 'down'} /> {plural(resolved.length, 'resuelto hoy', 'resueltos hoy')}
            </button>
          </div>
        )}
        {foldOpen &&
          resolved.map((entry) => (
            <div key={entry.id} className="fx-ti">
              <span className="fx-node">
                <span className="fx-ok">
                  <CheckSmall />
                </span>
              </span>
              <ResolvedLine entry={entry} />
            </div>
          ))}

        <AssistActivityFold />

        {sent && (
          <div className="fx-ti">
            <span className="fx-node">
              {sent.kind === 'ok' ? (
                <span className="fx-ok">
                  <CheckSmall />
                </span>
              ) : (
                <InfoIcon />
              )}
            </span>
            <ResolvedLine entry={sent} latest />
          </div>
        )}

        <AssistBlock />

        {current && !inQueue && (
          <div className="fx-ti">
            <span className="fx-node">
              <InfoIcon />
            </span>
            <div className="fx-offq">
              {origin === 'picked' ? (
                <span>
                  Fuera de la cola: le escribes a <b>{current.record.title}</b>.
                </span>
              ) : (
                <span>
                  <b>{current.record.title}</b> ya no te necesita.
                </span>
              )}
              {queue.length > 0 && (
                <Button size="sm" onClick={backToQueue}>
                  <BackIcon /> {origin === 'picked' ? 'Volver a la cola' : 'Siguiente'} · {queue.length}
                </Button>
              )}
            </div>
          </div>
        )}

        {current ? (
          <div className="fx-ti fx-on">
            <When text={current.runtime ? sinceText(model.shapeOf(current), current.runtime.activitySince, now) : null} />
            <span className="fx-node">
              <StateShape shape={model.shapeOf(current)} />
            </span>
            <div className={`fx-block ${surfaceClass('card', stateTone(model.shapeOf(current)))}`}>
              <FocusCard key={current.key} subject={current} model={model} />
            </div>
          </div>
        ) : (
          <div className="fx-ti fx-on">
            <span className="fx-node">
              <StateShape shape="done" />
            </span>
            <div className={`fx-block fx-empty-b ${surfaceClass('card')}`}>
              <EmptyState model={model} />
            </div>
          </div>
        )}

        <AssistProposals />

        {rest.length > 0 && (
          <div className="fx-ti">
            <div className="fx-after">
              {inQueue || !current ? 'Después' : 'En la cola'} · {rest.length}
            </div>
          </div>
        )}
        {rest.map((key) => {
          const subject = model.subjects.get(key)
          if (!subject) return null
          const shape = model.shapeOf(subject)
          const kind = askKind(subject, seenDone[key])
          return (
            <div key={key} className="fx-ti fx-pending">
              <When text={subject.runtime ? sinceText(shape, subject.runtime.activitySince, now) : null} />
              <span className="fx-node">
                <StateShape shape={shape} />
              </span>
              <button
                type="button"
                className="fx-pend"
                data-pending={key}
                onClick={() =>
                  useFocusStore
                    .getState()
                    .guard(() => useFocusStore.getState().pin(key, 'queue'), subject.record.title, titleOf(current?.key ?? null))
                }
              >
                <AgentGlyph record={subject.record} size="sm" />
                <span className="fx-qwho">
                  <span className="fx-qname">{subject.record.title}</span>
                  <Where
                    className="fx-qaddr"
                    nowrap
                    address={model.addressOf({ machineId: subject.machineId, path: subject.record.projectPath })}
                    branch={subject.record.branch}
                  />
                </span>
                <span className="fx-qwhat">{rowSummary(kind, subject.runtime)}</span>
              </button>
            </div>
          )
        })}
      </div>
    </>
  )
}

/** «Todo al día» y el parte desde que abriste Orquesta. */
function EmptyState({ model }: { model: FocusModel }): React.JSX.Element {
  const since = useFocusStore((s) => s.since)
  const finished = useFocusStore((s) => s.finished)
  const failed = useFocusStore((s) => s.failed)
  const log = useFocusStore((s) => s.log)
  const { working } = model.counts
  const machines = new Set([...model.subjects.values()].filter((s) => s.runtime?.status === 'running').map((s) => s.machineId)).size
  const where = model.multiMachine && machines > 1 ? ` en ${machines} máquinas` : ''
  // Día 1: aún no hay ningún agente. La caja de abajo lanza el primero en el repo por defecto.
  if (model.subjects.size === 0) {
    const project = defaultProject(model)
    const repo = project ? model.addressOf(project).repo : null
    return (
      <div className="fx-empty">
        <h2>Tu primer agente</h2>
        <p className="fx-sub">
          {repo
            ? `Escribe abajo qué quieres que haga y pulsa «Lanzar en ${repo}». Trabajará en ese repo y aquí verás lo que te pregunte.`
            : 'Añade una carpeta de proyectos en Terminales para lanzar tu primer agente.'}
        </p>
      </div>
    )
  }
  return (
    <div className="fx-empty">
      <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden>
        <circle cx="20" cy="20" r="17" fill="none" stroke="var(--color-done)" strokeWidth="2" />
        <path d="m12.5 20.5 5 5 10-11" fill="none" stroke="var(--color-done)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <h2>Todo al día</h2>
      <p className="fx-sub">
        Nadie te necesita.{' '}
        {working > 0
          ? `${plural(working, 'agente trabaja', 'agentes trabajan')}${where}; te avisaremos cuando alguno termine o pregunte.`
          : 'Escribe abajo un encargo nuevo y elige el repo.'}
      </p>
      <section className="fx-report">
        <h3>Desde que abriste Orquesta, a las {clockText(since)}</h3>
        <div className="fx-nums">
          <div className="fx-num">
            <b>{finished}</b>
            <span>{finished === 1 ? 'terminado' : 'terminados'}</span>
          </div>
          <div className="fx-num">
            <b>{failed}</b>
            <span>{failed === 1 ? 'error' : 'errores'}</span>
          </div>
          <div className="fx-num">
            <b>{log.length}</b>
            <span>{log.length === 1 ? 'respuesta tuya' : 'respuestas tuyas'}</span>
          </div>
          <div className="fx-num">
            <b>{working}</b>
            <span>trabajando ahora</span>
          </div>
        </div>
        {log.length > 0 && (
          <ul className="fx-log">
            {log
              .slice(-5)
              .reverse()
              .map((entry) => (
                <li key={entry.id}>
                  <span className="fx-ok">
                    <CheckSmall />
                  </span>
                  <LogText entry={entry} />
                  <span className="fx-tm">{clockText(entry.at)}</span>
                </li>
              ))}
          </ul>
        )}
      </section>
    </div>
  )
}
