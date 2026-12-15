// Validación de lo que llega de un visor por el protocolo de máquinas (`@shared/protocol`). Solo la forma del
// mensaje: el canal y sus argumentos los valida después `dispatch` (canal conocido, ámbito y zod del canal).
// Los campos desconocidos se ignoran (cambios aditivos entre versiones).

import { z } from 'zod'
import { DEVICE_ID_PATTERN, DEVICE_NAME_INPUT_MAX, PAIR_CODE_INPUT_MAX } from '@shared/protocol'
import type { ClientMessage } from '@shared/protocol'
import type { AnnouncedProvider } from '@shared/providers'

const ProtocolVersionSchema = z.number().int().min(0).max(1_000_000)
const ChannelSchema = z.string().min(1).max(200)
const ArgsSchema = z.array(z.unknown()).max(64)
const ClientKindSchema = z.enum(['desktop', 'web'])
const SeqSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
/** Ids de agente y de proceso: UUID hoy; aquí solo se acota (el buffer de un id que no existe sale vacío). */
const StreamRefSchema = z.object({ kind: z.enum(['agent', 'proc']), id: z.string().min(1).max(200) })
const MAX_STREAMS_PER_MESSAGE = 500

const ClientMessageSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('hello'),
    protocol: ProtocolVersionSchema,
    minProtocol: ProtocolVersionSchema,
    client: z.object({ kind: ClientKindSchema, version: z.string().max(100) }),
    token: z.string().max(512),
    caps: z.array(z.string().max(64)).max(32).optional()
  }),
  z.object({
    t: z.literal('pair'),
    protocol: ProtocolVersionSchema,
    minProtocol: ProtocolVersionSchema,
    code: z.string().min(1).max(PAIR_CODE_INPUT_MAX),
    deviceId: z.string().regex(DEVICE_ID_PATTERN),
    deviceName: z.string().max(DEVICE_NAME_INPUT_MAX),
    kind: ClientKindSchema
  }),
  z.object({ t: z.literal('inv'), id: SeqSchema, ch: ChannelSchema, args: ArgsSchema }),
  z.object({ t: z.literal('send'), ch: ChannelSchema, args: ArgsSchema }),
  z.object({
    t: z.literal('sub'),
    streams: z.array(StreamRefSchema.extend({ afterSeq: SeqSchema.optional(), epoch: z.string().max(64).optional() })).max(MAX_STREAMS_PER_MESSAGE)
  }),
  z.object({ t: z.literal('unsub'), streams: z.array(StreamRefSchema).max(MAX_STREAMS_PER_MESSAGE) }),
  z.object({ t: z.literal('ping') }),
  z.object({ t: z.literal('pong') }),
  // Respuesta del relé de Assist: el valor lo valida quien hizo la petición (`relay.ts`).
  z.object({
    t: z.literal('relay-reply'),
    id: SeqSchema,
    ok: z.boolean(),
    value: z.unknown().optional(),
    error: z.string().max(2000).optional(),
    unreachable: z.boolean().optional()
  })
])

/** El mensaje validado, o null si no es ninguno de los conocidos o no tiene la forma esperada. */
export function parseClientMessage(raw: unknown): ClientMessage | null {
  const parsed = ClientMessageSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

/** Id de un `inv` mal formado (para responderle con error y que su promesa no se quede colgada). */
export function invokeIdOf(raw: unknown): number | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { t, id } = raw as { t?: unknown; id?: unknown }
  return t === 'inv' && typeof id === 'number' && Number.isSafeInteger(id) && id >= 0 ? id : null
}

/** Como mucho tantos proveedores en un `welcome` (hoy hay uno). */
const MAX_WELCOME_PROVIDERS = 32

/**
 * `providers` de un `welcome` (anfitrión → visor). Los ids son texto: un anfitrión más nuevo puede anunciar proveedores
 * que este visor no conoce. Lo que no tenga la forma se ignora.
 */
const WelcomeProvidersSchema = z
  .array(z.unknown())
  .max(MAX_WELCOME_PROVIDERS)
  .transform((items) =>
    items.flatMap((item) => {
      const parsed = z.object({ id: z.string().min(1).max(64), version: z.string().max(200).nullable() }).safeParse(item)
      return parsed.success ? [parsed.data] : []
    })
  )

/** Proveedores que anuncia el anfitrión; null si no manda la lista (anfitrión anterior a los proveedores) o no vale. */
export function parseWelcomeProviders(raw: unknown): AnnouncedProvider[] | null {
  if (raw === undefined) return null
  const parsed = WelcomeProvidersSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}
