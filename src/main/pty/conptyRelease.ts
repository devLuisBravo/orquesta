// Cierre de la consola (ConPTY) de un PTY de Windows cuyo proceso ya terminó solo.
//
// node-pty 1.1, al salir el proceso por su cuenta, cierra la salida pero no la consola: su `conhost.exe` (hijo del
// anfitrión, unos 10 MB y 120 handles) y el hilo que lee la salida (`ConoutConnection`, un `Worker`) se quedan vivos
// para siempre. `pty.kill()` ya no sirve: el lado nativo olvida la consola al ver salir el proceso, así que
// `ClosePseudoConsole` no llega a llamarse. Lo que sí la cierra es soltar nuestro extremo de la entrada: el
// `conhost.exe` sale al romperse su tubería de entrada.
//
// Al cerrar la consola, Windows termina los procesos que sigan conectados a ella. Por eso, antes de cerrarla se mira
// si queda algún descendiente vivo del proceso del PTY (un hijo que siguió en segundo plano): si lo hay, se espera y se
// vuelve a mirar más tarde. Nunca se mata nada que siga vivo.

import type { ProcInfo } from '../agents/processTree'
import { descendantsOf } from '../agents/processTree'

/** Lo que hace falta de un PTY de node-pty en Windows para cerrar su consola. */
export interface ConptyHandles {
  /** ¿El lado nativo ya vio salir el proceso? (antes de que node-pty emita `exit`, que espera 1 s a la salida). */
  exited(): boolean
  /** Suelta la entrada (el `conhost.exe` sale) y para el hilo de la salida. Nunca lanza. */
  release(): void
}

interface Destroyable {
  destroy(): void
}
interface Disposable {
  dispose(): void
}

function hasMethod<K extends string>(value: unknown, key: K): value is Record<K, () => void> {
  return typeof value === 'object' && value !== null && typeof (value as Record<string, unknown>)[key] === 'function'
}

/**
 * Los internos de node-pty 1.1 (`WindowsTerminal._agent`: `WindowsPtyAgent` con ConPTY) que cierran la consola; null
 * si no es ConPTY o la forma no es la esperada (otra versión de node-pty): entonces no se toca nada.
 */
export function conptyHandlesOf(pty: unknown): ConptyHandles | null {
  const agent = (pty as { _agent?: unknown } | null)?._agent as Record<string, unknown> | undefined
  if (!agent || agent['_useConpty'] !== true || agent['_useConptyDll'] === true) return null
  const input = agent['_inSocket']
  const output = agent['_conoutSocketWorker']
  if (!hasMethod(input, 'destroy') || !hasMethod(output, 'dispose')) return null
  return {
    exited: () => agent['_exitCode'] !== undefined,
    release: () => {
      try {
        ;(input as Destroyable).destroy()
      } catch {
        // Ya cerrada.
      }
      try {
        ;(output as Disposable).dispose()
      } catch {
        // Ya parado.
      }
    }
  }
}

/**
 * Primera comprobación tras el `exit`: bien fuera de la parada de un agente o un servidor, que lista procesos dos veces
 * con PowerShell (foto y `reapSurvivors`, unos 2 s cada una en un equipo cargado): así no compite con ella.
 */
export const CONPTY_FIRST_CHECK_MS = 10_000

/** Una lista de procesos sirve a todas las comprobaciones que coincidan en este margen (varias terminales a la vez). */
const SHARED_LIST_MS = 3_000

/**
 * `list` compartida: mientras una lista está en curso o tiene menos de `SHARED_LIST_MS`, se reutiliza en vez de lanzar
 * otro PowerShell.
 */
export function sharedProcessList(list: () => Promise<ProcInfo[]>, now: () => number = Date.now): () => Promise<ProcInfo[]> {
  let last: { at: number; result: Promise<ProcInfo[]> } | null = null
  return () => {
    if (last && now() - last.at < SHARED_LIST_MS) return last.result
    const result = list()
    const entry = { at: now(), result }
    last = entry
    // Si falla, la siguiente vuelve a probar.
    result.catch(() => {
      if (last === entry) last = null
    })
    return result
  }
}

/** Esperas entre comprobaciones mientras siga vivo alguno; la última se repite (una lista de procesos cada 30 min). */
export const CONPTY_RETRY_MS: readonly number[] = [15_000, 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000]

