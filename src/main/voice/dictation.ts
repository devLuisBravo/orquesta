// Dictado local: un `claude` oculto, solo para dictar con el micro de esta máquina, para los agentes de otra máquina
// (allí `claude` grabaría con el micro de esa otra). No es un agente: no sale en listas, historial, tokens, sonidos ni
// notificaciones, y su PTY no se emite a nadie.
//
// Modo `tap` de Claude Code (https://code.claude.com/docs/en/voice-dictation.md): con el cuadro vacío, Espacio graba
// y otro Espacio para y envía si hay tres palabras o más; con menos, deja el texto en el cuadro (entonces se manda
// `\r`). Esc cancela. Lo enviado llega al hook `UserPromptSubmit` de esta sesión (`dictationHook.ts`), que lo bloquea
// siempre: nunca llega al modelo. Tras el bloqueo Claude Code devuelve el texto al cuadro, así que se borra con
// Ctrl+U. La sesión arranca al primer uso, se mantiene viva, se reinicia si se cae y se cierra con el anfitrión.

import type {
  DictationErrorCode,
  DictationPhase,
  DictationStatus,
  DictationTranscript,
  DictationUnavailableReason
} from '@shared/dictation'
import type { ClaudeAuthStatus } from '@shared/types'
import { buildSpawnCommand } from '../agents/buildArgs'
import { buildPtyEnv } from '../agents/ptyEnv'
import type { Env } from '../env/shellEnv'
import type { PtyFactory, PtyProcess } from '../pty/ptyFactory'
import { DictationHookServer } from './dictationHook'
import {
  appendTail,
  dictationError,
  hasBanner,
  isDictationStopped,
  isTrustDialog,
  isTrustRefused,
  isVoiceUnavailable,
  trustSelection
} from './dictationScreen'
import { buildDictationArgs, DICTATION_TOKEN_ENV, writeDictationFiles } from './dictationSettings'
import type { DictationFiles, DictationSettingsInput } from './dictationSettings'

const KEY_SPACE = ' '
const KEY_ENTER = '\r'
const KEY_ESC = '\x1b'
const KEY_DOWN = '\x1b[B'
/** Ctrl+U: borra el cuadro (lo que Claude Code devuelve tras bloquear el prompt). */
const KEY_CLEAR = '\x15'

export const DICTATION_COLS = 120
export const DICTATION_ROWS = 30

/** Esperas del dictado (ms). Los tests las acortan. */
export interface DictationTimings {
  /** Silencio tras pintar la cabecera para darla por lista. */
  readyQuietMs: number
  /** Si no está lista en este tiempo, se da por fallida. */
  startTimeoutMs: number
  /** Entre borrar el cuadro y el Espacio que empieza a grabar. */
  tapDelayMs: number
  /** Tras parar, si no llega el hook (menos de tres palabras), se manda `\r`. */
  submitFallbackMs: number
  /** Tras ese `\r`, si sigue sin llegar nada: sin texto. */
  noTextMs: number
  /** Tras el hook (o cancelar), cuándo se borra el cuadro que Claude Code rellena otra vez. */
  clearDelayMs: number
  /** Esperas antes de cada reinicio tras una caída; agotadas dentro de `failureWindowMs`, `unavailable`. */
  restartDelaysMs: readonly number[]
  failureWindowMs: number
}

export const DEFAULT_DICTATION_TIMINGS: DictationTimings = {
  readyQuietMs: 600,
  startTimeoutMs: 30_000,
  tapDelayMs: 60,
  submitFallbackMs: 2_500,
  noTextMs: 4_000,
  clearDelayMs: 400,
  restartDelaysMs: [1_000, 3_000, 10_000],
  failureWindowMs: 120_000
}

/** Con qué se lanza la sesión oculta. */
export interface DictationLaunch {
  claudePath: string
  /** Entorno de la cuenta (con su `CLAUDE_CONFIG_DIR` si no es la heredada), antes de `buildPtyEnv`. */
  env: Env
  voiceLanguage: string | null
}

export type DictationLaunchResult = { ok: true; launch: DictationLaunch } | { ok: false; reason: DictationUnavailableReason }

/** Lo que necesita del servidor del hook (los tests lo sustituyen). */
export interface DictationHookLike {
  readonly token: string
  start(): Promise<number>
  stop(): Promise<void>
}

