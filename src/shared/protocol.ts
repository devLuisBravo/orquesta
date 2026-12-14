// Protocolo entre un visor y un anfitrión (máquinas). El mismo en local (pipe con nombre en Windows, socket unix en
// macOS y Linux) y en remoto (TCP sobre Tailscale): marcos de 4 bytes de longitud más JSON UTF-8
// (`src/main/net/framing.ts`). Solo tipos y constantes: sin dependencias en ejecución.
//
// Conversación:
// 1. El visor saluda (`hello`, con el token) o se empareja (`pair`). El anfitrión responde `welcome` o `fail` y
//    cierra. Antes de `welcome` no se atiende nada más. Emparejar solo se puede por TCP (Tailscale): si el código
//    vale, el anfitrión responde `paired` con el token del dispositivo (una sola vez) y cierra; el visor vuelve a
//    conectar con `hello` y ese token. Por TCP, `hello` solo acepta tokens de dispositivo, nunca el del visor local.
// 2. Canales del contrato `HOST_*` de `ipc.ts`: `inv` → `res` con el mismo `id` (lo elige el visor), `send` sin
//    respuesta y `ev` para los eventos, que van a todas las conexiones con el ámbito que pide cada uno
//    (`EVENT_SCOPES` en `src/main/host/scope.ts`).
// 3. Terminales (agentes y procesos auxiliares) solo bajo demanda: `sub` con el último `seq` visto → `buf` con lo
//    que falta y después sus `ev` (`agent:data` / `proc:data`) en vivo, sin huecos ni duplicados. `resync` = el
//    anfitrión cortó ese stream (cliente lento o `seq` fuera de orden): hay que volver a suscribirse.
//    Cada buffer de terminal tiene un `epoch` (lo manda `buf`). El mismo id puede tener después un buffer nuevo con
//    el `seq` otra vez desde 1 (agente quitado y reanudado, anfitrión reiniciado), así que el visor devuelve en `sub`
//    el `epoch` junto al `afterSeq`; si no coincide, el anfitrión manda el buffer entero con `reset`.
//    Tamaño del PTY (aditivo): `buf` lleva `size` (columnas, filas y quién lo marcó, visto desde esa conexión) y, a
//    quien sigue esa terminal, `agent:size` / `proc:size` cada vez que un visor lo cambia. Lo marca la conexión que
//    mandó el último `agent:resize` / `proc:resize` (como `window-size latest` de tmux). Un visor anterior lo ignora;
//    uno nuevo con un anfitrión anterior no recibe nada y sigue ajustando el PTY a su contenedor.
// 4. `ping`/`pong` en los dos sentidos; el anfitrión manda `ping` cada 15 s y corta a los 30 s sin noticias.
//
// Cambios futuros: solo aditivos (los campos desconocidos se ignoran) o subiendo `PROTOCOL`, con `caps` para lo
// opcional.

import type { AnnouncedProvider, ProviderId } from './providers'
import type { Platform, TerminalSize } from './types'

/** Versión del protocolo que habla esta versión de Orquesta. */
export const PROTOCOL = 1
/** Versión más antigua con la que todavía se entiende. */
export const MIN_PROTOCOL = 1

/**
 * Capacidad `config-levels` (`welcome.caps`): ajustes por nivel (equipo, space y repo) y su cascada, con los canales
 * `config:level-*`, `cascade:*` y `agent-defaults:*-level` (`@shared/cascade`). Sin ella, la interfaz solo ofrece los
 * ajustes del repo (`config:*`). Va por capacidad y no subiendo `PROTOCOL`: todo es aditivo.
 */
export const CAP_CONFIG_LEVELS = 'config-levels'

/**
 * Capacidad `provider-settings` (`welcome.caps`): ajustes por IA. `AGENTS.md` (`{ kind: 'agentsMd' }`), «Pasar a
 * AGENTS.md» (`migrateToAgentsMd`), los subagentes de Grok (`grokAgent`, `grokAgentSave`, `agentCopyToGrok`), el
 * resumen con `instructions` y `grokAgents`, y «Nuevos agentes» por proveedor (`provider-defaults:*-level`). Sin ella,
 * el visor no los pide: un anfitrión anterior rechaza esas referencias y esos cambios, y no conoce esos canales.
 */
export const CAP_PROVIDER_SETTINGS = 'provider-settings'

