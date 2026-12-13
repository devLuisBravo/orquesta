import { describe, expect, it } from 'vitest'
import type { AgentInfo, MachineInfo, MachinePeer } from '@shared/types'
import {
  addressError,
  ADDRESS_REQUIRED_MESSAGE,
  canDisconnect,
  canReconnect,
  cleanPairCodeInput,
  CODE_LENGTH_MESSAGE,
  connectedText,
  connectingText,
  devicesHelpText,
  devicesOfflineText,
  isMachineDown,
  isViewerDevice,
  machineNameOrDefault,
  machineSummaryText,
  machineStatusLine,
  machineSystemText,
  machineVersionsText,
  machineWarning,
  needsRepair,
  openAgentsCount,
  openAgentsText,
  pairCodeError,
  peerTitle,
  removeConfirmText,
  revokeConfirmText,
  renamedMachineName,
  renameTitle,
  revokeSelfTitle,
  spaceChipTitle,
  toggleHiddenSpace,
  wizardStepText,
  wizardVersionsText
} from './remoteMachines'

const LOCAL = 'local-id'
const NOW = Date.UTC(2026, 11, 7, 12, 0, 0)
const MIN = 60_000

function machine(machineId: string, extra: Partial<MachineInfo> = {}): MachineInfo {
  return {
    machineId,
    name: machineId === LOCAL ? 'Portátil' : 'Torre',
    kind: null,
    icon: 'desktop',
    hostIcon: null,
    platform: 'win32',
    isLocal: machineId === LOCAL,
    status: 'online',
    lastSeenAt: null,
    hostVersion: null,
    claudeVersion: null,
    collapsed: false,
    remote:
      machineId === LOCAL
        ? null
        : {
            address: 'torre.tail1234.ts.net',
            deviceId: 'visor',
            hiddenSpaces: [],
            icon: null,
            disconnectedAt: null,
            message: null
          },
    ...extra
  }
}

function peer(extra: Partial<MachinePeer> = {}): MachinePeer {
  return {
    id: 'n1',
    hostName: 'torre',
    dnsName: 'torre.tail1234.ts.net',
    ip: '100.64.0.2',
    os: 'windows',
    address: 'torre.tail1234.ts.net',
    connectedAs: null,
    ...extra
  }
}

