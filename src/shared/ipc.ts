// Contrato IPC. Este archivo no importa nada en tiempo de ejecución salvo sus propias constantes,
// para que el preload (con sandbox) no arrastre dependencias. Los esquemas zod están en schemas.ts.
//
// Cada canal es de un solo lado (lo comprueba `ipc.test.ts`):
// - ANFITRIÓN (`HOST_*`): lo que vive en cada máquina: spaces, repos, agentes, cuentas, servidores, config,
//   hooks y los ajustes de cómo nacen sus agentes. Corre en un proceso aparte por máquina (`out/main/host.js`) y
//   el main de la ventana le habla por un pipe local (más adelante, también por Tailscale).
// - VISOR (`CLIENT_*`): la ventana y su instalación: portapapeles, enlaces, insignia, actualizador, diálogos
//   nativos y preferencias de sonido y tema. Se queda siempre en el main de la ventana.
// `INVOKE`, `SEND` y `EVENT` son la unión de los dos lados (lo que usa hoy el preload).
//
// Canales mixtos y cómo se parten al separar el anfitrión:
// - `spacesAdd` y `projectAddExisting` son del visor: el diálogo nativo se abre en su main y la ruta elegida
//   pasa a su anfitrión local por los canales de ámbito `local` (`HOST_LOCAL_INVOKE`: `spacesAddPath` y
//   `projectAddPath`), que el renderer nunca puede llamar porque no manda rutas. El token de «no es un repo» lo
//   guarda el anfitrión, así que `projectInitPending` es del anfitrión.
// - `appInfo` es del visor (su versión y su sistema) y `hostInfo` del anfitrión (sistema, versión y `claude`).
// - `serverOpen` es del anfitrión y solo devuelve `{ port, url }`; el renderer pide abrirlo al visor con
//   `server:view`, que en otra máquina cambia `localhost` por su dirección de Tailscale y antes comprueba el puerto.
//
// Varias máquinas: el renderer no usa los canales del anfitrión sueltos, sino envueltos con la máquina
// (`MACHINE_IPC`: `host:invoke(machineId, canal, …args)`, `host:send(…)` y `host:event(machineId, canal, payload)`).
// El main de la ventana los encamina a la conexión de esa máquina (`client/machineRouter.ts`). La de esta ventana va
// por el mismo camino que las demás.

import type {
  AgentDefaultsChange,
  AgentDefaultsView,
  CascadeSection,
  CascadeView,
  ConfigLevel,
  DefaultsProviderId,
  InheritingLevel,
  LevelConfigOverview,
  ProviderDefaultsChange,
  ProviderDefaultsView,
  UpperLevel
} from './cascade'
import type {
  ConfigChangedEvent,
  ConfigEdit,
  ConfigFileRef,
  ConfigFileSnapshot,
  ConfigPreview,
  ProjectConfigOverview
} from './config'
import type {
  BackupCopy,
  BackupDeleteScope,
  BackupRepoStatus,
  BackupRestoreResult,
  BackupSettingsPatch
} from './backup'
import type { GithubDeviceEvent, GithubStatus, GithubStatusOptions, GithubTasks } from './github'
import type { AccountDeviceEvent, ProviderId, ProviderModelsResult } from './providers'
import type { MachineAvailability, PowerChange } from './availability'
import type { DictationStatus, DictationTranscript } from './dictation'
import type { HealthSnapshot, MachineHealth } from './health'
import type {
  DocAsset,
  DocFile,
  DocPdfRequest,
  DocsChangedEvent,
  DocsLevel,
  DocsLevelSettings,
  DocsRoots,
  DocsTree,
  DocToggleResult,
  DocWriteResult
} from './docs'
import type { AgentTurnEvent, TurnTimeline, TurnTimelineRequest } from './turn'
import type { AssistConfigPatch, AssistGrantInput, AssistProposalEdit, AssistState } from './assist'
import type {
  AccountCreateResult,
  AccountsState,
  AgentAlert,
  AgentBufferSnapshot,
  BufferSince,
  AgentDataEvent,
  AgentColor,
  AgentInfo,
  AgentRecord,
  AgentRef,
  AgentRequestResponse,
  AutostartInfo,
  ClaudeAuthStatus,
  ClientInfo,
  ClientPrefs,
  ClientProfile,
  DevServerConfigInput,
  DevServerInfo,
  DevServerOpenTarget,
  DevServerStartResult,
  DevServerSuggestion,
  FolderListing,
  HostAutostart,
  HostInfo,
  HostSettings,
  HostStatus,
  HostStopOptions,
  LaunchRequest,
  ListenInfo,
  ListenPatch,
  MachineIconChoice,
  MachineIconId,
  MachineIdentity,
  MachineInfo,
  MachineKind,
  MachinePeer,
  MachineStatusEvent,
  PairChangedEvent,
  PairCodeInfo,
  PairedDevice,
  ProcBufferSnapshot,
  ProcDataEvent,
  Project,
  ProjectAddResult,
  ProjectInspection,
  RateLimits,
  ServerViewResult,
  SetupTask,
  SetupTaskInfo,
  Space,
  SpacesState,
  SubagentPeek,
  TailscaleLoginResult,
  TerminalSizeEvent,
  TailscaleResult,
  UpdateCheckResult,
  UpdateOpenKind,
  UpdateProgress,
  WorktreeStatus
} from './types'

