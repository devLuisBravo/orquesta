import { useState } from 'react'
import type { MachineAvailability, PowerChange } from '@shared/availability'
import type { MachineInfo } from '@shared/types'
import {
  arsoSummary,
  arsoText,
  autostartText,
  availabilityChecks,
  AVAILABILITY_TONE_TEXT,
  bitlockerText,
  bootLine,
  formatActiveHours,
  powerChangeRows,
  powerProfileState,
  powerSettingRows,
  powerSourceText,
  standbyDayTip,
  standbySummary,
  tailscaleText,
  weekdayInitial,
  type AvailabilityCheckId,
  type PowerChangeRow
} from '@renderer/lib/availability'
import { errorMessage } from '@renderer/lib/api'
import { useNow } from '@renderer/lib/clock'
import { applyOfficeProfile, restorePowerProfile } from '@renderer/state/availabilityStore'
import { buttonClass, Modal, modalBody } from '../dialogs/Modal'
import { CheckIcon, MoonIcon, NetworkIcon, PowerIcon, RestartIcon } from '../icons'
import { HelpTip, Tooltip } from '../ui/Tooltip'

const CHECK_ICON: Record<AvailabilityCheckId, (props: { className?: string }) => React.JSX.Element> = {
  return: PowerIcon,
  sleep: MoonIcon,
  reboot: RestartIcon,
  tailscale: NetworkIcon
}

/**
 * Línea de la disponibilidad en la tarjeta de la salud: un icono por comprobación (vuelve solo tras reiniciar, no se
 * dormirá, reinicio pendiente y Tailscale), tenue si va bien y ámbar o rojo si no, y el último reinicio a la derecha.
 */
export function AvailabilityStrip({ availability }: { availability: MachineAvailability }): React.JSX.Element {
  const now = useNow()
  const checks = availabilityChecks(availability, now)
  const last = availability.boots[0] ? bootLine(availability.boots[0], now) : null
  return (
    <div className="flex items-center gap-2.5 border-t border-line pt-3 text-[11px]">
      {checks.map((check) => {
        const Icon = CHECK_ICON[check.id]
        return (
          <Tooltip key={check.id} content={check.label} side="bottom">
            <span
              role="img"
              aria-label={check.label}
              className={`flex ${check.tone === 'ok' ? 'text-dim' : AVAILABILITY_TONE_TEXT[check.tone]}`}
            >
              <Icon className="size-3.5" />
            </span>
          </Tooltip>
        )
      })}
      {last && (
        <Tooltip content={last.result} side="bottom">
          <span className={`ml-auto truncate ${last.tone === 'warn' ? 'text-warn' : 'text-dim'}`}>
            Reinicio {last.when}
          </span>
        </Tooltip>
      )}
    </div>
  )
}

/** Un bloque pequeño: título y líneas (como los del final del detalle de la salud). */
function Block({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h4 className="section-label">{title}</h4>
      {children}
    </section>
  )
}

/** Las esperas de los últimos 7 días: una barra por día con el tiempo en espera (de 0 a 24 h). */
function StandbyBars({ availability }: { availability: MachineAvailability }): React.JSX.Element {
  const days = [...availability.standby].reverse()
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex h-10 items-end gap-1.5" role="img" aria-label={standbySummary(availability.standby)}>
        {days.map((day) => {
          const percent = Math.min(100, (day.ms / 86_400_000) * 100)
          return (
            <Tooltip key={day.day} content={standbyDayTip(day)} side="bottom">
              <div className="flex h-full flex-1 flex-col justify-end rounded-sm bg-line/50">
                {(day.ms > 0 || day.count > 0) && (
                  <div className="rounded-sm bg-muted/70" style={{ height: `${Math.max(6, percent)}%` }} />
                )}
              </div>
            </Tooltip>
          )
        })}
      </div>
      <div className="flex gap-1.5 text-[10px] text-dim">
        {days.map((day) => (
          <span key={day.day} className="flex-1 text-center">
            {weekdayInitial(day.day)}
          </span>
        ))}
      </div>
      <span className="text-dim">{standbySummary(availability.standby)}</span>
    </div>
  )
}

