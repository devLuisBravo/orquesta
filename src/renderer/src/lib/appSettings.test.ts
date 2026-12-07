import { describe, expect, it } from 'vitest'
import { APP_SETTINGS_LABELS, APP_SETTINGS_SECTIONS, appSettingsSubtitle, type AppSettingsSummary } from './appSettings'

const base: AppSettingsSummary = {
  appVersion: '1.0.7',
  orchestrate: true,
  agentsDirty: false,
  soundEnabled: false,
  theme: 'dark',
  accounts: '2 de 3 con sesión',
  accountsWarn: false
}

describe('secciones de los ajustes de la app', () => {
  it('en orden y con nombre', () => {
    expect(APP_SETTINGS_SECTIONS.map((s) => APP_SETTINGS_LABELS[s])).toEqual([
      'General',
      'Máquinas',
      'Nuevos agentes',
      'Cuentas',
      'Sonido y tema',
      'Atajos'
    ])
  })
})

describe('appSettingsSubtitle: Máquinas', () => {
  it('este equipo y sus dispositivos', () => {
    expect(appSettingsSubtitle('machines', base)).toEqual({ text: 'Este equipo y dispositivos', tone: 'normal' })
  })
})

describe('appSettingsSubtitle', () => {
  it('General: la versión', () => {
    expect(appSettingsSubtitle('general', base)).toEqual({ text: 'Versión 1.0.7', tone: 'normal' })
    expect(appSettingsSubtitle('general', { ...base, appVersion: null }).text).toBe('Versiones y actualizaciones')
  })

  it('Nuevos agentes: orquestador o cambios sin guardar', () => {
    expect(appSettingsSubtitle('agents', base).text).toBe('Con orquestador')
    expect(appSettingsSubtitle('agents', { ...base, orchestrate: false }).text).toBe('Sin orquestador')
    expect(appSettingsSubtitle('agents', { ...base, agentsDirty: true })).toEqual({
      text: 'Cambios sin guardar',
      tone: 'warn'
    })
  })

  it('Cuentas: cuántas tienen sesión; aviso si ninguna', () => {
    expect(appSettingsSubtitle('accounts', base)).toEqual({ text: '2 de 3 con sesión', tone: 'normal' })
    expect(appSettingsSubtitle('accounts', { ...base, accounts: 'Sin sesión', accountsWarn: true })).toEqual({
      text: 'Sin sesión',
      tone: 'warn'
    })
  })

  it('Sonido y tema', () => {
    expect(appSettingsSubtitle('sound', base).text).toBe('Silenciado · Oscuro')
    expect(appSettingsSubtitle('sound', { ...base, soundEnabled: true, theme: 'system' }).text).toBe(
      'Con sonido · Sistema'
    )
  })

  it('Atajos', () => {
    expect(appSettingsSubtitle('shortcuts', base).text).toBe('Teclado')
  })
})
