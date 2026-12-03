import type { AppTheme } from '@shared/types'

export type ResolvedTheme = 'dark' | 'light'

/** Tema que se aplica: `system` sigue al sistema operativo. */
export function resolveTheme(theme: AppTheme, systemPrefersDark: boolean): ResolvedTheme {
  if (theme === 'system') return systemPrefersDark ? 'dark' : 'light'
  return theme
}

export const THEME_LABELS: Record<AppTheme, string> = {
  dark: 'Oscuro',
  light: 'Claro',
  system: 'Sistema'
}
