// El anfitrión de una máquina visto desde el main de la ventana: los canales del anfitrión van por su conexión
// (`MachineConnection`), que los valida en el otro lado. `machineRouter.ts` monta uno por máquina; en la de esta
// ventana la conexión lleva el token local y por tanto ámbito `local`.
// Excepciones, resueltas aquí:
// - `agent:buffer` / `proc:buffer`: se suscribe al stream de esa terminal (`TerminalBridge`), porque el anfitrión
//   aparte solo manda la salida de los streams suscritos. El id se valida aquí con el mismo esquema.
// - `agent:dismiss` (si va bien): se deja de seguir esa terminal.
//
// No usa Electron.

import { HOST_INVOKE, HOST_SEND } from '@shared/ipc'
import type {
  HostDispatchChannel,
  HostDispatchContract,
  HostSendChannel,
  IpcResult
} from '@shared/ipc'
import { hostInvokeArgSchemas, hostSendArgSchemas } from '@shared/schemas'
import type { StreamKind } from '@shared/protocol'
import type { MachineConnection } from './machineConnection'
import type { TerminalBridge } from './terminalBridge'

/** El anfitrión de esta máquina para `ipc.ts`. `dispatch` nunca lanza. */
export interface LocalHost {
  dispatch<C extends HostDispatchChannel>(
    channel: C,
    args: HostDispatchContract[C]['args']
  ): Promise<IpcResult<HostDispatchContract[C]['result']>>
  dispatch(channel: HostDispatchChannel, args: readonly unknown[]): Promise<IpcResult<unknown>>
  send(channel: HostSendChannel, args: readonly unknown[]): void
}

export type LocalHostConnection = Pick<MachineConnection, 'invoke' | 'send'>

const BUFFER_CHANNELS: Partial<Record<string, StreamKind>> = {
  [HOST_INVOKE.agentBuffer]: 'agent',
  [HOST_INVOKE.procBuffer]: 'proc'
}

const RELEASE_CHANNELS: Partial<Record<string, StreamKind>> = {
  [HOST_SEND.agentRelease]: 'agent',
  [HOST_SEND.procRelease]: 'proc'
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Error inesperado'
}

export function createLocalHost(
  connection: LocalHostConnection,
  terminals: Pick<TerminalBridge, 'getBuffer' | 'release'>
): LocalHost {
  async function dispatch(channel: HostDispatchChannel, args: readonly unknown[]): Promise<IpcResult<unknown>> {
    const kind = BUFFER_CHANNELS[channel]
    if (kind) {
      const parsed = hostInvokeArgSchemas[kind === 'agent' ? HOST_INVOKE.agentBuffer : HOST_INVOKE.procBuffer].safeParse(args)
      if (!parsed.success) return { ok: false, error: 'Datos no válidos' }
      const [id, since] = parsed.data
      try {
        const value = since ? await terminals.getBuffer(kind, id, since) : await terminals.getBuffer(kind, id)
        return { ok: true, value }
      } catch (error) {
        return { ok: false, error: messageOf(error) }
      }
    }
    const result = await connection.invoke(channel, args)
    if (result.ok && channel === HOST_INVOKE.agentDismiss && typeof args[0] === 'string') {
      terminals.release('agent', args[0])
    }
    return result
  }

  return {
    dispatch: dispatch as LocalHost['dispatch'],
    send: (channel, args) => {
      // Soltar una terminal es cosa de este visor: deja de seguirla, sin avisar al anfitrión.
      const release = RELEASE_CHANNELS[channel]
      if (release) {
        const parsed = hostSendArgSchemas[channel].safeParse(args)
        if (parsed.success && typeof parsed.data[0] === 'string') terminals.release(release, parsed.data[0])
        return
      }
      connection.send(channel, args)
    }
  }
}
