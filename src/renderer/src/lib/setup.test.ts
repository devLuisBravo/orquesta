import { describe, expect, it } from 'vitest'
import type { SetupTaskInfo } from '@shared/types'
import { dropOrphanLogins, loginTaskKey, setupStatusText, setupTaskKey, setupTaskLabel, upsertTask } from './setup'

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