/** Canales del anfitrión con respuesta (`ipcRenderer.invoke` / `ipcMain.handle`). */
export const HOST_INVOKE = {
  /** Sistema, versión de Orquesta y `claude` de la máquina. */
  hostInfo: 'host:info',
  /**
   * Tipo de máquina (portátil, sobremesa o servidor) para el icono de la lista de máquinas. Va aparte de `host:info`
   * porque lo detecta el anfitrión al arrancar en paralelo y puede tardar unos segundos: así no retrasa el saludo ni
   * la búsqueda de `claude`. null si no se pudo; un anfitrión anterior no tiene este canal.
   */
  hostMachineKind: 'host:machine-kind',
  spacesList: 'spaces:list',
  /** La confirmación la pide el renderer antes de llamar. */
  spacesRemove: 'spaces:remove',
  spacesSetActive: 'spaces:set-active',
  spacesScan: 'spaces:scan',
  projectInspect: 'project:inspect',
  /** Crea `<carpeta del space>/<nombre>` y hace `git init`. El nombre lo valida main. */
  projectCreate: 'project:create',
  /** `git init` en la carpeta guardada con ese token (un solo uso) y la añade al space. */
  projectInitPending: 'project:init-pending',
  /** Quita del space un proyecto externo (solo de la lista; no toca el disco). */
  projectRemoveExternal: 'project:remove-external',
  /**
   * Explorador de carpetas para un visor de otra máquina (`host/fsBrowse.ts`): las raíces (null) o las subcarpetas
   * de un handle opaco. Solo carpetas; fuera las ocultas, las del sistema y las de credenciales.
   */
  fsBrowse: 'fs:browse',
  /** Como `spacesAddPath`, pero con un handle de `fsBrowse` (nunca una ruta). */
  spacesAddFromHandle: 'spaces:add-from-handle',
  /** Como `projectAddPath`, pero con un handle de `fsBrowse` (nunca una ruta). */
  projectAddFromHandle: 'project:add-from-handle',
  agentsList: 'agents:list',
  agentLaunch: 'agent:launch',
  /** Salida limpia con tiempo límite y luego kill. Resuelve cuando el proceso ha terminado. */
  agentClose: 'agent:close',
  /** Quita de la sesión la pestaña de un agente ya cerrado (el registro persistido se conserva). */
  agentDismiss: 'agent:dismiss',
  agentBuffer: 'agent:buffer',
  /** Cómo nacen los agentes de esta máquina y el idioma del dictado. */
  hostSettingsGet: 'host-settings:get',
  /** Cambio parcial; devuelve los ajustes completos ya guardados. */
  hostSettingsSet: 'host-settings:set',
  rateLimitsGet: 'rate-limits:get',
  /** Vuelve a buscar `claude` (también en `~/.local/bin`) sin reiniciar la app. */
  claudeRecheck: 'claude:recheck',
  /** `claude auth status`: solo datos de cuenta. */
  claudeAuthStatus: 'claude:auth-status',
  /** Lanza una tarea de la bienvenida en una terminal visible; el comando lo fija main. */
  setupRun: 'setup:run',
  /** Últimas acciones y último mensaje de un subagente. */
  agentSubagentPeek: 'agent:subagent-peek',
  /**
   * Foco (`@shared/turn`): concesión de `TURN_WATCH_LEASE_MS` para que el anfitrión mande `agent:turn` de esos agentes
   * (cada llamada la alarga para los que nombra; vence sola). La interfaz la renueva cada `TURN_WATCH_RENEW_MS`
   * mientras Foco está visible. Solo con `CAP_TURN_TIMELINE`.
   */
  agentTurnWatch: 'agent:turn-watch',
  /**
   * Línea de tiempo («Más») del turno actual o del anterior de un agente, leída bajo demanda del transcript de Claude o
   * de la sesión de Grok. Paginada por `afterSeq` + `epoch`. Solo con `CAP_TURN_TIMELINE`.
   */
  agentTurnTimeline: 'agent:turn-timeline',
  /** Todos los servidores configurados (de todos los proyectos) con su estado. */
  serversList: 'servers:list',
  /** Alta o edición de un servidor. Si está en marcha, los cambios se aplican al reiniciarlo. */
  serverSave: 'server:save',
  /** Lo para si está en marcha y lo borra de la configuración. */
  serverDelete: 'server:delete',
  /** Propuestas de la autodetección para un proyecto. No ejecuta nada. */
  serverDetect: 'server:detect',
  /** `force` = levantar aunque el puerto configurado esté ocupado. */
  serverStart: 'server:start',
  /** Resuelve cuando el árbol de procesos ha terminado. */
  serverStop: 'server:stop',
  serverRestart: 'server:restart',
  /** Qué abrir: `{ port, url }` con `http://localhost:<puerto>` (la URL la construye main). Lo abre el visor. */
  serverOpen: 'server:open',
  /** Buffer de repetición de un proceso auxiliar (servidor o tarea de bienvenida). */
  procBuffer: 'proc:buffer',
  agentSetColor: 'agent:set-color',
  /** Cambia el título en Orquesta (no el `--name` de la sesión de Claude, que se fijó al lanzar). */
  agentRename: 'agent:rename',
  /**
   * Responde a la petición abierta de un agente (permiso, pregunta o plan). Devuelve false si ya no se
   * puede (respondida en la terminal, vencida o de otra petición): el renderer avisa de mirar la terminal.
   */
  agentRespondRequest: 'agent:respond-request',
  /**
   * Fase 5. Registros guardados que no están en esta sesión: dormidos (sin `archivedAt`, se pueden
   * reanudar) y archivados. Los de la sesión actual van por `agentsList`.
   */
  agentsHistory: 'agents:history',
  /** `claude --resume` del último `session_id` del agente, con el mismo id, título y color. */
  agentResume: 'agent:resume',
  /** Cierra el agente y lo reanuda (para que vea la configuración nueva). Conserva la conversación. */
  agentRestart: 'agent:restart',
  /** Lo quita de los dormidos (no puede estar vivo). Devuelve el historial nuevo. */
  agentArchive: 'agent:archive',
  agentRestore: 'agent:restore',
  /** Borra el registro (solo archivados). No toca su worktree ni su conversación. */
  agentForget: 'agent:forget',
  worktreeStatus: 'worktree:status',
  /** `git worktree remove` (con `--force` solo si se pasa force, tras confirmar a propósito). Conserva la rama. */
  worktreeRemove: 'worktree:remove',
  /** Fase 4. Qué archivos de configuración tiene el proyecto, con su resumen. */
  configOverview: 'config:overview',
  configRead: 'config:read',
  /** Aplica el cambio en memoria: texto nuevo, diff y validación. No escribe nada. */
  configPreview: 'config:preview',
  /** Escribe (atómico) si valida y si los archivos no cambiaron desde `baseHashes`. */
  configApply: 'config:apply',
  /** Vigila los archivos de configuración de un proyecto (uno a la vez; null = ninguno). */
  configWatch: 'config:watch',
  // Ajustes por nivel y cascada (`@shared/cascade`): los mismos archivos en el equipo, un space o un repo. El renderer
  // manda el nivel (id del space o ruta del repo) y main resuelve la raíz. Solo con `CAP_CONFIG_LEVELS` en el
  // `welcome`; un anfitrión anterior responde «Canal desconocido» y la interfaz se queda con `config:*` (el repo), que
  // siguen siendo el nivel repo para los visores antiguos.
  /** Qué archivos de configuración tiene ese nivel, con su resumen. */
  configLevelOverview: 'config:level-overview',
  configLevelRead: 'config:level-read',
  /** Como `config:preview`, en ese nivel. Lo que el nivel no tiene (`CLAUDE.local.md` o «Solo yo» fuera del repo), error. */
  configLevelPreview: 'config:level-preview',
  /** Como `config:apply`, en ese nivel. */
  configLevelApply: 'config:level-apply',
  /**
   * Vigila los archivos de un nivel y los de los niveles de encima (los cambios llegan en `config:changed` con
   * `level`). Uno a la vez, compartido con `config:watch`: manda la última llamada; null = ninguno.
   */
  configLevelWatch: 'config:level-watch',
  /** Lo heredado en ese nivel y de dónde sale cada cosa: la misma resolución que al lanzar un agente. */
  cascadeView: 'cascade:view',
  /** «No usar aquí» (true) o volver a usar (false) un elemento heredado en un space o un repo. Devuelve la vista nueva. */
  cascadeSetOptOut: 'cascade:set-opt-out',
  /**
   * Aprueba un servidor MCP del equipo o de un space con la huella que se vio (si el archivo cambió desde entonces,
   * falla). Solo los aprobados se pasan a los agentes. Devuelve la vista nueva.
   */
  cascadeApproveMcp: 'cascade:approve-mcp',
  /** «Nuevos agentes» en ese nivel: lo propio, lo resuelto y de dónde sale cada campo. */
  agentDefaultsGetLevel: 'agent-defaults:get-level',
  /**
   * Fija o quita (vuelve a heredar) campos de «Nuevos agentes» en ese nivel. En el equipo es `agentDefaults` de los
   * ajustes del anfitrión, y quitar un campo lo devuelve al de fábrica.
   */
  agentDefaultsSetLevel: 'agent-defaults:set-level',
  /**
   * «Nuevos agentes» de un proveedor que no es Claude (`[provider, level]`): modelo, esfuerzo y modo de permisos, en
   * `orquesta.json`. Solo con `CAP_PROVIDER_SETTINGS` en el `welcome`; Claude, con `agent-defaults:*`.
   */
  providerDefaultsGetLevel: 'provider-defaults:get-level',
  /** Fija o quita campos de «Nuevos agentes» de ese proveedor en ese nivel (`[provider, level, change]`). */
  providerDefaultsSetLevel: 'provider-defaults:set-level',
  /** Cuentas de Claude (sin rutas), la global, las fijadas por space y repo, y avisos. */
  accountsList: 'accounts:list',
  /** Vuelve a comprobar la sesión de todas las cuentas (`claude auth status` con la carpeta de cada una). */
  accountsRefresh: 'accounts:refresh',
  /** Crea una cuenta (carpeta propia en userData) y lanza su inicio de sesión en una terminal visible. */
  accountCreate: 'account:create',
  /**
   * Como `account:create`, pero del proveedor indicado (`[provider, name, cols, rows]`). Un anfitrión anterior a los
   * proveedores no lo tiene («Canal desconocido»): el visor solo lo pide a uno que anuncie ese proveedor.
   */
  accountCreateFor: 'account:create-for',
  /**
   * Modelos de un proveedor con una cuenta (`[provider, accountId | null]`; null = la global si es de ese proveedor o
   * la primera de ese proveedor). En Grok, `grok models` con el `GROK_HOME` de la cuenta. Nunca lanza por la CLI: el
   * motivo va en `error`.
   */
  providerModels: 'provider:models',
  accountRename: 'account:rename',
  /** Cierra su sesión y borra su carpeta. Nunca la cuenta 1, ni una que use algún agente guardado. */
  accountRemove: 'account:remove',
  /**
   * Inicio de sesión de esa cuenta en una terminal visible (si ya hay uno en marcha, devuelve ese), con la CLI de su
   * proveedor: `claude auth login` o `grok login --device-auth` (su código y su página llegan por `account:device`).
   */
  accountLogin: 'account:login',
  /** `claude auth logout` de esa cuenta. */
  accountLogout: 'account:logout',
  /** Fija la cuenta global (la última de la cascada). */
  accountSetDefault: 'account:set-default',
  /** Fija (o quita, con null) la cuenta de un space. Solo afecta a los agentes nuevos. */
  accountSetSpace: 'account:set-space',
  /** Fija (o quita, con null) la cuenta de un repo. Solo afecta a los agentes nuevos. */
  accountSetRepo: 'account:set-repo',
  /** Dispositivos emparejados con esta máquina (sin nada de sus tokens). */
  devicesList: 'devices:list',
  /** Quita un dispositivo: su token deja de valer y sus conexiones vivas se cortan. Devuelve la lista nueva. */
  devicesRevoke: 'devices:revoke',
  /**
   * Tailscale de esta máquina (instalado, sesión, IPs y pares). Ámbito `full`: un visor remoto con `full` ya puede
   * ejecutar lo que quiera aquí (los agentes lanzan comandos), así que verlo no le da nada nuevo, y le sirve para
   * mostrar el estado de esa máquina. El renderer local lo usa para la bienvenida y «Este equipo».
   */
  tailscaleStatus: 'tailscale:status',
  /**
   * GitHub de esta máquina con su `gh`: instalado, versión y sesión (`GithubStatus`, nunca tokens). Con una caché
   * corta (la comprobación va a la red); `{ refresh: true }` la salta. Ámbito `full`, como las cuentas: vale también
   * para las máquinas remotas. Instalar e iniciar sesión son tareas de `setupRun` (`install-gh` y `gh-login`).
   */
  githubStatus: 'github:status',
  /** Las tareas de GitHub de esta ejecución (instalar e iniciar sesión) y el código del inicio de sesión en marcha. */
  githubTasks: 'github:tasks',
  /**
   * Salud de esta máquina (`@shared/health`): lo último medido y la gráfica de los últimos minutos. Un anfitrión
   * antiguo no lo tiene (responde «Canal desconocido»): el visor lo trata como «sin métricas».
   */
  healthGet: 'health:get',
  /**
   * Muestras rápidas de la salud durante un rato (`HEALTH_WATCH_LEASE_MS`): la interfaz lo renueva mientras la tarjeta
   * o el detalle de esa máquina están abiertos.
   */
  healthWatch: 'health:watch',
  /**
   * Disponibilidad de esta máquina (`@shared/availability`): si vuelve sola tras reiniciar, la energía, los arranques y
   * las esperas. null si no la tiene (no es Windows) o aún no se leyó (llega por `machine:availability`). Un anfitrión
   * antiguo responde «Canal desconocido»: la interfaz no enseña la sección.
   */
  availabilityGet: 'availability:get',
  /** Aplica el perfil de energía «oficina» (solo con corriente) con el plan que se enseñó (antes → después). */
  powerApply: 'power:apply',
  /** Vuelve a los valores de energía de antes del perfil «oficina», con el plan que se enseñó. */
  powerRestore: 'power:restore',
  // Copia continua en GitHub (`@shared/backup`). Solo con `CAP_BACKUP` en el `welcome`. El renderer manda la ruta de un
  // repo registrado (main la comprueba con `findRegisteredRepo`), nunca URLs ni otras rutas.
  /** Estado de la copia de ese repo en esta máquina. */
  backupStatus: 'backup:status',
  /** Activa o desactiva la copia del repo (y confirma un repo de otra cuenta u organización). */
  backupSet: 'backup:set',
  /** «Copiar ahora»: resuelve al terminar la pasada. */
  backupRunNow: 'backup:run-now',
  /** Copias del repo en GitHub (de todas las máquinas), con `git ls-remote`. */
  backupList: 'backup:list',
  /** «Recuperar» como rama nueva (`recuperado/…`): no toca la carpeta ni la rama actual. */
  backupRestore: 'backup:restore',
  /** Borra de GitHub las copias de esta máquina (o todas) de ese repo. */
  backupDelete: 'backup:delete',
  /** «Crear repo privado» con `gh` para un repo sin remoto de GitHub (sin subir ramas). */
  backupCreateRepo: 'backup:create-repo',
  // Docs por nivel (`@shared/docs`). Solo con `CAP_DOCS`. El renderer manda el nivel y una ruta relativa; la carpeta
  // la pone el anfitrión (`main/docs/roots.ts`).
  /** Las raíces de docs de la máquina: equipo, Assist (si existe), spaces y sus repos. */
  docsRoots: 'docs:roots',
  /** Carpetas, `.md` e imágenes de una raíz (con topes). */
  docsTree: 'docs:tree',
  /** Un `.md` con su huella. */
  docsRead: 'docs:read',
  /** Guarda un `.md` si el disco sigue como se leyó; si no, devuelve lo de ahora (conflicto). */
  docsWrite: 'docs:write',
  /** Crea una nota o una carpeta (nunca pisa nada). */
  docsCreate: 'docs:create',
  /** Crea la carpeta de docs del repo o del space (vacía). */
  docsCreateRoot: 'docs:create-root',
  /** Marca o desmarca una tarea cambiando solo su línea. */
  docsToggleTask: 'docs:toggle-task',
  /** Una imagen (lista cerrada) como base64. */
  docsReadAsset: 'docs:read-asset',
  /** Vigila esas raíces durante una concesión de 10 s (renovar cada 5 s; [] = nada). */
  docsWatch: 'docs:watch',
  /** Carpeta (relativa; en el equipo solo quitarla) y casillas de lo que se dice a los agentes, por nivel. */
  docsSetLevel: 'docs:set-level',
  /** Carpeta de docs del equipo con un handle de `fs:browse` (desde otra máquina). */
  docsSetMachineDir: 'docs:set-machine-dir',
  // Assist (`@shared/assist`). Solo con `CAP_ASSIST`. Su estado llega por `assist:changed`; el de su agente, por
  // `agent:update` (registro con `kind: 'assist'`).
  /** Ajustes, conversación de hoy, propuestas y lo que hizo. */
  assistGet: 'assist:get',
  /** Activar o apagar, IA, cuenta, modelo, esfuerzo y nivel. */
  assistConfigure: 'assist:configure',
  /** Un mensaje del usuario: abre (o reanuda) la conversación del día y se lo entrega. */
  assistSend: 'assist:send',
  /** Cierra la conversación de hoy: el siguiente mensaje abre otra. */
  assistNewConversation: 'assist:new-conversation',
  /** «Pausar Assist» (true) o reanudar (false): en pausa el MCP devuelve `paused` a toda acción. */
  assistPause: 'assist:pause',
  /** Permiso de nivel 2 nuevo. */
  assistGrantAdd: 'assist:grant-add',
  assistGrantRevoke: 'assist:grant-revoke',
  /** [Hacer] (con lo editado) o [No] a una propuesta. Una de regla solo se marca: el diff se aplica en Ajustes. */
  assistRespond: 'assist:respond',
  /** «Deshacer» de una acción de «Assist hizo». */
  assistUndo: 'assist:undo',
  /**
   * Mensaje de Assist a un agente de esta máquina (lo usa el relé del visor de Assist): con la cabecera «no es del
   * usuario», en reposo pegado y, si trabaja o espera, en cola. Solo con `CAP_ASSIST`.
   */
  agentDeliver: 'agent:deliver'
} as const

