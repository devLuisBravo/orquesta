// Relé de Assist en el visor (`docs/rediseno/04-agentes-y-assist.md` §4.2): el anfitrión casa de Assist no conoce las
// otras máquinas; este visor sí (está conectado a ellas con ámbito `full`). Atiende solo una lista cerrada de
// operaciones (`RELAY_OPS`), validadas con zod, solo sobre las máquinas que su dueño marcó en ESTE visor («Assist puede
// usar esta ventana para…», `ClientPrefs.assistMachines`), y solo si lo pide un anfitrión marcado o el de esta máquina.
// Cada operación tiene su plazo (`ASSIST_RELAY_TIMEOUT_MS`). `list` y `read` salen de lo que el visor ya sabe; el resto
// va por los canales de siempre (`agent:deliver`, `agent:launch`, `agent:respond-request`…). Nunca elimina agentes,
// borra worktrees ni toca ajustes: esas operaciones no existen aquí.

import { basename } from 'node:path'
import { ASSIST_RELAY_TIMEOUT_MS, assistAnswerResponse } from '@shared/assist'
import type { RelayAgent, RelayList, RelayOp } from '@shared/assist'
import { RelayArgsSchemas, RelayRequestSchema } from '@shared/assistSchemas'
import { HOST_INVOKE } from '@shared/ipc'
import type { HostInvokeChannel, IpcResult } from '@shared/ipc'
import { LaunchRequestSchema } from '@shared/schemas'
import type { AgentInfo, LaunchRequest, Project, Space, SpacesState } from '@shared/types'
import { pickRepo } from '../mcp/policy'
import type { LinkRepo } from '../mcp/port'
import { spaceOf, spawnTitle } from '../host/agentLinks'

/** Lo que responde el visor (`relay-reply` sin `t` ni `id`). */
export interface RelayReply {
  ok: boolean
  value?: unknown
  error?: string
  /** No llega a esa máquina (no marcada o sin conexión): el anfitrión prueba con otro visor. */
  unreachable?: boolean
}

export interface McpRelayDeps {
  /** Máquinas marcadas en este visor. */
  marked(): readonly string[]
  /** Máquinas de este visor: id, nombre, si está conectada y si es la de esta ventana. */
  machines(): { machineId: string; name: string; online: boolean; isLocal: boolean }[]
  /** Agentes que el visor conoce de esa máquina (`AgentDirectory`). */
  agents(machineId: string): AgentInfo[]
  invoke(machineId: string, channel: HostInvokeChannel, args: readonly unknown[]): Promise<IpcResult<unknown>>
  /** Assist marcó como visto un agente de esa máquina: a la interfaz de este visor. */
  seen(machineId: string, agentId: string): void
  timeoutMs?: number
}

/** Agentes de una máquina en `list`, como mucho. */
const LIST_MAX_AGENTS = 100
/** Lo que cabe de sobra en un marco del visor (1 MB). */
const LIST_MAX_BYTES = 800 * 1024
const LAST_MESSAGE_MAX = 2000

class Unreachable extends Error {}

/**
 * Cerrar un agente puede tardar más que el plazo del relé (espera a que salga su proceso). Basta con que haya empezado:
 * se espera como mucho `ms` y, si sigue, se da por hecho (su error, si llega tarde, ya no tiene a quién decírselo).
 */
async function startedWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | null = null
  const late = promise.catch(() => undefined)
  try {
    await Promise.race([promise, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))])
  } finally {
    if (timer) clearTimeout(timer)
    void late
  }
}

/** La info de un agente sin lo pesado (subagentes, resumen) y con el último mensaje recortado. */
function trimInfo(info: AgentInfo, light: boolean): AgentInfo {
  const runtime = { ...info.runtime, subagents: [], summary: null }
  if (runtime.lastMessage && runtime.lastMessage.length > LAST_MESSAGE_MAX) {
    runtime.lastMessage = `${runtime.lastMessage.slice(0, LAST_MESSAGE_MAX - 1)}…`
  }
  if (light) {
    runtime.lastMessage = null
    delete runtime.turn
  }
  return { record: { ...info.record }, runtime }
}

