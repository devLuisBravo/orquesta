# HANDOFF — Orquesta: panel de escritorio para trabajar con varios Claude Code a la vez

> Nombre provisional: **Orquesta**. Cámbialo cuando quieras.
> Este documento es el encargo completo. Léelo entero antes de escribir código.

---

## 1. Qué quiero

Una app de escritorio con aspecto de terminal moderno (oscuro, monoespaciado, minimalista) para trabajar con **varios agentes de Claude Code a la vez, en el mismo proyecto y en varios proyectos**, sin tener terminales sueltas por la pantalla.

Es, en esencia, lo que hace VS Code con sus terminales integradas, pero organizado por proyectos y pensado para Claude Code:

1. **Spaces**: abro una carpeta que contiene muchos repositorios. Puedo tener una lista de spaces (como "proyectos recientes").
2. **Proyectos**: dentro de un space veo sus repos. Clico uno y se abre su panel.
3. **Agentes**: en el panel del proyecto pulso **"+ Nuevo agente"**, le pongo un título (p. ej. "Revisión de ciberseguridad") y se abre un Claude Code real dentro de ese repo, igual que si abriera una terminal y escribiera `claude`, pero con un botón. Puedo tener varios en el mismo repo y en repos distintos a la vez.
4. **Estado visual**: cada agente tiene un color según lo que hace, y suena un sonido cuando termina o cuando me necesita.
5. **Ajustes del proyecto** (rueda ⚙): edito de forma visual el CLAUDE.md, los hooks, el máximo de subagentes, el orquestador y los agentes que invoca, las skills y los MCP. **Estos ajustes editan directamente los archivos reales del repo** (`CLAUDE.md`, `.claude/settings.json`, `.claude/agents/*.md`, `.mcp.json`…). No se inventa ningún formato nuevo.
6. **Servidor de desarrollo**: un botón para levantar el servidor del proyecto (p. ej. `npm run dev`), ver que está arriba en localhost, abrirlo en el navegador y pararlo.

Yo siempre trabajo con **orquestadores**: el agente que abro es un orquestador que delega en subagentes. La app tiene que facilitar eso, no sustituirlo.

---

## 2. Principios (no negociables)

1. **No reinventar Claude Code.** Cada agente es el binario `claude` real dentro de una terminal embebida (PTY). Así conservo todo: su panel de subagentes, permisos, comandos `/`, modos, etc.
2. **Los ajustes son los archivos reales.** La UI solo lee y escribe los archivos que Claude Code ya entiende. Si mañana borro la app, el repo sigue funcionando igual.
3. **Nunca tocar credenciales.** La app no lee, copia ni guarda tokens de sesión de Claude (`~/.claude/.credentials.json`, llavero del sistema, etc.). El login lo gestiona `claude`.
4. **Solo lectura en `~/.claude/`.** Puede leer historiales (transcripts) para mostrar tokens y subagentes; no escribe ahí.
5. **Escrituras seguras.** Antes de guardar cualquier archivo de configuración: validar, mostrar el diff, conservar las claves que la UI no conoce y escribir de forma atómica (archivo temporal + rename).
6. **Los hooks de la app nunca deciden nada.** Solo informan del estado. El servidor que los recibe responde siempre 2xx con cuerpo vacío y rápido; si la app está cerrada, Claude Code sigue funcionando sin más.
7. **Multiplataforma** (macOS, Windows, Linux), dando prioridad al sistema operativo en el que estoy (detéctalo).

---

## 3. Verificar antes de programar

Claude Code cambia rápido. Antes de implementar cada fase, comprueba en la documentación oficial (y con `claude --help` y `claude --version`) que lo siguiente sigue siendo así. Si algo ha cambiado, avísame y adapta el plan.