/**
 * Canales del anfitrión de ámbito `local`: solo los usa el main del visor de su misma máquina (rutas elegidas en
 * un diálogo nativo, parar el anfitrión, la escucha por Tailscale y los códigos de emparejamiento). Por TCP nunca
 * se llega a `local`. No están en `INVOKE`: el preload no los expone y el adaptador IPC no los
 * registra, así que el renderer no puede llamarlos.
 */
export const HOST_LOCAL_INVOKE = {
  /** Añade (o activa, si ya estaba) el space de esa carpeta absoluta. */
  spacesAddPath: 'spaces:add-path',
  /** Añade un repo al space; si no es repo, guarda la ruta y devuelve un token para `projectInitPending`. */
  projectAddPath: 'project:add-path',
  /**
   * «Parar este equipo»: el anfitrión responde y justo después se para ordenadamente (agentes «de la última vez»,
   * servidores y tareas cerrados, `orquesta.json` guardado, `host.lock` borrado). Solo con el anfitrión aparte.
   * Con `{ forUpdate: true }` (el actualizador), los agentes vivos se reanudan solos al volver a arrancar.
   */
  hostStop: 'host:stop',
  /**
   * Estado del proceso del anfitrión: pid, versión y compilación, desde cuándo, visores y trabajo vivo. Para
   * confirmar «Parar este equipo» y para ver si el anfitrión es de otra compilación que el visor.
   */
  hostStatus: 'host:status',
  // Escucha por Tailscale y códigos de emparejamiento: nunca por la red (un visor remoto no puede abrir la puerta
  // a otros ni ver el código).
  /** Configuración (`host.json`) y estado de la escucha por Tailscale. */
  listenGet: 'listen:get',
  /** Activa o desactiva la escucha (o cambia el puerto) y devuelve el estado tras intentarlo. */
  listenSet: 'listen:set',
  /** Código de emparejamiento nuevo (5 min, un uso); anula el anterior. */
  pairCreate: 'pair:create',
  /** Anula el código activo. false si no había ninguno. */
  pairCancel: 'pair:cancel',
  /** El código activo (para volver a mostrarlo); null si no hay o caducó. */
  pairActive: 'pair:active',
  /** «Arrancar con el sistema» guardado en `host.json` (null = sin decidir). */
  autostartGet: 'autostart:get',
  /** Lo guarda en `host.json`: mientras esté activado, el anfitrión no se apaga solo. La clave Run la pone el visor. */
  autostartSet: 'autostart:set',
  /** «Iniciar sesión» en Tailscale: `tailscale up` en esta máquina; devuelve la página que hay que abrir, si la hay. */
  tailscaleLogin: 'tailscale:login',
  /**
   * Cambia el nombre de esta máquina (`name` de `host.json`): el del `welcome` desde ahora y el de los visores de
   * esta máquina al momento (`machine:renamed`). Las remotas siguen con el que le dieron ellas.
   */
  machineRename: 'machine:rename',
  /**
   * Cambia el icono de esta máquina (`icon` de `host.json`; null lo quita y vuelve el de su tipo): el del `welcome`
   * desde ahora y el de todos sus visores al momento (`machine:icon-changed`), también los de otros equipos, salvo
   * los que le pusieron uno suyo.
   */
  machineSetIcon: 'machine:set-icon',
  // Dictado local (`@shared/dictation`): el micro de esta máquina. Nunca desde otra máquina: un visor remoto no puede
  // encenderlo.
  /** Estado del dictado. */
  dictationStatus: 'dictation:status',
  /** Arranca el `claude` oculto del dictado (si no lo está) sin grabar, para que el primer `tap` sea inmediato. */
  dictationPrepare: 'dictation:prepare',
  /** Empieza a grabar o, si ya graba, para y transcribe. Sin sesión, la arranca y graba en cuanto esté lista. */
  dictationTap: 'dictation:tap',
  /** Descarta la grabación (o la transcripción en curso) sin enviar nada. */
  dictationCancel: 'dictation:cancel',
  /** Carpeta de docs del equipo elegida en el diálogo nativo del visor local. */
  docsSetMachineDirPath: 'docs:set-machine-dir-path',
  /** Ruta absoluta de un archivo de docs (para «Mostrar en la carpeta», arrastrar, la Papelera u Obsidian, en local). */
  docsResolvePath: 'docs:resolve-path'
} as const

/** Canales del visor con respuesta: los atiende siempre el main de la ventana. */
export const CLIENT_INVOKE = {
  /** Versión y sistema de esta instalación. */
  appInfo: 'app:info',
  /**
   * Abre `dialog.showOpenDialog` en el main del visor y añade la carpeta al anfitrión de esta máquina.
   * Devuelve null si se cancela.
   */
  spacesAdd: 'spaces:add',
  /**
   * Abre el diálogo de carpeta en el main del visor y la pasa al anfitrión de esta máquina. Si no es repo,
   * devuelve un token del anfitrión para `projectInitPending`.
   */
  projectAddExisting: 'project:add-existing',
  clipboardRead: 'clipboard:read',
  clipboardWrite: 'clipboard:write',
  /** Solo http y https; main lo valida. */
  openExternal: 'shell:open-external',
  /**
   * Abre en el navegador de este equipo el servidor de desarrollo de una máquina: el anfitrión da el puerto y main
   * pone la dirección (localhost en la suya, la de Tailscale en otra) y, en otra, comprueba antes que responde.
   */
  serverView: 'server:view',
  /** Sonido, volumen, tema y aviso de versiones de esta instalación. */
  clientPrefsGet: 'client-prefs:get',
  /** Cambio parcial; devuelve las preferencias completas ya guardadas. */
  clientPrefsSet: 'client-prefs:set',
  /**
   * Contador de agentes que te necesitan en el icono de la app. `pngDataUrl` es la imagen que dibuja
   * el renderer (Windows la usa como overlay de la barra de tareas); null o count 0 la quita.
   */
  setBadge: 'app:set-badge',
  /** Comprueba ahora si hay versión nueva (aunque `checkUpdates` esté desactivado). */
  updatesCheck: 'updates:check',
  /** Abre la descarga o la página de la última comprobación; la URL la pone main. */
  updatesOpen: 'updates:open',
  /** Descarga la versión nueva, cierra la app, la descomprime encima y la vuelve a abrir. Solo si `canInstall`. */
  updatesInstall: 'updates:install',
  /**
   * «Parar este equipo»: si hay agentes o servidores en marcha, main lo confirma con un diálogo nativo; después
   * para el anfitrión de esta máquina (`host:stop`) y cierra la app. false si se cancela.
   */
  machineStop: 'machine:stop',
  // Este equipo (Ajustes → Máquinas y bienvenida): pasan a los canales de ámbito `local` de su anfitrión, que el
  // renderer no puede llamar directamente.
  thisMachineListenGet: 'this-machine:listen-get',
  thisMachineListenSet: 'this-machine:listen-set',
  /** Código de emparejamiento nuevo (anula el anterior). */
  thisMachinePairCreate: 'this-machine:pair-create',
  thisMachinePairCancel: 'this-machine:pair-cancel',
  /** `tailscale up` en el anfitrión; si da una página, main la abre en el navegador. */
  thisMachineTailscaleLogin: 'this-machine:tailscale-login',
  /** «Arrancar con el sistema»: lo guardado en el anfitrión, si se puede aquí y si hay que ofrecerlo. */
  thisMachineAutostartGet: 'this-machine:autostart-get',
  /** Lo guarda en el anfitrión y registra (o quita) la clave Run de Windows. También contesta al aviso. */
  thisMachineAutostartSet: 'this-machine:autostart-set',
  /** Cambia el nombre de este equipo en su anfitrión; la lista de máquinas llega después con `machines:changed`. */
  thisMachineRename: 'this-machine:rename',
  /**
   * Cambia (o con null restablece al de su tipo) el icono de este equipo en su anfitrión; la lista de máquinas llega
   * después con `machines:changed`.
   */
  thisMachineSetIcon: 'this-machine:set-icon',
  /** Dictado con el micro de este equipo: pasan a los `dictation:*` de ámbito `local` de su anfitrión. */
  thisMachineDictationStatus: 'this-machine:dictation-status',
  thisMachineDictationPrepare: 'this-machine:dictation-prepare',
  thisMachineDictationTap: 'this-machine:dictation-tap',
  thisMachineDictationCancel: 'this-machine:dictation-cancel',
  /** Las máquinas de esta ventana (esta y las emparejadas) con su estado de conexión. */
  machinesList: 'machines:list',
  // Otras máquinas (Ajustes → Máquinas, asistente «Conectar una máquina» y columna izquierda). Las guarda el visor
  // en `machines.json`; el token de cada una nunca sale de main.
  /** Los equipos de la red de Tailscale de este equipo (solo los conectados), para elegir uno en el asistente. */
  machinesPeers: 'machines:peers',
  /** Empareja con la máquina de esa dirección con su código, la guarda y la conecta. Devuelve la máquina. */
  machinesPair: 'machines:pair',
  /** Vuelve a emparejar una máquina que ya no acepta a este equipo (`auth-failed`), en su dirección guardada. */
  machinesRepair: 'machines:repair',
  machinesRename: 'machines:rename',
  /** Icono de otra máquina solo en este visor (`machines.json`); null vuelve al que eligió su dueño. */
  machinesSetIcon: 'machines:set-icon',
  /** Deja de conectarse (también tras reiniciar) hasta «Reconectar». En esa máquina no se toca nada. */
  machinesDisconnect: 'machines:disconnect',
  machinesReconnect: 'machines:reconnect',
  /** La quita de la lista (y su token). En esa máquina no se borra nada. */
  machinesRemove: 'machines:remove',
  /** Plegada o no en la columna izquierda (también la de esta ventana). */
  machinesSetCollapsed: 'machines:set-collapsed',
  /** Spaces de una remota que no se enseñan aquí. */
  machinesSetHiddenSpaces: 'machines:set-hidden-spaces',
  /**
   * Abre en el navegador de este equipo la página del inicio de sesión de GitHub (la de `github:device`, de cualquier
   * máquina). Solo https de github.com (`githubHttpsUrl`): lo que llega de otra máquina nunca abre otra cosa.
   */
  githubOpenDevice: 'github:open-device',
  /**
   * Abre en el navegador de este equipo la página del inicio de sesión de una cuenta (la de `account:device`, de
   * cualquier máquina). Solo https de los hosts de inicio de sesión de algún proveedor (`providerLoginUrl`).
   */
  accountOpenDevice: 'account:open-device',
  /** Perfil de este visor en `client.json` (hoy, el alias; ya sin interfaz, pero se sigue leyendo). */
  profileGet: 'profile:get',
  /** Cambia el alias (recortado; vacío o null lo quita). Devuelve el perfil guardado. */
  profileSet: 'profile:set',
  // Docs: lo que solo hace el visor (diálogos, la carpeta del sistema, arrastrar y el PDF). Mostrar, arrastrar desde
  // disco, Obsidian y la Papelera solo con la máquina de esta ventana; el PDF y las copias se guardan siempre aquí.
  /** Elige en el diálogo nativo la carpeta de docs del equipo de esta ventana. null si se cancela. */
  docsPickMachineDir: 'docs:pick-machine-dir',
  /** «Mostrar en la carpeta» un archivo de docs de esta máquina (o la raíz, con rel null). */
  docsShowInFolder: 'docs:show-in-folder',
  /** Manda a la Papelera un archivo o carpeta de docs de esta máquina. */
  docsTrash: 'docs:trash',
  /** Abre la carpeta de docs de esta máquina en Obsidian (`obsidian://open?path=…`). */
  docsOpenObsidian: 'docs:open-obsidian',
  /** Prepara el arrastre de un `.md` (de otra máquina, copiado antes a una carpeta temporal de aquí). */
  docsDragPrepare: 'docs:drag-prepare',
  /** Empieza el arrastre preparado (en el `dragstart` del asa). */
  docsDragStart: 'docs:drag-start',
  /** Exporta a PDF en una ventana oculta sin JS ni red y lo guarda con «Guardar como…». Devuelve el nombre o null. */
  docsExportPdf: 'docs:export-pdf',
  /** «Guardar una copia…» del `.md`. Devuelve el nombre o null. */
  docsSaveCopy: 'docs:save-copy',
  /** «Mostrar en la carpeta» el último PDF o copia guardados. */
  docsShowSaved: 'docs:show-saved'
} as const

