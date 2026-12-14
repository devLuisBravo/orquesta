import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOST_EVENT, HOST_INVOKE, HOST_LOCAL_INVOKE, HOST_SEND, INVOKE } from '@shared/ipc'
import type { HostDispatchChannel, HostEventChannel, HostSendChannel } from '@shared/ipc'
import { createDispatcher, errorMessage, SCOPE_DENIED_MESSAGE, UNKNOWN_CHANNEL_MESSAGE } from './dispatch'
import type { HostHandlers, HostInvokeHandlers, HostSendHandlers } from './dispatch'
import { EVENT_SCOPES, eventScope, HOST_SCOPES, INVOKE_SCOPES, scopeAllows, SEND_SCOPES, strictestScope } from './scope'

const SPACE_ID = 'aaaaaaaa-2222-4333-8444-555555555555'
const AGENT_ID = 'bbbbbbbb-2222-4333-8444-555555555555'
const ABS_PATH = process.platform === 'win32' ? 'C:\\dev\\space' : '/dev/space'

/** Un handler falso por canal: devuelve `{ channel, args }` salvo que el test lo cambie. */
function setup() {
  const invoke = Object.fromEntries(
    [...Object.values(HOST_INVOKE), ...Object.values(HOST_LOCAL_INVOKE)].map((c) => [
      c,
      vi.fn((...args: unknown[]) => ({ channel: c, args }))
    ])
  ) as unknown as Record<HostDispatchChannel, ReturnType<typeof vi.fn>>
  const send = Object.fromEntries(Object.values(HOST_SEND).map((c) => [c, vi.fn()])) as unknown as Record<
    HostSendChannel,
    ReturnType<typeof vi.fn>
  >
  const handlers: HostHandlers = {
    invoke: invoke as unknown as HostInvokeHandlers,
    send: send as unknown as HostSendHandlers
  }
  return { ...createDispatcher(handlers), invokeMocks: invoke, sendMocks: send }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('dispatch', () => {
  it('valida los argumentos y llama al handler', async () => {
    const { dispatch, invokeMocks: invoke } = setup()
    const result = await dispatch(HOST_INVOKE.spacesRemove, [SPACE_ID], 'full')
    expect(result).toEqual({ ok: true, value: { channel: HOST_INVOKE.spacesRemove, args: [SPACE_ID] } })
    expect(invoke[HOST_INVOKE.spacesRemove]).toHaveBeenCalledWith(SPACE_ID)
  })

  it('espera a los handlers asíncronos', async () => {
    const { dispatch, invokeMocks: invoke } = setup()
    invoke[HOST_INVOKE.spacesList].mockResolvedValueOnce({ spaces: [], activeSpaceId: null })
    expect(await dispatch(HOST_INVOKE.spacesList, [], 'local')).toEqual({
      ok: true,
      value: { spaces: [], activeSpaceId: null }
    })
  })

  it('argumentos no válidos: error en español y el handler no se llama', async () => {
    const { dispatch, invokeMocks: invoke } = setup()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (const args of [['no-es-un-uuid'], [], [SPACE_ID, 'de más'], 'no es un array']) {
      const result = await dispatch(HOST_INVOKE.spacesRemove, args as unknown[], 'full')
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toMatch(/^Datos no válidos/)
    }
    expect(invoke[HOST_INVOKE.spacesRemove]).not.toHaveBeenCalled()
    // Los datos no válidos no son un fallo del anfitrión: no se registran.
    expect(error).not.toHaveBeenCalled()
  })

  it('canal desconocido, también los que heredaría cualquier objeto', async () => {
    const { dispatch } = setup()
    for (const channel of ['agents:nope', '', '__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      expect(await dispatch(channel, [], 'local')).toEqual({ ok: false, error: UNKNOWN_CHANNEL_MESSAGE })
    }
  })

  it('los canales del visor no son del anfitrión', async () => {
    const { dispatch } = setup()
    expect(await dispatch(INVOKE.clipboardRead, [], 'local')).toEqual({ ok: false, error: UNKNOWN_CHANNEL_MESSAGE })
    expect(await dispatch(INVOKE.spacesAdd, [], 'local')).toEqual({ ok: false, error: UNKNOWN_CHANNEL_MESSAGE })
  })

  it('ámbito `local`: los canales de ruta solo desde el visor de esta máquina', async () => {
    const { dispatch, invokeMocks: invoke } = setup()
    const handler = invoke[HOST_LOCAL_INVOKE.spacesAddPath]
    for (const scope of ['full', 'respond', 'view'] as const) {
      expect(await dispatch(HOST_LOCAL_INVOKE.spacesAddPath, [ABS_PATH], scope)).toEqual({
        ok: false,
        error: SCOPE_DENIED_MESSAGE
      })
    }
    expect(handler).not.toHaveBeenCalled()
    expect(await dispatch(HOST_LOCAL_INVOKE.spacesAddPath, [ABS_PATH], 'local')).toMatchObject({ ok: true })
    expect(await dispatch(HOST_LOCAL_INVOKE.projectAddPath, [SPACE_ID, ABS_PATH], 'local')).toMatchObject({ ok: true })
    expect(handler).toHaveBeenCalledWith(ABS_PATH)
  })

  it('escucha, códigos y dispositivos: ámbitos y argumentos', async () => {
    const { dispatch, invokeMocks: invoke } = setup()
    for (const channel of [HOST_LOCAL_INVOKE.listenGet, HOST_LOCAL_INVOKE.pairCreate, HOST_LOCAL_INVOKE.pairActive]) {
      expect(await dispatch(channel, [], 'full')).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
      expect(await dispatch(channel, [], 'local')).toMatchObject({ ok: true })
    }
    expect(await dispatch(HOST_LOCAL_INVOKE.listenSet, [{ enabled: true, port: 0 }], 'local')).toMatchObject({ ok: true })
    expect(await dispatch(HOST_LOCAL_INVOKE.listenSet, [{}], 'local')).toMatchObject({ ok: true })
    for (const patch of [{ port: 65536 }, { port: -1 }, { port: 1.5 }, { enabled: 'sí' }, { enabled: true, host: '0.0.0.0' }]) {
      expect(await dispatch(HOST_LOCAL_INVOKE.listenSet, [patch], 'local')).toMatchObject({ ok: false })
    }
    expect(invoke[HOST_LOCAL_INVOKE.listenSet]).toHaveBeenCalledTimes(2)

    expect(await dispatch(HOST_INVOKE.devicesList, [], 'full')).toMatchObject({ ok: true })
    expect(await dispatch(HOST_INVOKE.devicesList, [], 'respond')).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
    expect(await dispatch(HOST_INVOKE.tailscaleStatus, [], 'full')).toMatchObject({ ok: true })
    expect(await dispatch(HOST_INVOKE.devicesRevoke, ['3f9c2a8e-1b7d-4c55-9e0a-2d6f4b8c1e77'], 'full')).toMatchObject({ ok: true })
    for (const id of ['', '../devices', 'a'.repeat(65), 'con espacio']) {
      expect(await dispatch(HOST_INVOKE.devicesRevoke, [id], 'full')).toMatchObject({ ok: false })
    }
    expect(invoke[HOST_INVOKE.devicesRevoke]).toHaveBeenCalledOnce()
  })

  it('dictado: el micro de esta máquina solo desde su visor local, y sus eventos solo a él', async () => {
    const { dispatch, invokeMocks: invoke } = setup()
    const channels = [
      HOST_LOCAL_INVOKE.dictationStatus,
      HOST_LOCAL_INVOKE.dictationPrepare,
      HOST_LOCAL_INVOKE.dictationTap,
      HOST_LOCAL_INVOKE.dictationCancel
    ]
    for (const channel of channels) {
      expect(await dispatch(channel, [], 'full')).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
      expect(invoke[channel]).not.toHaveBeenCalled()
      expect(await dispatch(channel, [], 'local')).toMatchObject({ ok: true })
      expect(await dispatch(channel, ['algo'], 'local')).toMatchObject({ ok: false })
    }
    expect(eventScope(HOST_EVENT.dictationState)).toBe('local')
    expect(eventScope(HOST_EVENT.dictationTranscript)).toBe('local')
  })

  it('GitHub: estado y tareas con ámbito `full` (también desde otro equipo); sus opciones, validadas', async () => {
    const { dispatch, invokeMocks: invoke } = setup()
    for (const channel of [HOST_INVOKE.githubStatus, HOST_INVOKE.githubTasks]) {
      expect(await dispatch(channel, [], 'full')).toMatchObject({ ok: true })
      expect(await dispatch(channel, [], 'local')).toMatchObject({ ok: true })
      for (const scope of ['respond', 'view'] as const) {
        expect(await dispatch(channel, [], scope)).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
      }
    }
    expect(await dispatch(HOST_INVOKE.githubStatus, [{ refresh: true }], 'full')).toMatchObject({ ok: true })
    expect(await dispatch(HOST_INVOKE.githubStatus, [{}], 'full')).toMatchObject({ ok: true })
    expect(invoke[HOST_INVOKE.githubStatus]).toHaveBeenLastCalledWith({})
    // Por el protocolo, `[undefined]` llega como `[null]`: no vale (la API no lo manda).
    for (const args of [[null], [{ refresh: 'sí' }], [{ refresh: true, token: 'x' }], [{}, 'de más']]) {
      expect(await dispatch(HOST_INVOKE.githubStatus, args, 'full')).toMatchObject({ ok: false })
    }
    expect(await dispatch(HOST_INVOKE.githubTasks, ['de más'], 'full')).toMatchObject({ ok: false })
    expect(invoke[HOST_INVOKE.githubStatus]).toHaveBeenCalledTimes(4)

    // Las tareas de GitHub van por `setup:run`; una que no existe, no.
    for (const task of ['install-gh', 'gh-login']) {
      expect(await dispatch(HOST_INVOKE.setupRun, [task, 80, 24], 'full')).toMatchObject({ ok: true })
    }
    expect(await dispatch(HOST_INVOKE.setupRun, ['gh-logout', 80, 24], 'full')).toMatchObject({ ok: false })
    expect(await dispatch(HOST_INVOKE.setupRun, ['gh-login', 80, 24], 'view')).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
  })

  it('Foco: concesión y línea de tiempo con ámbito `full`; argumentos validados (nunca rutas); el digest, a `view`', async () => {
    const { dispatch, invokeMocks: invoke } = setup()
    const id = '00000000-0000-4000-8000-000000000001'
    expect(await dispatch(HOST_INVOKE.agentTurnWatch, [[id]], 'full')).toMatchObject({ ok: true })
    expect(await dispatch(HOST_INVOKE.agentTurnWatch, [[]], 'full')).toMatchObject({ ok: true })
    expect(await dispatch(HOST_INVOKE.agentTurnTimeline, [id, { turn: 'current' }], 'full')).toMatchObject({ ok: true })
    expect(await dispatch(HOST_INVOKE.agentTurnTimeline, [id, { turn: 'previous', afterSeq: 3, epoch: 'e' }], 'full')).toMatchObject({ ok: true })
    for (const scope of ['respond', 'view'] as const) {
      expect(await dispatch(HOST_INVOKE.agentTurnWatch, [[id]], scope)).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
      expect(await dispatch(HOST_INVOKE.agentTurnTimeline, [id, { turn: 'current' }], scope)).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
    }
    for (const args of [[['C:/x']], [Array.from({ length: 21 }, () => id)], [id]]) {
      expect(await dispatch(HOST_INVOKE.agentTurnWatch, args, 'full')).toMatchObject({ ok: false })
    }
    for (const args of [[id, { turn: 'current', path: 'C:/x.jsonl' }], [id, { turn: 'next' }], ['C:/x', { turn: 'current' }], [id]]) {
      expect(await dispatch(HOST_INVOKE.agentTurnTimeline, args, 'full')).toMatchObject({ ok: false })
    }
    expect(invoke[HOST_INVOKE.agentTurnWatch]).toHaveBeenCalledTimes(2)
    expect(invoke[HOST_INVOKE.agentTurnTimeline]).toHaveBeenCalledTimes(2)
    expect(EVENT_SCOPES[HOST_EVENT.agentTurn]).toBe('view')
  })

  it('docs: nivel + ruta relativa con ámbito `full` (nunca rutas absolutas); la ruta real y la carpeta elegida, `local`', async () => {
    const { dispatch, invokeMocks: invoke } = setup()
    const repo = { kind: 'repo', projectPath: ABS_PATH }
    const ok: [HostDispatchChannel, unknown[]][] = [
      [HOST_INVOKE.docsRoots, []],
      [HOST_INVOKE.docsTree, [repo]],
      [HOST_INVOKE.docsRead, [repo, 'notas/a.md']],
      [HOST_INVOKE.docsWrite, [repo, 'a.md', 'hola', null]],
      [HOST_INVOKE.docsCreate, [{ kind: 'space', spaceId: SPACE_ID }, '', 'Decisión de diseño', 'note']],
      [HOST_INVOKE.docsCreateRoot, [repo]],
      [HOST_INVOKE.docsToggleTask, [{ kind: 'machine' }, 'a.md', 3, '- [ ] x']],
      [HOST_INVOKE.docsReadAsset, [{ kind: 'assist' }, 'img/x.png']],
      [HOST_INVOKE.docsWatch, [[repo, { kind: 'machine' }]]],
      [HOST_INVOKE.docsSetLevel, [repo, { tellAgents: true, dir: 'notas' }]]
    ]
    for (const [channel, args] of ok) {
      expect(await dispatch(channel, args, 'full')).toMatchObject({ ok: true })
      for (const scope of ['respond', 'view'] as const) {
        expect(await dispatch(channel, args, scope)).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
      }
    }
    // Rutas que salen de la raíz o absolutas, en cualquier canal con `rel`.
    for (const rel of ['../a.md', 'C:/a.md', '/etc/a.md', 'a\\b.md', '.obsidian/a.md', 'a/../../b.md', '']) {
      expect(await dispatch(HOST_INVOKE.docsRead, [repo, rel], 'full')).toMatchObject({ ok: false })
      expect(await dispatch(HOST_INVOKE.docsWrite, [repo, rel, 'x', null], 'full')).toMatchObject({ ok: false })
      expect(await dispatch(HOST_INVOKE.docsToggleTask, [repo, rel, 0, 'x'], 'full')).toMatchObject({ ok: false })
    }
    for (const name of ['a/b', '..', '.oculto', 'x:y']) {
      expect(await dispatch(HOST_INVOKE.docsCreate, [repo, '', name, 'note'], 'full')).toMatchObject({ ok: false })
    }
    // La carpeta de un nivel es relativa: una absoluta no pasa (la del equipo va por handle o por el diálogo local).
    expect(await dispatch(HOST_INVOKE.docsSetLevel, [repo, { dir: ABS_PATH }], 'full')).toMatchObject({ ok: false })
    expect(await dispatch(HOST_INVOKE.docsSetMachineDir, [ABS_PATH], 'full')).toMatchObject({ ok: false })
    expect(await dispatch(HOST_INVOKE.docsTree, [{ kind: 'otro' }], 'full')).toMatchObject({ ok: false })
    for (const channel of [HOST_LOCAL_INVOKE.docsSetMachineDirPath, HOST_LOCAL_INVOKE.docsResolvePath]) {
      const args = channel === HOST_LOCAL_INVOKE.docsResolvePath ? [repo, 'a.md'] : [ABS_PATH]
      expect(await dispatch(channel, args, 'full')).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
      expect(await dispatch(channel, args, 'local')).toMatchObject({ ok: true })
    }
    expect(invoke[HOST_INVOKE.docsRead]).toHaveBeenCalledTimes(1)
    expect(EVENT_SCOPES[HOST_EVENT.docsChanged]).toBe('full')
  })

  it('`local` incluye a `full`; `respond` y `view` aún no llegan a ningún canal', async () => {
    const { dispatch } = setup()
    expect(await dispatch(HOST_INVOKE.agentsList, [], 'full')).toMatchObject({ ok: true })
    expect(await dispatch(HOST_INVOKE.agentsList, [], 'local')).toMatchObject({ ok: true })
    expect(await dispatch(HOST_INVOKE.agentsList, [], 'respond')).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
    expect(await dispatch(HOST_INVOKE.agentsList, [], 'view')).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
  })

  it('el ámbito se comprueba antes que los argumentos', async () => {
    const { dispatch } = setup()
    expect(await dispatch(HOST_LOCAL_INVOKE.spacesAddPath, [42], 'full')).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
  })

  it('un ámbito que no existe no permite nada', async () => {
    const { dispatch } = setup()
    expect(await dispatch(HOST_INVOKE.agentsList, [], 'root' as never)).toEqual({ ok: false, error: SCOPE_DENIED_MESSAGE })
  })

  it('errores del handler: su mensaje (y se registran) o uno genérico', async () => {
    const { dispatch, invokeMocks: invoke } = setup()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    invoke[HOST_INVOKE.agentClose].mockRejectedValueOnce(new Error('Ese agente no existe.'))
    expect(await dispatch(HOST_INVOKE.agentClose, [AGENT_ID], 'full')).toEqual({ ok: false, error: 'Ese agente no existe.' })
    invoke[HOST_INVOKE.agentClose].mockImplementationOnce(() => {
      throw 'cadena suelta'
    })
    expect(await dispatch(HOST_INVOKE.agentClose, [AGENT_ID], 'full')).toEqual({ ok: false, error: 'Error inesperado' })
    expect(error).toHaveBeenCalledTimes(2)
  })
})

describe('send', () => {
  it('valida y llama al handler', () => {
    const { send, sendMocks } = setup()
    send(HOST_SEND.agentWrite, [AGENT_ID, 'hola\r'], 'full')
    send(HOST_SEND.procResize, [AGENT_ID, 120, 40], 'local')
    expect(sendMocks[HOST_SEND.agentWrite]).toHaveBeenCalledWith(AGENT_ID, 'hola\r')
    expect(sendMocks[HOST_SEND.procResize]).toHaveBeenCalledWith(AGENT_ID, 120, 40)
  })

  it('descarta en silencio lo desconocido, lo no válido y lo que el ámbito no permite', () => {
    const { send, sendMocks } = setup()
    send('agent:nope', [AGENT_ID, 'x'], 'local')
    send('__proto__', [], 'local')
    send(HOST_SEND.agentWrite, ['no-es-un-uuid', 'x'], 'local')
    send(HOST_SEND.agentResize, [AGENT_ID, 0, 10], 'local')
    send(HOST_SEND.agentWrite, [AGENT_ID, 'x'], 'view')
    for (const fn of Object.values(sendMocks)) expect(fn).not.toHaveBeenCalled()
  })

  it('un handler que lanza no rompe nada (se registra)', () => {
    const { send, sendMocks } = setup()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    sendMocks[HOST_SEND.procWrite].mockImplementationOnce(() => {
      throw new Error('boom')
    })
    expect(() => send(HOST_SEND.procWrite, [AGENT_ID, 'x'], 'full')).not.toThrow()
    expect(error).toHaveBeenCalledOnce()
  })
})

describe('ámbitos', () => {
  it('de más a menos: local ⊃ full ⊃ respond ⊃ view', () => {
    const order = ['local', 'full', 'respond', 'view'] as const
    expect([...HOST_SCOPES]).toEqual([...order])
    for (const [i, scope] of order.entries()) {
      for (const [j, required] of order.entries()) expect(scopeAllows(scope, required)).toBe(i <= j)
    }
  })

  it('cada canal del anfitrión tiene su ámbito: los de ruta, `local`; el resto, `full`', () => {
    expect(Object.keys(INVOKE_SCOPES).sort()).toEqual(
      [...Object.values(HOST_INVOKE), ...Object.values(HOST_LOCAL_INVOKE)].sort()
    )
    expect(Object.keys(SEND_SCOPES).sort()).toEqual(Object.values(HOST_SEND).sort())
    for (const c of Object.values(HOST_LOCAL_INVOKE)) expect(INVOKE_SCOPES[c]).toBe('local')
    for (const c of Object.values(HOST_INVOKE)) expect(INVOKE_SCOPES[c]).toBe('full')
    for (const c of Object.values(HOST_SEND)) expect(SEND_SCOPES[c]).toBe('full')
  })

  it('cada evento tiene su ámbito: la escucha y los códigos, solo el visor local; las terminales, `full`', () => {
    expect(Object.keys(EVENT_SCOPES).sort()).toEqual(Object.values(HOST_EVENT).sort())
    expect(eventScope(HOST_EVENT.listenChanged)).toBe('local')
    expect(eventScope(HOST_EVENT.pairChanged)).toBe('local')
    expect(eventScope(HOST_EVENT.devicesChanged)).toBe('full')
    expect(eventScope(HOST_EVENT.agentData)).toBe('full')
    expect(eventScope(HOST_EVENT.procData)).toBe('full')
    expect(eventScope(HOST_EVENT.configChanged)).toBe('full')
    expect(eventScope(HOST_EVENT.agentUpdate)).toBe('view')
    expect(eventScope(HOST_EVENT.agentAlert)).toBe('view')
    expect(eventScope(HOST_EVENT.rateLimits)).toBe('view')
    // El nombre de este equipo, solo a sus visores locales; su icono, a todos (como el del `welcome`).
    expect(eventScope(HOST_EVENT.machineRenamed)).toBe('local')
    expect(eventScope(HOST_EVENT.machineIconChanged)).toBe('view')
    // GitHub (cuenta y código del inicio de sesión): como las cuentas de Claude.
    expect(eventScope(HOST_EVENT.githubChanged)).toBe('full')
    expect(eventScope(HOST_EVENT.githubDevice)).toBe('full')
    // La salud de la máquina, a todos los visores de escritorio (también los de otros equipos).
    expect(eventScope(HOST_EVENT.machineHealth)).toBe('full')
    // Uno que no está en la tabla (p. ej. de una versión más nueva): solo al visor local.
    expect(eventScope('evento:nuevo' as HostEventChannel)).toBe('local')
  })

  it('strictestScope: el más exigente de los dos', () => {
    expect(strictestScope('view', 'full')).toBe('full')
    expect(strictestScope('local', 'respond')).toBe('local')
    expect(strictestScope('respond', 'view')).toBe('respond')
  })
})

describe('errorMessage', () => {
  it('usa el mensaje del error o uno genérico', () => {
    expect(errorMessage(new Error('Esa carpeta no existe.'))).toBe('Esa carpeta no existe.')
    expect(errorMessage(new Error(''))).toBe('Error inesperado')
    expect(errorMessage(undefined)).toBe('Error inesperado')
  })
})
