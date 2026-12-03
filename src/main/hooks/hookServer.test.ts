import { request } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HookEventName } from '../agents/activity'
import { HookServer } from './hookServer'
import type { HookRequest } from './hookServer'

interface Received {
  kind: 'hook' | 'status'
  event?: HookEventName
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

  it('nunca devuelve JSON ni decisiones: sin Content-Type en la respuesta', async () => {
    const reply = await send({ path: '/hook/PermissionRequest' })
    expect(reply.headers['content-type']).toBeUndefined()
    expect(reply.headers['content-length'] ?? '0').toBe('0')
  })
})
