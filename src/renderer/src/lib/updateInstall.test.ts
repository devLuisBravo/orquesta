import { describe, expect, it } from 'vitest'
import type { UpdateCheckResult } from '@shared/types'
import {
  canInstallUpdate,
  INSTALL_IDLE,
  installLabel,
  installReducer,
  isInstalling,
  type InstallState
} from './updateInstall'

function run(...events: Parameters<typeof installReducer>[1][]): InstallState {
  return events.reduce(installReducer, INSTALL_IDLE)
}

describe('installReducer', () => {
  it('de reposo a descargar, instalar y reiniciar', () => {
    expect(installLabel(INSTALL_IDLE)).toBe('Actualizar ahora')
    const downloading = run({ type: 'start' }, { type: 'progress', progress: { phase: 'downloading', percent: 41.6, message: null } })
    expect(installLabel(downloading)).toBe('Descargando… 42 %')
    expect(isInstalling(downloading)).toBe(true)
    expect(installLabel(run({ type: 'progress', progress: { phase: 'downloading', percent: null, message: null } }))).toBe(
      'Descargando…'
    )
    expect(installLabel(run({ type: 'progress', progress: { phase: 'installing', percent: 100, message: null } }))).toBe(
      'Instalando…'
    )
    expect(installLabel(run({ type: 'progress', progress: { phase: 'restarting', percent: null, message: null } }))).toBe(
      'Reiniciando…'
    )
  })

  it('un error vuelve el botón y guarda el mensaje', () => {
    const failed = run({ type: 'start' }, { type: 'progress', progress: { phase: 'error', percent: null, message: 'Sin red' } })
    expect(failed).toEqual({ phase: 'error', percent: null, error: 'Sin red' })
    expect(isInstalling(failed)).toBe(false)
    expect(installLabel(failed)).toBe('Actualizar ahora')
    expect(run({ type: 'failed', message: 'x' }).error).toBe('x')
    // Se puede reintentar.
    expect(installReducer(failed, { type: 'start' }).phase).toBe('starting')
  })

  it('no reinicia si ya está en marcha', () => {
    const downloading = run({ type: 'progress', progress: { phase: 'downloading', percent: 10, message: null } })
    expect(installReducer(downloading, { type: 'start' })).toBe(downloading)
  })
})

describe('canInstallUpdate', () => {
  const base = { current: '1.0.3', source: 'x', error: null, checkedAt: '' } as const
  const update = { version: '1.0.4' } as UpdateCheckResult['update']
  it('solo con versión nueva y canInstall', () => {
    expect(canInstallUpdate(null)).toBe(false)
    expect(canInstallUpdate({ ...base, update, canInstall: true })).toBe(true)
    expect(canInstallUpdate({ ...base, update, canInstall: false })).toBe(false)
    expect(canInstallUpdate({ ...base, update: null, canInstall: true })).toBe(false)
  })
})
