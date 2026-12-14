import { describe, expect, it } from 'vitest'
import {
  APP_SETTINGS_LABELS,
  APP_SETTINGS_SECTIONS,
  appSettingsAlert,
  appSettingsSections,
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
      'General',
      'Sonido y tema',
      'Máquinas',
      'Cuentas de IA',
      'Nuevos agentes',
      'Assist',
      'Atajos'
    ])
  })

  it('con ajustes por nivel, «Nuevos agentes» pasa a los ajustes de la máquina', () => {
    expect(appSettingsSections(false)).toEqual([...APP_SETTINGS_SECTIONS])
    expect(appSettingsSections(true)).not.toContain('agents')
    expect(appSettingsSections(true)).toHaveLength(APP_SETTINGS_SECTIONS.length - 1)
  })
})

describe('appSettingsAlert', () => {
  it('sin nada pendiente, ninguna sección avisa', () => {
    for (const section of APP_SETTINGS_SECTIONS) expect(appSettingsAlert(section, base)).toBeNull()
  })

  it('Nuevos agentes: cambios sin guardar', () => {
    expect(appSettingsAlert('agents', { ...base, agentsDirty: true })).toBe('Cambios sin guardar')
  })

  it('Cuentas de IA: ninguna con sesión', () => {
    expect(appSettingsAlert('accounts', { ...base, accounts: 'Sin sesión', accountsWarn: true })).toBe('Sin sesión')
  })
})
