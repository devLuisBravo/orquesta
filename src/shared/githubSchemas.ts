// Esquemas zod de GitHub (`./github`), reexportados desde `schemas.ts`. Validan lo que el anfitrión da a sus visores
// (estado y código del inicio de sesión) y la página que el visor abre en su navegador (`github:open-device`).
// No importar desde el preload (arrastraría zod al bundle con sandbox).

import { z } from 'zod'
import {
  GITHUB_DEVICE_CODE_PATTERN,
  GITHUB_HOST,
  GITHUB_PROBLEMS,
  GITHUB_SESSION_SOURCES,
  githubHttpsUrl,
  isGithubLogin,
  type GithubDeviceLogin,
  type GithubStatus
} from './github'

const MESSAGE_MAX = 500
const VERSION_MAX = 100

export const GithubLoginSchema = z.string().refine(isGithubLogin, 'Ese no es un login de GitHub')

/** Solo https de github.com: es lo único que se abre en el navegador. */
export const GithubUrlSchema = z
  .string()
  .refine((s) => githubHttpsUrl(s) !== null, 'Solo se abren páginas https de github.com')

export const GithubStatusSchema: z.ZodType<GithubStatus> = z.object({
  installed: z.boolean(),
  version: z.string().min(1).max(VERSION_MAX).optional(),
  loggedIn: z.boolean(),
  login: GithubLoginSchema.optional(),
  host: z.literal(GITHUB_HOST),
  source: z.enum(GITHUB_SESSION_SOURCES).optional(),
  problem: z.enum(GITHUB_PROBLEMS).optional(),
  message: z.string().max(MESSAGE_MAX).optional()
})

export const GithubDeviceLoginSchema: z.ZodType<GithubDeviceLogin> = z.object({
  code: z.string().regex(GITHUB_DEVICE_CODE_PATTERN).nullable(),
  url: GithubUrlSchema.nullable()
})
