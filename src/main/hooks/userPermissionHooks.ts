// ¿Tiene el usuario hooks `PermissionRequest` propios que afectan a un agente? Claude Code espera a todos los
// hooks del evento, así que retener el nuestro retrasaría los suyos (p. ej. uno que autoaprueba): entonces
// Orquesta no retiene y responde 204 al momento. Solo lectura, JSONC tolerante y sin caché (se lee al llegar
// cada petición: son archivos pequeños y el usuario puede cambiarlos con la app abierta).

import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'jsonc-parser'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Settings que pueden traer hooks para el agente: el del usuario (`settings.json` de la carpeta de configuración
 * de su cuenta) y los del proyecto (`.claude/settings.json` y `.claude/settings.local.json`) de cada carpeta
 * (el worktree, si lo tiene, y la raíz del repo).
 */
export function permissionHookFiles(configDir: string | null, repoDirs: readonly string[]): string[] {
  const files: string[] = []
  if (configDir) files.push(join(configDir, 'settings.json'))
  for (const dir of new Set(repoDirs.filter((d) => d.trim() !== ''))) {
    files.push(join(dir, '.claude', 'settings.json'), join(dir, '.claude', 'settings.local.json'))
  }
  return files
}

/**
 * ¿El `matcher` de un grupo de hooks se aplica a la herramienta? Vacío o `*`: a todas. Si no, expresión regular
 * sobre el nombre completo (`Edit|Write`, `mcp__.*`); si no compila, nombre exacto.
 */
export function matcherApplies(matcher: unknown, toolName: string): boolean {
  if (matcher === undefined || matcher === null) return true
  if (typeof matcher !== 'string') return false
  const m = matcher.trim()
  if (m === '' || m === '*') return true
  try {
    return new RegExp(`^(?:${m})$`).test(toolName)
  } catch {
    return m === toolName
  }
}

/** ¿Hay en este settings (texto JSONC) algún hook `PermissionRequest` que se aplique a `toolName`? */
export function hasPermissionRequestHooks(text: string, toolName: string): boolean {
  let value: unknown
  try {
    const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
    value = parse(withoutBom, [], { allowTrailingComma: true, disallowComments: false })
  } catch {
    return false
  }
  if (!isRecord(value) || !isRecord(value['hooks'])) return false
  const groups = value['hooks']['PermissionRequest']
  if (!Array.isArray(groups)) return false
  return groups.some(
    (g) => isRecord(g) && Array.isArray(g['hooks']) && g['hooks'].length > 0 && matcherApplies(g['matcher'], toolName)
  )
}

async function readText(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8')
  } catch {
    return null
  }
}

/** ¿Alguno de estos settings tiene hooks `PermissionRequest` para `toolName`? Los que no existen no cuentan. */
export async function userHasPermissionHooks(files: readonly string[], toolName: string): Promise<boolean> {
  const texts = await Promise.all(files.map(readText))
  return texts.some((text) => text !== null && hasPermissionRequestHooks(text, toolName))
}