| Qué | Dónde comprobarlo |
|---|---|
| Flags `--session-id <uuid>`, `--name/-n`, `--agent`, `--worktree/-w <nombre>`, `--resume/-r`, `--settings <ruta o JSON>`, `--model`, `--effort`, `--permission-mode` | https://code.claude.com/docs/en/cli-reference |
| Eventos de hooks, campos comunes (`session_id`, `transcript_path`, `cwd`, `hook_event_name`, `agent_id`), tipos de `Notification`, hooks `http` con `headers` + `allowedEnvVars` | https://code.claude.com/docs/en/hooks |
| JSON que recibe la status line (`session_id`, `session_name`, `cost.total_cost_usd`, `context_window.*`, `rate_limits.five_hour/seven_day`, `transcript_path`) | https://code.claude.com/docs/en/statusline |
| Claves de settings (`env`, `hooks`, `model`, `effortLevel`, `permissions`, `statusLine`) y precedencia | https://code.claude.com/docs/en/settings y https://code.claude.com/docs/en/settings-reference |
| Formato de subagentes (frontmatter: `name`, `description`, `tools`, `disallowedTools`, `model`, `effort`, `permissionMode`, `memory`, `isolation`, `background`, `skills`, `mcpServers`, `hooks`, `maxTurns`) y variables `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`, `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`, `CLAUDE_CODE_SUBAGENT_MODEL`, `CLAUDE_CODE_SUBAGENT_EFFORT` | https://code.claude.com/docs/en/sub-agents |
| Skills (`.claude/skills/<nombre>/SKILL.md`) | https://code.claude.com/docs/en/skills |
| MCP de proyecto (`.mcp.json`) | https://code.claude.com/docs/en/mcp |
| Ubicación de transcripts (`~/.claude/projects/<proyecto>/<sesión>...`, subagentes en `.../subagents/`) | https://code.claude.com/docs/en/sub-agents y https://code.claude.com/docs/en/claude-directory |

---

## 4. Stack

- **Electron + electron-vite + React + TypeScript** (estricto).
- **Terminal**: `@xterm/xterm` + `@xterm/addon-fit` + `@xterm/addon-web-links` en el renderer; **`node-pty`** en el proceso principal (recompilar para Electron con `@electron/rebuild`).
- **Estilos**: Tailwind o CSS modules, lo que te resulte más limpio. Tema oscuro, fuente monoespaciada.
- **Archivos**: `chokidar` (vigilar cambios), `yaml` (frontmatter que conserve el cuerpo y el orden), `zod` (validación).
- **Procesos**: `tree-kill` (parar servidores con todos sus hijos, importante en Windows).
- **Persistencia de la app**: un JSON en `app.getPath('userData')` (p. ej. `electron-store`). Evita bases de datos nativas si no hacen falta.
- **Tests**: `vitest` para la lógica del proceso principal (lectura y escritura de configs, máquina de estados, parseo de transcripts). E2E con Playwright para Electron cuando la base esté estable.

Seguridad de Electron: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `preload` con IPC tipado, sin contenido remoto.

**Detalle importante (macOS/Linux)**: una app lanzada desde el Dock o el Finder no hereda el `PATH` de la shell, así que no encontrará `claude`, `node` ni `npm`. Resuelve el `PATH` del shell de login del usuario al arrancar (estilo `shell-env`/`fix-path`) y úsalo para todos los procesos que lances. En Windows, localiza `claude.exe` con `where`.

---

## 5. Diseño de la interfaz

Inspiración: un multiplexor de terminal moderno. Tres columnas y una barra superior.

```
┌───────────────────────────────────────────────────────────────────────────┐
│ Orquesta            5h ▓▓▓░░░ 41%   7d ▓▓░░░░ 23%            🔔 on   ⚙ app  │
├──────────────┬──────────────────────────────────────┬─────────────────────┤
│ SPACES    +  │ [● Seguridad] [● UI home] [● Audit]  │ proyecto: admin-web │
│ ▸ ~/trabajo  │                                      │ [Agentes][Servidor] │
│   ~/clientes │   (terminal xterm con el claude      │ [⚙ Ajustes]         │
│              │    real del agente seleccionado)     │                     │
│ PROYECTOS    │                                      │ ● Seguridad   12k t │
│ ● admin-web  │                                      │   trabajando · 4m   │
│ ○ api        │                                      │ ● UI home      3k t │
│ ● landing    │                                      │   te necesita       │
│              │                                      │                     │
│ AGENTES      │                                      │ Servidor: ● :3000   │
│ ● Seguridad  │                                      │ [Parar] [Abrir]     │
│ ● UI home    │                                      │                     │
│ ● Audit      │                                      │ [+ Nuevo agente]    │
└──────────────┴──────────────────────────────────────┴─────────────────────┘
```

