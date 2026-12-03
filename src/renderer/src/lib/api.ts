import type { OrquestaApi } from '@shared/ipc'

/**
 * Única vía al proceso principal. Se lee de forma perezosa para que, si el preload no cargó,
 * el fallo se vea como un error de la interfaz y no rompa la importación del módulo.
 */
export function getApi(): OrquestaApi {
  const api = (window as Partial<Window>).orquesta
  if (!api) throw new Error('No se pudo conectar con el proceso principal (falta el preload).')
  return api
}

/** Mensaje legible de cualquier error lanzado por el preload. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}
