# Orquesta: plan de la Fase 2 (estados, colores, sonidos y tokens)

> **Estado (03/12/2026):** Fase 2 implementada, integrada y verificada (typecheck, lint, 199 tests, build y prueba real con `claude`). Se confirmó en la práctica que el 204 no decide (el diálogo de permiso aparece) y que con plan Team sí llegan los límites 5h/7d. Tras la verificación, desde un estado de reposo solo el agente principal reabre el trabajo: Claude Code lanza subagentes internos después de `Stop`.
> **Pendiente:** la verificación manual de Luis (sección Verificación).

## Contexto

La Fase 1 está aceptada: agentes `claude` reales en pestañas que no mueren. La Fase 2 hace que cada agente **diga qué está haciendo**:
- Un color por estado: gris en espera, azul trabajando, naranja te necesita, verde terminado, rojo error y apagado cerrado.
- Sonido al necesitarte o al terminar, notificación del sistema si la ventana no tiene el foco y contador en la barra de tareas.
- Por agente: % de contexto, tokens acumulados y coste estimado. Arriba, los límites de 5 h y 7 d.

Criterio de aceptación (HANDOFF §7): pido algo que requiere permiso → naranja y suena; lo apruebo → azul; termina → verde y suena; los tokens se actualizan.

## Verificado antes de planificar (03/12/2026, Claude Code 2.1.335)

**En la práctica** (PTY real en un repo de prueba, sin coste de API):
- ✅ **Los hooks de `--settings` se suman a los del repo**: se dispararon el `SessionStart` del repo y el de `--settings`.
- ✅ El hook `http` de `--settings` funciona. `Authorization: Bearer $ORQUESTA_TOKEN` llega sustituido con `allowedEnvVars`, el `session_id` coincide con nuestro `--session-id` y el 204 se acepta.
- ✅ La `statusLine` de `--settings` se ejecuta al arrancar, sin pregunta previa, y recibe `session_id`, `transcript_path`, `context_window`, `cost` y `model`. `rate_limits` no llega hasta la primera respuesta.
- ✅ Transcripts: cada mensaje del asistente se repite en varias líneas con su `usage` (128 de 168 `id` repetidos), así que hay que **deduplicar por `message.id`**. Los subagentes van en `<sesión>/subagents/agent-*.jsonl`.
- ✅ Tus settings no tienen `allowedHttpHookUrls`, `httpHookAllowedEnvVars`, `disableAllHooks` ni settings gestionados. Tampoco tienes `statusLine` propia, así que no se pisa nada.

**En la documentación** (citas leídas en /hooks, /statusline, /settings y /cli-reference):
- Respuesta 2xx vacía = éxito. No-2xx o caída = error **no bloqueante**. Timeout por defecto 600 s; usaremos 5 s.
- `onFailure` existe (`continue`/`block`, desde la v2.1.295). **No lo ponemos**: por defecto ya no bloquea y así no dependemos de la versión.
- `permission_prompt` de `Notification` llega tras **unos 6 s** de espera. `idle_prompt` llega a los 60 s.
- `Stop` es solo del agente principal; los subagentes disparan `SubagentStop`. `StopFailure` sustituye a `Stop` cuando hay error de API.
- `rate_limits` solo existe en Pro, Max y Ultra.

## Cambios respecto al HANDOFF

1. **Sin hook `SessionStart`**: no admite `http`, solo `command`. No hace falta, porque la app lanza el proceso y conoce su UUID.
2. **Asociación por cabecera `X-Orquesta-Agent: $ORQUESTA_AGENT_ID`**, además del `session_id`. Tras `/clear`, Claude Code cambia de `session_id` en el mismo proceso, y asociar solo por él dejaría de funcionar. Se guarda el último `session_id` (servirá para Reanudar en la Fase 5).
3. **Naranja inmediato**: `PermissionRequest` además de `Notification`, que tarda unos 6 s. La doc confirma que admite `http` y que corre "when Claude Code is about to ask you for permission". Que un 204 vacío deje el diálogo normal sin decidir nada se deduce de la regla general, y **se comprueba en la integración**: si no fuera así, se quita.
4. **Naranja también cuando Claude te pregunta** (`AskUserQuestion`) o pide aprobar un plan (`ExitPlanMode`). Para quien trabaja con orquestadores, eso también es "te necesita".
5. **5h/7d con plan Team**: tu banner dice "Claude Team" y la doc solo garantiza `rate_limits` en Pro, Max y Ultra. Si no llegan, la barra muestra "—" con la explicación.

## Diseño

### Proceso principal (`src/main/`)

**`hooks/hookServer.ts`: servidor HTTP propio** (`node:http`, sin dependencias)
- Escucha solo en `127.0.0.1`, en un puerto libre. El token sale de `crypto.randomBytes(32)` en cada arranque.
- Cada evento tiene su ruta (`POST /hook/<Evento>`) y la status line va a `POST /status`. Así, si el cuerpo pasa del tope de 1 MB (un `PostToolUse` con un archivo grande), el evento se sigue conociendo por la ruta.
- Comprueba `Authorization` con `timingSafeEqual`, que la cabecera `Host` sea `127.0.0.1:<puerto>` (defensa ante DNS rebinding) y que el método sea POST.
- **Siempre responde 204 vacío**, incluso ante peticiones inválidas, que se ignoran en silencio para no ensuciar el TUI con errores de hook. Nunca devuelve decisiones.
- El agente se identifica por `X-Orquesta-Agent` y, si falta, por `session_id`.