export interface DictationDeps {
  userDataDir: string
  platform: NodeJS.Platform
  ptyFactory: PtyFactory
  /** `claude`, cuenta e idioma de ahora (o por qué no se puede). */
  resolveLaunch(): Promise<DictationLaunchResult>
  treeKill(pid: number): Promise<void>
  emitState(status: DictationStatus): void
  emitTranscript(transcript: DictationTranscript): void
  timings?: Partial<DictationTimings>
  /** Tests: el servidor del hook (recibe `onPrompt`). Por defecto, `DictationHookServer`. */
  createHook?(onPrompt: (text: string | null) => void): DictationHookLike
  /** Tests: escribir el `--settings` y la carpeta de trabajo. */
  writeFiles?(userDataDir: string, input: DictationSettingsInput): Promise<DictationFiles>
  now?(): number
}

/** Textos de la interfaz para cada motivo y cada fallo. */
export const DICTATION_REASON_MESSAGES: Record<DictationUnavailableReason, string> = {
  'no-claude': 'Para dictar hace falta Claude Code en este equipo.',
  'claude-outdated': 'Para dictar hace falta una versión más reciente de Claude Code en este equipo.',
  'not-logged-in': 'Para dictar, inicia sesión en Claude Code con una cuenta de claude.ai en este equipo.',
  'not-claude-ai': 'El dictado solo funciona con una cuenta de claude.ai (no con una clave de API ni otros proveedores).',
  failed: 'No se pudo arrancar el dictado en este equipo.',
  stopped: 'El dictado se está cerrando.'
}

export const DICTATION_ERROR_MESSAGES: Record<DictationErrorCode, string> = {
  microphone: 'No se pudo grabar: revisa que el micrófono esté conectado y que las apps de escritorio puedan usarlo.',
  'no-audio': 'El micrófono no capta sonido: revisa el dispositivo de entrada y su volumen.',
  'no-speech': 'No se reconoció ninguna palabra.',
  connection: 'Falló la conexión con el servicio de transcripción.',
  paused: 'El dictado se ha pausado tras varios fallos seguidos; prueba de nuevo en unos segundos.',
  'no-text': 'No llegó ningún texto.'
}

/** Método de sesión con el que no hay dictado (clave de API, Bedrock, Vertex, Foundry…). null o claude.ai: vale. */
export function isNonClaudeAiMethod(method: string | null): boolean {
  return method !== null && !/claude\.ai|oauth/i.test(method)
}

/**
 * Cuenta para dictar entre las candidatas (en orden de preferencia): la primera con sesión de claude.ai; si no hay,
 * la primera sin comprobar (que lo diga `claude`); si no, por qué no.
 */
export function pickDictationAccount(
  candidates: readonly { id: string; auth: ClaudeAuthStatus | null }[]
): { ok: true; id: string } | { ok: false; reason: DictationUnavailableReason } {
  const good = candidates.find((c) => c.auth?.loggedIn === true && !isNonClaudeAiMethod(c.auth.method))
  if (good) return { ok: true, id: good.id }
  const unknown = candidates.find((c) => !c.auth || c.auth.loggedIn === null)
  if (unknown) return { ok: true, id: unknown.id }
  if (candidates.some((c) => c.auth?.loggedIn === true)) return { ok: false, reason: 'not-claude-ai' }
  return { ok: false, reason: 'not-logged-in' }
}

interface Session {
  gen: number
  pty: PtyProcess
  tail: string
  ready: boolean
  banner: boolean
  /** Tras una tecla del diálogo de confianza, se espera a que se pinte otra vez. */
  trustWaiting: boolean
  trustDowns: number
  trustEntered: boolean
  trustRefused: boolean
  /** La cerramos nosotros: su salida no cuenta como caída. */
  killed: boolean
}

export class DictationService {
  private readonly t: DictationTimings
  private readonly hook: DictationHookLike
  private readonly now: () => number
  private phase: DictationPhase = 'idle'
  private reason: DictationUnavailableReason | null = null
  private error: DictationErrorCode | null = null
  private session: Session | null = null
  private gen = 0
  private pendingTap = false
  /** Fallo visto al pararse sola la grabación, por si luego no llega texto. */
  private pendingError: DictationErrorCode | null = null
  private stale = false
  private stopping = false
  private failures: number[] = []
  private transcriptId = 0
  private readonly timers = new Set<NodeJS.Timeout>()
  private quietTimer: NodeJS.Timeout | null = null
  private startTimer: NodeJS.Timeout | null = null
  private flowTimer: NodeJS.Timeout | null = null
  private restartTimer: NodeJS.Timeout | null = null

  constructor(private readonly deps: DictationDeps) {
    this.t = { ...DEFAULT_DICTATION_TIMINGS, ...deps.timings }
    this.now = deps.now ?? Date.now
    this.hook = deps.createHook
      ? deps.createHook((text) => this.onPrompt(text))
      : new DictationHookServer((text) => this.onPrompt(text))
  }

