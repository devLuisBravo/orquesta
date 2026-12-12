// Ajustes de la app (modal del engranaje): secciones, en orden, y lo que pide atención en cada una (en el menú).

export const APP_SETTINGS_SECTIONS = ['profile', 'general', 'machines', 'agents', 'accounts', 'sound', 'shortcuts'] as const
export type AppSettingsSection = (typeof APP_SETTINGS_SECTIONS)[number]

export const APP_SETTINGS_LABELS: Record<AppSettingsSection, string> = {
  profile: 'Perfil',
  general: 'General',
  machines: 'Máquinas',
  agents: 'Nuevos agentes',
  accounts: 'Cuentas',
  sound: 'Sonido y tema',
  shortcuts: 'Atajos'
}

/** Lo que el menú necesita saber para marcar una sección. */
export interface AppSettingsSummary {
  /** Hay cambios sin guardar en «Nuevos agentes». */
  agentsDirty: boolean
  /** «2 de 3 con sesión» (ver `sessionCountText`). */
  accounts: string
  /** Ninguna cuenta tiene la sesión iniciada. */
  accountsWarn: boolean
}

/**
 * Aviso de una sección en el menú (un punto ámbar con este texto en su tooltip), o null si no hay nada pendiente.
 * El resto de datos (versión, tema…) está en la propia sección.
 */
export function appSettingsAlert(section: AppSettingsSection, s: AppSettingsSummary): string | null {
  switch (section) {
    case 'agents':
      return s.agentsDirty ? 'Cambios sin guardar' : null
    case 'accounts':
      return s.accountsWarn ? s.accounts : null
    default:
      return null
  }
}