**`hooks/sessionSettings.ts`: genera los archivos de la sesión en cada arranque**
- Escribe `<userData>/claude-session-settings.json` y `<userData>/statusline.cjs` (este a partir de `hooks/statusline.cjs?raw`), con `writeFileAtomic` de `store/appStore.ts`.
- Hooks `http` para `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `SubagentStart`, `SubagentStop`, `Notification`, `Stop`, `StopFailure` y `SessionEnd`. Todos con `timeout: 5` y las cabeceras `Authorization: Bearer $ORQUESTA_TOKEN` y `X-Orquesta-Agent: $ORQUESTA_AGENT_ID`, con ambas variables en `allowedEnvVars`.
- `statusLine` es `"<node absoluto>" "<userData>/statusline.cjs"`. Si no hay `node`, se usa un envoltorio `.cmd` o `.sh` que lanza Electron con `ELECTRON_RUN_AS_NODE=1`.
- El archivo **no contiene secretos**: el token va por el entorno.

**`hooks/statusline.cjs`** (unas 40 líneas, sin dependencias)
- Lee el JSON de stdin y hace POST a `127.0.0.1:$ORQUESTA_PORT/status` con las dos cabeceras, sin esperar más de 300 ms.
- Imprime `modelo · ctx 42%` y sale con 0 pase lo que pase.

**`agents/activity.ts`: máquina de estados pura**, con la actividad separada del estado del proceso.

| Evento | Actividad | Aviso |
|---|---|---|
| `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `SubagentStart/Stop` | `working` (azul) | — |
| `PermissionRequest`; `Notification` de tipo `permission_prompt`, `elicitation_dialog`, `elicitation_url_dialog` o `agent_needs_input`; `PreToolUse` de `AskUserQuestion` o `ExitPlanMode` | `needs-input` (naranja) | `attention`, solo al entrar en el estado |
| `Stop` | `done` (verde) | `done` |
| `StopFailure`, o salida del PTY con código ≠ 0 que no pedimos nosotros | `failed` (rojo) | `error` |
| `SessionEnd` con `reason: clear` | `idle` (gris) | — |

- **Regla anti-falsos azules:** un evento que trae `agent_id` (subagente) no saca de `needs-input` si la petición vino del principal. Así, un subagente en segundo plano no tapa un permiso pendiente.
- `idle_prompt`, el resto de `Notification` y el resto de `SessionEnd` se ignoran: el cierre lo marca el fin del PTY, como en la Fase 1.

**`stats/transcriptUsage.ts`: tokens**
- Lector incremental por desplazamiento de bytes de `transcript_path` y de `<sesión>/subagents/agent-*.jsonl`. Aguanta una línea a medias y líneas corruptas.
- Usa el **último `usage` de cada `message.id`**, con todos los campos opcionales.
- Se refresca con `Stop`, `SubagentStop`, `PostToolUse` y `/status`, como mucho cada 2 s por agente.
- La ruta tiene que estar dentro de `<CLAUDE_CONFIG_DIR o ~/.claude>/projects` (realpath); solo se lee. Si algo falla, el dato se oculta y no se rompe nada.
- Tras `/clear` el transcript cambia y el total sigue sumando. La cifra visible es entrada + escritura de caché + salida; el detalle, incluida la lectura de caché, va en el tooltip.

**Status line**
- Por agente: `context_window.used_percentage` (puede venir `null`), `cost.total_cost_usd` (estimado) y `model.display_name`.
- Global: `rate_limits` (`five_hour`/`seven_day`), quedándose con el último que llegue. Una ventana se descarta al pasar su `resets_at`.

**Avisos (`notify.ts`)**
- Si la ventana no tiene el foco: `Notification` del sistema. Al pulsarla, se enfoca la ventana y se abre ese agente. Hace falta `app.setAppUserModelId` para que funcione en Windows.
- Contador de agentes en naranja: en Windows, `setOverlayIcon` con la imagen que dibuja el renderer más `flashFrame`; en macOS, `dock.setBadge`; en Linux, `setBadgeCount`.

**Otros cambios en main**
- `buildArgs.ts`: añade `--settings <ruta>`.
- `agentManager.ts`: el entorno del PTY lleva `ORQUESTA_TOKEN`, `ORQUESTA_PORT` y `ORQUESTA_AGENT_ID`, y se aplica la actividad.
- `store/appStore.ts`: `settings` (`soundEnabled`, `volume`, `showCost`) y `currentSessionId` por agente. Ambos son opcionales en zod, así que el `orquesta.json` de la Fase 1 sigue siendo válido.

