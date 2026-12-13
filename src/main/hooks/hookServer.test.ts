import { request } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HookEventName } from '../agents/activity'
import { HookServer } from './hookServer'
import type { HookRequest } from './hookServer'

interface Received {
  kind: 'hook' | 'status' | 'url'
  event?: HookEventName | string
  agentId?: string
  request: HookRequest
}

interface Reply {
  status: number
  body: string
  headers: Record<string, string | string[] | undefined>
}

let server: HookServer
let received: Received[] = []
let port = 0
let throwInHandler = false

function send(
  opts: {
    method?: string
    path?: string
    headers?: Record<string, string>
    body?: string | Buffer
    host?: string
  } = {}
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${server.token}`,
      'Content-Type': 'application/json',
      ...opts.headers
    }
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: opts.method ?? 'POST',
        path: opts.path ?? '/hook/Stop',
        headers: { ...headers, ...(opts.host ? { Host: opts.host } : {}) }
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (c: string) => (body += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }))
      }
    )
    req.on('error', reject)
    req.end(opts.body ?? '{}')
  })
}

/** Espera a que el handler (que corre tras responder) haya recibido N eventos. */
async function waitFor(n: number): Promise<void> {
  for (let i = 0; i < 50 && received.length < n; i++) await new Promise((r) => setTimeout(r, 10))
}

beforeEach(async () => {
  received = []
  throwInHandler = false
  server = new HookServer({
    onHook: (event, request) => {
      if (throwInHandler) throw new Error('boom')
      received.push({ kind: 'hook', event, request })
    },
    onStatus: (request) => {
      if (throwInHandler) throw new Error('boom')
      received.push({ kind: 'status', request })
    },
    onUrlHook: (agentId, event, request) => {
      if (throwInHandler) throw new Error('boom')
      received.push({ kind: 'url', agentId, event, request })
    }
  })
  port = await server.start()
})

afterEach(async () => {
  await server.stop()
})

describe('HookServer', () => {
  it('token de 32 bytes aleatorios (64 hex) distinto en cada arranque; solo 127.0.0.1', async () => {
    const other = new HookServer({ onHook: () => undefined, onStatus: () => undefined })
    expect(server.token).toMatch(/^[0-9a-f]{64}$/)
    expect(other.token).not.toBe(server.token)
    expect(port).toBeGreaterThan(0)
  })

  it('hook válido: 204 vacío, evento por la ruta, cabecera de agente y cuerpo JSON', async () => {
    const reply = await send({
      path: '/hook/PermissionRequest',
      headers: { 'X-Orquesta-Agent': 'aaaaaaaa-2222-4333-8444-555555555555' },
      body: JSON.stringify({ session_id: 's', tool_name: 'Bash' })
    })
    expect(reply.status).toBe(204)
    expect(reply.body).toBe('')
    await waitFor(1)
    expect(received).toEqual([
      {
        kind: 'hook',
        event: 'PermissionRequest',
        request: { agentHeader: 'aaaaaaaa-2222-4333-8444-555555555555', body: { session_id: 's', tool_name: 'Bash' } }
      }
    ])
  })

  it('/status llega a onStatus; la query se ignora', async () => {
    const reply = await send({ path: '/status?x=1', body: '{"model":{"display_name":"Opus"}}' })
    expect(reply.status).toBe(204)
    await waitFor(1)
    expect(received[0]?.kind).toBe('status')
    expect(received[0]?.request.body).toEqual({ model: { display_name: 'Opus' } })
  })

  it.each([
    ['sin token', { headers: { Authorization: '' } }],
    ['token incorrecto', { headers: { Authorization: 'Bearer nope' } }],
    ['token sin Bearer', { headers: { Authorization: 'x' } }],
    ['método GET', { method: 'GET', body: '' }],
    ['método PUT', { method: 'PUT' }],
    ['Host de otro dominio (DNS rebinding)', { host: 'evil.example:80' }],
    ['Host localhost', { host: 'localhost' }],
    ['ruta desconocida', { path: '/otra' }],
    ['evento desconocido', { path: '/hook/SessionStart' }],
    ['evento con barra extra', { path: '/hook/Stop/x' }]
  ])('%s: 204 vacío y se ignora', async (_name, opts) => {
    const reply = await send(opts as Parameters<typeof send>[0])
    expect(reply.status).toBe(204)
    expect(reply.body).toBe('')
    await new Promise((r) => setTimeout(r, 30))
    expect(received).toEqual([])
  })

  it('cuerpo que no es JSON: 204 y el evento llega con body null', async () => {
    const reply = await send({ body: 'esto no es json' })
    expect(reply.status).toBe(204)
    await waitFor(1)
    expect(received[0]).toMatchObject({ kind: 'hook', event: 'Stop', request: { body: null, agentHeader: null } })
  })

  it('cuerpo de más de 1 MB: 204 y el evento se conoce por la ruta (body null)', async () => {
    const big = JSON.stringify({ tool_response: 'x'.repeat(1024 * 1024 + 10) })
    const reply = await send({ path: '/hook/PostToolUse', body: big })
    expect(reply.status).toBe(204)
    expect(reply.body).toBe('')
    await waitFor(1)
    expect(received[0]).toMatchObject({ kind: 'hook', event: 'PostToolUse', request: { body: null } })
  })

  it('un handler que lanza no rompe nada: 204 y el servidor sigue atendiendo', async () => {
    throwInHandler = true
    expect((await send()).status).toBe(204)
    throwInHandler = false
    expect((await send()).status).toBe(204)
    await waitFor(1)
    expect(received).toHaveLength(1)
  })

  it('sin onHeldHook, PermissionRequest no se retiene ni devuelve JSON: 204 sin Content-Type', async () => {
    const reply = await send({ path: '/hook/PermissionRequest' })
    expect(reply.headers['content-type']).toBeUndefined()
    expect(reply.headers['content-length'] ?? '0').toBe('0')
  })
})

describe('HookServer: PermissionRequest retenido', () => {
  interface HeldCall {
    event: HookEventName
    request: HookRequest
    signal: AbortSignal
    resolve(reply: object | null): void
    reject(error: unknown): void
  }
  let held: HeldCall[] = []
  let onHookCalls: HookEventName[] = []

  async function startHolding(timeouts: ConstructorParameters<typeof HookServer>[1] = {}): Promise<void> {
    await server.stop()
    held = []
    onHookCalls = []
    server = new HookServer(
      {
        onHook: (event) => onHookCalls.push(event),
        onStatus: () => undefined,
        onHeldHook: (event, request, signal) =>
          new Promise<object | null>((resolve, reject) => held.push({ event, request, signal, resolve, reject }))
      },
      timeouts
    )
    port = await server.start()
  }

  async function waitHeld(n: number): Promise<void> {
    for (let i = 0; i < 100 && held.length < n; i++) await new Promise((r) => setTimeout(r, 10))
  }

  const DECISION = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }

  it('devuelve la respuesta del usuario como JSON (200) cuando el handler contesta', async () => {
    await startHolding()
    const pending = send({ path: '/hook/PermissionRequest', headers: { 'X-Orquesta-Agent': 'a' }, body: '{"tool_name":"Write"}' })
    await waitHeld(1)
    expect(held[0]).toMatchObject({ event: 'PermissionRequest', request: { agentHeader: 'a', body: { tool_name: 'Write' } } })
    expect(server.heldCount).toBe(1)
    held[0]?.resolve(DECISION)
    const reply = await pending
    expect(reply.status).toBe(200)
    expect(reply.headers['content-type']).toBe('application/json')
    expect(JSON.parse(reply.body)).toEqual(DECISION)
    expect(server.heldCount).toBe(0)
    expect(onHookCalls).toEqual([])
  })

  it('null o un error del handler: 204 vacío (decide la terminal)', async () => {
    await startHolding()
    const a = send({ path: '/hook/PermissionRequest' })
    const b = send({ path: '/hook/PermissionRequest' })
    await waitHeld(2)
    held[0]?.resolve(null)
    held[1]?.reject(new Error('boom'))
    for (const reply of await Promise.all([a, b])) {
      expect(reply.status).toBe(204)
      expect(reply.body).toBe('')
    }
  })

  it('los demás eventos siguen con 204 al momento por onHook', async () => {
    await startHolding()
    const reply = await send({ path: '/hook/Notification' })
    expect(reply.status).toBe(204)
    await new Promise((r) => setTimeout(r, 20))
    expect(onHookCalls).toEqual(['Notification'])
    expect(held).toEqual([])
  })

  it('si Claude cierra la conexión antes de responder, se aborta la señal', async () => {
    await startHolding()
    const req = request({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/hook/PermissionRequest',
      headers: { Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json' }
    })
    req.on('error', () => undefined)
    req.end('{}')
    await waitHeld(1)
    const signal = held[0]?.signal as AbortSignal
    expect(signal.aborted).toBe(false)
    const aborted = new Promise<void>((r) => signal.addEventListener('abort', () => r()))
    req.destroy()
    await aborted
    expect(signal.aborted).toBe(true)
    expect(server.heldCount).toBe(0)
    // Responder después no rompe nada.
    held[0]?.resolve(DECISION)
  })

  it('stop(): 204 a todo lo retenido y cierra', async () => {
    await startHolding()
    const pending = send({ path: '/hook/PermissionRequest' })
    await waitHeld(1)
    await server.stop()
    const reply = await pending
    expect(reply.status).toBe(204)
    expect(held[0]?.signal.aborted).toBe(false)
  })

  it('los plazos de Node (request, headers, keep-alive) no cortan una respuesta retenida', async () => {
    await startHolding({ timeouts: { request: 200, headers: 100, keepAlive: 100, checkInterval: 25 } })
    // Control: con estos plazos, una petición cuyo cuerpo no termina de llegar sí se corta.
    const slow = request({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/hook/PermissionRequest',
      headers: { Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json', 'Content-Length': '100' }
    })
    const cut = new Promise<boolean>((resolve) => {
      slow.on('error', () => resolve(true))
      slow.on('response', (res) => resolve(res.statusCode === 408))
      setTimeout(() => resolve(false), 1500)
    })
    slow.write('{')
    const pending = send({ path: '/hook/PermissionRequest' })
    await waitHeld(1)
    expect(await cut).toBe(true)
    await new Promise((r) => setTimeout(r, 300))
    expect(held[0]?.signal.aborted).toBe(false)
    held[0]?.resolve(DECISION)
    const reply = await pending
    expect(reply.status).toBe(200)
    expect(JSON.parse(reply.body)).toEqual(DECISION)
  })
})

describe('hooks con el token en la URL (Grok)', () => {
  const AGENT = 'aaaaaaaa-2222-4333-8444-555555555555'
  const urlPath = (token: string, event = 'Stop', agent = AGENT): string => `/hook/${token}/${agent}/${event}`

  it('token bueno: 204 vacío al momento y el handler recibe agente, evento y cuerpo', async () => {
    const reply = await send({ path: urlPath(server.token, 'UserPromptSubmit'), headers: { Authorization: '' }, body: '{"prompt":"hola"}' })
    expect(reply.status).toBe(204)
    expect(reply.body).toBe('')
    await waitFor(1)
    expect(received).toEqual([
      { kind: 'url', agentId: AGENT, event: 'UserPromptSubmit', request: { agentHeader: AGENT, body: { prompt: 'hola' } } }
    ])
  })

  it('token malo, otro host o GET: 403 sin cuerpo y nada llega al handler', async () => {
    for (const opts of [
      { path: urlPath('otro-token') },
      { path: urlPath(`${server.token}x`) },
      { path: urlPath(server.token), host: `localhost:${port}` },
      { path: urlPath(server.token), method: 'GET' }
    ]) {
      const reply = await send(opts)
      expect(reply.status).toBe(403)
      expect(reply.body).toBe('')
    }
    await new Promise((r) => setTimeout(r, 30))
    expect(received).toEqual([])
  })

  it('agente que no es un UUID o evento con caracteres raros: no es esta ruta (204 vacío, nada)', async () => {
    expect((await send({ path: urlPath(server.token, 'Stop', 'no-es-uuid') })).status).toBe(204)
    expect((await send({ path: urlPath(server.token, 'Sto-p') })).status).toBe(204)
    await new Promise((r) => setTimeout(r, 30))
    expect(received).toEqual([])
  })

  it('cuerpo que no es JSON: body null; un handler que falla no rompe la respuesta', async () => {
    expect((await send({ path: urlPath(server.token), body: 'no json' })).status).toBe(204)
    await waitFor(1)
    expect(received[0]?.request.body).toBeNull()
    throwInHandler = true
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect((await send({ path: urlPath(server.token) })).status).toBe(204)
    logged.mockRestore()
  })
})
