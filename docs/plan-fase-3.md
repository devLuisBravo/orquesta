# Orquesta: ajustes tras la Fase 2, app instalable y Fase 3 (servidor de desarrollo)

## Contexto

Tus comentarios tras probar la Fase 2:
1. Orquesta tiene que ser una **app instalable y portátil**: se instala sin terminal, se pasa al portátil o a un amigo, eligen su carpeta, inician sesión en Claude y a trabajar.
2. Tu sonido global y el de Orquesta sonaban a la vez.
3. UI: **proyectos a la izquierda y agentes a la derecha**. Las pestañas de arriba sobran.
4. El coste no te sirve porque pagas cuota. Quieres el **% del límite de 5 h** que gasta cada agente y el **contexto de 0 a 100**, que se ponga rojo cerca del tope.
5. Tus agentes son orquestadores: quieres **ver sus subagentes** en la barra derecha, aunque sea un vistazo.
6. Después, seguir con la **Fase 3**.

**Ya hecho:** `~/.claude/sounds/play-notify.ps1` sale sin sonar si existe `ORQUESTA_AGENT_ID`. Todos los agentes de Orquesta llevan esa variable, así que dentro de Orquesta suena solo la app y en tus terminales normales sigue sonando tu clip. Probado: con la variable sale en 0,4 s sin reproducir nada.

## Comprobado antes de planificar

- **`claude auth status`** devuelve JSON, con código de salida 0 si hay sesión y 1 si no. Lo he ejecutado y solo trae datos de cuenta, ninguna credencial: `loggedIn`, `authMethod`, `email`, `orgName`, `subscriptionType`, `planTier`, `projectsDirectory`… Para iniciar sesión: `claude auth login`.
- **Instalador oficial:** `irm https://claude.ai/install.ps1 | iex` en Windows y `curl -fsSL https://claude.ai/install.sh | bash` en macOS y Linux. Deja `claude` en `~/.local/bin`.
- **Subagentes**, según la doc de hooks y transcripts reales de esta sesión:
  - `SubagentStart` trae `agent_id` y `agent_type`.
  - `SubagentStop` añade `agent_transcript_path` y `last_assistant_message`.
  - Los hooks de herramientas que corren dentro de un subagente llevan `agent_id` y `agent_type`.
  - La herramienta que los lanza se llama `Agent` y su `tool_input` trae `description`, `subagent_type` y `model`.
  - Junto a cada transcript de subagente hay un `agent-<id>.meta.json` con `description`, `agentType`, `model` y `finished`. Es un formato interno, así que se lee de forma defensiva.
  - Los subagentes internos de Claude Code llegan con `agent_type` vacío: se ocultan.
  - **Falta comprobar en la integración** que el `agent_id` del hook coincide con el nombre del `.meta.json`.
- **`node-pty` 1.1** trae binarios precompilados para win32 x64/arm64 y darwin x64/arm64. Para empaquetar basta con sacarlo del asar, sin recompilar y sin Build Tools.

## Bloque A: UI de proyectos y agentes

**A1. Distribución**
- **Izquierda:** Spaces y Proyectos.
  - Se quita la sección «Agentes».
  - Cada proyecto lleva el punto del agente más urgente, un número naranja solo si alguno te necesita y, con la Fase 3, un segundo punto para el servidor.
  - Cada space lleva también su punto: así ves si te necesitan en otro space.
- **Centro: fuera las pestañas.**
  - Arriba, una cabecera del agente activo: punto, título, estado, rama, modelo y botón de cerrar o quitar.
  - El centro siempre muestra un agente del proyecto seleccionado. Al cambiar de proyecto vuelve el último agente que viste en él; si no tiene ninguno, aparece un estado vacío con «+ Nuevo agente».
  - Las terminales siguen montadas y no muere ningún proceso.
  - Al pulsar una notificación se selecciona el space, el proyecto y el agente.
- **Derecha:** el panel del proyecto con Agentes, Servidor y Ajustes. Las tarjetas son la forma de cambiar de agente.

