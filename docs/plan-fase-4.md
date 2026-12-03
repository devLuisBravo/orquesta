# Orquesta: colores y varias terminales + Fase 4 (ajustes del proyecto)

## Contexto

Ya probaste la Fase 3 y todo funciona. Ahora pides:
1. **Spaces**: un icono de carpeta en lugar del círculo de estado. Los círculos se quedan solo en los proyectos.
2. **Pestañas Agentes, Servidor y Ajustes**: un icono en cada una.
3. **Un color propio por agente**, para distinguirlos cuando un proyecto tiene muchos, y que ese color se vea en su terminal.
4. **Varias terminales abiertas a la vez**, para hablar con varios agentes en paralelo, abriéndolas y cerrándolas como quieras y distinguidas por su color.
5. Seguir con la **Fase 4**: ajustes del proyecto (HANDOFF §6.5).

## Bloque A: UI

**A1. Spaces.** Icono de carpeta en lugar del círculo. El space activo queda resaltado, como ahora.

**A2. Pestañas** con icono: Agentes (agentes), Servidor (servidor) y ⚙ Ajustes.

**A3. Color por agente**
- Paleta de 8 colores pensada para no confundirse con los de estado. El color de estado sigue siendo un punto redondo; el del agente, una barra o un borde.
- **Al lanzarlo:** el primer color que aún no usa ningún agente del proyecto. En el diálogo de nuevo agente se puede elegir otro.
- **Para cambiarlo:** clic en la muestra de color, en la tarjeta o en la cabecera de su terminal.
- Se guarda en el registro del agente.
- **Dónde se ve:**
  - En la tarjeta, una barra a la izquierda.
  - En la terminal, la cabecera con su color y un borde del mismo color, más intenso en la que tiene el foco.

**A4. Varias terminales a la vez**
- **Rejilla en el centro.** Muestra los paneles del proyecto seleccionado: 1 a pantalla completa, 2 lado a lado, 3, 2×2…, hasta 6.
- **Cabecera de cada panel:**
  - Color, título, estado, rama, modelo y % de contexto.
  - Botones: **maximizar o restaurar**, **cerrar panel** (el agente sigue vivo) y **cerrar agente** (con confirmación).
- **Desde la tarjeta:**
  - Clic: lo muestra en el panel con foco o, si ya está abierto, le da el foco.
  - Botón **«Abrir al lado»**: lo abre en un panel nuevo.
- **Logs:** los de un servidor también se abren como panel.
- **Por proyecto:** cada uno recuerda sus paneles.
- **Sin recrear terminales:** cada xterm se coloca en su celda y no se pierde salida. WebGL solo se usa mientras la terminal se ve; así, con muchos agentes, no se agota el límite de contextos de Chromium.

## Bloque B: Fase 4, ajustes del proyecto

**Comprobado en la doc de Claude Code (03/12/2026)**
- **Variables de entorno** (van en `env` de `.claude/settings.json`):
  - `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`: por defecto ≥20; entero positivo.
  - `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`: por defecto 3; con 1 se desactiva el anidado.
  - `CLAUDE_CODE_SUBAGENT_MODEL`: alias, ID completo o `inherit`.
  - `CLAUDE_CODE_SUBAGENT_EFFORT`: de `low` a `max`.
- **`model`** sí. **`effortLevel` se ignora en Opus, Sonnet y Haiku 5.5 y en Fable 5.2** (`/effort` guarda en otro sitio), así que **no lo pongo en el formulario**: el esfuerzo ya se elige al lanzar cada agente en Orquesta. Queda disponible en la vista cruda.
- **Agentes (`.claude/agents/*.md`):**
  - Obligatorios: `name` y `description`. `--agent` usa el `name`, no el nombre del archivo.
  - Opcionales: `model` (`inherit`, `sonnet`, `opus`, `haiku`, `fable` o un ID), `effort`, `tools`, `disallowedTools`, `isolation: worktree`, `memory` (`user`, `project`, `local`), `background`, `color` (8 valores), `permissionMode`, `skills`, `maxTurns`…
  - Las claves desconocidas se ignoran.