export function createMcpRelay(deps: McpRelayDeps): (fromMachineId: string, raw: unknown) => Promise<RelayReply> {
  const timeoutMs = deps.timeoutMs ?? ASSIST_RELAY_TIMEOUT_MS

  const call = async (machineId: string, channel: HostInvokeChannel, args: readonly unknown[]): Promise<unknown> => {
    const result = await deps.invoke(machineId, channel, args)
    if (!result.ok) throw new Error(result.error)
    return result.value
  }

  /** Una máquina marcada y conectada, o `Unreachable`. */
  const usable = (machineId: string): { machineId: string; name: string } => {
    const machine = deps.machines().find((m) => m.machineId === machineId)
    if (!machine || !deps.marked().includes(machineId) || !machine.online) throw new Unreachable()
    return machine
  }

  const spacesOf = async (machineId: string): Promise<Space[]> =>
    ((await call(machineId, HOST_INVOKE.spacesList, [])) as SpacesState).spaces ?? []

  const relayAgent = (info: AgentInfo, spaces: readonly Space[], light: boolean): RelayAgent => {
    const space = spaceOf(spaces, info.record.projectPath)
    return {
      info: trimInfo(info, light),
      repoName: basename(info.record.projectPath.replace(/[\\/]+$/, '')) || info.record.projectPath,
      space: space ? { id: space.id, name: space.name } : null
    }
  }

  const list = async (from: string): Promise<RelayList> => {
    const marked = deps.marked()
    const out: RelayList = { machines: [], unreachable: [] }
    for (const machine of deps.machines()) {
      if (machine.machineId === from || !marked.includes(machine.machineId)) continue
      if (!machine.online) {
        out.unreachable.push(machine.name)
        continue
      }
      const spaces = await spacesOf(machine.machineId).catch(() => [] as Space[])
      const agents = deps
        .agents(machine.machineId)
        .filter((a) => a.record.kind !== 'assist')
        .slice(0, LIST_MAX_AGENTS)
      out.machines.push({
        machineId: machine.machineId,
        machine: machine.name,
        agents: agents.map((a) => relayAgent(a, spaces, false))
      })
    }
    // Si no cabe, sin lo más pesado de cada agente (el último mensaje y el resumen del turno).
    if (Buffer.byteLength(JSON.stringify(out)) > LIST_MAX_BYTES) {
      for (const m of out.machines) m.agents = m.agents.map((a) => ({ ...a, info: trimInfo(a.info, true) }))
    }
    return out
  }

  /** Los repos de esa máquina (de sus spaces), por nombre. */
  const reposOf = async (machineId: string): Promise<LinkRepo[]> => {
    const out: LinkRepo[] = []
    for (const space of await spacesOf(machineId)) {
      const projects = ((await call(machineId, HOST_INVOKE.spacesScan, [space.id]).catch(() => [])) as Project[]) ?? []
      for (const p of projects) out.push({ name: p.name, projectPath: p.path, space: { id: space.id, name: space.name } })
    }
    return out
  }

  const run = async (from: string, machineId: string, op: RelayOp, raw: unknown): Promise<unknown> => {
    if (op === 'list') return list(from)
    usable(machineId)
    switch (op) {
      case 'read': {
        const { agentId } = RelayArgsSchemas.read.parse(raw)
        const info = deps.agents(machineId).find((a) => a.record.id === agentId)
        if (!info || info.record.kind === 'assist') throw new Error('Ese agente no está en esa máquina.')
        return relayAgent(info, await spacesOf(machineId).catch(() => []), false)
      }
      case 'send': {
        const args = RelayArgsSchemas.send.parse(raw)
        return call(machineId, HOST_INVOKE.agentDeliver, [args.agentId, args.text])
      }
      case 'new': {
        const args = RelayArgsSchemas.new.parse(raw)
        const picked = pickRepo(await reposOf(machineId), args.repo, null)
        if ('error' in picked) throw new Error(`No encuentro el repo «${args.repo}» en esa máquina.`)
        const { title, autoTitle } = spawnTitle(args.name, args.task)
        const request: LaunchRequest = {
          projectPath: picked.ok.projectPath,
          title,
          kind: 'claude',
          worktree: args.worktree ?? false,
          initialPrompt: args.task,
          ...(autoTitle ? { autoTitle } : {}),
          ...(args.ai ? { provider: args.ai } : {}),
          ...(args.model ? { model: args.model } : {})
        }
        const info = (await call(machineId, HOST_INVOKE.agentLaunch, [LaunchRequestSchema.parse(request)])) as AgentInfo
        return { id: info.record.id, title: info.record.title }
      }
      case 'answer': {
        const args = RelayArgsSchemas.answer.parse(raw)
        const ok = await call(machineId, HOST_INVOKE.agentRespondRequest, [
          args.agentId,
          args.requestId,
          assistAnswerResponse(args.answer, args.option, args.text)
        ])
        if (ok !== true) throw new Error('Esa petición ya no está abierta.')
        return { ok: true }
      }
      case 'control': {
        const args = RelayArgsSchemas.control.parse(raw)
        const id = args.agentId
        const closing = Math.max(100, timeoutMs - 3000)
        if (args.action === 'sleep') await startedWithin(call(machineId, HOST_INVOKE.agentClose, [id]), closing)
        else if (args.action === 'resume') await call(machineId, HOST_INVOKE.agentResume, [id, 120, 32])
        else if (args.action === 'close') {
          const info = deps.agents(machineId).find((a) => a.record.id === id)
          // Archivar necesita el proceso ya cerrado: aquí sí se espera (como mucho el plazo del relé).
          if (info?.runtime.status === 'running') await call(machineId, HOST_INVOKE.agentClose, [id])
          await call(machineId, HOST_INVOKE.agentArchive, [id])
        } else if (args.action === 'seen') deps.seen(machineId, id)
        else {
          if (!args.name) throw new Error('Falta el nombre.')
          await call(machineId, HOST_INVOKE.agentRename, [id, args.name])
        }
        return { ok: true }
      }
    }
  }

  return async (fromMachineId, raw) => {
    const parsed = RelayRequestSchema.safeParse(raw)
    if (!parsed.success) return { ok: false, error: 'Petición del relé no válida.' }
    const { machineId, op, args } = parsed.data
    // Solo un anfitrión de confianza para este visor: el de esta ventana o uno que el dueño marcó.
    const origin = deps.machines().find((m) => m.machineId === fromMachineId)
    if (!origin || (!origin.isLocal && !deps.marked().includes(fromMachineId))) {
      return { ok: false, unreachable: true }
    }
    if (op !== 'list' && (machineId === '' || machineId === fromMachineId)) {
      return { ok: false, error: 'Esa operación es de la propia máquina.' }
    }
    let timer: NodeJS.Timeout | null = null
    try {
      const value = await Promise.race([
        run(fromMachineId, machineId, op, args),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Esa máquina no respondió a tiempo.')), timeoutMs)
        })
      ])
      return { ok: true, value }
    } catch (error) {
      if (error instanceof Unreachable) return { ok: false, unreachable: true }
      return { ok: false, error: error instanceof Error ? error.message.slice(0, 500) : 'Error inesperado' }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}