/** Canales renderer → main con respuesta: unión de los dos lados. */
export const INVOKE = { ...HOST_INVOKE, ...CLIENT_INVOKE } as const

/** Canales del anfitrión sin respuesta (`ipcRenderer.send` / `ipcMain.on`). El visor no tiene ninguno. */
export const HOST_SEND = {
  agentWrite: 'agent:write',
  agentResize: 'agent:resize',
  procWrite: 'proc:write',
  procResize: 'proc:resize',
  /** La ventana deja de pintar esa terminal: su main deja de seguirla (no llega al anfitrión). */
  agentRelease: 'agent:release',
  procRelease: 'proc:release'
} as const

/** Canales renderer → main sin respuesta: hoy, solo los del anfitrión. */
export const SEND = { ...HOST_SEND } as const

/** Eventos del anfitrión (`webContents.send` / `ipcRenderer.on`). */
export const HOST_EVENT = {
  agentData: 'agent:data',
  /**
   * El PTY de un agente cambió de tamaño o lo volvió a marcar un visor (`TerminalSizeEvent`), con quién lo marcó visto
   * desde cada conexión: el servidor del anfitrión solo lo manda a quien sigue esa terminal. Lo marca el último visor
   * que el usuario usó (como `window-size latest` de tmux); los demás ponen su xterm en ese tamaño. Aditivo: un
   * anfitrión anterior no lo manda y cada visor sigue ajustándolo a su contenedor.
   */
  agentSize: 'agent:size',
  /** Cualquier cambio de estado, actividad, pid, rama, tokens, contexto o registro de un agente. */
  agentUpdate: 'agent:update',
  /** Digest fresco de un agente con concesión viva (`agent:turn-watch`): ≤ 1 por segundo y agente. */
  agentTurn: 'agent:turn',
  /**
   * Un agente entra en "te necesita", "terminado" o "error": cada visor suena (si está activado) y
   * notifica con sus preferencias.
   */
  agentAlert: 'agent:alert',
  rateLimits: 'rate-limits',
  /** Salida de un proceso auxiliar (servidor o tarea de bienvenida). */
  procData: 'proc:data',
  /** Como `agent:size`, del PTY de un proceso auxiliar. */
  procSize: 'proc:size',
  serverUpdate: 'server:update',
  /** Un servidor se borró de la configuración. */
  serverRemoved: 'server:removed',
  setupUpdate: 'setup:update',
  configChanged: 'config:changed',
  /** Cambió algo de las cuentas: alta, baja, nombre, sesión, límites, global o fijadas. */
  accountsChanged: 'accounts:changed',
  /** Cambió la configuración o el estado de la escucha por Tailscale (solo al visor local). */
  listenChanged: 'listen:changed',
  /** Cambió el código de emparejamiento: creado, usado o anulado. Sin el código (solo al visor local). */
  pairChanged: 'pair:changed',
  /** Se emparejó o se quitó un dispositivo: la lista nueva (sin `lastSeenAt` al momento: eso no avisa). */
  devicesChanged: 'devices:changed',
  /** Cambió el nombre de esta máquina («Este equipo»): `{ machineId, name }` (solo al visor local). */
  machineRenamed: 'machine:renamed',
  /** Cambió el icono de esta máquina: `{ machineId, icon }` (a todos sus visores, también los de otros equipos). */
  machineIconChanged: 'machine:icon-changed',
  /**
   * El estado de GitHub de esta máquina, nuevo: siempre al terminar `install-gh` o `gh-login`, y cuando una
   * comprobación da otro que el que había.
   */
  githubChanged: 'github:changed',
  /** Código y página del `gh-login` en marcha, en cuanto salen en su terminal (`{ taskId, code, url }`). */
  githubDevice: 'github:device',
  /**
   * Código y página del inicio de sesión de una cuenta con código de dispositivo (Grok), en cuanto salen en su terminal
   * (`{ taskId, accountId, provider, code, url }`). Un anfitrión antiguo no lo manda.
   */
  accountDevice: 'account:device',
  /**
   * Una muestra de la salud de esta máquina (CPU, GPU, RAM, discos, red y alertas), a todos sus visores: cada 30 s
   * con alguno conectado y cada pocos segundos mientras alguno la mira (`health:watch`). Un anfitrión antiguo no lo
   * manda.
   */
  machineHealth: 'machine:health',
  /** La disponibilidad de esta máquina, a todos sus visores, cuando cambia (se lee cada 15 min con alguno conectado). */
  machineAvailability: 'machine:availability',
  /** El estado del dictado local cambió (`DictationStatus`). Solo al visor local. */
  dictationState: 'dictation:state',
  /** Una transcripción del dictado local, para teclearla en el agente que dictaba. Solo al visor local. */
  dictationTranscript: 'dictation:transcript',
  /** Cambió el estado de la copia en GitHub de un repo (`BackupRepoStatus`). Solo con `CAP_BACKUP`. */
  backupChanged: 'backup:changed',
  /** Cambios en una raíz de docs vigilada (`DocsChangedEvent`, lotes de 300 ms). Solo con `CAP_DOCS`. */
  docsChanged: 'docs:changed',
  /** Cambió algo de Assist (`AssistState`). Solo con `CAP_ASSIST`. */
  assistChanged: 'assist:changed',
  /** Assist marcó como visto un agente de esta máquina (`{ agentId }`): cada visor lo aplica a su «visto». */
  assistSeen: 'assist:seen'
} as const

/** Eventos del visor: los emite el main de la ventana. */
export const CLIENT_EVENT = {
  /** Se pulsó una notificación del sistema: el renderer activa ese agente. */
  focusAgent: 'agent:focus',
  /** Hay una versión nueva (como mucho una vez por versión y por arranque). */
  updateAvailable: 'update:available',
  updateProgress: 'update:progress',
  /** Se perdió (o volvió) la conexión con el anfitrión de esta máquina. */
  machineStatus: 'machine:status',
  /** Cambió la lista de máquinas o algo de una (estado, nombre, tipo, sistema): la lista entera. */
  machinesChanged: 'machines:changed'
} as const

/**
 * Canales del anfitrión envueltos con la máquina: los únicos por los que el renderer habla con un anfitrión.
 * - `invoke`: `(machineId, canal de HOST_INVOKE, ...args)` → `IpcResult`.
 * - `send`: `(machineId, canal de HOST_SEND, ...args)`.
 * - `event` (main → renderer): `(machineId, canal de HOST_EVENT, payload)`.
 */
export const MACHINE_IPC = {
  invoke: 'host:invoke',
  send: 'host:send',
  event: 'host:event'
} as const

/**
 * Argumento del renderer (`webPreferences.additionalArguments`) con el `machineId` de la máquina de la ventana:
 * `--orquesta-local-machine=<id>`. El preload lo lee de `process.argv` para armar `window.orquesta`.
 */
export const LOCAL_MACHINE_ARG = '--orquesta-local-machine'

/** Canales main → renderer: unión de los dos lados. */
export const EVENT = { ...HOST_EVENT, ...CLIENT_EVENT } as const

type Values<T> = T[keyof T]
export type HostInvokeChannel = Values<typeof HOST_INVOKE>
export type HostLocalInvokeChannel = Values<typeof HOST_LOCAL_INVOKE>
/** Todo lo que despacha el anfitrión con respuesta: lo del renderer y lo de ámbito `local`. */
export type HostDispatchChannel = HostInvokeChannel | HostLocalInvokeChannel
export type ClientInvokeChannel = Values<typeof CLIENT_INVOKE>
export type InvokeChannel = Values<typeof INVOKE>
export type HostSendChannel = Values<typeof HOST_SEND>
export type SendChannel = Values<typeof SEND>
export type HostEventChannel = Values<typeof HOST_EVENT>
export type ClientEventChannel = Values<typeof CLIENT_EVENT>
export type EventChannel = Values<typeof EVENT>