/**
 * Capacidad `install-grok` (`welcome.caps`): el anfitrión instala Grok con su instalador oficial (tarea `install-grok` de
 * `setup:run`). Sin ella, el visor no la pide (un anfitrión anterior la rechaza) y da el comando para copiar.
 */
export const CAP_INSTALL_GROK = 'install-grok'

/**
 * Capacidad `turn-timeline` (`welcome.caps`): resumen del turno de cada agente (`runtime.turn`, `agent:turn` con
 * `agent:turn-watch`) y su línea de tiempo (`agent:turn-timeline`), `@shared/turn`. Sin ella, el visor no pide nada
 * nuevo y la ficha usa lo de siempre (`summary`, `lastMessage`, `subagents`, `request`).
 */
export const CAP_TURN_TIMELINE = 'turn-timeline'

/**
 * Capacidad `initial-prompt` (`welcome.caps`): el anfitrión entiende `LaunchRequest.initialPrompt` (la primera tarea va
 * como prompt inicial de la CLI o pegada por él). Un anfitrión anterior la descartaría: el visor la teclea como antes.
 */
export const CAP_INITIAL_PROMPT = 'initial-prompt'

/**
 * Capacidad `backup` (`welcome.caps`): copia continua en GitHub (`@shared/backup`, canales `backup:*` y evento
 * `backup:changed`). Sin ella, la interfaz no enseña nada de la copia.
 */
export const CAP_BACKUP = 'backup'

/**
 * Capacidad `docs` (`welcome.caps`): documentación por nivel (`@shared/docs`, canales `docs:*` y evento
 * `docs:changed`). Sin ella, la vista Docs no lista esa máquina.
 */
export const CAP_DOCS = 'docs'

/** ¿Tiene ese anfitrión los docs por nivel? */
export function hasDocs(caps: readonly string[] | null | undefined): boolean {
  return caps?.includes(CAP_DOCS) ?? false
}

/**
 * Capacidad `assist` (`welcome.caps`): Assist puede vivir en ese anfitrión (`@shared/assist`, canales `assist:*`,
 * `agent:deliver` y eventos `assist:*`). Sin ella, la interfaz no lo ofrece ahí ni le manda nada del relé.
 */
export const CAP_ASSIST = 'assist'

/** ¿Puede ese anfitrión tener Assist (y recibir sus mensajes por el relé)? */
export function hasAssist(caps: readonly string[] | null | undefined): boolean {
  return caps?.includes(CAP_ASSIST) ?? false
}

/**
 * Capacidad del visor `relay` (`hello.caps`): atiende las peticiones del relé de Assist (`relay` → `relay-reply`). Un
 * anfitrión solo las manda a visores de ámbito `full` o más que la anuncian.
 */
export const CLIENT_CAP_RELAY = 'relay'

/** ¿Tiene ese anfitrión la copia continua en GitHub? */
export function hasBackup(caps: readonly string[] | null | undefined): boolean {
  return caps?.includes(CAP_BACKUP) ?? false
}

/** ¿Acepta ese anfitrión la primera tarea al lanzar? */
export function hasInitialPrompt(caps: readonly string[] | null | undefined): boolean {
  return caps?.includes(CAP_INITIAL_PROMPT) ?? false
}

/** ¿Tiene ese anfitrión el resumen y la línea de tiempo de los turnos? */
export function hasTurnTimeline(caps: readonly string[] | null | undefined): boolean {
  return caps?.includes(CAP_TURN_TIMELINE) ?? false
}

/**
 * ¿Puede instalar ese anfitrión la CLI de ese proveedor desde Orquesta? Claude, siempre; Grok, con `CAP_INSTALL_GROK`.
 * `caps` undefined: aún no se sabe (o un anfitrión antiguo): solo Claude.
 */
export function hostCanInstall(provider: ProviderId, caps: readonly string[] | null | undefined): boolean {
  if (provider === 'claude') return true
  return caps?.includes(CAP_INSTALL_GROK) ?? false
}

/** Quién se conecta: la ventana de escritorio o (más adelante) la web móvil. */
export type ClientKind = 'desktop' | 'web'

/** Qué puede hacer una conexión, de más a menos: ver `src/main/host/scope.ts`. */
export type ConnectionScope = 'local' | 'full' | 'respond' | 'view'