describe('Tus máquinas', () => {
  it('estado de cada fila: este equipo, conectada, conectando, sin conexión, desconectada y avisos', () => {
    expect(machineStatusLine(machine(LOCAL), NOW)).toEqual({
      dot: 'online',
      text: 'Este equipo',
      sub: 'ejecuta agentes aquí'
    })
    expect(machineStatusLine(machine('r'), NOW)).toEqual({ dot: 'online', text: 'Conectada', sub: 'por Tailscale' })
    // «Conectando» es un punto fijo: sin pulso.
    expect(machineStatusLine(machine('r', { status: 'connecting' }), NOW)).toMatchObject({
      dot: 'connecting',
      text: 'Conectando…'
    })
    expect(machineStatusLine(machine('r', { status: 'offline', lastSeenAt: NOW - 5 * MIN }), NOW)).toEqual({
      dot: 'off',
      text: 'Sin conexión',
      sub: 'visto hace 5 min'
    })
    expect(machineStatusLine(machine('r', { status: 'offline' }), NOW).sub).toBe('nunca se ha conectado')
    const disconnected = machine('r', {
      status: 'disconnected',
      lastSeenAt: NOW - 3 * MIN,
      remote: { address: 'torre', deviceId: 'v', hiddenSpaces: [], icon: null, disconnectedAt: NOW - 2 * MIN, message: null }
    })
    expect(machineStatusLine(disconnected, NOW)).toEqual({
      dot: 'off',
      text: 'Desconectada',
      sub: 'desconectada hace 2 min'
    })
    expect(machineStatusLine(machine('r', { status: 'auth-failed' }), NOW)).toMatchObject({ dot: 'warn', text: 'Sin acceso' })
    expect(machineStatusLine(machine('r', { status: 'incompatible' }), NOW).text).toBe('Versión distinta')
    expect(machineStatusLine(machine('r', { status: 'mismatch' }), NOW).text).toBe('Otra máquina')
  })

  it('aviso bajo la fila: el de los estados con aviso y, sin conexión, el de un bloqueo de este equipo', () => {
    const withMessage = (status: MachineInfo['status'], message: string | null): MachineInfo => {
      const m = machine('r', { status })
      return { ...m, remote: m.remote && { ...m.remote, message } }
    }
    const warning = (m: MachineInfo): string | null => machineWarning(m, machineStatusLine(m, NOW))
    expect(warning(withMessage('auth-failed', 'Vuelve a emparejarla.'))).toBe('Vuelve a emparejarla.')
    expect(warning(withMessage('offline', 'Este equipo bloquea la conexión a Tailscale.'))).toBe(
      'Este equipo bloquea la conexión a Tailscale.'
    )
    expect(warning(withMessage('offline', null))).toBeNull()
    expect(warning(withMessage('online', 'viejo'))).toBeNull()
    expect(warning(withMessage('connecting', 'viejo'))).toBeNull()
    expect(warning(machine(LOCAL))).toBeNull()
  })

  it('sistema, tipo y versiones (lo que se sepa)', () => {
    expect(machineSystemText(machine('r', { kind: 'server', platform: 'linux' }))).toBe('Linux · Servidor · solo consola')
    expect(machineSystemText(machine('r', { kind: 'laptop' }))).toBe('Windows · Portátil')
    expect(machineSystemText(machine('r', { platform: null }))).toBe('')
    expect(machineVersionsText(machine('r', { hostVersion: '1.1.0', claudeVersion: '2.1.4 (Claude Code)' }))).toBe(
      'orquesta 1.1.0 · claude 2.1.4'
    )
    expect(machineVersionsText(machine('r'))).toBe('')
    expect(wizardVersionsText(machine('r', { hostVersion: '1.1.0', claudeVersion: '2.1.4 (Claude Code)' }))).toBe(
      'Orquesta 1.1.0 · Claude Code 2.1.4'
    )
  })

  it('qué acciones tiene cada una', () => {
    const local = machine(LOCAL)
    expect([canReconnect(local), canDisconnect(local), needsRepair(local), isMachineDown(local)]).toEqual([
      false,
      false,
      false,
      false
    ])
    const online = machine('r')
    expect([canReconnect(online), canDisconnect(online)]).toEqual([false, true])
    const connecting = machine('r', { status: 'connecting' })
    expect([canReconnect(connecting), canDisconnect(connecting), isMachineDown(connecting)]).toEqual([false, false, false])
    const offline = machine('r', { status: 'offline' })
    expect([canReconnect(offline), canDisconnect(offline), isMachineDown(offline)]).toEqual([true, false, true])
    const denied = machine('r', { status: 'auth-failed' })
    expect([canReconnect(denied), needsRepair(denied)]).toEqual([true, true])
  })

  it('textos: agentes abiertos y quitar', () => {
    expect(openAgentsText(0, true)).toBe('Ningún agente abierto')
    expect(openAgentsText(1, true)).toBe('1 agente abierto')
    expect(openAgentsText(2, true)).toBe('2 agentes abiertos')
    expect(openAgentsText(2, false)).toBe('Sin datos en vivo')
    expect(machineSummaryText(2, 6, true)).toBe('2 spaces · 6 agentes')
    expect(machineSummaryText(1, 1, true)).toBe('1 space · 1 agente')
    expect(machineSummaryText(0, 0, true)).toBe('0 spaces · 0 agentes')
    expect(machineSummaryText(1, 3, false)).toBe('1 space · sin datos en vivo')
    expect(removeConfirmText('Torre')).toBe(
      '¿Quitar «Torre» de esta lista? Sus spaces dejarán de verse aquí. En esa máquina no se borra nada y sus agentes siguen corriendo.'
    )
  })

  it('agentes abiertos: los de esa máquina con el proceso vivo', () => {
    const agent = (machineId: string, status: string): AgentInfo & { machineId: string } =>
      ({ machineId, record: { id: `${machineId}-${status}` }, runtime: { status } }) as AgentInfo & { machineId: string }
    const agents = [agent('r', 'running'), agent('r', 'closed'), agent('r', 'running'), agent(LOCAL, 'running')]
    expect(openAgentsCount(agents, 'r')).toBe(2)
    expect(openAgentsCount(agents, 'otra')).toBe(0)
  })

  it('renombrar (también este equipo): sin espacios a los lados; vacío, cancelado o igual no se guarda', () => {
    expect(renameTitle('Torre')).toBe('Renombrar Torre')
    expect(renamedMachineName('  Torre del salón ', 'Torre')).toBe('Torre del salón')
    expect(renamedMachineName('   ', 'Torre')).toBeNull()
    expect(renamedMachineName(null, 'Torre')).toBeNull()
    expect(renamedMachineName(' Torre ', 'Torre')).toBeNull()
  })

  it('ocultar y mostrar un space de una remota', () => {
    expect(toggleHiddenSpace([], 's1')).toEqual(['s1'])
    expect(toggleHiddenSpace(['s1', 's2'], 's1')).toEqual(['s2'])
    expect(spaceChipTitle('C:\\repos', true)).toBe('C:\\repos · oculto. Clic para mostrarlo')
    expect(spaceChipTitle('C:\\repos', false)).toBe('C:\\repos · visible. Clic para ocultarlo')
  })
})