**A2. Métricas de la tarjeta**
- Fuera el coste y la opción «mostrar coste» de ⚙. El coste solo se sigue usando por dentro, para el cálculo de abajo.
- **Contexto:** barra de 0 a 100 con su %. Neutra por debajo de 70, ámbar de 70 a 85 y roja desde 85.
- **5 h:** «~4 % de 5h», la parte estimada del límite de 5 h que ha gastado ese agente en la ventana actual.
  - Cálculo (en main, `stats/limitShare.ts`, función pura con tests): cada vez que sube el % de 5 h de la status line, la subida se reparte entre los agentes cuyo coste estimado subió desde la lectura anterior, en proporción a ese coste.
  - Se pone a cero cuando se reinicia la ventana.
  - El uso de fuera de Orquesta que coincida en el tiempo se atribuye también, así que el tooltip lo presenta como estimación.

**A3. Subagentes en la barra derecha**
Adelanta el árbol de subagentes del HANDOFF §6.7, previsto para la Fase 5.
- Bajo cada tarjeta, plegable, la lista de sus subagentes:
  - Punto azul si está en marcha, verde si terminó, gris si quedó interrumpido.
  - Tipo, descripción, tiempo y herramienta actual («Read agentManager.ts», «Bash npm test»).
  - Se muestran los que están en marcha y los 5 últimos terminados.
- **Vistazo:** al pulsar un subagente se abre un popover con:
  - Sus últimas ~15 acciones, en una línea cada una.
  - Su último mensaje: el `last_assistant_message` si ya terminó, o el final de su transcript si sigue en marcha.
  - Es solo lectura y solo se lee dentro de `~/.claude/projects`.
- **Datos (main, `agents/subagents.ts`):**
  - Fuentes: los hooks de arriba y el `.meta.json`. Si el `.meta.json` no está, la descripción sale del `PreToolUse` de `Agent`, emparejado por tipo y en orden de llegada.
  - Topes: 50 subagentes por agente y 20 acciones por subagente.
  - Las actualizaciones que vienen de subagentes se agrupan, como mucho 4 por segundo por agente.

## Bloque B: app instalable y portátil

**B1. Empaquetado** con `electron-builder`. Es una **dependencia de desarrollo nueva y pesada** (descarga NSIS al compilar). Es lo que recomienda electron-vite.
- **Windows:** instalador NSIS por usuario (sin pedir administrador), con acceso en el menú Inicio y el escritorio y desinstalador: `Orquesta-Setup-0.3.0.exe`.
- **macOS** (`.dmg`) y **Linux** (AppImage) quedan configurados, pero se compilan en esa máquina con `npm run dist:mac` o `npm run dist:linux`: desde Windows no se puede generar un `.dmg`.
- `asarUnpack` de `node-pty` y `npmRebuild: false`.
- **Sin firma** (cuesta dinero). La primera vez:
  - En Windows, SmartScreen dice «Windows protegió tu PC»: «Más información» y luego «Ejecutar de todas formas».
  - En Mac: clic derecho y «Abrir».
- **Icono propio**, sencillo, dibujado en SVG y pasado a PNG con Electron sin ventana visible.
- El `appId` `com.orquesta.app` coincide con el de `notify.ts`, para que las notificaciones funcionen ya instalada.
- La status line en un equipo sin Node usa `Orquesta.exe` con `ELECTRON_RUN_AS_NODE` (ya existe en `hooks/sessionSettings.ts`). Se prueba en la versión empaquetada.
- **Datos:** `%APPDATA%\Orquesta`, la misma carpeta que usa hoy `npm run dev`. La app instalada verá tus spaces, pero no podrás abrir las dos a la vez.

**B2. Bienvenida al primer arranque.** Aparece si no hay spaces, si no está `claude` o si no hay sesión. Tiene tres pasos:
1. **Claude Code:**
   - Si está, se muestra la versión.
   - Si no, botón **«Instalar»**: ejecuta el comando oficial (fijo en main, nunca llega del renderer) en una terminal visible dentro de Orquesta. Luego, **«Buscar de nuevo»**, sin reiniciar.
   - `findClaude` mirará también en `~/.local/bin`: justo después de instalar, el PATH del proceso aún no lo incluye.
2. **Sesión:**
   - `claude auth status`: «Conectado como x@y · Team».
   - Si no hay sesión, **«Iniciar sesión»** abre una terminal con `claude auth login`. El login lo hace Claude en el navegador y Orquesta no ve ningún token.
   - Al terminar, se vuelve a comprobar.