/** Argumentos y resultado de cada canal invoke del anfitrión. */
export interface HostInvokeContract {
  [HOST_INVOKE.hostInfo]: { args: []; result: HostInfo }
  [HOST_INVOKE.hostMachineKind]: { args: []; result: MachineKind | null }
  [HOST_INVOKE.spacesList]: { args: []; result: SpacesState }
  [HOST_INVOKE.spacesRemove]: { args: [spaceId: string]; result: SpacesState }
  [HOST_INVOKE.spacesSetActive]: { args: [spaceId: string]; result: SpacesState }
  [HOST_INVOKE.spacesScan]: { args: [spaceId: string]; result: Project[] }
  [HOST_INVOKE.projectInspect]: { args: [projectPath: string]; result: ProjectInspection }
  [HOST_INVOKE.projectCreate]: { args: [spaceId: string, name: string]; result: Project }
  [HOST_INVOKE.projectInitPending]: { args: [token: string]; result: Project }
  [HOST_INVOKE.projectRemoveExternal]: { args: [spaceId: string, projectPath: string]; result: void }
  [HOST_INVOKE.fsBrowse]: { args: [handle: string | null]; result: FolderListing }
  [HOST_INVOKE.spacesAddFromHandle]: { args: [handle: string]; result: Space }
  [HOST_INVOKE.projectAddFromHandle]: { args: [spaceId: string, handle: string]; result: ProjectAddResult }
  [HOST_INVOKE.agentsList]: { args: []; result: AgentInfo[] }
  [HOST_INVOKE.agentLaunch]: { args: [request: LaunchRequest]; result: AgentInfo }
  [HOST_INVOKE.agentClose]: { args: [agentId: string]; result: AgentInfo }
  [HOST_INVOKE.agentDismiss]: { args: [agentId: string]; result: void }
  [HOST_INVOKE.agentBuffer]: { args: [agentId: string, since?: BufferSince]; result: AgentBufferSnapshot }
  [HOST_INVOKE.hostSettingsGet]: { args: []; result: HostSettings }
  [HOST_INVOKE.hostSettingsSet]: { args: [patch: Partial<HostSettings>]; result: HostSettings }
  [HOST_INVOKE.rateLimitsGet]: { args: []; result: RateLimits }
  [HOST_INVOKE.claudeRecheck]: { args: []; result: HostInfo }
  [HOST_INVOKE.claudeAuthStatus]: { args: []; result: ClaudeAuthStatus }
  [HOST_INVOKE.setupRun]: { args: [task: SetupTask, cols: number, rows: number]; result: SetupTaskInfo }
  [HOST_INVOKE.agentSubagentPeek]: { args: [agentId: string, subagentId: string]; result: SubagentPeek }
  [HOST_INVOKE.agentTurnWatch]: { args: [agentIds: string[]]; result: void }
  [HOST_INVOKE.agentTurnTimeline]: { args: [agentId: string, request: TurnTimelineRequest]; result: TurnTimeline }
  [HOST_INVOKE.serversList]: { args: []; result: DevServerInfo[] }
  [HOST_INVOKE.serverSave]: { args: [input: DevServerConfigInput]; result: DevServerInfo }
  [HOST_INVOKE.serverDelete]: { args: [serverId: string]; result: void }
  [HOST_INVOKE.serverDetect]: { args: [projectPath: string]; result: DevServerSuggestion[] }
  [HOST_INVOKE.serverStart]: {
    args: [serverId: string, force: boolean, cols: number, rows: number]
    result: DevServerStartResult
  }
  [HOST_INVOKE.serverStop]: { args: [serverId: string]; result: DevServerInfo }
  [HOST_INVOKE.serverRestart]: { args: [serverId: string, cols: number, rows: number]; result: DevServerInfo }
  [HOST_INVOKE.serverOpen]: { args: [serverId: string]; result: DevServerOpenTarget }
  [HOST_INVOKE.procBuffer]: { args: [procId: string, since?: BufferSince]; result: ProcBufferSnapshot }
  [HOST_INVOKE.agentSetColor]: { args: [agentId: string, color: AgentColor]; result: AgentInfo }
  [HOST_INVOKE.agentRename]: { args: [agentId: string, title: string]; result: AgentInfo }
  [HOST_INVOKE.agentRespondRequest]: {
    args: [agentId: string, requestId: string, response: AgentRequestResponse]
    result: boolean
  }
  [HOST_INVOKE.agentsHistory]: { args: []; result: AgentRecord[] }
  [HOST_INVOKE.agentResume]: { args: [agentId: string, cols: number, rows: number]; result: AgentInfo }
  [HOST_INVOKE.agentRestart]: { args: [agentId: string, cols: number, rows: number]; result: AgentInfo }
  [HOST_INVOKE.agentArchive]: { args: [agentId: string]; result: AgentRecord[] }
  [HOST_INVOKE.agentRestore]: { args: [agentId: string]; result: AgentRecord[] }
  [HOST_INVOKE.agentForget]: { args: [agentId: string]; result: AgentRecord[] }
  [HOST_INVOKE.worktreeStatus]: { args: [agentId: string]; result: WorktreeStatus }
  [HOST_INVOKE.worktreeRemove]: { args: [agentId: string, force: boolean]; result: WorktreeStatus }
  [HOST_INVOKE.configOverview]: { args: [projectPath: string]; result: ProjectConfigOverview }
  [HOST_INVOKE.configRead]: { args: [projectPath: string, ref: ConfigFileRef]; result: ConfigFileSnapshot }
  [HOST_INVOKE.configPreview]: { args: [projectPath: string, edit: ConfigEdit]; result: ConfigPreview }
  [HOST_INVOKE.configApply]: {
    args: [projectPath: string, edit: ConfigEdit, baseHashes: Record<string, string | null>]
    result: ProjectConfigOverview
  }
  [HOST_INVOKE.configWatch]: { args: [projectPath: string | null]; result: void }
  [HOST_INVOKE.configLevelOverview]: { args: [level: ConfigLevel]; result: LevelConfigOverview }
  [HOST_INVOKE.configLevelRead]: { args: [level: ConfigLevel, ref: ConfigFileRef]; result: ConfigFileSnapshot }
  [HOST_INVOKE.configLevelPreview]: { args: [level: ConfigLevel, edit: ConfigEdit]; result: ConfigPreview }
  [HOST_INVOKE.configLevelApply]: {
    args: [level: ConfigLevel, edit: ConfigEdit, baseHashes: Record<string, string | null>]
    result: LevelConfigOverview
  }
  [HOST_INVOKE.configLevelWatch]: { args: [level: ConfigLevel | null]; result: void }
  [HOST_INVOKE.cascadeView]: { args: [level: ConfigLevel]; result: CascadeView }
  [HOST_INVOKE.cascadeSetOptOut]: {
    args: [level: InheritingLevel, section: CascadeSection, name: string, off: boolean]
    result: CascadeView
  }
  [HOST_INVOKE.cascadeApproveMcp]: { args: [level: UpperLevel, name: string, fingerprint: string]; result: CascadeView }
  [HOST_INVOKE.agentDefaultsGetLevel]: { args: [level: ConfigLevel]; result: AgentDefaultsView }
  [HOST_INVOKE.agentDefaultsSetLevel]: { args: [level: ConfigLevel, change: AgentDefaultsChange]; result: AgentDefaultsView }
  [HOST_INVOKE.providerDefaultsGetLevel]: {
    args: [provider: DefaultsProviderId, level: ConfigLevel]
    result: ProviderDefaultsView
  }
  [HOST_INVOKE.providerDefaultsSetLevel]: {
    args: [provider: DefaultsProviderId, level: ConfigLevel, change: ProviderDefaultsChange]
    result: ProviderDefaultsView
  }
  [HOST_INVOKE.accountsList]: { args: []; result: AccountsState }
  [HOST_INVOKE.accountsRefresh]: { args: []; result: AccountsState }
  [HOST_INVOKE.accountCreate]: { args: [name: string, cols: number, rows: number]; result: AccountCreateResult }
  [HOST_INVOKE.accountCreateFor]: {
    args: [provider: ProviderId, name: string, cols: number, rows: number]
    result: AccountCreateResult
  }
  [HOST_INVOKE.providerModels]: { args: [provider: ProviderId, accountId: string | null]; result: ProviderModelsResult }
  [HOST_INVOKE.accountRename]: { args: [accountId: string, name: string]; result: AccountsState }
  [HOST_INVOKE.accountRemove]: { args: [accountId: string]; result: AccountsState }
  [HOST_INVOKE.accountLogin]: { args: [accountId: string, cols: number, rows: number]; result: SetupTaskInfo }
  [HOST_INVOKE.accountLogout]: { args: [accountId: string]; result: AccountsState }
  [HOST_INVOKE.accountSetDefault]: { args: [accountId: string]; result: AccountsState }
  [HOST_INVOKE.accountSetSpace]: { args: [spaceId: string, accountId: string | null]; result: AccountsState }
  [HOST_INVOKE.accountSetRepo]: { args: [projectPath: string, accountId: string | null]; result: AccountsState }
  [HOST_INVOKE.devicesList]: { args: []; result: PairedDevice[] }
  [HOST_INVOKE.devicesRevoke]: { args: [deviceId: string]; result: PairedDevice[] }
  [HOST_INVOKE.tailscaleStatus]: { args: []; result: TailscaleResult }
  [HOST_INVOKE.githubStatus]: { args: [options?: GithubStatusOptions]; result: GithubStatus }
  [HOST_INVOKE.githubTasks]: { args: []; result: GithubTasks }
  [HOST_INVOKE.healthGet]: { args: []; result: HealthSnapshot }
  [HOST_INVOKE.healthWatch]: { args: []; result: void }
  [HOST_INVOKE.availabilityGet]: { args: []; result: MachineAvailability | null }
  [HOST_INVOKE.powerApply]: { args: [plan: PowerChange[]]; result: MachineAvailability | null }
  [HOST_INVOKE.powerRestore]: { args: [plan: PowerChange[]]; result: MachineAvailability | null }
  [HOST_INVOKE.backupStatus]: { args: [projectPath: string]; result: BackupRepoStatus }
  [HOST_INVOKE.backupSet]: { args: [projectPath: string, patch: BackupSettingsPatch]; result: BackupRepoStatus }
  [HOST_INVOKE.backupRunNow]: { args: [projectPath: string]; result: BackupRepoStatus }
  [HOST_INVOKE.backupList]: { args: [projectPath: string]; result: BackupCopy[] }
  [HOST_INVOKE.backupRestore]: { args: [projectPath: string, ref: string]; result: BackupRestoreResult }
  [HOST_INVOKE.backupDelete]: { args: [projectPath: string, scope: BackupDeleteScope]; result: BackupRepoStatus }
  [HOST_INVOKE.backupCreateRepo]: { args: [projectPath: string]; result: BackupRepoStatus }
  [HOST_INVOKE.docsRoots]: { args: []; result: DocsRoots }
  [HOST_INVOKE.docsTree]: { args: [level: DocsLevel]; result: DocsTree }
  [HOST_INVOKE.docsRead]: { args: [level: DocsLevel, rel: string]; result: DocFile }
  [HOST_INVOKE.docsWrite]: {
    args: [level: DocsLevel, rel: string, content: string, baseHash: string | null]
    result: DocWriteResult
  }
  [HOST_INVOKE.docsCreate]: { args: [level: DocsLevel, dirRel: string, name: string, kind: 'note' | 'dir']; result: string }
  [HOST_INVOKE.docsCreateRoot]: { args: [level: DocsLevel]; result: void }
  [HOST_INVOKE.docsToggleTask]: {
    args: [level: DocsLevel, rel: string, line: number, expected: string]
    result: DocToggleResult
  }
  [HOST_INVOKE.docsReadAsset]: { args: [level: DocsLevel, rel: string]; result: DocAsset }
  [HOST_INVOKE.docsWatch]: { args: [levels: DocsLevel[]]; result: void }
  [HOST_INVOKE.docsSetLevel]: { args: [level: ConfigLevel, patch: DocsLevelSettingsPatch]; result: DocsLevelSettings }
  [HOST_INVOKE.docsSetMachineDir]: { args: [handle: string]; result: DocsLevelSettings }
  [HOST_INVOKE.assistGet]: { args: []; result: AssistState }
  [HOST_INVOKE.assistConfigure]: { args: [patch: AssistConfigPatch]; result: AssistState }
  [HOST_INVOKE.assistSend]: { args: [text: string]; result: AssistState }
  [HOST_INVOKE.assistNewConversation]: { args: []; result: AssistState }
  [HOST_INVOKE.assistPause]: { args: [paused: boolean]; result: AssistState }
  [HOST_INVOKE.assistGrantAdd]: { args: [grant: AssistGrantInput]; result: AssistState }
  [HOST_INVOKE.assistGrantRevoke]: { args: [grantId: string]; result: AssistState }
  [HOST_INVOKE.assistRespond]: {
    args: [proposalId: string, decision: 'do' | 'no', edit?: AssistProposalEdit]
    result: AssistState
  }
  [HOST_INVOKE.assistUndo]: { args: [activityId: string]; result: AssistState }
  [HOST_INVOKE.agentDeliver]: { args: [agentId: string, text: string]; result: { sent: true } | { queued: number } }
}

/** Argumentos y resultado de cada canal del anfitrión de ámbito `local`. */
export interface HostLocalInvokeContract {
  [HOST_LOCAL_INVOKE.spacesAddPath]: { args: [path: string]; result: Space }
  [HOST_LOCAL_INVOKE.projectAddPath]: { args: [spaceId: string, path: string]; result: ProjectAddResult }
  [HOST_LOCAL_INVOKE.hostStop]: { args: [options?: HostStopOptions]; result: void }
  [HOST_LOCAL_INVOKE.hostStatus]: { args: []; result: HostStatus }
  [HOST_LOCAL_INVOKE.listenGet]: { args: []; result: ListenInfo }
  [HOST_LOCAL_INVOKE.listenSet]: { args: [patch: ListenPatch]; result: ListenInfo }
  [HOST_LOCAL_INVOKE.pairCreate]: { args: []; result: PairCodeInfo }
  [HOST_LOCAL_INVOKE.pairCancel]: { args: []; result: boolean }
  [HOST_LOCAL_INVOKE.pairActive]: { args: []; result: PairCodeInfo | null }
  [HOST_LOCAL_INVOKE.autostartGet]: { args: []; result: HostAutostart }
  [HOST_LOCAL_INVOKE.autostartSet]: { args: [enabled: boolean]; result: HostAutostart }
  [HOST_LOCAL_INVOKE.tailscaleLogin]: { args: []; result: TailscaleLoginResult }
  [HOST_LOCAL_INVOKE.machineRename]: { args: [name: string]; result: MachineIdentity }
  [HOST_LOCAL_INVOKE.machineSetIcon]: { args: [icon: MachineIconId | null]; result: MachineIconChoice }
  [HOST_LOCAL_INVOKE.dictationStatus]: { args: []; result: DictationStatus }
  [HOST_LOCAL_INVOKE.dictationPrepare]: { args: []; result: DictationStatus }
  [HOST_LOCAL_INVOKE.dictationTap]: { args: []; result: DictationStatus }
  [HOST_LOCAL_INVOKE.dictationCancel]: { args: []; result: DictationStatus }
  [HOST_LOCAL_INVOKE.docsSetMachineDirPath]: { args: [path: string]; result: DocsLevelSettings }
  [HOST_LOCAL_INVOKE.docsResolvePath]: { args: [level: DocsLevel, rel: string | null]; result: string }
}

