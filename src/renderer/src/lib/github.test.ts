import { describe, expect, it } from 'vitest'
import type { GithubStatus } from '@shared/github'
import type { SetupTaskInfo } from '@shared/types'
import {
  activeDevice,
  ENV_NOTE,
  githubView,
  isOutdatedError,
  showTaskTerminal,
  taskFailed,
  UNVERIFIED_NOTE,
  type GithubViewInput
} from './github'

const base: GithubViewInput = { status: null, loadError: null, offline: false, installing: false, loggingIn: false }
const status = (patch: Partial<GithubStatus>): GithubStatus => ({
  installed: true,
  version: '2.106.1',
  loggedIn: false,
  host: 'github.com',
  ...patch
})
const task = (patch: Partial<SetupTaskInfo>): SetupTaskInfo => ({
  id: 't1',
  task: 'gh-login',
  status: 'running',
  exitCode: null,
  ...patch
})

describe('githubView', () => {
  it('mientras se comprueba, sin botón', () => {
    expect(githubView(base)).toMatchObject({ text: 'Comprobando…', tone: 'pending', button: null, connected: false })
  })

  it('sin gh o sin sesión: «Conectar GitHub»', () => {
    const missing = githubView({ ...base, status: status({ installed: false, problem: 'not-installed' }) })
    expect(missing).toMatchObject({ text: 'Sin conectar', button: 'connect', connected: false })
    expect(githubView({ ...base, status: status({ problem: 'not-logged-in' }) })).toMatchObject({ button: 'connect' })
  })

  it('con sesión: «Conectado como @cuenta», sin botones (no se ofrece cerrar sesión)', () => {
    const view = githubView({ ...base, status: status({ loggedIn: true, login: 'ana', source: 'keyring' }) })
    expect(view).toEqual({
      text: 'Conectado como @ana',
      tone: 'ok',
      note: null,
      button: null,
      busy: null,
      connected: true
    })
  })

  it('sin comprobar: conectado, con el aviso discreto', () => {
    const view = githubView({ ...base, status: status({ loggedIn: true, login: 'ana', problem: 'unverified' }) })
    expect(view).toMatchObject({ text: 'Conectado como @ana', connected: true, note: UNVERIFIED_NOTE, button: null })
  })

  it('por variable de entorno: conectado, sin iniciar sesión; caducada, tampoco se ofrece', () => {
    expect(githubView({ ...base, status: status({ loggedIn: true, login: 'ana', source: 'env' }) })).toMatchObject({
      connected: true,
      note: ENV_NOTE,
      button: null
    })
    expect(
      githubView({ ...base, status: status({ login: 'ana', source: 'env', problem: 'session-invalid' }) })
    ).toMatchObject({ text: 'Sesión caducada', note: ENV_NOTE, button: null })
  })

  it('sesión caducada: «Volver a iniciar sesión»', () => {
    expect(githubView({ ...base, status: status({ login: 'ana', problem: 'session-invalid' }) })).toMatchObject({
      text: 'Sesión caducada',
      tone: 'warn',
      button: 'relogin'
    })
  })

  it('error de gh: su mensaje y «Reintentar»', () => {
    const view = githubView({ ...base, status: status({ problem: 'error', message: 'gh falló.' }) })
    expect(view).toMatchObject({ text: 'gh falló.', tone: 'error', button: 'retry' })
    expect(githubView({ ...base, status: status({ problem: 'error' }) }).text).toBe('No se pudo comprobar GitHub.')
  })

  it('tareas en marcha: sin botón, con el texto de lo que pasa', () => {
    expect(githubView({ ...base, installing: true })).toMatchObject({ busy: 'Instalando…', button: null })
    expect(githubView({ ...base, loggingIn: true, status: status({}) })).toMatchObject({
      busy: 'Conectando…',
      button: null
    })
  })

  it('otra versión de Orquesta en esa máquina: que la actualice; otro error, «Reintentar»', () => {
    expect(githubView({ ...base, loadError: 'Canal desconocido' })).toMatchObject({
      text: 'Actualiza Orquesta en esa máquina',
      button: null
    })
    expect(githubView({ ...base, loadError: 'Sin conexión con la máquina.' })).toMatchObject({
      text: 'Sin conexión con la máquina.',
      button: 'retry'
    })
  })

  it('máquina sin conexión: nada que ofrecer', () => {
    expect(githubView({ ...base, offline: true, status: status({ loggedIn: true, login: 'ana' }) })).toMatchObject({
      text: 'Sin conexión',
      button: null,
      connected: false
    })
  })
})

describe('isOutdatedError', () => {
  it('solo el canal desconocido', () => {
    expect(isOutdatedError('Canal desconocido')).toBe(true)
    expect(isOutdatedError('Canal no permitido desde esta conexión')).toBe(false)
  })
})

describe('tareas', () => {
  it('la terminal, mientras corre o si terminó mal', () => {
    expect(showTaskTerminal(null)).toBe(false)
    expect(showTaskTerminal(task({}))).toBe(true)
    expect(showTaskTerminal(task({ status: 'exited', exitCode: 0 }))).toBe(false)
    expect(showTaskTerminal(task({ status: 'exited', exitCode: null }))).toBe(false)
    expect(showTaskTerminal(task({ status: 'exited', exitCode: 1 }))).toBe(true)
    expect(taskFailed(task({ status: 'exited', exitCode: 1 }))).toBe(true)
    expect(taskFailed(task({}))).toBe(false)
  })

  it('el código, solo el del inicio de sesión en marcha', () => {
    const device = { taskId: 't1', code: 'ABCD-1234', url: 'https://github.com/login/device' }
    expect(activeDevice(device, task({}))).toEqual(device)
    expect(activeDevice(device, task({ id: 't2' }))).toBeNull()
    expect(activeDevice(device, task({ status: 'exited', exitCode: 0 }))).toBeNull()
    expect(activeDevice({ ...device, code: null }, task({}))).toBeNull()
    expect(activeDevice({ ...device, url: null }, task({}))?.url).toBe('https://github.com/login/device')
  })
})
