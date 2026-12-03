import type { DevServerConfigInput, DevServerSuggestion } from '@shared/types'

export interface EnvRow {
  key: string
  value: string
}

/** Valores del formulario tal cual se escriben (el puerto como texto). */
export interface ServerFormValues {
  id?: string
  name: string
  command: string
  cwd: string
  port: string
  env: EnvRow[]
}

export function emptyServerForm(): ServerFormValues {
  return { name: '', command: '', cwd: '', port: '', env: [] }
}

export function formFromConfig(config: Omit<DevServerConfigInput, 'projectPath'>): ServerFormValues {
  return {
    ...(config.id ? { id: config.id } : {}),
    name: config.name,
    command: config.command,
    cwd: config.cwd,
    port: config.port === null ? '' : String(config.port),
    env: Object.entries(config.env).map(([key, value]) => ({ key, value }))
  }
}

export function formFromSuggestion(s: DevServerSuggestion): ServerFormValues {
  return formFromConfig({ name: s.name, command: s.command, cwd: s.cwd, port: s.port, env: {} })
}

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/

export type ServerFormResult = { ok: true; input: DevServerConfigInput } | { ok: false; errors: string[] }

/** Validación básica en el cliente; la de verdad la hace main. Las filas de entorno vacías se ignoran. */
export function validateServerForm(values: ServerFormValues, projectPath: string): ServerFormResult {
  const errors: string[] = []
  const name = values.name.trim()
  const command = values.command.trim()
  const cwd = values.cwd.trim().replace(/^[\\/]+/, '')
  if (!name) errors.push('Falta el nombre.')
  if (!command) errors.push('Falta el comando.')
  if (/(^|[\\/])\.\.([\\/]|$)/.test(cwd)) errors.push('La subcarpeta no puede salir del proyecto.')

  let port: number | null = null
  const portText = values.port.trim()
  if (portText) {
    port = Number(portText)
    if (!/^\d+$/.test(portText) || port < 1 || port > 65535) {
      errors.push('El puerto debe ser un número entre 1 y 65535.')
    }
  }

  const env: Record<string, string> = {}
  for (const row of values.env) {
    const key = row.key.trim()
    if (!key && !row.value) continue
    if (!ENV_KEY.test(key)) {
      errors.push(`Variable no válida: «${key || '(vacía)'}».`)
      continue
    }
    if (key in env) {
      errors.push(`Variable repetida: «${key}».`)
      continue
    }
    env[key] = row.value
  }

  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    input: { ...(values.id ? { id: values.id } : {}), projectPath, name, command, cwd, port, env }
  }
}