/** Un dato suelto: «ARSO Activo». `wide`: ocupa dos columnas (un texto largo, como el de Tailscale). */
function Fact({
  label,
  value,
  tone = 'text-muted',
  wide = false
}: {
  label: string
  value: string
  tone?: string
  wide?: boolean
}): React.JSX.Element {
  return (
    <span className={`inline-flex min-w-0 items-baseline gap-1.5 ${wide ? 'col-span-2' : ''}`}>
      <span className="text-dim">{label}</span>
      <span className={`truncate ${tone}`}>{value}</span>
    </span>
  )
}

interface PendingAction {
  kind: 'apply' | 'restore'
  plan: PowerChange[]
}

/**
 * Sección «Disponibilidad» del detalle de la salud: las comprobaciones, el perfil de energía «oficina» (aplicar o
 * restaurar, siempre con el antes → después), los últimos reinicios, las esperas de la semana, la energía con corriente
 * y los datos del equipo (ARSO, BitLocker, arranque con Windows, Tailscale y horas activas).
 */
export function AvailabilityDetails({
  machine,
  availability
}: {
  machine: MachineInfo
  availability: MachineAvailability
}): React.JSX.Element {
  const now = useNow()
  const [pending, setPending] = useState<PendingAction | null>(null)
  const checks = availabilityChecks(availability, now)
  const profile = powerProfileState(availability)
  const boots = availability.boots.slice(0, 4).map((boot) => bootLine(boot, now))
  const tally = arsoSummary(availability.boots)
  const autostart = autostartText(availability.autostart)
  const hours = formatActiveHours(availability.activeHours)

  return (
    <section aria-label="Disponibilidad" className="flex flex-col gap-4 border-t border-line pt-4 text-[11px]">
      <div className="flex min-h-7 items-center gap-2">
        <h3 className="section-label">Disponibilidad</h3>
        <HelpTip label="Más información: Disponibilidad">
          {'Si se puede trabajar con este equipo desde fuera: si vuelve solo tras un reinicio de Windows Update (ARSO y ' +
            'Orquesta arrancando con Windows), si se dormirá y si hay un reinicio pendiente. Se lee cada 15 minutos.\n\n' +
            'El perfil oficina solo cambia la energía con corriente: pantalla y suspensión en «nunca» y la tapa en «no ' +
            'hacer nada». Con batería no se toca nada.'}
        </HelpTip>
        <div className="ml-auto flex items-center gap-2">
          {profile.applied === true && (
            <span className="inline-flex items-center gap-1 text-muted">
              <CheckIcon className="size-3.5" />
              Perfil oficina aplicado
            </span>
          )}
          {profile.applied === false && profile.apply.length > 0 && (
            <Tooltip content="Sin suspensión con corriente">
              <button
                type="button"
                className={`${buttonClass.primary} py-1 text-[12px]`}
                onClick={() => setPending({ kind: 'apply', plan: profile.apply })}
              >
                Aplicar perfil oficina
              </button>
            </Tooltip>
          )}
          {profile.restore.length > 0 && (
            <Tooltip content="Volver a la energía anterior">
              <button
                type="button"
                className={`${buttonClass.ghost} py-1 text-[12px]`}
                onClick={() => setPending({ kind: 'restore', plan: profile.restore })}
              >
                Restaurar
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      <ul className="flex flex-wrap gap-x-4 gap-y-1.5">
        {checks.map((check) => {
          const Icon = CHECK_ICON[check.id]
          return (
            <li key={check.id} className={`inline-flex items-center gap-1.5 ${AVAILABILITY_TONE_TEXT[check.tone]}`}>
              <Icon className="size-3.5 shrink-0" />
              {check.label}
            </li>
          )
        })}
      </ul>

      <div className="grid grid-cols-3 gap-6">
        <Block title="Reinicios">
          {boots.length === 0 ? (
            <span className="text-dim">Sin reinicios en 30 días</span>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {boots.map((line) => (
                <li key={line.at} className="flex min-w-0 flex-col">
                  <span className="truncate text-muted tabular-nums">
                    {line.when} · {line.cause}
                  </span>
                  <span className={`truncate ${line.tone === 'ok' ? 'text-dim' : AVAILABILITY_TONE_TEXT[line.tone]}`}>
                    {line.result}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {tally && <span className={AVAILABILITY_TONE_TEXT[tally.tone]}>{tally.text}</span>}
        </Block>

        <Block title="Esperas">
          <StandbyBars availability={availability} />
        </Block>

        <Block title="Energía con corriente">
          <ul className="flex flex-col gap-1">
            {powerSettingRows(availability).map((row) => (
              <Tooltip key={row.id} content={`Con batería: ${row.dc}`}>
                <li className="flex items-baseline gap-2">
                  <span className="truncate text-dim">{row.label}</span>
                  <span className="ml-auto shrink-0 text-muted">{row.ac}</span>
                </li>
              </Tooltip>
            ))}
          </ul>
          <span className="text-dim">{powerSourceText(availability, now)}</span>
        </Block>
      </div>

      <div className="grid grid-cols-3 gap-x-6 gap-y-1.5">
        <Fact
          label="ARSO"
          value={arsoText(availability.arso)}
          tone={availability.arso === 'policy-off' || availability.arso === 'opted-out' ? 'text-warn' : 'text-muted'}
        />
        <Fact label="Arranca con Windows" value={autostart.text} tone={AVAILABILITY_TONE_TEXT[autostart.tone]} />
        <Fact
          label="BitLocker"
          value={bitlockerText(availability.bitlocker)}
          tone={availability.bitlocker === 'suspended' ? 'text-warn' : 'text-muted'}
        />
        {hours && <Fact label="Horas activas" value={hours} />}
        <Fact label="Tailscale" value={tailscaleText(availability.tailscale, now)} wide />
      </div>

      {pending && (
        <PowerConfirm
          machine={machine}
          action={pending}
          onClose={() => setPending(null)}
          onConfirm={() =>
            pending.kind === 'apply'
              ? applyOfficeProfile(machine.machineId, pending.plan)
              : restorePowerProfile(machine.machineId, pending.plan)
          }
        />
      )}
    </section>
  )
}

/** Confirmación del perfil: el antes → después de cada ajuste con corriente. Si falla, el mensaje y no se cierra. */
function PowerConfirm({
  machine,
  action,
  onClose,
  onConfirm
}: {
  machine: MachineInfo
  action: PendingAction
  onClose(): void
  onConfirm(): Promise<void>
}): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const rows: PowerChangeRow[] = powerChangeRows(action.plan)
  const apply = action.kind === 'apply'
  const confirm = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await onConfirm()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }
  return (
    <Modal
      title={apply ? 'Aplicar perfil oficina' : 'Restaurar la energía'}
      subtitle={machine.name}
      onClose={() => {
        if (!busy) onClose()
      }}
      width="w-[440px]"
    >
      <div className={`${modalBody} flex flex-col gap-3 px-4 py-4 text-[12px]`}>
        <ul className="flex flex-col gap-1.5" aria-label="Cambios con corriente">
          {rows.map((row) => (
            <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-baseline gap-2">
              <span className="truncate text-muted">{row.label}</span>
              <span className="text-dim tabular-nums line-through decoration-dim/60">{row.from}</span>
              <span aria-hidden="true" className="text-dim">
                →
              </span>
              <span className="font-medium text-fg tabular-nums">{row.to}</span>
            </li>
          ))}
        </ul>
        <p className="text-dim">
          {apply
            ? 'Solo con corriente. Con batería no se toca nada. Se guardan los valores de ahora para «Restaurar».'
            : 'Vuelve a los valores con corriente de antes del perfil oficina.'}
        </p>
        {error && <p className="text-danger select-text">{error}</p>}
      </div>
      <div className="flex justify-end gap-2 border-t border-line px-4 py-3">
        <button type="button" className={buttonClass.ghost} onClick={onClose} disabled={busy}>
          Cancelar
        </button>
        <button type="button" autoFocus className={buttonClass.primary} onClick={() => void confirm()} disabled={busy}>
          {busy ? 'Aplicando…' : apply ? 'Aplicar' : 'Restaurar'}
        </button>
      </div>
    </Modal>
  )
}
