// Formulario de una skill (`.claude/skills/<carpeta>/SKILL.md`). El nombre es la carpeta.
import type { JsonValue } from '@shared/config'
import { stringField } from './frontmatter'

export interface SkillFormValues {
  /** Nombre de la skill = nombre de la carpeta. */
  name: string
  description: string
  body: string
}

export const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function skillFormFromData(dir: string, data: Record<string, unknown>, body: string): SkillFormValues {
  return { name: stringField(data, 'name') || dir, description: stringField(data, 'description'), body }
}

export function validateSkillForm(values: SkillFormValues, takenDirs: string[], currentDir: string | null): string[] {
  const errors: string[] = []
  const name = values.name.trim()
  if (!name) errors.push('El nombre es obligatorio.')
  else if (!SKILL_NAME_RE.test(name) || name.length > 64)
    errors.push('El nombre solo admite minúsculas, números y guiones (hasta 64); es también la carpeta.')
  else if (
    name !== currentDir?.toLowerCase() &&
    takenDirs.some((d) => d.toLowerCase() === name && d !== currentDir)
  )
    errors.push(`Ya existe la skill ${name}.`)
  if (/[\r\n]/.test(values.description.trim())) errors.push('La descripción debe ir en una sola línea.')
  return errors
}

/**
 * Frontmatter para `skillSave`. Al editar, lo que no cambia lleva el valor original (o null si no
 * estaba); al crear (`initial` null), van nombre y descripción.
 */
export function buildSkillFrontmatter(
  initial: SkillFormValues | null,
  values: SkillFormValues,
  original: Record<string, unknown>
): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {}
  const name = values.name.trim()
  const description = values.description.trim()
  if (initial && initial.name.trim() === name) out.name = (original.name as JsonValue | undefined) ?? null
  else out.name = name
  if (initial && initial.description.trim() === description)
    out.description = (original.description as JsonValue | undefined) ?? null
  else out.description = description || null
  return out
}
