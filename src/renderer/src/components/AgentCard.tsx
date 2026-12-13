import { useState } from 'react'
import type { AccountProvider, AgentColor, AgentRecord } from '@shared/types'
import { STATE_STYLE, seenState, stateLabel } from '@renderer/lib/agentState'
import { AGENT_PERMISSION_LABELS, formatTokens, isAlive, tokensTooltip, visibleTokens } from '@renderer/lib/format'
import {
  clampPercent,
  CONTEXT_TOOLTIP,
  formatLimitShare,
  LIMIT_SHARE_EMPTY_TOOLTIP,
  LIMIT_SHARE_TOOLTIP,
  METER_BAR_CLASS,
  METER_TEXT_CLASS,
  meterLevel
} from '@renderer/lib/metrics'
import { agentColor, agentColorVar, stateOutlineColor } from '@renderer/lib/agentColors'
import { requestTileStatus, requestTileTitle } from '@renderer/lib/agentRequest'
import { agentKey, type MachineAgent } from '@renderer/lib/machines'
import { doneSummary } from '@renderer/lib/summary'
import { agentFeatures, agentProviderOf } from '@renderer/lib/providers'
import { useStore } from '@renderer/state/store'
import { BranchIcon, SplitIcon, TrashIcon } from './icons'
import { StateDot } from './StateDot'
import { SubagentList } from './SubagentList'
import { AgentColorPicker } from './AgentColorPicker'
import { EffortBars } from './EffortBars'
import { editAfterFocus, TitleEditor } from './TitleEditor'
import { VoiceButton } from './VoiceButton'
import { SummaryPopover } from './SummaryPopover'
import { ProviderLogo } from './ui/ProviderLogo'
import { Tooltip } from './ui/Tooltip'

/** Cuenta de un agente para su tarjeta: logo de la herramienta, nombre y explicación. */
export interface CardAccount {
  name: string
  provider: AccountProvider
  title: string
}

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
  /** Su cuenta (fija); null o sin él no se muestra (p. ej. un agente de otra máquina). */
  account?: CardAccount | null
}

interface MetricRowProps {
  label: string
  /** 0–100, o null sin dato (barra vacía y «—»). */
  percent: number | null
  text: string | null
  tooltip: string
}

/**
 * Fila etiquetada: «Contexto ▬▬▬── 42 %». Etiqueta y cifra de ancho fijo para que las barras se alineen en todas
 * las tarjetas. Barra fina y lisa, ámbar desde el 80 %; vacía y «—» sin dato.
 */
function MetricRow({ label, percent, text, tooltip }: MetricRowProps): React.JSX.Element {
  const width = percent === null ? 0 : clampPercent(percent)
  const level = percent === null ? null : meterLevel(width)
  return (
    <Tooltip content={tooltip} side="left">
      <span className="flex items-center gap-2">
        <span className="w-[4.5rem] shrink-0 text-dim">{label}</span>
        <span className="h-[3px] min-w-8 flex-1 overflow-hidden rounded-full bg-hover">
          {level && <span className={`block h-full rounded-full ${METER_BAR_CLASS[level]}`} style={{ width: `${width}%` }} />}
        </span>
        <span className={`w-10 shrink-0 text-right tabular-nums ${level && text ? METER_TEXT_CLASS[level] : 'text-dim'}`}>
          {text ?? '—'}
        </span>
      </span>
    </Tooltip>
  )
}

/** Rama o worktree del registro, para una línea; null si no hay ninguno. */
function whereText(record: AgentRecord): string | null {
  if (record.worktree) return record.branch ?? `worktree ${record.worktree.slug}`
  return record.branch
}

/** Modo de permisos, corto («Aceptar ediciones»); null en el normal. */
function permissionText(record: AgentRecord): string | null {
  const mode = record.permissionMode
  if (!mode || mode === 'default') return null
  return AGENT_PERMISSION_LABELS[mode].split(' (')[0]
}