/** Argumentos y resultado de todo lo que despacha el anfitrión con respuesta. */
export type HostDispatchContract = HostInvokeContract & HostLocalInvokeContract

/** Argumentos y resultado de cada canal invoke del visor. */
export interface ClientInvokeContract {
  [CLIENT_INVOKE.appInfo]: { args: []; result: ClientInfo }
  [CLIENT_INVOKE.spacesAdd]: { args: []; result: Space | null }
  [CLIENT_INVOKE.projectAddExisting]: { args: [spaceId: string]; result: ProjectAddResult }
  [CLIENT_INVOKE.clipboardRead]: { args: []; result: string }
  [CLIENT_INVOKE.clipboardWrite]: { args: [text: string]; result: void }
  [CLIENT_INVOKE.openExternal]: { args: [url: string]; result: void }
  [CLIENT_INVOKE.serverView]: { args: [machineId: string, serverId: string]; result: ServerViewResult }
  [CLIENT_INVOKE.clientPrefsGet]: { args: []; result: ClientPrefs }
  [CLIENT_INVOKE.clientPrefsSet]: { args: [patch: Partial<ClientPrefs>]; result: ClientPrefs }
  [CLIENT_INVOKE.setBadge]: { args: [count: number, pngDataUrl: string | null]; result: void }
  [CLIENT_INVOKE.updatesCheck]: { args: []; result: UpdateCheckResult }
  [CLIENT_INVOKE.updatesOpen]: { args: [kind: UpdateOpenKind]; result: void }
  [CLIENT_INVOKE.updatesInstall]: { args: []; result: void }
  [CLIENT_INVOKE.machineStop]: { args: []; result: boolean }
  [CLIENT_INVOKE.thisMachineListenGet]: { args: []; result: ListenInfo }
  [CLIENT_INVOKE.thisMachineListenSet]: { args: [patch: ListenPatch]; result: ListenInfo }
  [CLIENT_INVOKE.thisMachinePairCreate]: { args: []; result: PairCodeInfo }
  [CLIENT_INVOKE.thisMachinePairCancel]: { args: []; result: boolean }
  [CLIENT_INVOKE.thisMachineTailscaleLogin]: { args: []; result: TailscaleLoginResult }
  [CLIENT_INVOKE.thisMachineAutostartGet]: { args: []; result: AutostartInfo }
  [CLIENT_INVOKE.thisMachineAutostartSet]: { args: [enabled: boolean]; result: AutostartInfo }
  [CLIENT_INVOKE.thisMachineRename]: { args: [name: string]; result: void }
  [CLIENT_INVOKE.thisMachineSetIcon]: { args: [icon: MachineIconId | null]; result: void }
  [CLIENT_INVOKE.thisMachineDictationStatus]: { args: []; result: DictationStatus }
  [CLIENT_INVOKE.thisMachineDictationPrepare]: { args: []; result: DictationStatus }
  [CLIENT_INVOKE.thisMachineDictationTap]: { args: []; result: DictationStatus }
  [CLIENT_INVOKE.thisMachineDictationCancel]: { args: []; result: DictationStatus }
  [CLIENT_INVOKE.machinesList]: { args: []; result: MachineInfo[] }
  [CLIENT_INVOKE.machinesPeers]: { args: []; result: MachinePeer[] }
  [CLIENT_INVOKE.machinesPair]: { args: [address: string, code: string]; result: MachineInfo }
  [CLIENT_INVOKE.machinesRepair]: { args: [machineId: string, code: string]; result: MachineInfo }
  [CLIENT_INVOKE.machinesRename]: { args: [machineId: string, name: string]; result: void }
  [CLIENT_INVOKE.machinesSetIcon]: { args: [machineId: string, icon: MachineIconId | null]; result: void }
  [CLIENT_INVOKE.machinesDisconnect]: { args: [machineId: string]; result: void }
  [CLIENT_INVOKE.machinesReconnect]: { args: [machineId: string]; result: void }
  [CLIENT_INVOKE.machinesRemove]: { args: [machineId: string]; result: void }
  [CLIENT_INVOKE.machinesSetCollapsed]: { args: [machineId: string, collapsed: boolean]; result: void }
  [CLIENT_INVOKE.machinesSetHiddenSpaces]: { args: [machineId: string, spaceIds: string[]]; result: void }
  [CLIENT_INVOKE.githubOpenDevice]: { args: [url: string]; result: void }
  [CLIENT_INVOKE.accountOpenDevice]: { args: [url: string]; result: void }
  [CLIENT_INVOKE.profileGet]: { args: []; result: ClientProfile }
  [CLIENT_INVOKE.profileSet]: { args: [alias: string | null]; result: ClientProfile }
  [CLIENT_INVOKE.docsPickMachineDir]: { args: []; result: DocsLevelSettings | null }
  [CLIENT_INVOKE.docsShowInFolder]: { args: [machineId: string, level: DocsLevel, rel: string | null]; result: void }
  [CLIENT_INVOKE.docsTrash]: { args: [machineId: string, level: DocsLevel, rel: string]; result: void }
  [CLIENT_INVOKE.docsOpenObsidian]: { args: [machineId: string, level: DocsLevel]; result: void }
  [CLIENT_INVOKE.docsDragPrepare]: { args: [machineId: string, level: DocsLevel, rel: string]; result: void }
  [CLIENT_INVOKE.docsDragStart]: { args: []; result: void }
  [CLIENT_INVOKE.docsExportPdf]: { args: [request: DocPdfRequest]; result: string | null }
  [CLIENT_INVOKE.docsSaveCopy]: { args: [name: string, content: string]; result: string | null }
  [CLIENT_INVOKE.docsShowSaved]: { args: []; result: void }
}

/** Argumentos y resultado de cada canal invoke (los dos lados). */
export type InvokeContract = HostInvokeContract & ClientInvokeContract

export interface HostSendContract {
  [HOST_SEND.agentWrite]: [agentId: string, data: string]
  [HOST_SEND.agentResize]: [agentId: string, cols: number, rows: number]
  [HOST_SEND.procWrite]: [procId: string, data: string]
  [HOST_SEND.procResize]: [procId: string, cols: number, rows: number]
  [HOST_SEND.agentRelease]: [agentId: string]
  [HOST_SEND.procRelease]: [procId: string]
}

export type SendContract = HostSendContract

export interface HostEventContract {
  [HOST_EVENT.agentData]: AgentDataEvent
  [HOST_EVENT.agentSize]: TerminalSizeEvent
  [HOST_EVENT.agentUpdate]: AgentInfo
  [HOST_EVENT.agentTurn]: AgentTurnEvent
  [HOST_EVENT.agentAlert]: AgentAlert
  [HOST_EVENT.rateLimits]: RateLimits
  [HOST_EVENT.procData]: ProcDataEvent
  [HOST_EVENT.procSize]: TerminalSizeEvent
  [HOST_EVENT.serverUpdate]: DevServerInfo
  [HOST_EVENT.serverRemoved]: string
  [HOST_EVENT.setupUpdate]: SetupTaskInfo
  [HOST_EVENT.configChanged]: ConfigChangedEvent
  [HOST_EVENT.accountsChanged]: AccountsState
  [HOST_EVENT.listenChanged]: ListenInfo
  [HOST_EVENT.pairChanged]: PairChangedEvent
  [HOST_EVENT.devicesChanged]: PairedDevice[]
  [HOST_EVENT.machineRenamed]: MachineIdentity
  [HOST_EVENT.machineIconChanged]: MachineIconChoice
  [HOST_EVENT.githubChanged]: GithubStatus
  [HOST_EVENT.githubDevice]: GithubDeviceEvent
  [HOST_EVENT.accountDevice]: AccountDeviceEvent
  [HOST_EVENT.machineHealth]: MachineHealth
  [HOST_EVENT.machineAvailability]: MachineAvailability
  [HOST_EVENT.dictationState]: DictationStatus
  [HOST_EVENT.dictationTranscript]: DictationTranscript
  [HOST_EVENT.backupChanged]: BackupRepoStatus
  [HOST_EVENT.docsChanged]: DocsChangedEvent
  [HOST_EVENT.assistChanged]: AssistState
  [HOST_EVENT.assistSeen]: { agentId: string }
}

export interface ClientEventContract {
  [CLIENT_EVENT.focusAgent]: AgentRef
  [CLIENT_EVENT.updateAvailable]: UpdateCheckResult
  [CLIENT_EVENT.updateProgress]: UpdateProgress
  [CLIENT_EVENT.machineStatus]: MachineStatusEvent
  [CLIENT_EVENT.machinesChanged]: MachineInfo[]
}

export type EventContract = HostEventContract & ClientEventContract

/**
 * Respuesta de todos los handlers invoke en main. El preload la desenvuelve:
 * devuelve `value` o lanza `new Error(error)` con el mensaje en español, sin el prefijo de Electron.
 */
export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string }

