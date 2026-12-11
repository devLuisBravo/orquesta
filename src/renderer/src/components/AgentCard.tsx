import { useState } from 'react'
import type { AgentColor } from '@shared/types'
import { STATE_STYLE, seenState, stateLabel } from '@renderer/lib/agentState'
import { formatTokens, isAlive, tokensTooltip, visibleTokens } from '@renderer/lib/format'
import {
  clampPercent,
  CONTEXT_BAR_CLASS,
  CONTEXT_TOOLTIP,
  contextLevel,
  formatLimitShare,
  LIMIT_SHARE_EMPTY_TOOLTIP,
  LIMIT_SHARE_TOOLTIP
} from '@renderer/lib/metrics'
import { agentColor, agentColorVar } from '@renderer/lib/agentColors'
import { agentKey, type MachineAgent } from '@renderer/lib/machines'
import { doneSummary } from '@renderer/lib/summary'
import { useStore } from '@renderer/state/store'
import { BranchIcon, SplitIcon, TrashIcon } from './icons'
import { AgentStateIcon } from './AgentStateIcon'
import { SubagentList } from './SubagentList'
import { AgentColorPicker } from './AgentColorPicker'
import { EffortBars } from './EffortBars'
import { editAfterFocus, TitleEditor } from './TitleEditor'
import { VoiceButton } from './VoiceButton'
import { SummaryPopover } from './SummaryPopover'
import { AccountChip } from './accounts/AccountChip'

interface AgentCardProps {
  agent: MachineAgent
  /** Es el agente del panel con foco. */
  active: boolean
  /** Se ve en algún panel del centro. */
  shown: boolean
  now: number
  onActivate(): void
  /** Sin él no hay «Abrir al lado» (p. ej. el proyecto solo tiene este agente). */
  onOpenBeside?(): void
  onColorChange(color: AgentColor): void
  /** Vacío o igual: no cambia (lo filtra el store). */
  onRename(title: string): void
  /** Abre el diálogo de eliminar (botón de la papelera, para cualquier agente; si está vivo, se cierra antes). */
  onRequestDelete(): void
  /** Si se pasa, la tarjeta ofrece además la fila «No se puede reanudar · Eliminar» (la conversación ya no existía). */
  onDelete?(): void
  /** Chip de su cuenta (fija); null o sin él no se muestra (p. ej. con una sola cuenta). */
  account?: { name: string; title: string } | null
}

interface MetricRowProps {
  label: string
  /** 0–100, o null sin dato (barra vacía y «—»). */
  percent: number | null
  text: string | null
  barClass: string
  title: string
}

/** Fila etiquetada: «Contexto ▬▬▬── 42 %». Etiqueta y cifra de ancho fijo para que las barras se alineen. */
function MetricRow({ label, percent, text, barClass, title }: MetricRowProps): React.JSX.Element {
  const width = percent === null ? 0 : clampPercent(percent)
  return (
    <span className="flex items-center gap-2" title={title}>
      <span className="w-[4.5rem] shrink-0 text-dim">{label}</span>
      <span className="h-1 min-w-8 flex-1 overflow-hidden rounded-full bg-hover">
        <span className={`block h-full rounded-full ${barClass}`} style={{ width: `${width}%` }} />
      </span>
      <span className={`w-10 shrink-0 text-right tabular-nums ${text ? 'text-muted' : 'text-dim'}`}>
        {text ?? '—'}
      </span>
    </span>
  )
}

/**
 * Tarjeta de un agente en el panel derecho, por filas: título; estado y rama; modelo, esfuerzo y tokens;
 * contexto; parte del límite de 5 h; y subagentes. La parte de arriba es el botón que muestra el agente;
 * el color, la papelera, «Abrir al lado» y los subagentes van aparte (sin botones anidados). La barra de la izquierda es el color propio del agente.
 * Un clic en el nombre muestra el agente y entra a renombrarlo.
 */