3. **Tu carpeta de proyectos:** añadir el space.

La cuenta también se ve en ⚙ app. Las terminales de instalar e iniciar sesión usan el mismo ejecutor de PTY que los servidores de la Fase 3.

## Bloque C: Fase 3, servidor de desarrollo (HANDOFF §6.4)

- **Configuración por proyecto** en `orquesta.json` (en userData, no en el repo): una lista de servidores con nombre, comando, subcarpeta, puerto opcional y variables de entorno.
- **Autodetección**: solo propone, y nunca ejecuta nada sin tu clic; ves el comando exacto antes de guardarlo. Mira la raíz y las subcarpetas de primer nivel:
  - Scripts `dev` y `start` de `package.json`, con el gestor según el lockfile (pnpm, yarn, bun o npm).
  - `docker-compose.yml` o `compose.yaml` → `docker compose up`.
  - `Makefile` con objetivo `dev`, `run` o `serve`.
  - `manage.py` → `python manage.py runserver`.
- **Ejecución** en su propio PTY:
  - Con la shell del usuario: `cmd.exe /d /s /c` en Windows y `$SHELL -lc` en macOS y Linux.
  - Con el PATH resuelto y las variables del servidor, y sin las variables `ORQUESTA_*` ni las de la sesión padre (se reutiliza el filtro de `buildPtyEnv`).
  - Admite escribir, por ejemplo `r` para reiniciar Vite.
- **Estados:**
  - Apagado: gris.
  - Arrancando: azul.
  - **Arriba**: verde. Cuenta como arriba si la conexión TCP funciona al puerto configurado o, si no hay puerto, al de la primera URL `http://localhost|127.0.0.1|0.0.0.0|[::1]:NNNN` que salga en la salida (sin códigos ANSI). Se prueba en 127.0.0.1 y en ::1, porque Vite escucha en ::1.
  - **Error**: rojo. Si el proceso termina con código ≠ 0 sin que lo pidas, se muestra la última línea.
- **Antes de levantarlo:** si el puerto configurado está ocupado, se avisa con la opción «Levantar igualmente».
- **Parar:**
  - Foto del árbol de procesos, `tree-kill` (dependencia nueva y pequeña, prevista en el HANDOFF) y repaso de supervivientes por PID y `CreationDate`.
  - Se reutilizan `snapshotTree` y `reapSurvivors` de `agents/processTree.ts`. En macOS y Linux se añaden sus operaciones con `ps`.
  - **Reiniciar** = parar + levantar.
- **Abrir** con `shell.openExternal(http://localhost:<puerto>)`. La URL se construye en main a partir del puerto, nunca llega del renderer.
- **Logs:** «Ver logs» lleva su terminal al centro, con la cabecera «Servidor · dev · :3000». Al pulsar un agente se vuelve a él.
- **Pestaña Servidor:**
  - Lista con estado y puerto, y los botones Levantar, Parar, Reiniciar, Abrir y Logs.
  - Formulario de edición y «Detectar».
- **Al cerrar la app**, la confirmación actual cuenta también los servidores activos y los para antes de salir.

## Ejecución y reparto

**Paso 0 (yo)**
- Contrato en `src/shared/` (`types.ts`, `ipc.ts`, `schemas.ts`):
  - `SubagentSummary` y el vistazo.
  - `limitSharePercent`.
  - `AuthStatus`.
  - Las tareas de PTY de bienvenida.
  - `DevServerConfig`, `DevServerRuntime` y su IPC.
  - Sacar `showCost` de los ajustes, admitiendo que los archivos antiguos lo traigan.
- `npm i -D electron-builder` y `npm i tree-kill`.
- Commits `feat(shared): …` y `build: …`.

**Paso 1: dos subagentes en paralelo** (carpetas propias, sin tocar `package.json` ni `shared/`, sin commits)
- **electron-main** (Opus 5.5, esfuerzo `high`):
  - Archivos: `agents/subagents.ts`, `stats/limitShare.ts`, `env/claudeAuth.ts` y la búsqueda en `~/.local/bin`, `servers/` (detect, runner, puertos, parada) y el IPC, el store y el cierre.
  - Tests:
    - Correlación de subagentes y topes.
    - Reparto del 5 h, incluido el cambio de ventana.
    - Parseo de `auth status`.
    - Autodetección con cada gestor.
    - Detección de URL con ANSI.
    - Puerto ocupado.
    - Parada sin huérfanos, con un proceso nieto real.