- **Columna izquierda**: Spaces (añadir y quitar carpetas), proyectos del space activo (con un punto del color del agente "más urgente" del proyecto y otro para el servidor) y la lista de todos los agentes abiertos, agrupados por proyecto.
- **Centro**: pestañas con las terminales de los agentes. Cambiar de pestaña **no** mata el proceso. Más adelante, vista dividida (dos agentes lado a lado).
- **Columna derecha**: panel del proyecto seleccionado con tres pestañas: **Agentes**, **Servidor** y **⚙ Ajustes**. Abajo, el botón **+ Nuevo agente**.
- **Barra superior**: uso de los límites de 5 h y 7 días (de la status line), sonido on/off y ajustes de la app.
- **Atajos**: `Ctrl/Cmd+N` nuevo agente, `Ctrl/Cmd+1..9` cambiar de agente, `Ctrl/Cmd+,` ajustes del proyecto, `Ctrl/Cmd+W` cerrar agente (pide confirmación).
- Textos de la interfaz en **español**.

### Colores de estado

| Estado | Color | Cuándo | Sonido |
|---|---|---|---|
| Nuevo / en espera | gris | Recién abierto, aún sin pedirle nada | — |
| Trabajando | azul (pulso suave) | `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `SubagentStart` | — |
| Te necesita | **naranja** | `Notification` con tipo `permission_prompt`, `elicitation_dialog` o `agent_needs_input` | sí (tono "atención") |
| Terminado | **verde** | `Stop` del agente principal | sí (tono "hecho") |
| Error | rojo | `StopFailure`, o el proceso termina con código ≠ 0 | sí (tono "error") |
| Cerrado | apagado | Fin del PTY o `SessionEnd` | — |

- Genera los sonidos con la **Web Audio API** (sin archivos de audio de terceros) y añade un control de volumen.
- Si la ventana no tiene el foco: **notificación del sistema** (Electron `Notification`) y un contador de agentes que te necesitan en el icono del Dock o la barra de tareas.
- Pasa a azul en cuanto llegue cualquier evento de actividad después de un naranja o un verde.

---

## 6. Arquitectura

### 6.1 Lanzar un agente

Al pulsar **+ Nuevo agente** se abre un diálogo con estos campos:
- **Título** (obligatorio).
- **Tipo**: *Orquestador* (por defecto si existe `.claude/agents/orquestador.md`; lanza con `--agent orquestador`) o *Claude normal*.
- **Aislar en worktree**: activado por defecto si ya hay otro agente activo en ese repo. Lanza con `-w <slug-del-título>`; Claude Code crea el worktree en `<repo>/.claude/worktrees/<nombre>`. Muestra la rama en la tarjeta del agente.
- **Opcional**: modelo, esfuerzo y modo de permisos para esta sesión.

La app genera un UUID y arranca el PTY en el directorio del repo:

```
claude --session-id <uuid> --name "<Título>" [--agent orquestador] [-w <slug>] \
       [--model X] [--effort Y] [--permission-mode Z] \
       --settings <userData>/claude-session-settings.json
```

Variables de entorno del PTY: el `PATH` resuelto + `ORQUESTA_TOKEN` (aleatorio por cada arranque de la app) + `ORQUESTA_PORT`.

Usar `--session-id` da a la app el ID de sesión desde el principio, así que todos los hooks y la status line se asocian al agente correcto sin adivinar nada.

La primera vez en un repo, Claude mostrará el diálogo de confianza del workspace dentro de la terminal; los hooks y la status line no se activan hasta aceptarlo. Es normal.

### 6.2 Recibir el estado (hooks HTTP)

Al arrancar, la app levanta un servidor HTTP **solo en `127.0.0.1`**, en un puerto libre, y (re)genera `claude-session-settings.json` con:
- Hooks `type: "http"` hacia `http://127.0.0.1:<puerto>/hook` para `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `SubagentStart`, `SubagentStop`, `Notification`, `Stop`, `StopFailure` y `SessionEnd`.
- La cabecera `Authorization: Bearer $ORQUESTA_TOKEN` con `allowedEnvVars: ["ORQUESTA_TOKEN"]`.
- Un `timeout` corto (p. ej. 5 s).
- Una `statusLine` (ver 6.3).

El servidor valida el token, asocia por `session_id`, actualiza la máquina de estados del agente y responde **204 sin cuerpo**. Nunca devuelve decisiones.

Comprueba que los hooks de `--settings` se **suman** a los que ya tenga el repo (no los sustituyen). Si no fuera así, avísame antes de seguir.

### 6.3 Tokens, contexto y límites (status line)

En el mismo archivo de settings, `statusLine` apunta a un script Node pequeño que viene con la app. El script:
1. Lee el JSON de stdin.
2. Lo envía por POST a `127.0.0.1:$ORQUESTA_PORT/status` con el token (sin esperar la respuesta más de unos 300 ms).
3. Imprime una línea corta (modelo · % de contexto) y sale con 0.