export function AgentCard({
  agent,
  active,
  shown,
  now,
  onActivate,
  onOpenBeside,
  onColorChange,
  onRename,
  onRequestDelete,
  onDelete,
  account = null
}: AgentCardProps): React.JSX.Element {
  const { runtime, record } = agent
  const key = agentKey(agent)
  const seenSince = useStore((s) => s.seenDone[key])
  const state = seenState(runtime, seenSince)
  const label = stateLabel(state, runtime, now)
  const alive = isAlive(runtime.status)
  const effort = runtime.effort ?? record.effort ?? null
  const limitShare = formatLimitShare(runtime.limitSharePercent)
  const context = runtime.contextPercent === null ? null : clampPercent(runtime.contextPercent)
  // Vivos: filas fijas (con «—» sin dato) para que la tarjeta no salte. Cerrados: solo si quedó algo.
  const showModelRow = alive || runtime.model !== null || effort !== null || runtime.tokens !== null
  const showMetricRows = alive || context !== null || limitShare !== null
  const color = agentColor(record)
  const [editing, setEditing] = useState(false)
  const recording = useStore((s) => s.recordingAgentId === key)
  const summary = doneSummary(runtime)
  // Hueco a la derecha para los botones de arriba (voz, color, papelera y, si hay, «abrir al lado»):
  // cada uno mide 1.25rem con 0.125rem entre ellos, a 0.375rem del borde, y un margen para el texto.
  const buttonsPad = onOpenBeside ? 'pr-[6rem]' : 'pr-[4.75rem]'

  const statusAndTitle = (
    <>
      <AgentStateIcon state={state} title={label} />
      {editing ? (
        <TitleEditor
          initial={record.title}
          className="flex-1 py-0.5"
          onCommit={(title) => {
            setEditing(false)
            onRename(title)
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        // El clic sigue hasta el botón de la tarjeta, que muestra el agente.
        <span
          className="cursor-text truncate text-fg decoration-dim underline-offset-2 hover:underline"
          title="Clic para renombrar"
          onClick={() => editAfterFocus(() => setEditing(true))}
        >
          {record.title}
        </span>
      )}
      {record.kind === 'orchestrator' && (
        <span className="shrink-0 rounded bg-hover px-1 text-[10px] text-muted">orquestador</span>
      )}
    </>
  )

  return (
    <div
      data-agent-card
      className={`group relative flex overflow-hidden rounded-md border ${
        active
          ? 'glow-accent border-accent/50 bg-raised'
          : shown
            ? 'edge-lit border-dim/60 bg-panel'
            : 'edge-lit border-line bg-panel hover:border-dim'
      } ${alive ? '' : 'opacity-60'}`}
    >
      <span className="w-1 shrink-0" style={{ backgroundColor: agentColorVar(color) }} aria-hidden />
      <div className="min-w-0 flex-1">
        {/* Al renombrar, la fila del título sale del botón: un campo de texto no puede ir dentro. */}
        {editing && <div className={`flex items-center gap-2 pt-2 pl-2 ${buttonsPad}`}>{statusAndTitle}</div>}
        <button
          type="button"
          onClick={onActivate}
          aria-current={active ? 'true' : undefined}
          className={`block w-full pr-2.5 pb-2 pl-2 text-left ${editing ? 'pt-1' : 'pt-2'} ${
            active ? '' : 'hover:bg-hover'
          }`}
        >
          {/* 1. Estado y título (a la derecha, fuera del botón: voz, color, papelera y «abrir al lado»). */}
          {!editing && <span className={`flex items-center gap-2 ${buttonsPad}`}>{statusAndTitle}</span>}

          {/* 2. Estado con tiempo y rama. */}
          <span className={`${editing ? '' : 'mt-1'} flex items-center gap-2 pl-4 text-[11px] text-dim`}>
            <span className={`shrink-0 ${STATE_STYLE[state].text}`}>{label}</span>
            {recording && <span className="shrink-0 text-danger">🎙 grabando…</span>}
            {record.branch && (
              <span className="flex min-w-0 items-center gap-1" title={record.branch}>
                <BranchIcon className="size-3 shrink-0" />
                <span className="truncate font-mono">{record.branch}</span>
              </span>
            )}
            {account && <AccountChip name={account.name} size="xs" title={account.title} className="ml-auto" />}
          </span>

          {/* 3. Modelo, esfuerzo y tokens. */}
          {showModelRow && (
            <span className="mt-1.5 flex items-center gap-2 pl-4 text-[11px] text-dim">
              {runtime.model && (
                <span className="min-w-0 truncate font-mono text-muted" title={runtime.model}>
                  {runtime.model}
                </span>
              )}
              <EffortBars level={effort} showLabel />
              {runtime.tokens && (
                <span className="ml-auto shrink-0 text-muted tabular-nums" title={tokensTooltip(runtime.tokens)}>
                  {formatTokens(visibleTokens(runtime.tokens), 'tokens')}
                </span>
              )}
            </span>
          )}

          {/* 4 y 5. Contexto y parte del límite de 5 h. */}
          {showMetricRows && (
            <span className="mt-1.5 flex flex-col gap-1 pl-4 text-[11px]">
              <MetricRow
                label="Contexto"
                percent={context}
                text={context === null ? null : `${Math.round(context)} %`}
                barClass={context === null ? '' : CONTEXT_BAR_CLASS[contextLevel(context)]}
                title={CONTEXT_TOOLTIP}
              />
              <MetricRow
                label="Sesión 5 h"
                percent={runtime.limitSharePercent}
                text={limitShare}
                barClass="bg-accent/60"
                title={limitShare ? LIMIT_SHARE_TOOLTIP : `${LIMIT_SHARE_TOOLTIP}

${LIMIT_SHARE_EMPTY_TOOLTIP}`}
              />
            </span>
          )}
        </button>

        {summary && (
          <div className="flex items-center pr-2.5 pb-2 pl-6 text-[11px]">
            <SummaryPopover agentId={key} summary={summary} />
          </div>
        )}

        {onDelete && (
          <div className="flex items-center gap-2 pr-2.5 pb-2 pl-6 text-[11px]">
            <span className="flex-1 text-dim">No se puede reanudar.</span>
            <button
              type="button"
              onClick={onDelete}
              className="rounded border border-line px-1.5 py-0.5 text-muted hover:bg-hover hover:text-danger"
            >
              Eliminar
            </button>
          </div>
        )}

        {runtime.subagents.length > 0 && (
          <SubagentList agentId={key} subagents={runtime.subagents} now={now} />
        )}
      </div>

      <div className="absolute top-1.5 right-1.5 flex items-center gap-0.5">
        <VoiceButton agentId={key} agentTitle={record.title} />
        <AgentColorPicker color={color} agentTitle={record.title} onChange={onColorChange} />
        <button
          type="button"
          onClick={onRequestDelete}
          className="flex size-5 items-center justify-center rounded text-dim opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-danger focus-visible:opacity-100"
          title={alive ? 'Eliminar (antes se cierra)' : 'Eliminar'}
          aria-label={`Eliminar: ${record.title}`}
        >
          <TrashIcon className="size-3" />
        </button>
        {onOpenBeside && (
          <button
            type="button"
            onClick={onOpenBeside}
            className="flex size-5 items-center justify-center rounded text-dim hover:bg-hover hover:text-fg"
            title="Abrir al lado"
            aria-label={`Abrir al lado: ${record.title}`}
          >
            <SplitIcon className="size-3" />
          </button>
        )}
      </div>
    </div>
  )
}
