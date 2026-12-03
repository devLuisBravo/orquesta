import type { AppTheme } from '@shared/types'

/** `dim` = intermedio (ni claro ni oscuro). */
export type ResolvedTheme = 'dark' | 'dim' | 'light'

/** Tema que se aplica: `system` sigue al sistema operativo. */
export function resolveTheme(theme: AppTheme, systemPrefersDark: boolean): ResolvedTheme {
  if (theme === 'system') return systemPrefersDark ? 'dark' : 'light'
  return theme
}

export const THEME_LABELS: Record<AppTheme, string> = {
  dark: 'Oscuro',
  dim: 'Intermedio',
  light: 'Claro',
  system: 'Sistema'
}
