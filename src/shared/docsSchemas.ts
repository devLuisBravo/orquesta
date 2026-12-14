// Esquemas zod de los canales `docs:*` (`./docs`). Nunca en el preload.

import { z } from 'zod'
import {
  DOC_MAX_BYTES,
  DOC_NAME_MAX,
  DOC_REL_MAX,
  DOCS_FONT_FAMILIES,
  DOCS_FONT_SIZE_MAX,
  DOCS_FONT_SIZE_MIN,
  DOCS_FONT_WIDTHS,
  validDocName,
  validDocRel
} from './docs'
import type { DocsFont, DocsLevel, DocsLevelSettings } from './docs'

/** Un nivel de docs: los de la cascada o Assist. El repo lo comprueba main contra sus spaces. */
// (Sin importar `./schemas`, que importa este archivo: los niveles se repiten aquí con las mismas reglas.)
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/
export const DocsLevelSchema: z.ZodType<DocsLevel> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('assist') }).strict(),
  z.object({ kind: z.literal('machine') }).strict(),
  z.object({ kind: z.literal('space'), spaceId: z.uuid() }).strict(),
  z
    .object({
      kind: z.literal('repo'),
      projectPath: z
        .string()
        .min(1)
        .max(4096)
        .refine((s) => !CONTROL_CHARS.test(s), 'Ruta con caracteres no válidos')
    })
    .strict()
])

/** Ruta relativa dentro de la raíz (nunca absoluta, sin `..` ni carpetas ocultas). */
export const DocRelSchema = z
  .string()
  .max(DOC_REL_MAX)
  .refine(validDocRel, 'Esa ruta sale de su carpeta.')

/** Carpeta relativa dentro de la raíz; '' = la raíz. */
export const DocDirRelSchema = z.union([z.literal(''), DocRelSchema])

/** Nombre de una nota o carpeta nueva (un solo segmento). */
export const DocNameSchema = z
  .string()
  .max(DOC_NAME_MAX)
  .refine(validDocName, 'Nombre no válido: sin «/», «\\», «:» ni punto al principio o al final.')

/** Texto de una nota (como mucho `DOC_MAX_BYTES` caracteres; main mide los bytes). */
export const DocContentSchema = z.string().max(DOC_MAX_BYTES)

/** Huella de lo leído (sha256 en hex); null = el archivo no existía. */
export const DocHashSchema = z.string().regex(/^[0-9a-f]{64}$/).nullable()

/** Carpeta relativa de un repo o de un space (`.` = la carpeta entera); null = `docs/`. */
export const DocsOwnDirSchema = z
  .string()
  .max(DOC_REL_MAX)
  .refine((s) => s === '.' || validDocRel(s), 'Carpeta no válida: relativa y dentro de la carpeta.')
  .nullable()

export const DocsLevelSettingsPatchSchema: z.ZodType<Partial<Omit<DocsLevelSettings, 'dir'>> & { dir?: string | null }> = z
  .object({
    dir: DocsOwnDirSchema.optional(),
    tellAgents: z.boolean().optional(),
    grantAccess: z.boolean().optional()
  })
  .strict()

export const DocsFontSchema: z.ZodType<DocsFont> = z
  .object({
    family: z.enum(DOCS_FONT_FAMILIES),
    size: z.number().int().min(DOCS_FONT_SIZE_MIN).max(DOCS_FONT_SIZE_MAX),
    width: z.enum(DOCS_FONT_WIDTHS)
  })
  .strict()

/** Lo que manda el renderer para exportar a PDF: el HTML ya saneado, con las imágenes como `data:`. */
export const DocPdfRequestSchema = z
  .object({
    title: z.string().min(1).max(300),
    html: z.string().max(40 * 1024 * 1024),
    font: DocsFontSchema
  })
  .strict()