  status(): DictationStatus {
    const message =
      this.phase === 'unavailable' && this.reason
        ? DICTATION_REASON_MESSAGES[this.reason]
        : this.error
          ? DICTATION_ERROR_MESSAGES[this.error]
          : null
    return { phase: this.phase, reason: this.phase === 'unavailable' ? this.reason : null, error: this.error, message }
  }

  /** Arranca la sesión si no hay (o lo vuelve a intentar si no estaba disponible). */
  prepare(): DictationStatus {
    if (this.stopping) return this.status()
    if (this.phase === 'idle' || this.phase === 'unavailable') this.begin()
    return this.status()
  }

  /** Empieza a grabar o, si graba, para. Sin sesión, la arranca y graba al estar lista. */
  tap(): DictationStatus {
    if (this.stopping) return this.status()
    switch (this.phase) {
      case 'idle':
      case 'unavailable':
        this.pendingTap = true
        this.begin()
        break
      case 'starting':
        // Otro toque antes de estar lista: ya no se graba al estarlo.
        this.pendingTap = !this.pendingTap
        break
      case 'ready':
        this.startRecording()
        break
      case 'recording':
        this.stopRecording()
        break
      case 'transcribing':
        break
    }
    return this.status()
  }

  /** Descarta la grabación o la transcripción en curso. */
  cancel(): DictationStatus {
    if (this.phase === 'starting') {
      this.pendingTap = false
    } else if ((this.phase === 'recording' || this.phase === 'transcribing') && this.session) {
      this.clearFlow()
      this.session.pty.write(KEY_ESC)
      this.pendingError = null
      this.error = null
      this.scheduleClear(this.session.gen, null)
      this.setPhase('ready')
    }
    return this.status()
  }

  /**
   * Cambió el idioma o la cuenta: la sesión se rehace (ya, si está lista; al acabar, si está dictando). Sin sesión, la
   * próxima ya sale con lo nuevo.
   */
  refresh(): void {
    if (this.stopping || !this.session) return
    if (this.phase === 'ready') this.restartNow()
    else this.stale = true
  }

  /** Cierra la sesión (sin huérfanos) y el servidor del hook. Idempotente. */
  async shutdown(): Promise<void> {
    if (this.stopping) return
    this.stopping = true
    this.pendingTap = false
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    this.quietTimer = this.startTimer = this.flowTimer = this.restartTimer = null
    const session = this.session
    this.session = null
    this.gen++
    this.reason = 'stopped'
    this.error = null
    this.setPhase('unavailable')
    await Promise.allSettled([session ? this.kill(session) : Promise.resolve(), this.hook.stop()])
  }

  // ── Sesión ──

  private begin(): void {
    this.failures = []
    this.reason = null
    void this.startSession()
  }

  private async startSession(): Promise<void> {
    const gen = ++this.gen
    this.reason = null
    this.setPhase('starting')
    try {
      const result = await this.deps.resolveLaunch()
      if (gen !== this.gen || this.stopping) return
      if (!result.ok) {
        this.setUnavailable(result.reason)
        return
      }
      const { launch } = result
      const port = await this.hook.start()
      const files = await (this.deps.writeFiles ?? writeDictationFiles)(this.deps.userDataDir, {
        port,
        voiceLanguage: launch.voiceLanguage
      })
      if (gen !== this.gen || this.stopping) return
      const comspec = launch.env['ComSpec'] ?? launch.env['COMSPEC']
      const cmd = buildSpawnCommand(launch.claudePath, buildDictationArgs(files.settingsPath), this.deps.platform, comspec)
      const env: Env = { ...buildPtyEnv(launch.env), [DICTATION_TOKEN_ENV]: this.hook.token }
      const pty = this.deps.ptyFactory({
        file: cmd.file,
        args: cmd.args,
        cwd: files.cwd,
        env,
        cols: DICTATION_COLS,
        rows: DICTATION_ROWS
      })
      const session: Session = {
        gen,
        pty,
        tail: '',
        ready: false,
        banner: false,
        trustWaiting: false,
        trustDowns: 0,
        trustEntered: false,
        trustRefused: false,
        killed: false
      }
      this.session = session
      pty.onData((data) => this.onData(session, data))
      pty.onExit(() => this.onExit(session))
      this.startTimer = this.after(this.t.startTimeoutMs, () => {
        if (this.session !== session || session.ready) return
        console.warn('[dictation] La sesión oculta no estuvo lista a tiempo; se reinicia.')
        this.onFailure(session)
      })
    } catch (error) {
      if (gen !== this.gen || this.stopping) return
      console.error('[dictation] No se pudo arrancar la sesión oculta:', error)
      this.registerFailure()
    }
  }

