// Bienvenida: cuándo se puede «Empezar» y qué falta. Funciones puras.

export interface WelcomeProgress {
  /** Claude Code instalado y con la sesión iniciada en este equipo. */
  claudeReady: boolean
  /** La máquina de cada space (de todas las máquinas conectadas). */
  spaceMachines: readonly string[]
  localMachineId: string
}

export interface WelcomeStart {
  canStart: boolean
  /** Lo que falta, en una línea; null si nada. */
  missing: string | null
}

/**
 * «Empezar» pide Claude Code en este equipo y un space. Un space de otra máquina conectada basta: sus agentes corren
 * allí, con el Claude Code de allí (así se puede usar Orquesta solo para manejar otro PC, como hasta ahora).
 */
export function welcomeStart(progress: WelcomeProgress): WelcomeStart {
  const hasSpace = progress.spaceMachines.length > 0
  const remoteSpace = progress.spaceMachines.some((machineId) => machineId !== progress.localMachineId)
  const needClaude = !progress.claudeReady && !remoteSpace
  if (hasSpace && !needClaude) return { canStart: true, missing: null }
  if (!hasSpace && needClaude) return { canStart: false, missing: 'Faltan Claude Code y tu primer space' }
  return { canStart: false, missing: needClaude ? 'Falta Claude Code' : 'Falta tu primer space' }
}
