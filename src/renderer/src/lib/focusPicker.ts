// Selector «Para» de Foco (Ctrl+K): Assist arriba (aún no disponible) y, debajo, máquina › space › repo › agente, con
// «Nuevo agente en <repo>…» al final de cada repo. Lógica pura: filas según lo buscado.
import type { MachineIconId } from '@shared/types'
import { normalizePath } from './paths'
import { normalizeText, SHAPE_ORDER, type FocusShape } from './focus'

export interface PickerAgent {
  key: string
  machineId: string
  projectPath: string
  title: string
  shape: FocusShape
  /** Qué pide o qué hace, en una línea. */
  what: string
}

export interface PickerRepo {
  machineId: string
  path: string
  /** Nombre del repo (última parte de la ruta). */
  name: string
  /** Space al que pertenece; null si a ninguno. */
  space: string | null
}

export interface PickerMachine {
  machineId: string
  name: string
  isLocal: boolean
  /** Icono de la máquina (`MachineInfo.icon`); opcional en los tests. */
  icon?: MachineIconId
}

export type PickerRow =
  | { type: 'assist' }
  | { type: 'machine'; machine: PickerMachine; count: number }
  | { type: 'repo'; repo: PickerRepo }
  | { type: 'agent'; agent: PickerAgent }
  | { type: 'new'; repo: PickerRepo }

/** Filas que se eligen (con el teclado o el ratón): Assist, agentes y «Nuevo agente». */
export type SelectableRow = Extract<PickerRow, { type: 'assist' | 'agent' | 'new' }>

export function isSelectable(row: PickerRow): row is SelectableRow {
  return row.type === 'assist' || row.type === 'agent' || row.type === 'new'
}

export interface PickerInput {
  query: string
  agents: readonly PickerAgent[]
  repos: readonly PickerRepo[]
  /** En orden: la de esta ventana primero. Con una sola no hay cabeceras de máquina. */
  machines: readonly PickerMachine[]
  windowsOf(machineId: string): boolean
}

const ASSIST_WORDS = ['assist', 'asistente', 'lenguaje natural']

/**
 * Las filas del selector. Sin búsqueda, todo. Con búsqueda: Assist si coincide; un repo entero (con todos sus
 * agentes) si coincide su máquina, su space o su nombre; si no, solo los agentes cuyo nombre coincide (y el repo como
 * cabecera). Repos ordenados por máquina, space y nombre; agentes por estado (lo urgente arriba) y nombre.
 */
export function pickerRows(input: PickerInput): PickerRow[] {
  const query = normalizeText(input.query.trim())
  const matches = (text: string | null): boolean => text !== null && normalizeText(text).includes(query)
  const rows: PickerRow[] = []
  if (!query || ASSIST_WORDS.some((w) => w.startsWith(query) || w.includes(query))) rows.push({ type: 'assist' })

  const keyOf = (machineId: string, path: string): string =>
    `${machineId}|${normalizePath(path, input.windowsOf(machineId))}`
  const repos = new Map<string, PickerRepo>()
  for (const repo of input.repos) {
    const key = keyOf(repo.machineId, repo.path)
    if (!repos.has(key)) repos.set(key, repo)
  }
  const agentsByRepo = new Map<string, PickerAgent[]>()
  for (const agent of input.agents) {
    const key = keyOf(agent.machineId, agent.projectPath)
    const list = agentsByRepo.get(key)
    if (list) list.push(agent)
    else agentsByRepo.set(key, [agent])
  }

  const showMachines = input.machines.length > 1
  for (const machine of input.machines) {
    const own = [...repos.entries()]
      .filter(([, r]) => r.machineId === machine.machineId)
      .sort(([, a], [, b]) => (a.space ?? '￿').localeCompare(b.space ?? '￿') || a.name.localeCompare(b.name))
    const block: PickerRow[] = []
    let count = 0
    for (const [key, repo] of own) {
      const all = (agentsByRepo.get(key) ?? [])
        .slice()
        .sort((a, b) => SHAPE_ORDER[a.shape] - SHAPE_ORDER[b.shape] || a.title.localeCompare(b.title))
      count += all.length
      const hitRepo = !query || matches(machine.name) || matches(repo.space) || matches(repo.name)
      const agents = hitRepo ? all : all.filter((a) => matches(a.title))
      if (!hitRepo && agents.length === 0) continue
      block.push({ type: 'repo', repo })
      for (const agent of agents) block.push({ type: 'agent', agent })
      block.push({ type: 'new', repo })
    }
    if (block.length === 0) continue
    if (showMachines) rows.push({ type: 'machine', machine, count })
    rows.push(...block)
  }
  return rows
}

/** Índice de la fila elegible tras moverse `delta` (sin dar la vuelta). */
export function stepPicker(count: number, index: number, delta: number): number {
  if (count === 0) return 0
  return Math.max(0, Math.min(count - 1, index + delta))
}