  private onData(session: Session, data: string): void {
    if (this.session !== session) return
    session.tail = appendTail(session.tail, data)
    if (!session.ready) {
      this.onStartingData(session)
      return
    }
    const tail = session.tail
    if (isVoiceUnavailable(tail)) {
      session.tail = ''
      this.clearFlow()
      this.setUnavailable('not-claude-ai')
      this.dropSession(session)
      return
    }
    const error = dictationError(tail)
    if (isDictationStopped(tail)) {
      session.tail = ''
      // Se paró sola: lo reconocido sigue en el cuadro, sin enviar. Se envía (si no hay nada, sin texto).
      if (this.phase === 'recording') {
        this.clearFlow()
        this.pendingError = error
        this.setPhase('transcribing')
        this.flowTimer = this.after(this.t.tapDelayMs, () => this.submitFallback(session))
      }
      return
    }
    if (error) {
      session.tail = ''
      if (this.phase === 'recording' || this.phase === 'transcribing') {
        this.clearFlow()
        this.finish(session, error)
      }
    }
  }

  private onStartingData(session: Session): void {
    const tail = session.tail
    if (isTrustRefused(tail)) session.trustRefused = true
    if (!session.banner && !session.trustEntered && isTrustDialog(tail)) {
      // Carpeta nueva: «Yes, I trust this folder» (viene marcada «No, exit»). Solo la nuestra, vacía.
      if (session.trustWaiting) return
      const selection = trustSelection(tail)
      if (selection === 'yes') {
        session.trustEntered = true
        session.tail = ''
        session.pty.write(KEY_ENTER)
      } else if (selection === 'no' && session.trustDowns < 3) {
        session.trustDowns++
        session.trustWaiting = true
        session.pty.write(KEY_DOWN)
        this.after(this.t.readyQuietMs, () => {
          session.trustWaiting = false
          if (this.session === session && !session.trustEntered) this.onStartingData(session)
        })
      }
      return
    }
    if (!session.banner && hasBanner(tail)) session.banner = true
    if (session.banner) {
      // Lista cuando deja de pintar un momento.
      if (this.quietTimer) this.cancelTimer(this.quietTimer)
      this.quietTimer = this.after(this.t.readyQuietMs, () => this.onReady(session))
    }
  }

  private onReady(session: Session): void {
    if (this.session !== session || session.ready) return
    session.ready = true
    session.tail = ''
    if (this.startTimer) this.cancelTimer(this.startTimer)
    this.failures = []
    this.setPhase('ready')
    if (this.stale) {
      this.restartNow()
      return
    }
    if (this.pendingTap) {
      this.pendingTap = false
      this.startRecording()
    }
  }

  private onExit(session: Session): void {
    if (this.session !== session) return
    this.session = null
    this.clearFlow()
    if (this.quietTimer) this.cancelTimer(this.quietTimer)
    if (this.startTimer) this.cancelTimer(this.startTimer)
    if (session.killed || this.stopping) return
    if (session.trustRefused) {
      console.warn('[dictation] La sesión oculta no confió en su carpeta.')
      this.setUnavailable('failed')
      return
    }
    console.warn('[dictation] La sesión oculta se cerró; se reinicia.')
    this.registerFailure()
  }

  /** No arrancó a tiempo: se cierra y cuenta como caída. */
  private onFailure(session: Session): void {
    this.dropSession(session)
    this.registerFailure()
  }

  /** Una caída más: se reinicia tras su espera o, agotadas, `unavailable`. */
  private registerFailure(): void {
    if (this.stopping) return
    const now = this.now()
    this.failures = this.failures.filter((at) => now - at < this.t.failureWindowMs)
    this.failures.push(now)
    const delay = this.t.restartDelaysMs[this.failures.length - 1]
    if (delay === undefined) {
      this.pendingTap = false
      this.setUnavailable('failed')
      return
    }
    this.error = null
    this.setPhase('starting')
    if (this.restartTimer) this.cancelTimer(this.restartTimer)
    this.restartTimer = this.after(delay, () => {
      this.restartTimer = null
      if (!this.stopping && this.phase === 'starting' && !this.session) void this.startSession()
    })
  }

  private restartNow(): void {
    this.stale = false
    const session = this.session
    if (session) this.dropSession(session)
    void this.startSession()
  }

  /** Cierra la sesión (la nuestra: su salida no cuenta como caída). */
  private dropSession(session: Session): void {
    session.killed = true
    if (this.session === session) this.session = null
    if (this.quietTimer) this.cancelTimer(this.quietTimer)
    if (this.startTimer) this.cancelTimer(this.startTimer)
    void this.kill(session)
  }

