// Cuenta de Claude Code (la de `claude auth status`) en el bloque «Cuentas» de abajo a la izquierda.
import type { ClaudeAuthStatus } from '@shared/types'

/** `max`, `claude_max`, `team` → «Max», «Max», «Team». null si no hay plan. */
export function planLabel(plan: string | null): string | null {
  const words = (plan ?? '')
    .trim()
    .split(/[\s_-]+/)
    .filter(Boolean)
  if (words[0]?.toLowerCase() === 'claude') words.shift()
  if (words.length === 0) return null
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ')
}

/**
 * Nombre corto de la cuenta: «Claude» y el plan si lo hay («Claude Team»). Provisional, hasta que las
 * cuentas tengan nombre propio.
 */
export function accountName(auth: Pick<ClaudeAuthStatus, 'plan'>): string {
  const plan = planLabel(auth.plan)
  return plan ? `Claude ${plan}` : 'Claude'
}

/** Email, organización, método y plan, una línea cada uno (para el `title`). */
export function accountTooltip(auth: ClaudeAuthStatus): string {
  return [
    auth.email ?? 'Cuenta sin email',
    auth.orgName ? `Organización: ${auth.orgName}` : null,
    auth.method ? `Método: ${auth.method}` : null,
    auth.plan ? `Plan: ${auth.plan}` : null
  ]
    .filter(Boolean)
    .join('\n')
}
