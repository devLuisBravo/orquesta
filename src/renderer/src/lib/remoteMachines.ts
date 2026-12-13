// Otras máquinas en Ajustes → Máquinas: «Tus máquinas» (estado, versiones, acciones) y el asistente «Conectar una
// máquina» (Elige, Código, Listo). Textos y reglas, sin React. Funciones puras.
import type { AgentInfo, MachineInfo, MachineKind, MachinePeer, PairedDevice, Platform } from '@shared/types'
import { agoText, MACHINE_KIND_LABEL, PLATFORM_LABEL } from './machines'

// ── Tus máquinas ──────────────────────────────────────────────────────────────────────────────────────────

/** Etiqueta del tipo en «Tus máquinas» (el servidor, sin pantalla). */
export const MACHINE_KIND_ROW_LABEL: Record<MachineKind, string> = {
  ...MACHINE_KIND_LABEL,
  server: 'Servidor · solo consola'
}

/** El punto de estado de una fila: conectada, conectando, sin conexión (aro) o este equipo. */
export type MachineDot = 'online' | 'connecting' | 'off' | 'warn'

export interface MachineStatusLine {
  dot: MachineDot
  text: string
  /** Debajo, en 11 px: por dónde o desde cuándo. */
  sub: string
}

/** El estado de una máquina en «Tus máquinas». */
export function machineStatusLine(machine: MachineInfo, now: number): MachineStatusLine {
  if (machine.isLocal) return { dot: 'online', text: 'Este equipo', sub: 'ejecuta agentes aquí' }
  const seen = machine.lastSeenAt === null ? 'nunca se ha conectado' : `visto ${agoText(machine.lastSeenAt, now)}`
  switch (machine.status) {
    case 'online':
      return { dot: 'online', text: 'Conectada', sub: 'por Tailscale' }
    case 'connecting':
      return { dot: 'connecting', text: 'Conectando…', sub: 'por Tailscale' }
    case 'offline':
      return { dot: 'off', text: 'Sin conexión', sub: seen }
    case 'disconnected': {
      const since = machine.remote?.disconnectedAt ?? null
      return { dot: 'off', text: 'Desconectada', sub: since === null ? seen : `desconectada ${agoText(since, now)}` }
    }
    case 'auth-failed':
      return { dot: 'warn', text: 'Sin acceso', sub: 'hay que volver a emparejarla' }
    case 'incompatible':
      return { dot: 'warn', text: 'Versión distinta', sub: 'hay que actualizar Orquesta' }
    case 'mismatch':
      return { dot: 'warn', text: 'Otra máquina', sub: 'en esa dirección responde otra' }
  }
}

/**
 * El aviso bajo la fila de una remota: qué hacer cuando no se conecta sola (sin acceso, versión distinta, otra
 * máquina) o, sin conexión, si es porque este equipo bloquea la conexión. null si nada.
 */
export function machineWarning(machine: MachineInfo, line: MachineStatusLine): string | null {
  if (line.dot !== 'warn' && machine.status !== 'offline') return null
  return machine.remote?.message ?? null
}

/** «Windows 11 · Portátil»: sistema y tipo, lo que se sepa. */
export function machineSystemText(machine: Pick<MachineInfo, 'platform' | 'kind'>): string {
  const parts: string[] = []
  if (machine.platform) parts.push(PLATFORM_LABEL[machine.platform as Platform])
  if (machine.kind) parts.push(MACHINE_KIND_ROW_LABEL[machine.kind])
  return parts.join(' · ')
}

/** La versión de `claude --version` («2.1.4 (Claude Code)») sin lo de detrás. */
function shortVersion(version: string): string {
  return version.trim().split(/\s+/)[0] ?? version
}

/** «orquesta 1.1.0 · claude 2.1.4»; vacío si aún no se sabe nada. */
export function machineVersionsText(machine: Pick<MachineInfo, 'hostVersion' | 'claudeVersion'>): string {
  const parts: string[] = []
  if (machine.hostVersion) parts.push(`orquesta ${shortVersion(machine.hostVersion)}`)
  if (machine.claudeVersion) parts.push(`claude ${shortVersion(machine.claudeVersion)}`)
  return parts.join(' · ')
}

