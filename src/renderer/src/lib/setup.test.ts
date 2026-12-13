import { describe, expect, it } from 'vitest'
import type { SetupTaskInfo } from '@shared/types'
import {
  dropOrphanLogins,
  findLoginUrl,
  isLoginUrl,
  loginTaskKey,
  setupStatusText,
  setupTaskKey,
  setupTaskLabel,
  upsertTask
} from './setup'

const install: SetupTaskInfo = { id: 'i1', task: 'install-claude', status: 'running', exitCode: null }
const loginA: SetupTaskInfo = { id: 'a1', task: 'login', status: 'running', exitCode: null, accountId: 'A' }
const loginB: SetupTaskInfo = { id: 'b1', task: 'login', status: 'running', exitCode: null, accountId: 'B' }

describe('claves de las tareas', () => {
  it('instalar va sola; cada inicio de sesión, por cuenta', () => {
    expect(setupTaskKey(install)).toBe('install-claude')
    expect(setupTaskKey(loginA)).toBe('login:A')
    expect(loginTaskKey('B')).toBe('login:B')
    expect(setupTaskKey({ task: 'login' })).toBe('login')
  })

  it('etiqueta con el nombre de la cuenta', () => {
    expect(setupTaskLabel(loginA, 'Trabajo')).toBe('Iniciar sesión en Claude · Trabajo')
    expect(setupTaskLabel(loginA, null)).toBe('Iniciar sesión en Claude')
    expect(setupTaskLabel(install, 'Trabajo')).toBe('Instalar Claude Code')
    expect(setupTaskLabel(loginA, 'Trabajo', 'grok')).toBe('Iniciar sesión en Grok · Trabajo')
  })

  it('estado', () => {
    expect(setupStatusText(install)).toBe('en curso')
    expect(setupStatusText({ status: 'exited', exitCode: 0 })).toBe('terminado')
    expect(setupStatusText({ status: 'exited', exitCode: 2 })).toBe('terminó con código 2')
  })
})

describe('upsertTask', () => {
  it('el inicio de sesión de una cuenta no pisa el de otra', () => {
    const tasks = upsertTask(upsertTask(upsertTask({}, install), loginA), loginB)
    expect(Object.keys(tasks).sort()).toEqual(['install-claude', 'login:A', 'login:B'])
  })

  it('no retrocede de terminada a en curso en la misma tarea', () => {
    const exited = { ...loginA, status: 'exited' as const, exitCode: 0 }
    const tasks = upsertTask({}, exited)
    expect(upsertTask(tasks, loginA)).toBe(tasks)
    // Una tarea nueva de la misma cuenta sí la sustituye.
    expect(upsertTask(tasks, { ...loginA, id: 'a2' })['login:A']?.id).toBe('a2')
  })

  it('sin cambios devuelve el mismo objeto', () => {
    const tasks = upsertTask({}, loginA)
    expect(upsertTask(tasks, { ...loginA })).toBe(tasks)
  })
})

describe('dropOrphanLogins', () => {
  it('quita los inicios de sesión de cuentas que ya no existen', () => {
    const tasks = upsertTask(upsertTask(upsertTask({}, install), loginA), loginB)
    expect(Object.keys(dropOrphanLogins(tasks, new Set(['A'])))).toEqual(['install-claude', 'login:A'])
    expect(dropOrphanLogins(tasks, new Set(['A', 'B']))).toBe(tasks)
  })
})

describe('URL del inicio de sesión de otra máquina', () => {
  const URL_OK = 'https://claude.ai/oauth/authorize?code=true&client_id=abc&redirect_uri=https%3A%2F%2Fconsole.anthropic.com%2Foauth%2Fcode%2Fcallback&state=xyz'

  it('solo https y de Claude o Anthropic', () => {
    expect(isLoginUrl(URL_OK)).toBe(true)
    expect(isLoginUrl('https://console.anthropic.com/oauth/authorize?x=1')).toBe(true)
    expect(isLoginUrl('https://platform.claude.com/oauth')).toBe(true)
    expect(isLoginUrl('http://claude.ai/oauth/authorize')).toBe(false)
    expect(isLoginUrl('https://claude.ai.malo.com/oauth')).toBe(false)
    expect(isLoginUrl('https://notclaude.ai/x')).toBe(false)
    expect(isLoginUrl('https://user:pass@claude.ai/x')).toBe(false)
    expect(isLoginUrl('javascript:alert(1)')).toBe(false)
    expect(isLoginUrl('no es una url')).toBe(false)
  })

  it('cada proveedor, sus dominios (los del contrato)', () => {
    expect(isLoginUrl('https://accounts.x.ai/device', 'grok')).toBe(true)
    expect(isLoginUrl('https://auth.x.ai/oauth', 'grok')).toBe(true)
    expect(isLoginUrl('https://accounts.x.ai/device')).toBe(false)
    expect(isLoginUrl(URL_OK, 'grok')).toBe(false)
    expect(findLoginUrl('Open https://accounts.x.ai/device?code=AB-12 and enter', 'grok')).toBe(
      'https://accounts.x.ai/device?code=AB-12'
    )
  })

  it('la encuentra en el texto, con colores y puntuación detrás', () => {
    const out = `\x1b[1mBrowser didn't open?\x1b[22m Use the url below to sign in:\r\n\r\n\x1b[36m${URL_OK}\x1b[39m.\r\n\r\nPaste code here if prompted > `
    expect(findLoginUrl(out)).toBe(URL_OK)
  })

  it('en un enlace OSC 8', () => {
    expect(findLoginUrl(`\x1b]8;;${URL_OK}\x07Iniciar sesión\x1b]8;;\x07`)).toBe(URL_OK)
  })

  it('une una URL que la terminal partió en varias líneas', () => {
    const wrapped = `${URL_OK.slice(0, 60)}\r\n${URL_OK.slice(60, 120)}\r\n${URL_OK.slice(120)}\r\n\r\nPaste code here if prompted >`
    expect(findLoginUrl(wrapped)).toBe(URL_OK)
  })

  it('nada si no hay o si es de otro sitio; la última si hay varias', () => {
    expect(findLoginUrl('Opening browser…')).toBeNull()
    expect(findLoginUrl('visit https://malo.example.com/oauth to continue')).toBeNull()
    expect(findLoginUrl(`https://claude.ai/primera\nOtra vez:\n${URL_OK}\n`)).toBe(URL_OK)
  })
})
