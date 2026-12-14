// Acciones de Foco sobre los servicios que ya existen: responder peticiones (`respondTo`), escribir al agente
// (`sendText`), reanudar, dormir, abrir su terminal. Foco no se va de la vista por ellas: lo que en el resto de la app
// abre la terminal (lanzar, reanudar) vuelve aquí.
import { useStore } from '@renderer/state/store'
import { useFocusStore } from '@renderer/state/focusStore'
import { terminalSource } from '@renderer/lib/terminalBus'
import { waitForState } from '@renderer/lib/waitFor'
import { agentKey, recordKey } from '@renderer/lib/machines'
import { nextInQueue, quoteOf, type FocusSubject } from '@renderer/lib/focus'

/** Cuánto se espera a que un agente recién lanzado o reanudado esté listo para recibir su primer mensaje. */
const READY_TIMEOUT_MS = 20_000
/** Silencio en su terminal que cuenta como «ya está esperando tu mensaje». */
const READY_QUIET_MS = 1200

export function titleOf(key: string | null): string {
  if (!key) return 'el agente'
  const state = useStore.getState()
  return (
    state.agents.find((a) => agentKey(a) === key)?.record.title ??
    state.history.find((r) => recordKey(r) === key)?.title ??
    'el agente'
  )
}

/** Hace `fn` y, si estabas en Foco, vuelve a Foco (lanzar o reanudar abren la terminal en el resto de la app). */
export async function stayInFocus<T>(fn: () => Promise<T>): Promise<T> {
  const was = useStore.getState().centerMode
  try {
    return await fn()
  } finally {
    if (was === 'focus') useStore.getState().setCenterMode('focus')
  }
}

/** Apunta algo resuelto desde Foco (sale arriba de la ficha y en «resueltos hoy»). */
export function noteOk(verb: string, subject: FocusSubject, address: string, text?: string): void {
  useFocusStore.getState().note({
    kind: 'ok',
    verb,
    name: subject.record.title,
    address,
    quote: text ? quoteOf(text) : null
  })
}

/** Un aviso en la línea de arriba de la ficha (no va a los resueltos). */
export function noteInfo(verb: string, name: string | null, after?: string): void {
  useFocusStore.getState().note({ kind: 'info', verb, name, after, address: null, quote: null })
}

/**
 * Tras resolver el de la ficha, entra el siguiente de la cola (o «Todo al día»). Con un borrador, antes pide
 * confirmar: el agente al que le escribes no cambia sin que lo digas.
 */
export function advance(queue: readonly string[], fromKey: string | null): void {
  const next = nextInQueue(queue, fromKey)
  const focus = useFocusStore.getState()
  focus.guard(() => useFocusStore.getState().pin(next, 'queue'), next ? titleOf(next) : 'la cola', titleOf(fromKey))
}

/**
 * Espera a que la terminal del agente se calme (ha pintado algo y lleva un momento sin pintar) o a que pase el tope.
 * Lo justo para que Claude Code tenga el prompt listo antes de teclearle.
 */
function terminalSettled(key: string): Promise<void> {
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | null = null
    const finish = (): void => {
      if (quiet !== null) clearTimeout(quiet)
      clearTimeout(cap)
      unsubscribe()
      resolve()
    }
    const cap = setTimeout(finish, READY_TIMEOUT_MS)
    const unsubscribe = terminalSource('agent', key).subscribe(() => {
      if (quiet !== null) clearTimeout(quiet)
      quiet = setTimeout(finish, READY_QUIET_MS)
    })
    // Si ya había pintado antes de suscribirse, basta con el silencio.
    quiet = setTimeout(finish, READY_QUIET_MS * 3)
  })
}

/** Teclea `text` al agente en cuanto esté en marcha y con el prompt listo. false si no llegó a estarlo. */
export async function sendWhenReady(key: string, text: string): Promise<boolean> {
  const running = await waitForState(
    useStore,
    (s) => s.agents.some((a) => agentKey(a) === key && a.runtime.status === 'running'),
    READY_TIMEOUT_MS
  )
  if (!running) return false
  await terminalSettled(key)
  return useStore.getState().sendText(key, text)
}

/** Reanuda un dormido o un cerrado de la sesión, sin salir de Foco. true si quedó en marcha. */
export async function resumeSubject(subject: FocusSubject): Promise<boolean> {
  const store = useStore.getState()
  await stayInFocus(async () => {
    // Uno cerrado en esta sesión pasa antes a la lista de dormidos (como «Quitar» en su panel).
    if (subject.runtime && subject.runtime.status !== 'running') await store.closeOrDismissAgent(subject.key)
    await useStore.getState().resumeAgent(subject.key)
  })
  return useStore.getState().agents.some((a) => agentKey(a) === subject.key && a.runtime.status === 'running')
}

/** «Abrir terminal»: baja a Terminales con ese agente (reanudándolo antes si está dormido). */
export async function openTerminal(subject: FocusSubject): Promise<void> {
  if (!subject.runtime || subject.runtime.status === 'closed' || subject.runtime.status === 'error') {
    if (!(await resumeSubject(subject))) return
  }
  useStore.getState().activateAgent(subject.key)
}

/** «Dormir»: cierra el agente (pide confirmar); queda en la lista de dormidos y se reanuda al escribirle. */
export async function sleepSubject(subject: FocusSubject): Promise<void> {
  if (subject.runtime?.status !== 'running') return
  await useStore.getState().closeOrDismissAgent(subject.key)
  const after = useStore.getState().agents.find((a) => agentKey(a) === subject.key)
  if (after && after.runtime.status !== 'running') {
    noteInfo('', subject.record.title, ' dormido; se reanuda al escribirle o desde Agentes')
  }
}
