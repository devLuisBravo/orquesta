import { request } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { DictationHookServer, dictationHookReply, promptOf } from './dictationHook'
import { DICTATION_HOOK_PATH } from './dictationSettings'

describe('dictationHookReply', () => {
  it('bloquea y deja el prompt fuera del mensaje', () => {
    expect(dictationHookReply()).toEqual({
      decision: 'block',
      reason: expect.any(String),
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true }
    })
  })
})

describe('promptOf', () => {
  it('el prompt recortado; nada si no hay o está vacío', () => {
    expect(promptOf({ prompt: '  hola mundo \n' })).toBe('hola mundo')
    expect(promptOf({ prompt: '   ' })).toBeNull()
    expect(promptOf({ prompt: 3 })).toBeNull()
    expect(promptOf(null)).toBeNull()
    expect(promptOf('hola')).toBeNull()
  })
})

interface Reply {
  status: number
  body: string
}

function post(port: number, options: { path?: string; auth?: string; host?: string; method?: string; body?: string }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (options.auth !== undefined) headers['Authorization'] = options.auth
    if (options.host !== undefined) headers['Host'] = options.host
    const req = request(
      { host: '127.0.0.1', port, method: options.method ?? 'POST', path: options.path ?? DICTATION_HOOK_PATH, headers },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (c: string) => (body += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      }
    )
    req.on('error', reject)
    req.end(options.body ?? '')
  })
}

describe('DictationHookServer', () => {
  let server: DictationHookServer | null = null
  afterEach(async () => {
    await server?.stop()
    server = null
  })

  async function start(): Promise<{ port: number; prompts: (string | null)[] }> {
    const prompts: (string | null)[] = []
    server = new DictationHookServer((text) => prompts.push(text), { token: 'tok' })
    const port = await server.start()
    return { port, prompts }
  }

  it('con el token, bloquea siempre y entrega el texto', async () => {
    const { port, prompts } = await start()
    const reply = await post(port, { auth: 'Bearer tok', body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'hola' }) })
    expect(reply.status).toBe(200)
    expect(JSON.parse(reply.body)).toEqual(dictationHookReply())
    expect(prompts).toEqual(['hola'])
  })

  it('un cuerpo que no es JSON también se bloquea (sin texto)', async () => {
    const { port, prompts } = await start()
    const reply = await post(port, { auth: 'Bearer tok', body: 'no es json' })
    expect(JSON.parse(reply.body)).toMatchObject({ decision: 'block' })
    expect(prompts).toEqual([null])
  })

  it('sin token, con otro, otra ruta, otro Host u otro método: 403 sin cuerpo y nada entregado', async () => {
    const { port, prompts } = await start()
    const body = JSON.stringify({ prompt: 'hola' })
    for (const options of [
      { body },
      { auth: 'Bearer otro', body },
      { auth: 'Bearer tok', path: '/hook/UserPromptSubmit', body },
      { auth: 'Bearer tok', host: `localhost:${port}`, body },
      { auth: 'Bearer tok', method: 'PUT', body }
    ]) {
      const reply = await post(port, options)
      expect(reply).toEqual({ status: 403, body: '' })
    }
    expect(prompts).toEqual([])
  })

  it('stop cierra el puerto (Claude Code lo trata como fallo y, con onFailure, bloquea)', async () => {
    const { port } = await start()
    await server?.stop()
    await expect(post(port, { auth: 'Bearer tok' })).rejects.toThrow()
  })
})