  private async kill(session: Session): Promise<void> {
    session.killed = true
    const pid = session.pty.pid
    try {
      if (pid) await this.deps.treeKill(pid)
    } catch {
      // Ya no estaba.
    }
    try {
      session.pty.kill()
    } catch {
      // Ya cerrado.
    }
  }

  // ── Dictado ──

  private startRecording(): void {
    const session = this.session
    if (!session?.ready) return
    this.error = null
    this.pendingError = null
    // El cuadro tiene que estar vacío para que Espacio grabe.
    session.pty.write(KEY_CLEAR)
    this.setPhase('recording')
    this.flowTimer = this.after(this.t.tapDelayMs, () => {
      if (this.session === session && this.phase === 'recording') session.pty.write(KEY_SPACE)
    })
  }

  private stopRecording(): void {
    const session = this.session
    if (!session) return
    this.clearFlow()
    session.pty.write(KEY_SPACE)
    this.setPhase('transcribing')
    this.flowTimer = this.after(this.t.submitFallbackMs, () => this.submitFallback(session))
  }

  /** Sin hook tras parar (menos de tres palabras): se envía el cuadro. Si sigue sin llegar nada, sin texto. */
  private submitFallback(session: Session): void {
    if (this.session !== session || this.phase !== 'transcribing') return
    session.pty.write(KEY_ENTER)
    this.flowTimer = this.after(this.t.noTextMs, () => {
      if (this.session !== session || this.phase !== 'transcribing') return
      this.finish(session, this.pendingError ?? 'no-text')
    })
  }

  /** Lo que llega al hook (ya bloqueado). Solo cuenta mientras se dicta. */
  private onPrompt(text: string | null): void {
    const session = this.session
    if (!session) return
    if (this.phase !== 'recording' && this.phase !== 'transcribing') {
      // Nadie dictaba: se bloqueó igual; solo se vacía el cuadro.
      this.scheduleClear(session.gen, null)
      return
    }
    this.clearFlow()
    if (this.phase !== 'transcribing') this.setPhase('transcribing')
    if (text) this.deps.emitTranscript({ id: ++this.transcriptId, text })
    this.finish(session, text ? null : (this.pendingError ?? 'no-text'))
  }

  /** Vacía el cuadro y vuelve a `ready` (con `error`, si lo hay). */
  private finish(session: Session, error: DictationErrorCode | null): void {
    this.clearFlow()
    this.pendingError = null
    this.scheduleClear(session.gen, error)
  }

  /** Tras `clearDelayMs`, Ctrl+U y `ready` (si seguía en la misma sesión). Si estaba pendiente, se rehace. */
  private scheduleClear(gen: number, error: DictationErrorCode | null): void {
    this.flowTimer = this.after(this.t.clearDelayMs, () => {
      const session = this.session
      if (!session || session.gen !== gen) return
      session.pty.write(KEY_CLEAR)
      if (this.phase === 'transcribing' || this.phase === 'recording') {
        this.error = error
        this.setPhase('ready')
      } else if (error) {
        this.error = error
        this.emitState()
      }
      if (this.stale && this.phase === 'ready') this.restartNow()
    })
  }

  // ── Estado y temporizadores ──

  private setUnavailable(reason: DictationUnavailableReason): void {
    this.reason = reason
    this.error = null
    this.setPhase('unavailable')
  }

  private setPhase(phase: DictationPhase): void {
    this.phase = phase
    this.emitState()
  }

  private emitState(): void {
    try {
      this.deps.emitState(this.status())
    } catch (error) {
      console.error('[dictation] Error al avisar del estado:', error)
    }
  }

  private clearFlow(): void {
    if (this.flowTimer) this.cancelTimer(this.flowTimer)
    this.flowTimer = null
  }

  private after(ms: number, fn: () => void): NodeJS.Timeout {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      if (this.quietTimer === timer) this.quietTimer = null
      if (this.startTimer === timer) this.startTimer = null
      if (this.flowTimer === timer) this.flowTimer = null
      fn()
    }, ms)
    timer.unref?.()
    this.timers.add(timer)
    return timer
  }

  private cancelTimer(timer: NodeJS.Timeout): void {
    clearTimeout(timer)
    this.timers.delete(timer)
    if (this.quietTimer === timer) this.quietTimer = null
    if (this.startTimer === timer) this.startTimer = null
    if (this.flowTimer === timer) this.flowTimer = null
    if (this.restartTimer === timer) this.restartTimer = null
  }
}
