import { request } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MCP_SERVER_INSTRUCTIONS } from '@shared/agentLinks'
import { negotiateProtocolVersion, startMcpServer } from './mcpServer'
import type { McpServerHandle, McpToolProvider } from './mcpServer'
import { McpTokens } from './tokens'
import type { McpCaller } from './tokens'

interface Reply {
  status: number
  body: string
  headers: Record<string, string | string[] | undefined>
}

let tokens: McpTokens
let server: McpServerHandle
let tokenOn = ''
let tokenOff = ''
let clock = 0
const calls: { caller: McpCaller; name: string; args: unknown }[] = []
let lastSignal: AbortSignal | null = null

const tools: McpToolProvider = {
  async enabled(caller) {
    return caller.agentId === 'on'
  },
  async listTools(caller) {
    return caller.agentId === 'on' ? [{ name: 'agents', description: 'd', inputSchema: { type: 'object' } }] : []
  },
  async callTool(caller, name, args, signal) {
    calls.push({ caller, name, args })
    if (name === 'hang') {
      lastSignal = signal
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
      return { content: [{ type: 'text', text: 'aborted' }] }
    }
    if (name === 'boom') throw new Error('boom')
    return { content: [{ type: 'text', text: `${caller.agentId}:${name}` }] }
  }
}

function send(
  opts: { method?: string; path?: string; token?: string | null; host?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Host: opts.host ?? `127.0.0.1:${server.port}`,
      ...opts.headers
    }
    const token = opts.token === undefined ? tokenOn : opts.token
    if (token !== null) headers.Authorization = `Bearer ${token}`
    const req = request({ host: '127.0.0.1', port: server.port, method: opts.method ?? 'POST', path: opts.path ?? '/mcp', headers }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }))
    })
    req.on('error', reject)
    req.end(opts.body ?? '')
  })
}

const rpc = (method: string, params?: unknown, id: number | string = 1): string =>
  JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })

beforeEach(async () => {
  tokens = new McpTokens()
  tokenOn = tokens.issue('on')
  tokenOff = tokens.issue('off')
  calls.length = 0
  lastSignal = null
  clock = 1_000_000
  server = await startMcpServer({ tokens, tools, version: '9.9.9', callsPerMinute: 5, maxBodyBytes: 2048, now: () => clock })
})

afterEach(async () => {
  await server.close()
})

