// Textos de los diálogos nativos del visor sobre el anfitrión de esta máquina (cerrar, «Parar este equipo» y
// reiniciar un anfitrión de otra versión). Solo texto: los diálogos los abre `index.ts`.

import type { HostLiveWork } from '@shared/types'
import type { RestartChoice, RestartPrompt } from './localMachine'

export interface DialogText {
  title: string
  message: string
  detail: string
}

function count(n: number, singular: string, plural: string): string {
  return `${n} ${n === 1 ? singular : plural}`
}

/** «2 agentes y 1 servidor», «1 agente», «3 servidores» (vacío sin nada en marcha). */
export function liveWorkSummary(work: HostLiveWork): string {
  const parts: string[] = []
  if (work.agents > 0) parts.push(count(work.agents, 'agente', 'agentes'))
  if (work.servers > 0) parts.push(count(work.servers, 'servidor', 'servidores'))
  return parts.join(' y ')
}

/** Confirmación de «Parar este equipo» con trabajo vivo. Botones: «Parar este equipo» y «Cancelar». */
export function stopMachineText(work: HostLiveWork): DialogText {
  return {
    title: 'Parar este equipo',
    message: `Se cerrarán ${liveWorkSummary(work)} de este equipo.`,
    detail:
      'Los agentes quedarán «de la última vez» y podrás reanudarlos; los worktrees se conservan. Después se cierra Orquesta.'
  }
}

export const STOP_MACHINE_BUTTONS = ['Parar este equipo', 'Cancelar'] as const

/** Primera vez que se cierra la ventana con trabajo vivo. Botones: «Entendido» y «Parar este equipo». */
export function backgroundNoticeText(work: HostLiveWork): DialogText {
  const summary = liveWorkSummary(work)
  return {
    title: 'Orquesta',
    message: 'Tus agentes siguen trabajando en segundo plano',
    detail: `${summary.charAt(0).toUpperCase()}${summary.slice(1)} ${work.agents + work.servers === 1 ? 'sigue' : 'siguen'} en marcha. Cerrar la ventana no los para: al volver a abrir Orquesta los verás como los dejaste. Para cerrarlos, «Parar este equipo» (también en Ajustes → General).`
  }
}

export const BACKGROUND_NOTICE_BUTTONS = ['Entendido', 'Parar este equipo'] as const

/** «El anfitrión de este equipo es de otra versión»: texto y botones con lo que elige cada uno. */
export function restartPromptText(prompt: RestartPrompt): DialogText & { buttons: string[]; choices: RestartChoice[] } {
  const title = 'Orquesta'
  const message = 'El anfitrión de este equipo es de otra versión'
  if (prompt.incompatible) {
    return {
      title,
      message,
      detail:
        'Habla otra versión del protocolo y esta ventana no puede usarlo. Para seguir hay que reiniciarlo: se cerrarán los agentes y servidores que tenga en marcha.',
      buttons: ['Reiniciarlo ahora', 'Salir'],
      choices: ['restart', 'quit']
    }
  }
  const running = prompt.liveWork
    ? `Tiene ${liveWorkSummary(prompt.liveWork)} en marcha.`
    : 'No se pudo saber si tiene agentes en marcha.'
  return {
    title,
    message,
    detail: `${running} Al reiniciarlo, los agentes se cierran y se reanudan solos con el anfitrión nuevo, y los servidores se paran. «Más tarde» sigue con el que hay.`,
    buttons: ['Reiniciarlo ahora', 'Más tarde'],
    choices: ['restart', 'later']
  }
}