/**
 * Tarjeta de un agente en el panel derecho, por filas: nombre y acciones; estado con su tiempo y la cuenta; rama o
 * worktree; modelo, esfuerzo, modo de permisos y tokens; contexto; parte del límite de 5 h; resumen o lo que pide; y
 * subagentes. Cada color, un canal: el del agente es el relleno (un tinte que sube con el ratón y en la activa) y el
 * contorno es del estado, de color (2 px) solo si te quiere decir algo (te necesita, error o listo). La parte de en
 * medio es el botón que muestra el agente; el color (aparece con el ratón encima), las acciones, el resumen y los
 * subagentes van aparte (sin botones anidados). Un clic en el nombre muestra el agente y entra a renombrarlo.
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
  const style = STATE_STYLE[state]
  const label = stateLabel(state, runtime, now)
  const alive = isAlive(runtime.status)
  const effort = runtime.effort ?? record.effort ?? null
  // Lo que su proveedor no tiene no se enseña (Grok: sin límites de 5 h).
  const features = agentFeatures(agentProviderOf(record))
  const limitShare = features.limits ? formatLimitShare(runtime.limitSharePercent) : null
  const context = runtime.contextPercent === null ? null : clampPercent(runtime.contextPercent)
  // Vivos: filas fijas (con «—» sin dato) para que la tarjeta no salte. Cerrados: solo si quedó algo.
  const showModelRow = alive || runtime.model !== null || effort !== null || runtime.tokens !== null
  const showMetricRows = alive || context !== null || limitShare !== null
  const color = agentColor(record)
  const [editing, setEditing] = useState(false)
  const recording = useStore((s) => s.recordingAgentId === key)
  const summary = doneSummary(runtime)
  // Lo que pide ahora (permiso, pregunta o plan), en una línea: «Permiso: Ejecutar npm test».
  const request = runtime.status === 'running' ? (runtime.request ?? null) : null
  const asks = request ? requestTileStatus(request) : null
  const where = whereText(record)
  const permission = permissionText(record)
  // Hueco a la derecha de la primera fila para los botones (voz, «abrir al lado», color y papelera): 1.25rem cada uno
  // con 0.125rem entre ellos, a 0.375rem del borde, y un margen para el texto.
  const buttonsPad = onOpenBeside ? 'pr-[6.125rem]' : 'pr-[4.75rem]'
  // Borde neutro (más claro si su terminal se ve o tiene el foco); de color, doble, solo si te quiere decir algo.
  const outline = style.outline ? stateOutlineColor(style.outline) : null
  const border = outline
    ? undefined
    : active
      ? 'border-muted/45'
      : shown
        ? 'border-dim/60'
        : 'border-line hover:border-dim'
  const cardStyle = {
    '--agent': agentColorVar(color),
    ...(outline ? { borderColor: outline, boxShadow: `0 0 0 1px ${outline}` } : {})
  } as React.CSSProperties

  const title = editing ? (
    <TitleEditor
      initial={record.title}
      className="flex-1 py-0.5"
      onCommit={(next) => {
        setEditing(false)
        onRename(next)
      }}
      onCancel={() => setEditing(false)}
    />
  ) : (
    <>
      {/* El clic sigue hasta el botón de la tarjeta, que muestra el agente. */}
      <Tooltip content={`${record.title}\nClic para renombrar`}>
        <span
          className="cursor-text truncate font-medium text-fg decoration-dim underline-offset-2 hover:underline"
          onClick={() => editAfterFocus(() => setEditing(true))}
        >
          {record.title}
        </span>
      </Tooltip>
      {record.kind === 'orchestrator' && (
        <span className="shrink-0 rounded bg-hover px-1 text-[10px] text-muted">orquestador</span>
      )}
    </>
  )

  return (
    <div
      data-agent-card
      data-state={state}
      className={`group agent-tint relative overflow-hidden rounded-md border ${border ?? ''} ${
        active ? 'is-active bg-raised' : 'bg-panel'
      } ${alive ? '' : 'opacity-60'}`}
      style={cardStyle}
    >
      {/* Al renombrar, la fila del título sale del botón: un campo de texto no puede ir dentro. */}
      {editing && <div className={`flex items-center gap-2 pt-2 pl-4 ${buttonsPad}`}>{title}</div>}
      <button
        type="button"
        onClick={onActivate}
        aria-current={active ? 'true' : undefined}
        // Sin fondo propio al pasar el ratón: lo marca el tinte de la tarjeta, que sube.
        className={`block w-full pr-2.5 pb-2 pl-1.5 text-left ${editing ? 'pt-1' : 'pt-2'}`}
      >
        {/* 1. Nombre (a la derecha, fuera del botón: voz, «abrir al lado», color y papelera). */}
        {!editing && <span className={`flex h-5 items-center gap-2 pl-2.5 ${buttonsPad}`}>{title}</span>}

        {/* 2. Estado con su tiempo; a la derecha, la cuenta. */}
        <span className={`${editing ? '' : 'mt-0.5'} flex items-center gap-1.5 pl-2.5 text-[11px]`}>
          <StateDot state={state} />
          <span className={`min-w-0 truncate ${style.text}`}>{label}</span>
          {recording && <span className="shrink-0 text-danger">🎙 grabando…</span>}
          {account && (
            <Tooltip content={account.title}>
              <span className="ml-auto flex max-w-[45%] shrink-0 items-center gap-1 pl-2 text-muted">
                <ProviderLogo provider={account.provider} size={12} />
                <span className="truncate">{account.name}</span>
              </span>
            </Tooltip>
          )}
        </span>

        {/* 3. Rama o worktree, en su propia línea. */}
        {where && (
          <span className="mt-1 flex items-center gap-1.5 pl-2.5 text-[11px] text-dim">
            <Tooltip content={record.worktree ? `Worktree: ${where}\n${record.worktree.path}` : `Rama: ${where}`}>
              <span className="flex min-w-0 items-center gap-1">
                <BranchIcon className="size-3 shrink-0" />
                <span className="truncate font-mono text-muted">{where}</span>
              </span>
            </Tooltip>
            {record.worktree && <span className="ml-auto shrink-0">worktree</span>}
          </span>
        )}

        {/* 4. Modelo, esfuerzo, modo de permisos (si no es el normal) y tokens. */}
        {showModelRow && (
          <span className="mt-1 flex items-center gap-1.5 pl-2.5 text-[11px] text-dim">
            {runtime.model && (
              <Tooltip content={`Modelo: ${runtime.model}`}>
                <span className="min-w-0 truncate text-muted">{runtime.model}</span>
              </Tooltip>
            )}
            {runtime.model && <span aria-hidden>·</span>}
            <EffortBars level={effort} showLabel />
            {permission && (
              <>
                <span aria-hidden>·</span>
                <Tooltip content={`Modo de permisos: ${permission}`}>
                  <span className="min-w-0 truncate text-muted">{permission}</span>
                </Tooltip>
              </>
            )}
            {runtime.tokens && (
              <Tooltip content={tokensTooltip(runtime.tokens)}>
                <span className="ml-auto shrink-0 text-muted tabular-nums">
                  {formatTokens(visibleTokens(runtime.tokens), 'tokens')}
                </span>
              </Tooltip>
            )}
          </span>
        )}

        {/* 5 y 6. Contexto y parte del límite de 5 h. */}
        {showMetricRows && (
          <span className="mt-1.5 flex flex-col gap-1 pl-2.5 text-[11px]">
            <MetricRow
              label="Contexto"
              percent={context}
              text={context === null ? null : `${Math.round(context)} %`}
              tooltip={CONTEXT_TOOLTIP}
            />
            {features.limits && (
              <MetricRow
                label="Sesión 5 h"
                percent={runtime.limitSharePercent}
                text={limitShare}
                tooltip={limitShare ? LIMIT_SHARE_TOOLTIP : `${LIMIT_SHARE_TOOLTIP}\n\n${LIMIT_SHARE_EMPTY_TOOLTIP}`}
              />
            )}
          </span>
        )}

        {/* 7. Lo que pide ahora, en una línea. */}
        {asks && request && (
          <Tooltip content={requestTileTitle(request)} side="left">
            <span className="mt-1.5 flex min-w-0 pl-2.5 text-[11px]">
              <span className="truncate text-fg">
                {asks.label}
                {asks.detail && <span className="text-muted">: {asks.detail}</span>}
              </span>
            </span>
          </Tooltip>
        )}
      </button>

      {/* 7. O su resumen (al pasar el ratón, entero y con el 🎤 para contestar). */}
      {!asks && summary && (
        <div className="flex items-center pr-2.5 pb-2 pl-4 text-[11px]">
          <SummaryPopover agentId={key} summary={summary} />
        </div>
      )}

      {onDelete && (
        <div className="flex items-center gap-2 pr-2.5 pb-2 pl-4 text-[11px]">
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

      {runtime.subagents.length > 0 && <SubagentList agentId={key} subagents={runtime.subagents} now={now} />}

      <div className="absolute top-2 right-1.5 flex items-center gap-0.5">
        <VoiceButton agentId={key} agentTitle={record.title} />
        {onOpenBeside && (
          <Tooltip content="Abrir al lado">
            <button
              type="button"
              onClick={onOpenBeside}
              className="flex size-5 items-center justify-center rounded text-dim hover:bg-hover hover:text-fg"
              aria-label={`Abrir al lado: ${record.title}`}
            >
              <SplitIcon className="size-3" />
            </button>
          </Tooltip>
        )}
        {/* Su color: un cuadradito (no se confunde con el punto del estado). */}
        <AgentColorPicker
          color={color}
          agentTitle={record.title}
          onChange={onColorChange}
        />
        <Tooltip content={alive ? 'Eliminar (antes se cierra)' : 'Eliminar'}>
          <button
            type="button"
            onClick={onRequestDelete}
            className="flex size-5 items-center justify-center rounded text-dim hover:bg-hover hover:text-danger"
            aria-label={`Eliminar: ${record.title}`}
          >
            <TrashIcon className="size-3" />
          </button>
        </Tooltip>
      </div>
    </div>
  )
}