/** Margen para comparar la creación de los procesos con el arranque del PTY (relojes y redondeos). */
const CREATED_MARGIN_MS = 2_000

/**
 * Procesos que pueden seguir conectados a la consola del PTY (cuyo proceso ya salió), creados después de arrancarlo:
 * - sus descendientes vivos (por `ParentProcessId`);
 * - y los huérfanos: con el padre ya muerto (o con su PID en otro proceso más nuevo). Un `start /b` o un `cmd &` deja
 *   así un proceso en la consola: su padre intermedio salió y ya no se llega a él desde el PTY. Puede ser de otro
 *   programa; entonces solo se retrasa el cierre (en este equipo, casi ningún proceso queda huérfano).
 * Se descartan la raíz (ya no existe, o su PID es de otro proceso) y los `conhost.exe`, que no son clientes.
 */
export function survivorsOf(all: ProcInfo[], rootPid: number, spawnedAt: number): ProcInfo[] {
  const recent = (p: ProcInfo): boolean => {
    const created = Date.parse(p.created)
    return Number.isNaN(created) || created >= spawnedAt - CREATED_MARGIN_MS
  }
  const byPid = new Map(all.map((p) => [p.pid, p]))
  const orphan = (p: ProcInfo): boolean => {
    const parent = byPid.get(p.ppid)
    return !parent || (parent.created !== '' && p.created !== '' && parent.created > p.created)
  }
  const found = new Map<number, ProcInfo>()
  for (const p of descendantsOf(all, rootPid)) if (recent(p)) found.set(p.pid, p)
  // Un huérfano sin fecha (protegido, del sistema) no se puede situar: no cuenta.
  for (const p of all) if (p.pid !== p.ppid && p.created !== '' && recent(p) && orphan(p)) found.set(p.pid, p)
  found.delete(rootPid)
  return [...found.values()].filter((p) => p.name.toLowerCase() !== 'conhost.exe')
}

export interface ConptyReleaseDeps {
  /** Todos los procesos del sistema (`windowsProcessOps.list`). */
  listProcesses(): Promise<ProcInfo[]>
  /** Programa la siguiente comprobación (los tests la sustituyen). */
  schedule(run: () => void, ms: number): void
  firstCheckMs?: number
  retryMs?: readonly number[]
  maxAttempts?: number
  log?(message: string): void
}

/**
 * Cierra la consola en cuanto no quede vivo ninguno de los que podrían estar en ella (`survivorsOf`). Si no se pueden
 * listar los procesos, también espera (en la duda, no se cierra). Mientras tanto, vuelve a mirar cada vez más
 * espaciado, hasta `maxAttempts` (por defecto, sin tope); agotados, la deja como antes de este arreglo.
 */
export function releaseWhenUnused(
  handles: ConptyHandles,
  rootPid: number,
  spawnedAt: number,
  deps: ConptyReleaseDeps
): Promise<void> {
  const retries = deps.retryMs ?? CONPTY_RETRY_MS
  return new Promise<void>((resolve) => {
    const attempt = async (n: number): Promise<void> => {
      let survivors: ProcInfo[] | null
      try {
        survivors = survivorsOf(await deps.listProcesses(), rootPid, spawnedAt)
      } catch {
        survivors = null
      }
      if (survivors && survivors.length === 0) {
        handles.release()
        resolve()
        return
      }
      const wait = retries[Math.min(n, retries.length - 1)]
      if (wait === undefined || n + 1 >= (deps.maxAttempts ?? Number.POSITIVE_INFINITY)) {
        deps.log?.(`[pty] La consola del PID ${rootPid} se queda abierta: sigue vivo algún proceso suyo.`)
        resolve()
        return
      }
      if (survivors && n === 0) {
        const names = survivors.map((p) => `${p.name} (${p.pid})`).join(', ')
        deps.log?.(`[pty] La consola del PID ${rootPid} sigue abierta mientras vivan: ${names}.`)
      }
      deps.schedule(() => void attempt(n + 1), wait)
    }
    const first = deps.firstCheckMs ?? CONPTY_FIRST_CHECK_MS
    if (first > 0) deps.schedule(() => void attempt(0), first)
    else void attempt(0)
  })
}
