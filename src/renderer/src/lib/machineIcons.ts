// Icono de cada máquina en la interfaz: su nombre en español y su tono (el color del icono es el de la conexión:
// verde conectada, azul conectando, rojo con error, gris apagado sin conexión). El catálogo y cuál se enseña, en
// `@shared/machineIcons`; el dibujo, en `components/ui/MachineIcon.tsx`. Funciones puras.
import type { MachineIconId, MachineInfo } from '@shared/types'
import { machineStatusLine } from './remoteMachines'

/** Nombre de cada icono (selector de iconos, tooltips). */
export const MACHINE_ICON_LABELS: Readonly<Record<MachineIconId, string>> = {
  laptop: 'Portátil',
  desktop: 'Sobremesa',
  tower: 'Torre',
  'mini-pc': 'Mini PC',
  'all-in-one': 'Todo en uno',
  server: 'Servidor',
  nas: 'NAS',
  cloud: 'Nube',
  phone: 'Móvil',
  tablet: 'Tableta',
  board: 'Placa',
  terminal: 'Terminal',
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux'
}

/**
 * Color del icono: `online` (verde), `connecting` (azul), `error` (rojo), `offline` (gris apagado) o `neutral` (color de
 * texto secundario, cuando el icono no dice nada de la conexión: p. ej. en el selector de iconos).
 */
export type MachineTone = 'online' | 'connecting' | 'error' | 'offline' | 'neutral'

/** Texto corto de cada tono (tooltip del icono). Con error, `machineStatusText` dice cuál. */
export const MACHINE_TONE_LABEL: Readonly<Record<MachineTone, string>> = {
  online: 'Conectada',
  connecting: 'Conectando…',
  error: 'Error de conexión',
  offline: 'Sin conexión',
  neutral: ''
}

/**
 * Tono del icono según la conexión de ahora. Este equipo siempre está conectada (si se cae su anfitrión, lo dice la
 * franja «Sin conexión…»). Desconectada a propósito cuenta como sin conexión; sin acceso, otra versión u otra máquina
 * en esa dirección, como error (hay que hacer algo).
 */
export function machineTone(machine: Pick<MachineInfo, 'isLocal' | 'status'>): MachineTone {
  if (machine.isLocal) return 'online'
  switch (machine.status) {
    case 'online':
      return 'online'
    case 'connecting':
      return 'connecting'
    case 'offline':
    case 'disconnected':
      return 'offline'
    case 'auth-failed':
    case 'incompatible':
    case 'mismatch':
      return 'error'
  }
}

/**
 * El estado de la conexión en texto, para el tooltip del icono: «Conectada», «Conectando…», «Sin conexión · visto hace
 * 5 min», «Sin acceso · hay que volver a emparejarla»… (los textos de «Tus máquinas»). Este equipo: «Conectada».
 */
export function machineStatusText(machine: MachineInfo, now: number): string {
  if (machine.isLocal) return MACHINE_TONE_LABEL.online
  const line = machineStatusLine(machine, now)
  return line.sub ? `${line.text} · ${line.sub}` : line.text
}
