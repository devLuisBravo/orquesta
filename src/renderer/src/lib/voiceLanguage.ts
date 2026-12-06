// Ajustes de la app → General → Idioma del dictado (ajuste `language` de Claude Code para los agentes de Orquesta).

/** Valor del `<select>`: '' = «El de Claude Code» (null). */
export const VOICE_LANGUAGE_OPTIONS: { value: string; label: string }[] = [
  { value: 'spanish', label: 'Español' },
  { value: 'english', label: 'Inglés' },
  { value: '', label: 'El de Claude Code' }
]

export function voiceLanguageValue(language: string | null): string {
  return language ?? ''
}

export function voiceLanguageFromValue(value: string): string | null {
  return value === '' ? null : value
}