/** Terminales que se pueden seguir. */
export type StreamKind = 'agent' | 'proc'

export interface StreamRef {
  kind: StreamKind
  id: string
}

export interface StreamSubscription extends StreamRef {
  /** Último `seq` que ya tiene el visor; sin él, el buffer entero. */
  afterSeq?: number
  /** `epoch` del buffer del que viene `afterSeq` (el último `buf` recibido); si no coincide, `reset`. */
  epoch?: string
}

// ── Visor → anfitrión ────────────────────────────────────────────────────────────────────────────────────

export interface HelloMessage {
  t: 'hello'
  protocol: number
  minProtocol: number
  client: { kind: ClientKind; version: string }
  token: string
  /** Capacidades del visor (aditivo: un anfitrión anterior lo ignora). Hoy, `CLIENT_CAP_RELAY`. */
  caps?: string[]
}

/** Máximo de caracteres de `PairMessage.code` (el código tiene 6; se admiten espacios y guiones). */
export const PAIR_CODE_INPUT_MAX = 16
/** Máximo de caracteres de `PairMessage.deviceName`. */
export const DEVICE_NAME_INPUT_MAX = 80
/** `deviceId` del visor (un UUID en la práctica): letras, números, `_` y `-`, hasta 64. */
export const DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

/**
 * Emparejamiento con un código, solo por TCP (Tailscale): por el endpoint local el anfitrión responde `fail` con
 * `pair`. Si el código no vale, `fail` con `pair` (o `rate`, con demasiados intentos desde ese origen).
 */
export interface PairMessage {
  t: 'pair'
  protocol: number
  minProtocol: number
  code: string
  /** Identidad estable del visor (`client.json`): volver a emparejar con el mismo id sustituye su token. */
  deviceId: string
  deviceName: string
  kind: ClientKind
}

export interface InvokeMessage {
  t: 'inv'
  /** Lo elige el visor (entero ≥ 0, único entre sus peticiones pendientes); vuelve igual en `res`. */
  id: number
  ch: string
  args: unknown[]
}

export interface SendMessage {
  t: 'send'
  ch: string
  args: unknown[]
}

export interface SubscribeMessage {
  t: 'sub'
  streams: StreamSubscription[]
}

export interface UnsubscribeMessage {
  t: 'unsub'
  streams: StreamRef[]
}

export interface PingMessage {
  t: 'ping'
}

/**
 * Respuesta del visor a una petición del relé de Assist (`RelayMessage`), con el mismo `id`. `ok: false` con
 * `unreachable` = ese visor no puede (máquina no marcada o sin conexión): el anfitrión prueba con otro visor.
 */
export interface RelayReplyMessage {
  t: 'relay-reply'
  id: number
  ok: boolean
  value?: unknown
  error?: string
  unreachable?: boolean
}

export interface PongMessage {
  t: 'pong'
}

export type ClientMessage =
  | HelloMessage
  | PairMessage
  | InvokeMessage
  | SendMessage
  | SubscribeMessage
  | UnsubscribeMessage
  | PingMessage
  | PongMessage
  | RelayReplyMessage

// ── Anfitrión → visor ────────────────────────────────────────────────────────────────────────────────────

export interface WelcomeMessage {
  t: 'welcome'
  /** Versión del protocolo de esta conexión: la menor entre la del visor y la del anfitrión. */
  protocol: number
  machineId: string
  /** Nombre de la máquina (`host.json`; al crearlo, el del sistema). */
  machineName: string
  /**
   * Icono que eligió su dueño (`icon` de `host.json`): un id de `MACHINE_ICONS`. Sin él, ninguno (va el de su tipo).
   * Aditivo: un anfitrión anterior a este campo no lo manda, y el visor ignora un id que no conoce (de una versión más
   * nueva), así que llega como texto y se lee con `parseMachineIcon`.
   */
  machineIcon?: string
  platform: Platform
  /** Versión de Orquesta del anfitrión. */
  hostVersion: string
  /**
   * Compilación del anfitrión (`src/main/buildInfo.ts`): con la misma versión, otro `buildId` es otro código (en
   * desarrollo la versión no cambia). Aditivo: un anfitrión anterior a este campo no lo manda.
   */
  buildId?: string
  /** `claude --version` en el anfitrión; null si no está instalado. */
  claudeVersion: string | null
  /**
   * Proveedores que conoce el anfitrión y la versión de su CLI (null si no está instalada). Aditivo: un anfitrión
   * anterior a los proveedores no lo manda, e ignoraría `LaunchRequest.provider` (lanzaría Claude), así que un visor
   * solo pide un proveedor que esté aquí (`hostAcceptsProvider`). `claudeVersion` se conserva para los visores antiguos.
   * Llega sin validar: se lee con `parseWelcomeProviders`.
   */
  providers?: AnnouncedProvider[]
  /** Reloj del anfitrión (ms desde 1970), para corregir el desfase al mostrar horas. */
  now: number
  /** Ámbito de esta conexión. */
  scope: ConnectionScope
  /** Capacidades opcionales (aditivas), p. ej. `CAP_CONFIG_LEVELS`. Un visor ignora las que no conoce. */
  caps: string[]
}

