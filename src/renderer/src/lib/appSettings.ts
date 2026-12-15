// Ajustes de la app (vista del engranaje): secciones, en orden, y lo que pide atención en cada una (en el menú).

export const APP_SETTINGS_SECTIONS = ['general', 'sound', 'machines', 'accounts', 'agents', 'assist', 'shortcuts'] as const
export type AppSettingsSection = (typeof APP_SETTINGS_SECTIONS)[number]

export const APP_SETTINGS_LABELS: Record<AppSettingsSection, string> = {
  general: 'General',
  machines: 'Máquinas',
  agents: 'Nuevos agentes',
  accounts: 'Cuentas de IA',
  sound: 'Sonido y tema',
  assist: 'Assist',
  shortcuts: 'Atajos'
}

/**
 * Las secciones que se ven. Con ajustes por nivel en esta máquina, «Nuevos agentes» vive en los ajustes de la máquina
 * (con cambios por space y por repo) y sale de aquí; con un anfitrión anterior, se queda.
 */
export function appSettingsSections(levels: boolean): AppSettingsSection[] {
  return APP_SETTINGS_SECTIONS.filter((id) => !(levels && id === 'agents'))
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
 * Aviso de una sección en el índice (una línea bajo su nombre), o null si no hay nada pendiente.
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