/** Sin conexión de verdad (no conectando): su fila va atenuada y su lista de dispositivos es la de la última vez. */
export function isMachineDown(machine: MachineInfo): boolean {
  return !machine.isLocal && machine.status !== 'online' && machine.status !== 'connecting'
}

/** «Reconectar»: una remota que no está conectada ni conectando. */
export function canReconnect(machine: MachineInfo): boolean {
  return !machine.isLocal && machine.status !== 'online' && machine.status !== 'connecting'
}

/** «Desconectar»: una remota conectada. */
export function canDisconnect(machine: MachineInfo): boolean {
  return !machine.isLocal && machine.status === 'online'
}

/** «Volver a emparejar»: ya no acepta a este equipo. */
export function needsRepair(machine: MachineInfo): boolean {
  return !machine.isLocal && machine.status === 'auth-failed'
}

/** Los agentes abiertos (con su proceso vivo) de una máquina. */
export function openAgentsCount(agents: readonly (AgentInfo & { machineId: string })[], machineId: string): number {
  return agents.filter((a) => a.machineId === machineId && a.runtime.status === 'running').length
}

export function renameTitle(name: string): string {
  return `Renombrar ${name}`
}

/** Aviso del campo de nombre si se intenta guardar vacío. */
export const MACHINE_NAME_EMPTY_MESSAGE = 'Escribe un nombre.'

/**
 * Lo que guarda una edición del nombre de una máquina: sin espacios a los lados. null si no hay nada que guardar
 * (cancelada, vacía o igual que antes).
 */
export function renamedMachineName(draft: string | null, current: string): string | null {
  const next = draft?.trim() ?? ''
  return next === '' || next === current ? null : next
}

export function reconnectTitle(name: string): string {
  return `Reconectar con ${name}`
}

export const DISCONNECT_TITLE = 'Desconectar: sus agentes siguen corriendo allí'

export function removeTitle(name: string): string {
  return `Quitar ${name} de la lista`
}

export const ADDRESS_TITLE = 'Dirección en tu red de Tailscale'

/** Title de un space en «Tus máquinas» (clic para ocultarlo o mostrarlo en la columna izquierda). */
export function spaceChipTitle(path: string, hidden: boolean): string {
  return hidden
    ? `${path} · oculto. Clic para mostrarlo`
    : `${path} · visible. Clic para ocultarlo`
}

/** Los ids ocultos después de pulsar el de un space: si estaba oculto se muestra, y al revés. */
export function toggleHiddenSpace(hidden: readonly string[], spaceId: string): string[] {
  return hidden.includes(spaceId) ? hidden.filter((id) => id !== spaceId) : [...hidden, spaceId]
}

export function removeConfirmText(name: string): string {
  return (
    `¿Quitar «${name}» de esta lista? Sus spaces dejarán de verse aquí. En esa máquina no se borra nada y sus ` +
    'agentes siguen corriendo.'
  )
}

/** «2 agentes abiertos», «1 agente abierto», «Ningún agente abierto» o, sin conexión, «Sin datos en vivo». */
export function openAgentsText(count: number, live: boolean): string {
  if (!live) return 'Sin datos en vivo'
  if (count === 0) return 'Ningún agente abierto'
  return count === 1 ? '1 agente abierto' : `${count} agentes abiertos`
}

/** Resumen de una fila: «2 spaces · 6 agentes»; sin conexión, «1 space · sin datos en vivo». */
export function machineSummaryText(spaces: number, agents: number, live: boolean): string {
  const spacesText = spaces === 1 ? '1 space' : `${spaces} spaces`
  const agentsText = !live ? 'sin datos en vivo' : agents === 1 ? '1 agente' : `${agents} agentes`
  return `${spacesText} · ${agentsText}`
}

// ── Asistente «Conectar una máquina» ──────────────────────────────────────────────────────────────────────

export type WizardStep = 1 | 2 | 3

export const WIZARD_STEP_NAMES: Record<WizardStep, string> = { 1: 'Elige', 2: 'Código', 3: 'Listo' }

/** «Paso 2 de 3 · Código». */
export function wizardStepText(step: WizardStep): string {
  return `Paso ${step} de 3 · ${WIZARD_STEP_NAMES[step]}`
}

export const PAIR_CODE_LENGTH = 6
export const ADDRESS_REQUIRED_MESSAGE = 'Escribe la dirección o elige un equipo de la lista.'
export const CODE_LENGTH_MESSAGE = 'El código tiene 6 caracteres.'
export const DEFAULT_MACHINE_NAME = 'Máquina nueva'