/**
 * Respuesta a un `pair` correcto: el token de este dispositivo, que no se vuelve a mandar (el anfitrión solo guarda
 * su hash). Después, el anfitrión cierra.
 */
export interface PairedMessage {
  t: 'paired'
  token: string
  /** Máquina con la que se ha emparejado (el visor lo comprueba al reconectar). */
  machineId: string
  deviceId: string
}

export type FailCode = 'auth' | 'incompatible' | 'rate' | 'pair'

export interface FailMessage {
  t: 'fail'
  code: FailCode
  /** En español, para mostrarlo. */
  message: string
}

export type ResultMessage =
  | { t: 'res'; id: number; ok: true; value: unknown }
  | { t: 'res'; id: number; ok: false; error: string }

export interface EventMessage {
  t: 'ev'
  /** Canal de `HOST_EVENT`. */
  ch: string
  p: unknown
}

/** Respuesta a `sub` para un stream: lo que falta desde su `afterSeq` (o todo, con `reset`). */
export interface BufferMessage extends StreamRef {
  t: 'buf'
  data: string
  /** Último `seq` incluido: los `ev` de ese stream siguen desde `seq + 1`. */
  seq: number
  /** Identifica este buffer: el visor lo devuelve en `sub` junto al `afterSeq`. Vacío si el stream no existe. */
  epoch: string
  /** true: `data` es el buffer entero; hay que limpiar la terminal antes de escribirlo. */
  reset: boolean
  /** Tamaño del PTY y quién lo marcó, visto desde esta conexión. Aditivo: un anfitrión anterior no lo manda. */
  size?: TerminalSize
}

/** El anfitrión dejó de mandar ese stream (cliente lento o `seq` fuera de orden): volver a suscribirse. */
export interface ResyncMessage extends StreamRef {
  t: 'resync'
}

/**
 * Petición del relé de Assist (anfitrión → un visor con `CLIENT_CAP_RELAY`): una operación de `RELAY_OPS` sobre otra
 * máquina que ese visor tiene conectada (`machineId` vacío en `list` = todas las marcadas). Se responde con
 * `relay-reply`; el anfitrión no espera más de `ASSIST_RELAY_TIMEOUT_MS`.
 */
export interface RelayMessage {
  t: 'relay'
  id: number
  machineId: string
  op: string
  args: unknown
}

export type HostMessage =
  | RelayMessage
  | WelcomeMessage
  | PairedMessage
  | FailMessage
  | ResultMessage
  | EventMessage
  | BufferMessage
  | ResyncMessage
  | PingMessage
  | PongMessage

/** Clave de un stream (`agent:<id>` / `proc:<id>`). */
export function streamKey(stream: StreamRef): string {
  return `${stream.kind}:${stream.id}`
}

/** Lo más grande que se acepta como columnas o filas de un PTY (el mismo tope que `agent:resize`). */
export const TERMINAL_SIZE_MAX = 1000

function isTerminalDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= TERMINAL_SIZE_MAX
}

/** El tamaño de un `buf` o de un `agent:size` / `proc:size` si tiene la forma esperada (sin `owner`, `none`). */
export function terminalSizeOf(value: unknown): TerminalSize | null {
  if (typeof value !== 'object' || value === null) return null
  const { cols, rows, owner } = value as Record<string, unknown>
  if (!isTerminalDimension(cols) || !isTerminalDimension(rows)) return null
  return { cols, rows, owner: owner === 'you' || owner === 'other' ? owner : 'none' }
}