describe('mcpServer', () => {
  it('initialize: protocol, capabilities, serverInfo and instructions only when enabled', async () => {
    const on = await send({ body: rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {} }) })
    expect(on.status).toBe(200)
    expect(on.headers['content-type']).toBe('application/json')
    expect(on.headers['mcp-session-id']).toBeUndefined()
    expect(JSON.parse(on.body)).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'orquesta', version: '9.9.9' },
        instructions: MCP_SERVER_INSTRUCTIONS
      }
    })
    const off = await send({ token: tokenOff, body: rpc('initialize', { protocolVersion: '2025-11-25' }) })
    const result = JSON.parse(off.body).result
    expect(result.protocolVersion).toBe('2025-11-25')
    expect(result.instructions).toBeUndefined()
  })

  it('negotiates the newest known version for unknown ones', () => {
    expect(negotiateProtocolVersion('2026-07-28')).toBe('2025-11-25')
    expect(negotiateProtocolVersion(undefined)).toBe('2025-11-25')
    expect(negotiateProtocolVersion('2024-11-05')).toBe('2024-11-05')
  })

  it('server/discover and unknown methods: -32601', async () => {
    const r = await send({ body: rpc('server/discover', { protocolVersion: '2026-07-28' }, 'x') })
    expect(r.status).toBe(200)
    expect(JSON.parse(r.body)).toEqual({ jsonrpc: '2.0', id: 'x', error: { code: -32601, message: 'Method not found' } })
  })

  it('notifications: 202 empty', async () => {
    const r = await send({ body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })
    expect(r.status).toBe(202)
    expect(r.body).toBe('')
  })

  it('ping', async () => {
    const r = await send({ body: rpc('ping') })
    expect(JSON.parse(r.body).result).toEqual({})
  })

  it('tools/list depends on the token', async () => {
    const on = JSON.parse((await send({ body: rpc('tools/list') })).body)
    expect(on.result.tools.map((t: { name: string }) => t.name)).toEqual(['agents'])
    const off = JSON.parse((await send({ token: tokenOff, body: rpc('tools/list') })).body)
    expect(off.result.tools).toEqual([])
  })

  it('tools/call: identity from the token, args passed through', async () => {
    const r = await send({ body: rpc('tools/call', { name: 'agents', arguments: { id: 'abcd' } }) })
    expect(JSON.parse(r.body).result).toEqual({ content: [{ type: 'text', text: 'on:agents' }] })
    expect(calls[0]).toEqual({ caller: { agentId: 'on' }, name: 'agents', args: { id: 'abcd' } })
  })

  it('tools/call with bad params: -32602; a throwing tool: -32603', async () => {
    const bad = JSON.parse((await send({ body: rpc('tools/call', { arguments: {} }) })).body)
    expect(bad.error.code).toBe(-32602)
    const boom = JSON.parse((await send({ body: rpc('tools/call', { name: 'boom' }) })).body)
    expect(boom.error.code).toBe(-32603)
  })

  it('bad or missing token: 401 without a useful body', async () => {
    for (const token of ['wrong', null]) {
      const r = await send({ token, body: rpc('ping') })
      expect(r.status).toBe(401)
      expect(r.body).toBe('')
    }
    tokens.revoke('on')
    expect((await send({ body: rpc('ping') })).status).toBe(401)
  })

  it('Origin header or a foreign Host: 403', async () => {
    expect((await send({ headers: { Origin: 'http://evil.example' }, body: rpc('ping') })).status).toBe(403)
    expect((await send({ host: `evil.example:${server.port}`, body: rpc('ping') })).status).toBe(403)
    expect((await send({ host: '127.0.0.1:1', body: rpc('ping') })).status).toBe(403)
    expect((await send({ host: `localhost:${server.port}`, body: rpc('ping') })).status).toBe(200)
  })

  it('GET and others: 405; other paths: 404', async () => {
    const get = await send({ method: 'GET' })
    expect(get.status).toBe(405)
    expect(get.headers.allow).toBe('POST')
    expect((await send({ method: 'DELETE' })).status).toBe(405)
    expect((await send({ path: '/other', body: rpc('ping') })).status).toBe(404)
  })

  it('bad JSON: -32700; a batch: -32600', async () => {
    const bad = await send({ body: '{nope' })
    expect(bad.status).toBe(400)
    expect(JSON.parse(bad.body)).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    const batch = await send({ body: `[${rpc('ping')}]` })
    expect(batch.status).toBe(400)
    expect(JSON.parse(batch.body).error.code).toBe(-32600)
  })

  it('body too large: 413', async () => {
    const big = rpc('tools/call', { name: 'agents', arguments: { pad: 'x'.repeat(4096) } })
    expect((await send({ body: big })).status).toBe(413)
    expect(calls).toHaveLength(0)
  })

  it('rate limit per agent: 429, and the window moves on', async () => {
    for (let i = 0; i < 5; i++) expect((await send({ body: rpc('ping') })).status).toBe(200)
    const limited = await send({ body: rpc('ping') })
    expect(limited.status).toBe(429)
    // Otro agente tiene su propio cupo.
    expect((await send({ token: tokenOff, body: rpc('ping') })).status).toBe(200)
    clock += 60_001
    expect((await send({ body: rpc('ping') })).status).toBe(200)
  })

  it('aborts the call when the client closes the connection', async () => {
    await new Promise<void>((resolve, reject) => {
      const body = rpc('tools/call', { name: 'hang' })
      const req = request({
        host: '127.0.0.1',
        port: server.port,
        method: 'POST',
        path: '/mcp',
        headers: { Host: `127.0.0.1:${server.port}`, Authorization: `Bearer ${tokenOn}`, 'Content-Type': 'application/json' }
      })
      req.on('error', () => resolve())
      req.end(body)
      const started = Date.now()
      const poll = setInterval(() => {
        if (lastSignal) {
          clearInterval(poll)
          req.destroy()
        } else if (Date.now() - started > 5000) {
          clearInterval(poll)
          reject(new Error('the call never arrived'))
        }
      }, 10)
    })
    const signal = lastSignal as AbortSignal | null
    await new Promise<void>((resolve) => {
      if (signal?.aborted) resolve()
      else signal?.addEventListener('abort', () => resolve(), { once: true })
    })
    expect(signal?.aborted).toBe(true)
  })
})