### Contrato (`src/shared/`, lo escribo yo)
- **`types.ts`**: `AgentActivity`, más actividad, `activitySince`, `sessionId`, `model`, `contextPercent`, `costUsd` y `tokens` en `AgentRuntimeState`; además `TokenUsage`, `RateLimits`, `AgentAlert` y `AppSettings`.
- **`ipc.ts`**:
  - Invoke: `settingsGet`, `settingsSet`, `rateLimitsGet` y `setBadge`.
  - Eventos: `agentAlert`, `rateLimits` y `focusAgent`. `agentUpdate` sigue llevando el `AgentInfo` ampliado.
- **`schemas.ts`**: los esquemas de todo lo anterior.

### Renderer (`src/renderer/`)
- **Colores:** tokens de color por actividad, con pulso suave para el azul (respeta `prefers-reduced-motion`). Se aplican en pestañas, tarjetas, la lista de agentes y el punto del proyecto, que muestra el estado más urgente con este orden: naranja > rojo > azul > verde > gris.
- **Tarjeta del agente:** "trabajando · 4m", tokens ("12k t" con tooltip de detalle), "ctx 42%" y "~$0,12 est." (se puede ocultar).
- **Barra superior:** 5h/7d con barra, % y hora de reinicio; si no hay datos, "—" con explicación. 🔔 abre activar/silenciar y el volumen; ⚙ app tiene "mostrar coste estimado".
- **Sonidos:** Web Audio sintetizado, sin archivos: "atención" con dos notas ascendentes, "hecho" con una campanita y "error" con un tono grave. Suenan con `agentAlert`, que decide main, así que no se repiten al recargar.
- **Insignia:** un canvas dibuja el número y se envía a main con `setBadge`.

## Seguridad
- El servidor solo escucha en `127.0.0.1`, con token por arranque, comprobación de `Host` y tope de cuerpo. Responde siempre 204 y nunca decide.
- No se toca ningún archivo del repo: todo entra por `--settings`.
- De `~/.claude` solo se leen transcripts, dentro de `projects/`.
- Riesgo aceptado: las herramientas que ejecuta el agente ven `ORQUESTA_TOKEN` y podrían falsear colores. No hay nada peor que puedan hacer con él.

## Ejecución y reparto

**Paso 0 (orquestador)**
- Contrato en `src/shared/`.
- Commit `feat(shared): activity, usage and alerts contract`.

**Paso 1: dos subagentes en paralelo**, con las mismas reglas que en la Fase 1 (carpetas propias, sin `package.json` ni `shared/`, sin commits).
- **electron-main** (Opus 5.5, esfuerzo **`high`**, porque monta un servidor local con token): todo lo de main con sus tests.
  - `hookServer`: token, `Host`, siempre 204, tope de cuerpo y evento por la ruta.
  - `activity`: tabla de transiciones, la regla de subagentes y los avisos sin duplicar.
  - `transcriptUsage`: ids repetidos, línea a medias, línea corrupta, subagentes y ruta fuera de `projects` rechazada.
  - `sessionSettings`: cabeceras con `$VAR`, `allowedEnvVars`, sin `onFailure` ni `SessionStart`, y comillas con espacios en la ruta.
  - `statusline.cjs`: con un servidor falso, comprobar que envía las cabeceras, que sale en menos de 1 s sin servidor y que funciona sin variables de entorno.
  - `buildArgs` con `--settings` y la migración del store.
- **frontend** (Opus 5.5, `medium`): colores, sonidos, barra superior, tarjetas, insignia y ajustes.

**Paso 2: integración (orquestador)**
- Pruebas reales con `--model haiku` y `--permission-mode default` en el repo de prueba. Cuesta unos pocos prompts baratos.
- **El sonido va silenciado en el `userData` de prueba y las notificaciones se sustituyen por el inspector de main**, para no sonar ni sacar avisos en tu escritorio.

**Paso 3: verificador** (Sonnet, `medium`).

**Cierre**
- `CLAUDE.md`, si cambia algo vigente, y commit `docs`.
- Guardar este plan como `docs/plan-fase-2.md`.
- **Parar.**

## Verificación

**Automática:** `typecheck`, `lint`, `test` y `build`, más la app arrancando.

**Integración real (por CDP, en el repo de prueba):**
1. Pedir "crea hola.txt con el texto hola".
   - Debe llegar `PermissionRequest` → naranja, con aviso `attention`.
   - **El diálogo de permiso tiene que verse en el terminal**: el 204 no decide nada.
2. Aprobar → azul. Al terminar → verde, con aviso `done`.
3. Los tokens de la tarjeta suben y coinciden con la suma deduplicada del transcript. Hay ctx % y coste.
4. Tras `/clear` y otro prompt, el agente sigue asociado: cambian el color y el `session_id`.
5. Una pregunta con `AskUserQuestion` → naranja.
6. Con la ventana sin foco, se llama a `Notification` y el contador cuenta los naranjas.

**Manual, para Luis:**
1. Un agente que pida permiso → naranja y suena. Lo apruebas → azul. Termina → verde y suena.
2. Los números de tokens se actualizan.
3. Con Orquesta en segundo plano, llega la notificación de Windows y el contador aparece en la barra de tareas.
4. 🔔 silencia y el volumen funciona.
5. 5h/7d: si tu plan no los informa, verás "—" con la explicación.