Si no hay `node` en el PATH, usa el ejecutable de Electron con `ELECTRON_RUN_AS_NODE=1`.

Con esos datos la app muestra:
- **% de contexto** del agente (`context_window.used_percentage`).
- **Coste estimado** (`cost.total_cost_usd`). Con suscripción no es un cobro real: muéstralo como "estimado (precio API)" y que se pueda ocultar.
- **Límites de 5 h y 7 días** (`rate_limits.*.used_percentage` y `resets_at`) en la barra superior.
- **Tokens acumulados**: suma los `usage` de los mensajes del asistente en el `transcript_path` (y en los transcripts de sus subagentes, en `.../subagents/`), leyendo de forma incremental. El formato de los transcripts es interno: parsea de forma defensiva y, si falla, oculta el dato en vez de romper la app.

Esta status line sustituye a la del usuario solo en las sesiones abiertas desde la app.

### 6.4 Servidor de desarrollo

La configuración del servidor **no** va al repo; se guarda en la config de la app, por proyecto:
- Una lista de servidores con nombre, comando, subcarpeta, puerto (opcional) y variables de entorno.
- **Autodetección** para proponer un comando: scripts `dev`/`start` de `package.json` (detecta el gestor por el lockfile: npm, pnpm, yarn o bun), `docker-compose.yml`, `Makefile`, `manage.py`…

Funcionamiento:
- Se ejecuta en un PTY propio, con sus logs en una pestaña de terminal.
- Estado: apagado, arrancando, **arriba** (verde) o error (rojo). "Arriba" se decide por el puerto configurado o por la primera URL `http://localhost:NNNN` / `127.0.0.1:NNNN` que aparezca en la salida, más una comprobación TCP.
- Botones: **Levantar**, **Parar** (`tree-kill`), **Reiniciar**, **Abrir en el navegador** y **Ver logs**.
- Si el puerto está ocupado antes de arrancar, avisa.
- Al cerrar la app, pregunta si parar los servidores que siguen activos.

### 6.5 Ajustes del proyecto (⚙)

Cada sección lee y escribe archivos reales. Selector de ámbito donde aplique: **Compartido** (`.claude/settings.json`, se versiona) o **Solo yo** (`.claude/settings.local.json`).

| Sección | Archivo(s) | Qué se puede hacer |
|---|---|---|
| **CLAUDE.md** | `CLAUDE.md` (o `.claude/CLAUDE.md` si es el que existe) y `CLAUDE.local.md` | Editor markdown con vista previa |
| **Límites y modelo** | `env` y claves de settings | Máximo de subagentes simultáneos (`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`, deslizador), profundidad de anidamiento (`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`), modelo y esfuerzo por defecto de los subagentes (`CLAUDE_CODE_SUBAGENT_MODEL`, `CLAUDE_CODE_SUBAGENT_EFFORT`), y `model` / `effortLevel` de la sesión |
| **Orquestador** | `.claude/agents/orquestador.md` | Formulario del frontmatter + editor del cuerpo. Si no existe, ofrece crearlo desde una plantilla |
| **Agentes** | `.claude/agents/*.md` | Lista, crear, editar y borrar. Formulario: nombre, descripción, modelo (inherit/sonnet/opus/haiku/fable), esfuerzo, herramientas (multiselección), aislamiento en worktree, memoria, segundo plano + cuerpo |
| **Hooks** | `hooks` en settings | Lista por evento; añadir, editar y borrar hooks de comando. Para "desactivar" sin borrar, guarda una copia en la config de la app y quítalo del archivo |
| **Skills** | `.claude/skills/<nombre>/SKILL.md` | Lista, crear desde plantilla, editar |
| **MCP** | `.mcp.json` (`mcpServers`) | Añadir, editar y borrar servidores stdio (comando, argumentos, entorno) o http (url, cabeceras) |
| **Permisos** *(fase posterior)* | `permissions.allow/deny` | Listas editables |

Reglas comunes:
- Validar con zod.
- Al guardar, mostrar el **diff** y pedir confirmación.
- Conservar las claves desconocidas y el orden en lo posible (JSON con 2 espacios; frontmatter YAML sin tocar el cuerpo).
- Vigilar los archivos: si cambian fuera de la app (por ejemplo porque Claude los edita), recargar y avisar si había cambios sin guardar.
- Indicar qué cambios necesitan una sesión nueva para aplicarse (p. ej. MCP o agentes) y ofrecer "Reiniciar agente".
- Las variables de `env`, los hooks y los nombres de agentes tienen formato libre: además del formulario, deja siempre una vista **"JSON / texto crudo"** como salida de emergencia.