describe('asistente «Conectar una máquina»', () => {
  it('pasos', () => {
    expect(wizardStepText(1)).toBe('Paso 1 de 3 · Elige')
    expect(wizardStepText(2)).toBe('Paso 2 de 3 · Código')
    expect(wizardStepText(3)).toBe('Paso 3 de 3 · Listo')
  })

  it('la dirección no puede ir vacía', () => {
    expect(addressError('  ')).toBe(ADDRESS_REQUIRED_MESSAGE)
    expect(addressError('100.64.0.2:47100')).toBeNull()
  })

  it('el código: mayúsculas, sin espacios ni guiones, letras confundibles corregidas y como mucho 6', () => {
    expect(cleanPairCodeInput('7kd-9qx')).toBe('7KD9QX')
    expect(cleanPairCodeInput('7KD 9QX extra')).toBe('7KD9QX')
    expect(cleanPairCodeInput('o1l iab')).toBe('0111AB')
    expect(cleanPairCodeInput('ñ@#')).toBe('')
    expect(pairCodeError('7KD9Q')).toBe(CODE_LENGTH_MESSAGE)
    expect(pairCodeError('7kd-9qx')).toBeNull()
  })

  it('el nombre vacío se queda en «Máquina nueva»', () => {
    expect(machineNameOrDefault('  ')).toBe('Máquina nueva')
    expect(machineNameOrDefault(' torre ')).toBe('torre')
  })

  it('equipos de la red: dirección o con qué nombre ya está conectado', () => {
    expect(peerTitle(peer())).toBe('torre.tail1234.ts.net · 100.64.0.2')
    expect(peerTitle(peer({ dnsName: '', ip: '100.64.0.2' }))).toBe('100.64.0.2')
    expect(peerTitle(peer({ connectedAs: 'Torre' }))).toBe('Ya conectada como «Torre»')
  })

  it('avisos de conectando y conectada', () => {
    expect(connectingText(' 100.64.0.2 ')).toBe('Conectando con 100.64.0.2…')
    expect(connectedText('torre')).toBe('«torre» conectada.')
  })
})

describe('dispositivos emparejados de cada máquina', () => {
  it('ayuda, sin conexión y el dispositivo de este visor', () => {
    expect(devicesHelpText(1)).toBe('Quién puede conectarse a este equipo.')
    expect(devicesHelpText(2)).toBe('Quién puede conectarse a cada máquina.')
    expect(devicesOfflineText('Torre')).toBe(
      'Torre está sin conexión: esta lista es la de la última vez y no se puede cambiar ahora.'
    )
    expect(isViewerDevice({ id: 'visor' }, machine('r'))).toBe(true)
    expect(isViewerDevice({ id: 'otro' }, machine('r'))).toBe(false)
    expect(isViewerDevice({ id: 'visor' }, machine(LOCAL))).toBe(false)
    expect(revokeSelfTitle('Torre')).toBe('Es este equipo: quita Torre de la lista')
  })

  it('confirmar revocar: a este equipo o a la remota', () => {
    expect(revokeConfirmText('Móvil', machine(LOCAL))).toBe(
      '¿Revocar «Móvil»? Dejará de poder conectarse a este equipo al momento.'
    )
    expect(revokeConfirmText('Móvil', machine('r'))).toBe('¿Revocar «Móvil»? Dejará de poder conectarse a «Torre» al momento.')
  })
})
