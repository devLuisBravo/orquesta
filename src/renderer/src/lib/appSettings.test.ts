import { describe, expect, it } from 'vitest'
import {
  APP_SETTINGS_LABELS,
  APP_SETTINGS_SECTIONS,
  appSettingsAlert,
  type AppSettingsSummary
} from './appSettings'

const base: AppSettingsSummary = {
  agentsDirty: false,
  accounts: '2 de 3 con sesión',
  accountsWarn: false
}

describe('secciones de los ajustes de la app', () => {
  it('en orden y con nombre', () => {
    expect(APP_SETTINGS_SECTIONS.map((s) => APP_SETTINGS_LABELS[s])).toEqual([
      'Perfil',
      'General',
      'Máquinas',
      'Nuevos agentes',
      'Cuentas',
      'Sonido y tema',
      'Atajos'
    ])
  })
})

describe('appSettingsAlert', () => {
  it('sin nada pendiente, ninguna sección avisa', () => {
    for (const section of APP_SETTINGS_SECTIONS) expect(appSettingsAlert(section, base)).toBeNull()
  })

  it('Nuevos agentes: cambios sin guardar', () => {
    expect(appSettingsAlert('agents', { ...base, agentsDirty: true })).toBe('Cambios sin guardar')
  })

  it('Cuentas: ninguna con sesión', () => {
    expect(appSettingsAlert('accounts', { ...base, accounts: 'Sin sesión', accountsWarn: true })).toBe('Sin sesión')
  })
})
