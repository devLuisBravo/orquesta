// Ajustes de la app (modal del engranaje): secciones, en orden, y el subtítulo de estado de cada una en el menú.
import type { AppTheme } from '@shared/types'
import { THEME_LABELS } from './theme'

export const APP_SETTINGS_SECTIONS = ['general', 'machines', 'agents', 'accounts', 'sound', 'shortcuts'] as const
export type AppSettingsSection = (typeof APP_SETTINGS_SECTIONS)[number]

export const APP_SETTINGS_LABELS: Record<AppSettingsSection, string> = {
  general: 'General',
  machines: 'Máquinas',
  agents: 'Nuevos agentes',
  accounts: 'Cuentas',
  sound: 'Sonido y tema',
  shortcuts: 'Atajos'
}

/** Lo que resume cada sección en el menú. */
export interface AppSettingsSummary {
  appVersion: string | null
  /** Los predeterminados guardados tienen el modo orquestador. */
  orchestrate: boolean
  /** Hay cambios sin guardar en «Nuevos agentes». */
  agentsDirty: boolean
  soundEnabled: boolean
  theme: AppTheme
  /** «2 de 3 con sesión» (ver `sessionCountText`). */
  accounts: string
  /** Ninguna cuenta tiene la sesión iniciada. */
  accountsWarn: boolean
}

export interface SectionSubtitle {
  text: string
  /** `warn`: algo pendiente (cambios sin guardar). */
  tone: 'normal' | 'warn'
}

export function appSettingsSubtitle(section: AppSettingsSection, s: AppSettingsSummary): SectionSubtitle {
  switch (section) {
    case 'general':
      return { text: s.appVersion ? `Versión ${s.appVersion}` : 'Versiones y actualizaciones', tone: 'normal' }
    case 'machines':
      return { text: 'Este equipo y dispositivos', tone: 'normal' }
    case 'agents':
      if (s.agentsDirty) return { text: 'Cambios sin guardar', tone: 'warn' }
      return { text: s.orchestrate ? 'Con orquestador' : 'Sin orquestador', tone: 'normal' }
    case 'accounts':
      return { text: s.accounts, tone: s.accountsWarn ? 'warn' : 'normal' }
    case 'sound':
      return { text: `${s.soundEnabled ? 'Con sonido' : 'Silenciado'} · ${THEME_LABELS[s.theme]}`, tone: 'normal' }
    case 'shortcuts':
      return { text: 'Teclado', tone: 'normal' }
  }
}