/** Lo que el preload expone en `window.orquesta`. */
export interface OrquestaApi {
  app: {
    /** Versión y sistema del visor. */
    info(): Promise<ClientInfo>
    setBadge(count: number, pngDataUrl: string | null): Promise<void>
    /** «Parar este equipo» (main confirma si hay trabajo vivo y luego cierra la app). false si se cancela. */
    stopMachine(): Promise<boolean>
    /** Conexión con el anfitrión de esta máquina (se pierde si se cae o se reinicia). */
    onMachineStatus(listener: (event: MachineStatusEvent) => void): () => void
  }
  /** La máquina de esta ventana (su anfitrión). */
  host: {
    info(): Promise<HostInfo>
  }
  claude: {
    recheck(): Promise<HostInfo>
    /** Sesión de la cuenta global (compatibilidad: la interfaz de una sola cuenta). */
    authStatus(): Promise<ClaudeAuthStatus>
  }
  /**
   * Cuentas de cada proveedor (Claude, Grok). Cada una es una carpeta de configuración; las rutas nunca llegan aquí.
   */
  accounts: {
    list(): Promise<AccountsState>
    refresh(): Promise<AccountsState>
    /** Una cuenta de Claude (compatibilidad: vale con cualquier anfitrión). */
    create(name: string, cols: number, rows: number): Promise<AccountCreateResult>
    /** Una cuenta del proveedor indicado. Solo con un anfitrión que anuncie ese proveedor (`hostAcceptsProvider`). */
    createFor(provider: ProviderId, name: string, cols: number, rows: number): Promise<AccountCreateResult>
    rename(accountId: string, name: string): Promise<AccountsState>
    remove(accountId: string): Promise<AccountsState>
    login(accountId: string, cols: number, rows: number): Promise<SetupTaskInfo>
    logout(accountId: string): Promise<AccountsState>
    setDefault(accountId: string): Promise<AccountsState>
    setSpace(spaceId: string, accountId: string | null): Promise<AccountsState>
    setRepo(projectPath: string, accountId: string | null): Promise<AccountsState>
    onChanged(listener: (state: AccountsState) => void): () => void
    /** Código y página del inicio de sesión (código de dispositivo) de una cuenta, en cuanto salen en su terminal. */
    onDevice(listener: (event: AccountDeviceEvent) => void): () => void
    /**
     * Abre en el navegador de este equipo la página de `onDevice` (de cualquier máquina). Solo https de los hosts de
     * inicio de sesión de un proveedor; con otra cosa, falla sin abrir nada.
     */
    openDevice(url: string): Promise<void>
  }
  /** Lo que ofrece la CLI de cada proveedor en la máquina. */
  providers: {
    /** Modelos con esa cuenta (null = la global si es de ese proveedor o la primera suya). Ver `provider:models`. */
    models(provider: ProviderId, accountId: string | null): Promise<ProviderModelsResult>
  }
  /**
   * Tareas en una terminal visible (`install-claude`, `login`, y las de GitHub: `install-gh` y `gh-login`). Si ya hay
   * una igual en marcha, devuelve esa. Su terminal es `procs` con el `id` de la tarea.
   */
  setup: {
    run(task: SetupTask, cols: number, rows: number): Promise<SetupTaskInfo>
    onUpdate(listener: (info: SetupTaskInfo) => void): () => void
  }
  /**
   * GitHub de la máquina de esta ventana (su `gh`). Instalar e iniciar sesión: `setup.run('install-gh' | 'gh-login')`.
   * Con el código de `onDevice`: `openDevice(url)` y Enter a su terminal (`procs.write(taskId, '\r')`).
   */
  github: {
    /** Instalado, versión y sesión. Caché corta; `{ refresh: true }` vuelve a preguntar a `gh`. Nunca tokens. */
    status(options?: GithubStatusOptions): Promise<GithubStatus>
    /** Las tareas de GitHub de esta ejecución del anfitrión y el código del inicio de sesión en marcha. */
    tasks(): Promise<GithubTasks>
    /** El estado nuevo (tras instalar o iniciar sesión, o si cambia al comprobarlo). */
    onChanged(listener: (status: GithubStatus) => void): () => void
    /** Código y página del inicio de sesión en marcha, en cuanto salen en su terminal. */
    onDevice(listener: (event: GithubDeviceEvent) => void): () => void
    /**
     * Abre en el navegador de este equipo la página del inicio de sesión (la de `onDevice`, de cualquier máquina).
     * Solo https de github.com; con otra cosa, falla sin abrir nada. No manda el Enter.
     */
    openDevice(url: string): Promise<void>
  }
  /** Preferencias del visor (sonido, volumen, tema, aviso de versiones). */
  clientPrefs: {
    get(): Promise<ClientPrefs>
    set(patch: Partial<ClientPrefs>): Promise<ClientPrefs>
  }
  /** Perfil de este visor (`client.json`): el alias. Ya no se muestra ni se edita en la interfaz. */
  profile: {
    get(): Promise<ClientProfile>
    /** Recortado y hasta `PROFILE_ALIAS_MAX` caracteres (si no, falla); vacío o null lo quita. */
    set(alias: string | null): Promise<ClientProfile>
  }
  /** Ajustes del anfitrión (cómo nacen los agentes, idioma del dictado). */
  hostSettings: {
    get(): Promise<HostSettings>
    set(patch: Partial<HostSettings>): Promise<HostSettings>
  }
  /** Límites de la cuenta global (compatibilidad); los de cada cuenta van en `accounts`. */
  limits: {
    get(): Promise<RateLimits>
    onUpdate(listener: (limits: RateLimits) => void): () => void
  }
  spaces: {
    list(): Promise<SpacesState>
    add(): Promise<Space | null>
    remove(spaceId: string): Promise<SpacesState>
    setActive(spaceId: string): Promise<SpacesState>
    scan(spaceId: string): Promise<Project[]>
    /** La carpeta de un handle de `folders.browse` (otra máquina: sin diálogo nativo). */
    addFromHandle(handle: string): Promise<Space>
  }
  projects: {
    inspect(projectPath: string): Promise<ProjectInspection>
    create(spaceId: string, name: string): Promise<Project>
    addExisting(spaceId: string): Promise<ProjectAddResult>
    /** La carpeta de un handle de `folders.browse` (otra máquina: sin diálogo nativo). */
    addFromHandle(spaceId: string, handle: string): Promise<ProjectAddResult>
    initPending(token: string): Promise<Project>
    removeExternal(spaceId: string, projectPath: string): Promise<void>
  }
  /** Explorador de carpetas del anfitrión (para elegir una de otra máquina): con handles opacos, nunca rutas. */
  folders: {
    browse(handle: string | null): Promise<FolderListing>
  }
  agents: {
    list(): Promise<AgentInfo[]>
    launch(request: LaunchRequest): Promise<AgentInfo>
    close(agentId: string): Promise<AgentInfo>
    dismiss(agentId: string): Promise<void>
    /** Con `since`, solo lo que falta desde ahí (si su main ya no la seguía). */
    getBuffer(agentId: string, since?: BufferSince): Promise<AgentBufferSnapshot>
    /** Ya no se pinta: su main deja de seguirla hasta el próximo `getBuffer`. */
    release(agentId: string): void
    write(agentId: string, data: string): void
    resize(agentId: string, cols: number, rows: number): void
    /** Devuelve la función para darse de baja. */
    onData(listener: (event: AgentDataEvent) => void): () => void
    /** Tamaño del PTY de un agente y quién lo marcó (`agent:size`). */
    onSize(listener: (event: TerminalSizeEvent) => void): () => void
    onUpdate(listener: (info: AgentInfo) => void): () => void
    onAlert(listener: (alert: AgentAlert) => void): () => void
    /** Petición de main (clic en una notificación) para activar un agente, de cualquier máquina. */
    onFocusRequest(listener: (target: AgentRef) => void): () => void
    peekSubagent(agentId: string, subagentId: string): Promise<SubagentPeek>
    /**
     * Foco: pide `agent:turn` de estos agentes durante `TURN_WATCH_LEASE_MS` (renovar cada `TURN_WATCH_RENEW_MS`
     * mientras se mira; dejar de llamar lo suelta). Solo si el anfitrión anuncia `CAP_TURN_TIMELINE`.
     */
    watchTurn(agentIds: string[]): Promise<void>
    /** Digest fresco de un agente mirado (descartar el que no sea `isNewerDigest`). */
    onTurn(listener: (event: AgentTurnEvent) => void): () => void
    /** Línea de tiempo del turno («Más»). Solo si el anfitrión anuncia `CAP_TURN_TIMELINE`. */
    turnTimeline(agentId: string, request: TurnTimelineRequest): Promise<TurnTimeline>
    setColor(agentId: string, color: AgentColor): Promise<AgentInfo>
    rename(agentId: string, title: string): Promise<AgentInfo>
    /** Responde a `runtime.request`. false = ya no se puede desde aquí (queda la terminal). */
    respondRequest(agentId: string, requestId: string, response: AgentRequestResponse): Promise<boolean>
    /** Fase 5: dormidos y archivados. */
    history(): Promise<AgentRecord[]>
    resume(agentId: string, cols: number, rows: number): Promise<AgentInfo>
    restart(agentId: string, cols: number, rows: number): Promise<AgentInfo>
    archive(agentId: string): Promise<AgentRecord[]>
    restore(agentId: string): Promise<AgentRecord[]>
    forget(agentId: string): Promise<AgentRecord[]>
    worktreeStatus(agentId: string): Promise<WorktreeStatus>
    removeWorktree(agentId: string, force: boolean): Promise<WorktreeStatus>
  }
  /** Fase 4: ajustes del proyecto (archivos reales de Claude Code del repo). */
  config: {
    overview(projectPath: string): Promise<ProjectConfigOverview>
    read(projectPath: string, ref: ConfigFileRef): Promise<ConfigFileSnapshot>
    preview(projectPath: string, edit: ConfigEdit): Promise<ConfigPreview>
    apply(projectPath: string, edit: ConfigEdit, baseHashes: Record<string, string | null>): Promise<ProjectConfigOverview>
    watch(projectPath: string | null): Promise<void>
    onChanged(listener: (event: ConfigChangedEvent) => void): () => void
  }
  servers: {
    list(): Promise<DevServerInfo[]>
    save(input: DevServerConfigInput): Promise<DevServerInfo>
    remove(serverId: string): Promise<void>
    detect(projectPath: string): Promise<DevServerSuggestion[]>
    start(serverId: string, force: boolean, cols: number, rows: number): Promise<DevServerStartResult>
    stop(serverId: string): Promise<DevServerInfo>
    restart(serverId: string, cols: number, rows: number): Promise<DevServerInfo>
    /** Qué abrir (lo da el anfitrión); se abre con `shell.openExternal`. */
    openTarget(serverId: string): Promise<DevServerOpenTarget>
    onUpdate(listener: (info: DevServerInfo) => void): () => void
    onRemoved(listener: (serverId: string) => void): () => void
  }
  /** Terminal de un proceso auxiliar (servidor o tarea de bienvenida). */
  procs: {
    getBuffer(procId: string, since?: BufferSince): Promise<ProcBufferSnapshot>
    release(procId: string): void
    write(procId: string, data: string): void
    resize(procId: string, cols: number, rows: number): void
    onData(listener: (event: ProcDataEvent) => void): () => void
    onSize(listener: (event: TerminalSizeEvent) => void): () => void
  }
  clipboard: {
    readText(): Promise<string>
    writeText(text: string): Promise<void>
  }
  shell: {
    openExternal(url: string): Promise<void>
    /**
     * Abre en este navegador el servidor de desarrollo de cualquier máquina (en otra, con su dirección de Tailscale).
     * `unreachable`: no se abrió porque desde aquí no responde.
     */
    openServer(machineId: string, serverId: string): Promise<ServerViewResult>
  }
  /** Aviso de versión nueva vía GitHub Releases. */
  updates: {
    check(): Promise<UpdateCheckResult>
    open(kind: UpdateOpenKind): Promise<void>
    onAvailable(listener: (result: UpdateCheckResult) => void): () => void
    install(): Promise<void>
    onProgress(listener: (progress: UpdateProgress) => void): () => void
  }
  /**
   * Esta máquina (Ajustes → Máquinas → Este equipo, y la bienvenida): Tailscale, la escucha, los códigos de
   * emparejamiento, sus dispositivos, el arranque con el sistema y pararla. El código solo llega aquí, nunca en un
   * evento.
   */
  thisMachine: {
    tailscale(): Promise<TailscaleResult>
    /** `tailscale up` en esta máquina; si da una página, main ya la ha abierto en el navegador. */
    tailscaleLogin(): Promise<TailscaleLoginResult>
    listen(): Promise<ListenInfo>
    setListen(patch: ListenPatch): Promise<ListenInfo>
    createPairCode(): Promise<PairCodeInfo>
    cancelPairCode(): Promise<boolean>
    devices(): Promise<PairedDevice[]>
    revokeDevice(deviceId: string): Promise<PairedDevice[]>
    autostart(): Promise<AutostartInfo>
    setAutostart(enabled: boolean): Promise<AutostartInfo>
    /** Cambia el nombre de este equipo (el que ven sus visores y el `welcome`). */
    rename(name: string): Promise<void>
    /**
     * Cambia el icono de este equipo (el que ven todos sus visores, también los de otros equipos); null lo restablece
     * al de su tipo. El nuevo llega en `machines.onChanged` (`MachineInfo.icon` y `hostIcon`).
     */
    setIcon(icon: MachineIconId | null): Promise<void>
    /** «Parar este equipo» (lo mismo que `app.stopMachine`). */
    stop(): Promise<boolean>
    onListenChanged(listener: (info: ListenInfo) => void): () => void
    onPairChanged(listener: (event: PairChangedEvent) => void): () => void
    onDevicesChanged(listener: (devices: PairedDevice[]) => void): () => void
  }
  /**
   * Dictado con el micro de este equipo (`@shared/dictation`), para agentes de otra máquina: el anfitrión local
   * mantiene un `claude` oculto en modo `tap` y entrega cada transcripción por `onTranscript`; el renderer la teclea en
   * el agente. Nunca llega a ningún modelo. Las llamadas devuelven el estado justo después de la orden; los cambios
   * siguientes (listo, grabando, transcribiendo, errores) llegan por `onState`.
   */
  dictation: {
    status(): Promise<DictationStatus>
    /** Arranca la sesión oculta sin grabar (p. ej. al enseñar el botón del micro). */
    prepare(): Promise<DictationStatus>
    /** Empieza a grabar o, si graba, para y transcribe. */
    tap(): Promise<DictationStatus>
    /** Descarta la grabación en curso. */
    cancel(): Promise<DictationStatus>
    onState(listener: (status: DictationStatus) => void): () => void
    onTranscript(listener: (transcript: DictationTranscript) => void): () => void
  }
  /**
   * `machineId` de la máquina de esta ventana. Los grupos del anfitrión de arriba (`agents`, `spaces`…) son los de
   * esa máquina: lo mismo que `machine(localMachineId)`.
   */
  localMachineId: string
  /** Las máquinas de esta ventana: la suya y las emparejadas (sus tokens nunca llegan aquí). */
  machines: {
    list(): Promise<MachineInfo[]>
    onChanged(listener: (machines: MachineInfo[]) => void): () => void
    peers(): Promise<MachinePeer[]>
    pair(address: string, code: string): Promise<MachineInfo>
    repair(machineId: string, code: string): Promise<MachineInfo>
    rename(machineId: string, name: string): Promise<void>
    /**
     * Icono de otra máquina solo en este visor; null vuelve al que eligió su dueño (o al de su tipo). Con este equipo
     * falla: el suyo se cambia con `thisMachine.setIcon`.
     */
    setIcon(machineId: string, icon: MachineIconId | null): Promise<void>
    disconnect(machineId: string): Promise<void>
    reconnect(machineId: string): Promise<void>
    remove(machineId: string): Promise<void>
    setCollapsed(machineId: string, collapsed: boolean): Promise<void>
    setHiddenSpaces(machineId: string, spaceIds: string[]): Promise<void>
  }
  /**
   * Docs: lo del visor (diálogos, carpeta del sistema, arrastrar, PDF). Lo de los archivos va por `machine(id).docs`.
   * `showInFolder`, `trash` y `openObsidian` solo valen con la máquina de esta ventana.
   */
  docs: {
    pickMachineDir(): Promise<DocsLevelSettings | null>
    showInFolder(machineId: string, level: DocsLevel, rel: string | null): Promise<void>
    trash(machineId: string, level: DocsLevel, rel: string): Promise<void>
    openObsidian(machineId: string, level: DocsLevel): Promise<void>
    dragPrepare(machineId: string, level: DocsLevel, rel: string): Promise<void>
    dragStart(): Promise<void>
    exportPdf(request: DocPdfRequest): Promise<string | null>
    saveCopy(name: string, content: string): Promise<string | null>
    showSaved(): Promise<void>
  }
  /** La API del anfitrión de una máquina. El mismo camino para la de esta ventana y las demás. */
  machine(machineId: string): MachineApi
}

