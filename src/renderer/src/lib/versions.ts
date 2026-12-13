// Ajustes de la app → General → «Versiones»: Orquesta, la herramienta de cada proveedor de IA (Claude Code, Grok),
// GitHub CLI y Tailscale de este equipo. Funciones puras, sin React.
import type { GithubStatus } from '@shared/github'
import { ACCOUNT_PROVIDERS, type AccountProvider, type HostInfo, type TailscaleResult } from '@shared/types'

/** `version`: se sabe cuál; `installed`: está, sin versión conocida; `missing`: no está; `pending`: aún no se sabe. */
export type VersionState = 'version' | 'installed' | 'missing' | 'pending'

export interface VersionRow {
  id: string
  name: string
  state: VersionState
  /** La versión, «instalado», «no instalado» o «—». */
  text: string
}

/** Lo que se sabe de una herramienta (sin su nombre). */
type ToolVersion = Pick<VersionRow, 'state' | 'text'>

const PENDING: ToolVersion = { state: 'pending', text: '—' }
const MISSING: ToolVersion = { state: 'missing', text: 'no instalado' }

/** Instalada: su versión si se conoce; si no, «instalado». */
function installed(version: string | null | undefined): ToolVersion {
  return version ? { state: 'version', text: version } : { state: 'installed', text: 'instalado' }
}

/** Primer número de versión de una salida de `--version` («grok 1.0.112 (8773…)» → «1.0.112»). */
function versionNumber(output: string | null | undefined): string | undefined {
  return output?.match(/\d+(?:\.\d+)+/)?.[0] ?? (output?.trim() || undefined)
}

/** Lo que anuncia el anfitrión de un proveedor (`HostInfo.providers`); sin la lista (anfitrión antiguo), «—». */
function announced(info: HostInfo, id: AccountProvider): ToolVersion {
  if (!info.providers) return PENDING
  const entry = info.providers.find((p) => p.id === id)
  return !entry || entry.path === null ? MISSING : installed(versionNumber(entry.version))
}

/**
 * La herramienta de cada proveedor de IA (el `provider` de las cuentas): su nombre y lo que se sabe de ella en el
 * `HostInfo` de la máquina. Un proveedor nuevo obliga a añadir aquí su fila.
 */
const AI_TOOLS: Readonly<Record<AccountProvider, { name: string; read(info: HostInfo): ToolVersion }>> = {
  // `claude --version` da «2.1.335 (Claude Code)».
  claude: {
    name: 'Claude Code',
    read: (info) => (info.claudePath === null ? MISSING : installed(info.claudeVersion?.trim().split(/\s+/)[0]))
  },
  // `grok --version` da «grok 1.0.112 (87734434fd21)».
  grok: { name: 'Grok', read: (info) => announced(info, 'grok') }
}

/** GitHub CLI (`gh`) de este equipo; null mientras no se sepa. */
export function githubVersion(status: GithubStatus | null): ToolVersion {
  if (status === null) return PENDING
  return status.installed ? installed(status.version) : MISSING
}

/** Tailscale de este equipo; null mientras no se sepa. */
export function tailscaleVersion(result: TailscaleResult | null): ToolVersion {
  if (result === null) return PENDING
  return result.kind === 'not-installed' ? MISSING : installed(result.version)
}

/** Las filas, en orden: Orquesta, una por proveedor de IA, GitHub CLI y Tailscale. */
export function versionRows(input: {
  appInfo: HostInfo | null
  github: GithubStatus | null
  tailscale: TailscaleResult | null
}): VersionRow[] {
  const { appInfo } = input
  return [
    { id: 'orquesta', name: 'Orquesta', ...(appInfo ? installed(appInfo.appVersion) : PENDING) },
    ...ACCOUNT_PROVIDERS.map((provider) => ({
      id: provider,
      name: AI_TOOLS[provider].name,
      ...(appInfo ? AI_TOOLS[provider].read(appInfo) : PENDING)
    })),
    { id: 'gh', name: 'GitHub CLI', ...githubVersion(input.github) },
    { id: 'tailscale', name: 'Tailscale', ...tailscaleVersion(input.tailscale) }
  ]
}