/**
 * Lo que se escribe en «Código de emparejamiento»: mayúsculas y solo letras y números del alfabeto de los códigos
 * (`O`→`0`, `I`/`L`→`1`, como el anfitrión), hasta 6. Los espacios y guiones al pegar («7KD 9QX») se quitan.
 */
export function cleanPairCodeInput(text: string): string {
  return text
    .toUpperCase()
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/[^0-9A-Z]/g, '')
    .slice(0, PAIR_CODE_LENGTH)
}

/** Error del paso «Elige»; null si se puede seguir. */
export function addressError(address: string): string | null {
  return address.trim() === '' ? ADDRESS_REQUIRED_MESSAGE : null
}

/** Error del código antes de mandarlo; null si tiene la forma. */
export function pairCodeError(code: string): string | null {
  return cleanPairCodeInput(code).length === PAIR_CODE_LENGTH ? null : CODE_LENGTH_MESSAGE
}

/** El nombre al pulsar «Listo»: vacío → «Máquina nueva». */
export function machineNameOrDefault(name: string): string {
  return name.trim() || DEFAULT_MACHINE_NAME
}

/** Title de un equipo de la red: «{dns} · {ip}», o con quién está ya conectado. */
export function peerTitle(peer: MachinePeer): string {
  if (peer.connectedAs !== null) return `Ya conectada como «${peer.connectedAs}»`
  return [peer.dnsName, peer.ip].filter((part): part is string => !!part).join(' · ')
}

/** «Conectando con 100.64.0.2…». */
export function connectingText(address: string): string {
  return `Conectando con ${address.trim()}…`
}

/** «"torre" conectada.» (el aviso al terminar). */
export function connectedText(name: string): string {
  return `«${name}» conectada.`
}

/** «Orquesta 1.1.0 · Claude Code 2.1.4» (paso «Listo»); vacío si aún no se sabe. */
export function wizardVersionsText(machine: Pick<MachineInfo, 'hostVersion' | 'claudeVersion'>): string {
  const parts: string[] = []
  if (machine.hostVersion) parts.push(`Orquesta ${shortVersion(machine.hostVersion)}`)
  if (machine.claudeVersion) parts.push(`Claude Code ${shortVersion(machine.claudeVersion)}`)
  return parts.join(' · ')
}

/** «Se mostrarán en la columna izquierda, bajo «torre».» */
export function spacesFoundHelp(name: string): string {
  return `Se mostrarán en la columna izquierda, bajo «${name}».`
}

/** Paso «Código» al volver a emparejar: dónde sacar el código nuevo. */
export function repairIntroText(name: string): string {
  return `«${name}» ya no acepta a este equipo. Pide un código nuevo allí (Ajustes → Máquinas → Este equipo → «Mostrar código») y escríbelo aquí.`
}

// ── Dispositivos emparejados de cada máquina ──────────────────────────────────────────────────────────────

export const DEVICES_EMPTY_REMOTE_TEXT = 'Ningún dispositivo emparejado.'

export function devicesHelpText(machines: number): string {
  return machines > 1
    ? 'Quién puede conectarse a cada máquina.'
    : 'Quién puede conectarse a este equipo.'
}

export function devicesOfflineText(name: string): string {
  return `${name} está sin conexión: esta lista es la de la última vez y no se puede cambiar ahora.`
}

/** El dispositivo con el que este visor entra en esa máquina («este equipo» en su lista). */
export function isViewerDevice(device: Pick<PairedDevice, 'id'>, machine: Pick<MachineInfo, 'remote'>): boolean {
  return machine.remote !== null && device.id === machine.remote.deviceId
}

export const REVOKE_TITLE = 'Revocar'

export function revokeSelfTitle(machineName: string): string {
  return `Es este equipo: quita ${machineName} de la lista`
}

/** La confirmación en la fila: a este equipo o a la máquina de la lista. */
export function revokeConfirmText(deviceName: string, machine: Pick<MachineInfo, 'isLocal' | 'name'>): string {
  const target = machine.isLocal ? 'este equipo' : `«${machine.name}»`
  return `¿Revocar «${deviceName}»? Dejará de poder conectarse a ${target} al momento.`
}