### 6.6 Persistencia y reanudar

La app guarda por agente: `id` (el mismo UUID de sesión), título, proyecto, worktree, fecha y último estado.

Al reabrir la app, los agentes cerrados aparecen como **dormidos**, con un botón **Reanudar** que lanza `claude --resume <uuid>` en el mismo directorio (el del worktree si lo había). También se puede **archivar** un agente para quitarlo de la lista.

Borrar worktrees: nunca sin confirmación explícita, y avisando si hay cambios sin commitear o commits sin subir.

### 6.7 Árbol de subagentes *(fase final)*

En la pestaña Agentes, al expandir un agente se ven sus subagentes con su estado (en marcha, terminado o fallido), su modelo y, al pulsar, un resumen de su conversación. Datos: los eventos `SubagentStart` y `SubagentStop` (campo `agent_id`) y los transcripts de `.../subagents/`.

---

## 7. Fases y criterios de aceptación

Trabaja por fases. **Para al final de cada fase** para que la pruebe antes de seguir.

**Fase 1 — Spaces, proyectos y agentes en terminal**
- Añadir y quitar spaces (selector de carpeta). Se listan los repos (subcarpetas con `.git`; también la propia carpeta si es un repo).
- "+ Nuevo agente" con título, tipo y opción de worktree → terminal con `claude` real en ese repo.
- Pestañas; cambiar de agente no mata procesos; cerrar pide confirmación; redimensionar ajusta el PTY.
- ✅ Acepto si: abro 3 agentes en 2 repos distintos (dos en el mismo repo, uno con worktree), los alterno, escribo en cada uno y todos siguen vivos.

**Fase 2 — Estados, colores, sonidos y tokens**
- Servidor de hooks, settings de sesión generados, script de status line y máquina de estados.
- Colores, sonidos, notificaciones del sistema, contador en el icono.
- % de contexto, tokens acumulados, coste estimado y límites de 5 h / 7 d.
- ✅ Acepto si: le pido a un agente algo que requiere permiso → se pone naranja y suena; lo apruebo → azul; termina → verde y suena; los números de tokens se actualizan.

**Fase 3 — Servidor de desarrollo**
- Configuración por proyecto con autodetección, levantar, parar, reiniciar, abrir, logs y estado.
- ✅ Acepto si: en un repo con `npm run dev` lo levanto, se pone verde con su puerto, lo abro en el navegador y al pararlo no quedan procesos huérfanos.

**Fase 4 — Ajustes del proyecto**
- Todas las secciones de 6.5 con diff, validación y recarga en vivo.
- ✅ Acepto si: cambio el máximo de subagentes de 5 a 3 en la UI y veo el cambio exacto en `.claude/settings.json`; edito el CLAUDE.md y el orquestador desde la app; añado un MCP y aparece en `.mcp.json`; un JSON inválido no se guarda nunca.

**Fase 5 — Reanudar, árbol de subagentes y pulido**
- Persistencia, Reanudar y Archivar, árbol de subagentes, vista dividida, atajos y ajustes de la app (sonido, tema).
- ✅ Acepto si: cierro la app con 3 agentes, la reabro, los reanudo y siguen con su conversación.

---

## 8. Cómo quiero que trabajes

- Empieza en **modo plan**: verifica lo de la sección 3, detecta mi sistema operativo y propónme la estructura del repo y el plan de la Fase 1. No escribas código hasta que lo apruebe.
- Tú eres el **orquestador**. Las tareas pequeñas, hazlas tú. Las grandes, delégalas en subagentes (máximo 5 a la vez), cada uno con un módulo claro y archivos propios para no pisarse. Sugerencia de reparto:
  - `frontend`: renderer, componentes, estilos, xterm.
  - `electron-main`: PTY, procesos, servidor de hooks, IPC, persistencia.
  - `config-io`: lectura y escritura de CLAUDE.md, settings, agentes, skills y MCP, con tests de ida y vuelta.
  - `verificador`: solo lectura más ejecución de tests y de la app. Revisa cada fase contra sus criterios antes de dármela por terminada.
- Cada fase termina con tests en verde, la app arrancando con `npm run dev` y una lista corta de lo que debo probar.
- No añadas dependencias pesadas sin decírmelo. No metas telemetría.
- Commits pequeños y descriptivos, uno por paso lógico.
- Escríbeme en español.