/**
 * Lo de una máquina (su anfitrión), sin nada del visor: lo que arma `createMachineApi` (`apiFactory.ts`) sobre los
 * canales envueltos (`MACHINE_IPC`).
 */
export interface MachineApi {
  readonly machineId: string
  host: OrquestaApi['host']
  claude: OrquestaApi['claude']
  /** Sin `openDevice`: abrir la página es del visor (`window.orquesta.accounts.openDevice`), valga de qué máquina. */
  accounts: Omit<OrquestaApi['accounts'], 'openDevice'>
  providers: OrquestaApi['providers']
  setup: OrquestaApi['setup']
  /** Sin `openDevice`: abrir la página es del visor (`window.orquesta.github.openDevice`), valga de qué máquina. */
  github: Omit<OrquestaApi['github'], 'openDevice'>
  hostSettings: OrquestaApi['hostSettings']
  limits: OrquestaApi['limits']
  /** Sin `add`: el diálogo de carpeta es del visor y solo para su máquina. */
  spaces: Omit<OrquestaApi['spaces'], 'add'>
  /** Sin `addExisting`: el diálogo de carpeta es del visor y solo para su máquina. */
  projects: Omit<OrquestaApi['projects'], 'addExisting'>
  folders: OrquestaApi['folders']
  /** Sin `onFocusRequest`: es del visor (notificaciones del sistema). */
  agents: Omit<OrquestaApi['agents'], 'onFocusRequest'>
  /** Ajustes del repo (el nivel repo, como siempre). Sus cambios, también los de otros niveles, en `onChanged`. */
  config: OrquestaApi['config']
  /**
   * Ajustes por nivel: equipo, space y repo (`@shared/cascade`). Solo si su anfitrión anuncia `CAP_CONFIG_LEVELS`
   * (`hasConfigLevels(machine.hostCaps)`); si no, cada llamada falla con «Canal desconocido». Los cambios en disco
   * llegan por `config.onChanged`, con `level`.
   */
  configLevels: {
    overview(level: ConfigLevel): Promise<LevelConfigOverview>
    read(level: ConfigLevel, ref: ConfigFileRef): Promise<ConfigFileSnapshot>
    preview(level: ConfigLevel, edit: ConfigEdit): Promise<ConfigPreview>
    apply(level: ConfigLevel, edit: ConfigEdit, baseHashes: Record<string, string | null>): Promise<LevelConfigOverview>
    watch(level: ConfigLevel | null): Promise<void>
  }
  /** Lo heredado en cada nivel, «No usar aquí» y la aprobación de los MCP del equipo y de los spaces. */
  cascade: {
    view(level: ConfigLevel): Promise<CascadeView>
    setOptOut(level: InheritingLevel, section: CascadeSection, name: string, off: boolean): Promise<CascadeView>
    approveMcp(level: UpperLevel, name: string, fingerprint: string): Promise<CascadeView>
  }
  /** «Nuevos agentes» por nivel (equipo, space y repo). */
  agentDefaults: {
    get(level: ConfigLevel): Promise<AgentDefaultsView>
    set(level: ConfigLevel, change: AgentDefaultsChange): Promise<AgentDefaultsView>
  }
  /**
   * «Nuevos agentes» por nivel de los proveedores que no son Claude (hoy, Grok). Solo si su anfitrión anuncia
   * `CAP_PROVIDER_SETTINGS` (`hasProviderSettings(machine.hostCaps)`); si no, cada llamada falla con «Canal desconocido».
   */
  providerDefaults: {
    get(provider: DefaultsProviderId, level: ConfigLevel): Promise<ProviderDefaultsView>
    set(provider: DefaultsProviderId, level: ConfigLevel, change: ProviderDefaultsChange): Promise<ProviderDefaultsView>
  }
  servers: OrquestaApi['servers']
  procs: OrquestaApi['procs']
  /** Dispositivos emparejados con esa máquina (Ajustes → Máquinas, con su selector). */
  devices: {
    list(): Promise<PairedDevice[]>
    revoke(deviceId: string): Promise<PairedDevice[]>
    onChanged(listener: (devices: PairedDevice[]) => void): () => void
  }
  /** Salud de esa máquina (CPU, GPU, RAM, discos y red). Un anfitrión antiguo no la tiene: `get` lanza. */
  health: {
    get(): Promise<HealthSnapshot>
    /** Muestras rápidas durante un rato; se renueva llamando otra vez. */
    watch(): Promise<void>
    onSample(listener: (health: MachineHealth) => void): () => void
  }
  /** Disponibilidad de esa máquina y su perfil de energía. Un anfitrión antiguo no la tiene: `get` lanza. */
  availability: {
    get(): Promise<MachineAvailability | null>
    applyOffice(plan: PowerChange[]): Promise<MachineAvailability | null>
    restore(plan: PowerChange[]): Promise<MachineAvailability | null>
    onChange(listener: (availability: MachineAvailability) => void): () => void
  }
  /**
   * Copia continua en GitHub de los repos de esa máquina. Solo si su anfitrión anuncia `CAP_BACKUP` (`hasBackup`); si
   * no, cada llamada falla con «Canal desconocido».
   */
  backup: {
    status(projectPath: string): Promise<BackupRepoStatus>
    set(projectPath: string, patch: BackupSettingsPatch): Promise<BackupRepoStatus>
    runNow(projectPath: string): Promise<BackupRepoStatus>
    list(projectPath: string): Promise<BackupCopy[]>
    restore(projectPath: string, ref: string): Promise<BackupRestoreResult>
    delete(projectPath: string, scope: BackupDeleteScope): Promise<BackupRepoStatus>
    createRepo(projectPath: string): Promise<BackupRepoStatus>
    onChanged(listener: (status: BackupRepoStatus) => void): () => void
  }
  /**
   * Docs de esa máquina por nivel (`@shared/docs`). Solo si su anfitrión anuncia `CAP_DOCS` (`hasDocs`); si no, cada
   * llamada falla con «Canal desconocido».
   */
  docs: {
    roots(): Promise<DocsRoots>
    tree(level: DocsLevel): Promise<DocsTree>
    read(level: DocsLevel, rel: string): Promise<DocFile>
    write(level: DocsLevel, rel: string, content: string, baseHash: string | null): Promise<DocWriteResult>
    create(level: DocsLevel, dirRel: string, name: string, kind: 'note' | 'dir'): Promise<string>
    createRoot(level: DocsLevel): Promise<void>
    toggleTask(level: DocsLevel, rel: string, line: number, expected: string): Promise<DocToggleResult>
    readAsset(level: DocsLevel, rel: string): Promise<DocAsset>
    watch(levels: DocsLevel[]): Promise<void>
    setLevel(level: ConfigLevel, patch: DocsLevelSettingsPatch): Promise<DocsLevelSettings>
    setMachineDir(handle: string): Promise<DocsLevelSettings>
    onChanged(listener: (event: DocsChangedEvent) => void): () => void
  }
  /**
   * Assist en esa máquina (su casa). Solo si su anfitrión anuncia `CAP_ASSIST` (`hasAssist`); si no, cada llamada falla
   * con «Canal desconocido».
   */
  assist: {
    get(): Promise<AssistState>
    configure(patch: AssistConfigPatch): Promise<AssistState>
    send(text: string): Promise<AssistState>
    newConversation(): Promise<AssistState>
    pause(paused: boolean): Promise<AssistState>
    addGrant(grant: AssistGrantInput): Promise<AssistState>
    revokeGrant(grantId: string): Promise<AssistState>
    respond(proposalId: string, decision: 'do' | 'no', edit?: AssistProposalEdit): Promise<AssistState>
    undo(activityId: string): Promise<AssistState>
    onChanged(listener: (state: AssistState) => void): () => void
    /** Assist marcó como visto un agente de esa máquina. */
    onSeen(listener: (event: { agentId: string }) => void): () => void
  }
}

/** Cambio de los docs de un nivel (`docs:set-level`). */
export interface DocsLevelSettingsPatch {
  dir?: string | null
  tellAgents?: boolean
  grantAccess?: boolean
}
