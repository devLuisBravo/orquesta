import { useEffect, useState } from 'react'
import type { TurnTimeline } from '@shared/turn'
import { errorMessage, machineApi } from '@renderer/lib/api'
import { parseMachineKey } from '@renderer/lib/machines'
import { timelineText, timeOf } from '@renderer/lib/turnText'
import type { FocusSubject } from '@renderer/lib/focus'
import { turnTimelineOn } from './useTurnWatch'

/**
 * Línea de tiempo del turno en «Más»: se pide al anfitrión (`agent:turn-timeline`) al abrirla y otra vez cuando el
 * turno avanza (`rev`). Sin la capacidad en su máquina, nada.
 */
export function TurnTimelineList({ subject, rev }: { subject: FocusSubject; rev: string }): React.JSX.Element | null {
  const [timeline, setTimeline] = useState<TurnTimeline | null>(null)
  const [error, setError] = useState<string | null>(null)
  const parts = parseMachineKey(subject.key)
  const available = parts !== null && subject.runtime !== null && turnTimelineOn(parts.machineId)

  useEffect(() => {
    if (!available || !parts) return
    let cancelled = false
    machineApi(parts.machineId)
      .agents.turnTimeline(parts.id, { turn: 'current' })
      .then((t) => {
        if (!cancelled) setTimeline(t)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err))
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `parts` sale de `subject.key`
  }, [available, subject.key, rev])

  if (!available) return null
  let body: React.ReactNode
  if (error) body = <p className="fx-note">No se pudo leer su línea de tiempo: {error}</p>
  else if (!timeline) body = <p className="fx-note">Leyendo su línea de tiempo…</p>
  else if (timeline.entries.length === 0) body = <p className="fx-note">Aún no hay pasos de este turno.</p>
  else {
    body = (
      <ol className="fx-timeline">
        {timeline.truncated && <li>…</li>}
        {timeline.entries.map((entry) => (
          <li key={entry.seq}>
            {entry.at && <span className="fx-tm">{timeOf(entry.at)}</span>}
            {timelineText(entry)}
          </li>
        ))}
      </ol>
    )
  }
  return (
    <div role="region" aria-label="Línea de tiempo del turno">
      {body}
    </div>
  )
}