- **Skills**: todos los campos son opcionales (`name`, `description`, `allowed-tools`, `model`, `effort`…).
- **Hooks**: `{"hooks": {"<Evento>": [{"matcher", "hooks": [{"type": "command", "command", "timeout", "async"}]}]}}`, con 34 eventos.
- **`.mcp.json`**: `mcpServers`, con stdio (`command`, `args`, `env`) o http (`type: "http"`, `url`, `headers`). `sse` está obsoleto.
- **`CLAUDE.local.md`** sigue soportado.
- **Qué se recarga en caliente:**
  - Agentes, skills y settings (hooks, permisos): sí.
  - `model`: necesita sesión nueva.
  - `env`, MCP y CLAUDE.md: la doc no lo dice. La app avisará: «puede necesitar una sesión nueva».

**Interfaz**
- La pestaña ⚙ Ajustes lista las secciones y marca qué archivos existen.
- Al pulsar una sección, su editor se abre en el **centro**, a lo ancho, con un botón «Volver a las terminales».

**Secciones**
1. **CLAUDE.md:**
   - Editor con vista previa del markdown, saneada: no ejecuta HTML ni scripts del repo.
   - Edita `CLAUDE.md` o `.claude/CLAUDE.md` (el que exista) y `CLAUDE.local.md`.
2. **Límites y modelo:**
   - Selector de ámbito: **Compartido** (`.claude/settings.json`) o **Solo yo** (`.local`).
   - Máximo de subagentes a la vez.
   - Profundidad de anidamiento.
   - Modelo y esfuerzo por defecto de los subagentes.
   - `model` de la sesión.
3. **Orquestador** (`.claude/agents/orquestador.md`):
   - Formulario del frontmatter más el cuerpo.
   - Si no existe, se crea desde una plantilla en español: delegar en subagentes, verificar, informar.
4. **Agentes:**
   - Listar, crear, editar y borrar `.claude/agents/*.md`.
   - Formulario con los campos documentados más el cuerpo. Se conservan las claves que no conocemos.
5. **Hooks:**
   - Lista por evento del ámbito elegido.
   - Añadir, editar y borrar hooks de comando.
   - **Desactivar** guarda una copia en la configuración de Orquesta y lo quita del archivo; **reactivar** lo devuelve.
   - Los hooks de Orquesta no aparecen aquí: van en `--settings`.
6. **Skills:**
   - Listar, crear desde plantilla y editar.
   - Borrar solo si la carpeta no tiene más que `SKILL.md`.
7. **MCP:** añadir, editar y borrar servidores stdio o http en `.mcp.json`.

Todas las secciones tienen además la vista **«JSON / texto crudo»**.

**Reglas comunes**, en main (`src/main/config/`, con tests)
- **El renderer nunca envía rutas.** Manda el proyecto, el tipo de archivo y, si hace falta, un nombre validado. Main resuelve la ruta dentro del repo (con realpath, sin que un enlace la saque fuera) y solo toca esos archivos.
- **Guardar en tres pasos:**
  1. **Vista previa:** main aplica el cambio sobre el archivo actual y devuelve el texto nuevo, el **diff** y la validación.
  2. **Confirmas.**
  3. **Se escribe**, comprobando que el archivo no cambió mientras tanto. Si cambió: «cambió fuera de la app, recarga».
- **Validación con zod** de settings, `.mcp.json` y frontmatter. **Un JSON o YAML inválido no se escribe nunca.**
- **Se conserva lo que no tocas:** claves desconocidas y orden. JSON con 2 espacios; el YAML se edita con la API `Document` de `yaml`, que respeta comentarios y no toca el cuerpo.
- **Escritura atómica** (`writeFileAtomic`).
- **Vigilancia en vivo** con `chokidar` de los archivos de configuración del proyecto mientras el panel está abierto. Si cambian fuera y tienes cambios sin guardar, se avisa.
- **Nunca** se toca `~/.claude` ni el `--settings` de Orquesta.

**Dependencias nuevas (te pregunto):**
- `yaml` y `chokidar`, ya previstas en el HANDOFF.
- `diff` (jsdiff), para el diff.
- `marked` y `dompurify`, para la vista previa saneada del markdown.