- **frontend** (Opus 5.5, `medium`): la distribución nueva, las tarjetas (barra de contexto y 5 h), los subagentes con su vistazo, la bienvenida, la pestaña Servidor y los logs en el centro.
- **Yo, mientras tanto:** `electron-builder.yml`, el icono y los scripts `dist:*`.

**Paso 2: integración (yo, por CDP)**, con `userData` del scratchpad, el sonido silenciado, las notificaciones sustituidas y `shell.openExternal` sustituido para que no se abra tu navegador.
- Comprobaciones con agentes de verdad:
  - Un agente `haiku` que lance 2 subagentes `Explore`: deben verse con su vistazo.
  - El % de 5 h se mueve.
  - La barra de contexto cambia de color.
- Comprobaciones del servidor:
  - En un repo de prueba cuyo `dev` levanta un servidor Node con un proceso nieto: se pone verde con su puerto y, al pararlo, no queda ningún proceso.
  - Aviso de puerto ocupado.
- **Versión empaquetada:**
  - `dist:win` y luego `win-unpacked\Orquesta.exe` con `--user-data-dir` del scratchpad.
  - Arranca, lanza un agente y los colores funcionan.
  - La status line funciona con un PATH sin Node.
  - **No ejecuto el instalador en tu equipo**: eso lo haces tú.

**Paso 3: verificador** (Sonnet, `medium`).

**Cierre**
- `CLAUDE.md` y `docs/plan-fase-3.md`.
- Commits pequeños, sin push.
- **Parar.**

## Verificación

**Automática:** `typecheck`, `lint`, `test` y `build`, más `dist:win` sin errores.

**Para ti, al final:**
1. Instala `dist\Orquesta-Setup-0.3.0.exe` y ábrela desde el menú Inicio, sin terminal. Siguen tus spaces.
2. Izquierda: proyectos con su punto. Derecha: sus agentes. Ya no hay pestañas arriba.
3. Las tarjetas muestran el contexto con barra (ámbar y luego rojo) y «~X % de 5h», sin coste.
4. Pide a un orquestador algo que lance subagentes: aparecen bajo su tarjeta y al pulsarlos ves qué hacen.
5. Servidor: «Detectar», levantar `npm run dev` de un repo, se pone verde con el puerto, «Abrir» y, al «Parar», no quedan procesos.
6. Para un amigo o tu portátil: pásale el `.exe`, que lo abra, siga la bienvenida (instalar Claude, iniciar sesión, elegir carpeta) y empiece.

---

**Estado (03/12/2026):** implementado y verificado. Pendiente de tu prueba manual.

**Cambios respecto al plan:**
- **ZIP portátil en vez de instalador en Windows.** Este equipo tiene **Smart App Control** activado y bloquea los .exe sin firma y sin reputación. Con él no compila el instalador NSIS (al compilarse ejecuta un .exe temporal) ni arranca el `Orquesta.exe` que modifica electron-builder.
  - Solución sin coste: `Orquesta.exe` es el `electron.exe` oficial sin modificar, que tiene reputación. Lo hacen `build/afterPack.cjs` y `signAndEditExecutable: false`.
  - La app crea al arrancar su acceso en el menú Inicio con el AppUserModelID (sin él, Windows no muestra las notificaciones). Usa `resources/icon.ico`.
  - El instalador sigue disponible con `npm run dist:win-installer` para equipos sin Smart App Control.
  - Solución definitiva: firma de código (Azure Artifact Signing o un certificado OV).
- **Bienvenida** a pantalla completa solo sin spaces. Si ya hay spaces y falta `claude` o la sesión, aparecen avisos con «Instalar» o «Iniciar sesión».
- `orquesta.json` con BOM ya no se trata como corrupto.
- El verificador encontró dos carreras en los servidores (parar mientras arranca y sondeo duplicado). Están arregladas y tienen tests que fallan sin el arreglo.
