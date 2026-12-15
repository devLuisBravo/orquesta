// Estado de la vista Foco: el agente de la ficha, la cola con «Más tarde», la caja (destinatario y borrador), el
// registro de lo resuelto hoy y las hojas laterales. Solo en memoria: se pierde al cerrar la app.
import { create } from 'zustand'
import type { ProjectRef } from '@renderer/lib/machines'
import type { TurnDigest } from '@shared/turn'
import { deferKey, draftBlocks, pruneLater, sameDay } from '@renderer/lib/focus'

/** Una línea del hilo: algo que hiciste desde Foco («Permitido a api-auth») o un aviso («pasa al final de la cola»). */
export interface FocusLogEntry {
  id: number
  /** `ok`: resuelto (va a «resueltos hoy»); `info`: solo un aviso en la línea de arriba de la ficha. */
  kind: 'ok' | 'info'
  /** El verbo antes del nombre: «Permitido a», «Lanzado». */
  verb: string
  /** Nombre del agente (en negrita); null si no hay. */
  name: string | null
  /** Lo que va tras el nombre («pasa al final de la cola»). */
  after?: string
  address: string | null
  quote: string | null
  at: number
}

/** A quién va la caja: el agente de la ficha, Assist o un agente nuevo en un repo. */
export type FocusTarget = { kind: 'card' } | { kind: 'assist' } | { kind: 'new'; project: ProjectRef }

export type FocusSheet = { kind: 'agent'; key: string } | { kind: 'repo'; project: ProjectRef } | { kind: 'assist' } | null

interface Confirm {
  text: string
  label: string
  run: () => void
}

export interface FocusState {
  /** Agente de la ficha (clave); null = el primero de la cola o, sin cola, «Todo al día». */
  currentKey: string | null
  /** Llegó de la cola o lo elegiste con «Para» (entonces la ficha dice «Fuera de la cola»). */
  origin: 'queue' | 'picked'
  /** Pasados a «Más tarde», en orden. */
  later: string[]
  target: FocusTarget
  draft: string
  /** Hay borrador y se quiso cambiar de destinatario: se pide confirmar. */
  confirm: Confirm | null
  pickerOpen: boolean
  /** La línea encima de la ficha («Enviado a…»): la última acción, hasta la siguiente. */
  sent: FocusLogEntry | null
  /** Lo resuelto hoy desde Foco, del más antiguo al más nuevo. */
  log: FocusLogEntry[]
  /** «Pediste» de cada agente: lo último que le mandaste desde Foco (o su encargo al lanzarlo). */
  asked: Record<string, string>
  /** Resumen del turno más fresco de cada agente mirado (`agent:turn`), por clave. */
  digests: Record<string, TurnDigest>
  sheet: FocusSheet
  foldOpen: boolean
  /** Para el parte de «Todo al día»: desde cuándo cuenta y qué pasó (terminados y errores de los agentes). */
  since: number
  finished: number
  failed: number

  setDraft(text: string): void
  /** Ejecuta `run` si no hay borrador; si lo hay, pide confirmar antes («Descartar y cambiar a …»). */
  guard(run: () => void, toLabel: string, fromLabel: string): void
  confirmYes(): void
  confirmNo(): void
  /** La ficha pasa a ese agente (sin mirar el borrador: úsalo dentro de `guard`). */
  pin(key: string | null, origin: 'queue' | 'picked'): void
  defer(key: string, pending: readonly string[]): void
  prune(pending: readonly string[]): void
  setTarget(target: FocusTarget): void
  setPickerOpen(open: boolean): void
  /** Apunta una acción: arriba de la ficha y, si es `ok`, en los resueltos de hoy. */
  note(entry: Omit<FocusLogEntry, 'id' | 'at'>): void
  rememberAsked(key: string, text: string): void
  setDigest(key: string, digest: TurnDigest): void
  setSheet(sheet: FocusSheet): void
  toggleFold(): void
  countTurn(kind: 'finished' | 'failed'): void
}

let nextId = 1

export const useFocusStore = create<FocusState>((set, get) => ({
  currentKey: null,
  origin: 'queue',
  later: [],
  target: { kind: 'card' },
  draft: '',
  confirm: null,
  pickerOpen: false,
  sent: null,
  log: [],
  asked: {},
  digests: {},
  sheet: null,
  foldOpen: false,
  since: Date.now(),
  finished: 0,
  failed: 0,

  setDraft: (draft) => set({ draft }),

  guard(run, toLabel, fromLabel) {
    if (!draftBlocks(get().draft)) {
      run()
      return
    }
    set({ confirm: { text: `Tienes un borrador para ${fromLabel}.`, label: `Descartar y cambiar a ${toLabel}`, run }, pickerOpen: false })
  },

  confirmYes() {
    const confirm = get().confirm
    if (!confirm) return
    set({ confirm: null, draft: '' })
    confirm.run()
  },

  confirmNo: () => set({ confirm: null }),

  pin: (key, origin) => set({ currentKey: key, origin, target: { kind: 'card' }, pickerOpen: false }),

  defer: (key, pending) => set((s) => ({ later: pruneLater(deferKey(s.later, key), [...pending, key]) })),

  prune: (pending) => {
    const later = pruneLater(get().later, pending)
    if (later !== get().later) set({ later })
  },

  setTarget: (target) => set({ target, pickerOpen: false }),

  setPickerOpen: (pickerOpen) => set({ pickerOpen }),

  note(entry) {
    const full: FocusLogEntry = { ...entry, id: nextId++, at: Date.now() }
    set((s) => {
      // «Resueltos hoy»: al cambiar de día se empieza de cero.
      const today = s.log.filter((e) => sameDay(e.at, full.at))
      return { sent: full, log: full.kind === 'ok' ? [...today, full] : today }
    })
  },

  rememberAsked: (key, text) => set((s) => ({ asked: { ...s.asked, [key]: text } })),

  setDigest: (key, digest) =>
    set((s) => {
      const prev = s.digests[key]
      const newer = !prev || digest.turn > prev.turn || (digest.turn === prev.turn && digest.rev > prev.rev)
      return newer ? { digests: { ...s.digests, [key]: digest } } : {}
    }),

  setSheet: (sheet) => set({ sheet }),

  toggleFold: () => set((s) => ({ foldOpen: !s.foldOpen })),

  countTurn: (kind) => set((s) => ({ [kind]: s[kind] + 1 }) as Pick<FocusState, typeof kind>)
}))