Todas son pequeñas y ninguna tiene telemetría.

## Ejecución

**Paso 0 (yo)**
- Contrato:
  - `AgentRecord.color`, `LaunchRequest.color` y `agentSetColor`.
  - Tipos e IPC de configuración: `ConfigFileRef`, `ConfigEdit`, `read`, `overview`, `preview`, `apply` y `watch`, más los hooks desactivados.
- Instalar las dependencias.
- Commits.

**Paso 1: tres subagentes en paralelo** (carpetas propias, sin commits)
- **config-io** (Opus 5.5, esfuerzo `high`, porque escribe en tus repos):
  - Ámbito: `src/main/config/**`, su IPC, los hooks desactivados en el store y el color del agente en main.
  - Tests:
    - Ida y vuelta conservando claves, orden y comentarios.
    - Lo inválido nunca se escribe.
    - Conflicto si el archivo cambió.
    - Rutas que intentan escapar (`..`, enlaces).
    - Cada tipo de edición.
- **ui-panes** (Opus 5.5, `medium`): A1–A4.
- **ui-settings** (Opus 5.5, `medium`): la pestaña Ajustes y los editores del centro, en `components/settings/` con su propio store. ui-panes reserva en el centro el punto donde se monta.

**Paso 2: integración (yo, por CDP, en repos de prueba; nunca en los tuyos)**
- Criterio de aceptación (HANDOFF):
  - Cambio el máximo de subagentes de 5 a 3 en la UI y aparece ese cambio exacto en `.claude/settings.json`.
  - Edito CLAUDE.md y el orquestador desde la app.
  - Añado un MCP y aparece en `.mcp.json`.
  - Un JSON inválido no se guarda nunca.
- Además:
  - Un cambio hecho fuera de la app se detecta.
  - Tres agentes con colores distintos en la rejilla, escribiendo en cada uno.

**Paso 3: verificador** (Sonnet, `medium`). Revisa sobre todo:
- Que solo se escribe dentro del repo.
- Que nunca se escribe nada inválido.
- Que no se pierden datos.

**Cierre**
- `CLAUDE.md` y `docs/plan-fase-4.md`.
- ZIP portátil regenerado.
- **Parar.**

## Verificación

**Automática:** `typecheck`, `lint`, `test`, `build` y `dist:win`.

**Para ti** (con el ZIP nuevo):
1. Spaces con icono de carpeta. Las pestañas tienen icono.
2. Lanza 3 agentes en un proyecto: cada uno con su color, en la tarjeta y en su terminal.
3. Con «Abrir al lado», ponlos en rejilla, escribe en cada uno, maximiza uno y cierra paneles. Los agentes siguen vivos.
4. ⚙ Ajustes en un repo tuyo:
   - Cambia el máximo de subagentes: el diff muestra justo esa línea y queda en `.claude/settings.json`.
   - Edita el CLAUDE.md y el orquestador.
   - Añade un MCP.
   - En la vista cruda, un JSON roto no se puede guardar.

---

**Estado (03/12/2026):** implementado y verificado. Pendiente de tu prueba manual.

**Cambios respecto al plan:**
- **Ediciones mínimas de JSON** (`jsonc-parser` para las posiciones y un generador propio de ediciones). En la integración real, `JSON.stringify` reformateaba los arrays compactos: un 5 → 3 daba +17 −5. Ahora da +1 −1 y el resto queda byte a byte. Lo respalda un fuzz de 20.000 casos.
- **Un agente nuevo se abre al lado** si queda hueco, en vez de sustituir al panel con foco.
- Pulsar una tarjeta o «Logs» cierra los ajustes de ese proyecto y vuelve a las terminales.
- Un `CLAUDE.md` que es enlace simbólico (por ejemplo a `AGENTS.md`) se actualiza a través del enlace sin romperlo.
- **Limitación conocida:** desactivar el único hook de un settings quita el objeto `hooks` vacío. Al reactivarlo vuelve al final del archivo y con formato expandido; el contenido es el mismo.
