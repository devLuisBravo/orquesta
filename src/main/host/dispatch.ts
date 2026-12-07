// Puerta de entrada del anfitrión: canal conocido → ámbito → zod → handler. La usan el adaptador IPC de la
// ventana y, más adelante, el servidor local y el de Tailscale (el canal y los argumentos llegan sin tipar).
// `dispatch` nunca lanza: devuelve un `IpcResult` con el mensaje en español.

import { ZodError } from 'zod'
import type {
  HostDispatchChannel,
  HostDispatchContract,
  HostSendChannel,
  HostSendContract,
  IpcResult
} from '@shared/ipc'
import { hostDispatchArgSchemas, hostSendArgSchemas } from '@shared/schemas'
import { INVOKE_SCOPES, scopeAllows, SEND_SCOPES } from './scope'
import type { HostScope } from './scope'

export type HostInvokeHandlers = {
  [C in HostDispatchChannel]: (
    ...args: HostDispatchContract[C]['args']
  ) => Promise<HostDispatchContract[C]['result']> | HostDispatchContract[C]['result']
}

export type HostSendHandlers = {
  [C in HostSendChannel]: (...args: HostSendContract[C]) => void
}

export interface HostHandlers {
  invoke: HostInvokeHandlers
  send: HostSendHandlers
}

export const UNKNOWN_CHANNEL_MESSAGE = 'Canal desconocido'
export const SCOPE_DENIED_MESSAGE = 'Canal no permitido desde esta conexión'

/** Mensaje para quien llamó: el de zod resumido, el del error o uno genérico. */
export function errorMessage(error: unknown): string {
  if (error instanceof ZodError) {
    const issue = error.issues[0]
    return `Datos no válidos${issue?.message ? `: ${issue.message}` : ''}`
  }
  if (error instanceof Error && error.message) return error.message
  return 'Error inesperado'
}

/** Canal con respuesta. Con un canal tipado, el resultado también lo está. */
export interface HostDispatch {
  <C extends HostDispatchChannel>(
    channel: C,
    args: HostDispatchContract[C]['args'],
    scope: HostScope
  ): Promise<IpcResult<HostDispatchContract[C]['result']>>
  (channel: string, args: readonly unknown[], scope: HostScope): Promise<IpcResult<unknown>>
}

/** Canal sin respuesta: lo que no se puede atender se descarta en silencio. */
export interface HostSendDispatch {
  <C extends HostSendChannel>(channel: C, args: HostSendContract[C], scope: HostScope): void
  (channel: string, args: readonly unknown[], scope: HostScope): void
}

export interface HostDispatcher {
  dispatch: HostDispatch
  send: HostSendDispatch
}

type AnyHandler = (...args: unknown[]) => unknown

export function createDispatcher(handlers: HostHandlers): HostDispatcher {
  // `Object.hasOwn`: el canal llega de fuera; nada de `__proto__`, `constructor`…
  const knownInvoke = (channel: string): channel is HostDispatchChannel =>
    Object.hasOwn(INVOKE_SCOPES, channel) && Object.hasOwn(handlers.invoke, channel)
  const knownSend = (channel: string): channel is HostSendChannel =>
    Object.hasOwn(SEND_SCOPES, channel) && Object.hasOwn(handlers.send, channel)

  const dispatch = async (channel: string, args: readonly unknown[], scope: HostScope): Promise<IpcResult<unknown>> => {
    if (!knownInvoke(channel)) return { ok: false, error: UNKNOWN_CHANNEL_MESSAGE }
    if (!scopeAllows(scope, INVOKE_SCOPES[channel])) return { ok: false, error: SCOPE_DENIED_MESSAGE }
    try {
      const parsed = hostDispatchArgSchemas[channel].parse(args) as unknown[]
      const value = await (handlers.invoke[channel] as AnyHandler)(...parsed)
      return { ok: true, value }
    } catch (error) {
      if (!(error instanceof ZodError)) console.error(`[host] ${channel}:`, error)
      return { ok: false, error: errorMessage(error) }
    }
  }

  const send = (channel: string, args: readonly unknown[], scope: HostScope): void => {
    if (!knownSend(channel) || !scopeAllows(scope, SEND_SCOPES[channel])) return
    const parsed = hostSendArgSchemas[channel].safeParse(args)
    if (!parsed.success) return
    const handler = handlers.send[channel] as AnyHandler
    try {
      handler(...(parsed.data as unknown[]))
    } catch (error) {
      console.error(`[host] ${channel}:`, error)
    }
  }

  return { dispatch: dispatch as HostDispatch, send: send as HostSendDispatch }
}
