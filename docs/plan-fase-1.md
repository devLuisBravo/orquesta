# Orquesta: plan de la Fase 1 (aprobado con ajustes)

> **Estado (03/12/2026):** Fase 1 implementada, integrada y verificada (typecheck, lint, 88 tests, build y prueba real por CDP). `tree-kill` no hizo falta: en las pruebas no quedó ningún huérfano, ni con servidores MCP vivos.
> **Pendiente:** la verificación manual de Luis (sección Verificación). La Fase 2 no empieza hasta que la apruebe.

## Contexto

La Fase 1 consiste en tener spaces, proyectos y agentes (`claude` real en un PTY) en pestañas que no mueren al cambiar de una a otra.
Antes de escribir código se comprobaron tres cosas: el sistema, la documentación de la sección 3 del HANDOFF y las dependencias.

## Entorno

- **Sistema**: Windows 11 Home, build 10.0.26200.
- **Herramientas**: PowerShell 5.1, Git Bash, Node 24.14.1, npm 11.11, pnpm, git 2.54 y Python 3.14.
- **Claude Code**: versión **2.1.335**, instalación nativa en `C:\Users\luisb\.local\bin\claude.exe`.
- **No hay Visual Studio Build Tools**, así que no se puede compilar código nativo.
  - No hace falta: `node-pty` 1.1.0 trae binarios precompilados N-API (`prebuilds/win32-x64`, `win32-arm64`, `darwin-*`). Su script de instalación usa el binario precompilado y solo recurre a `node-gyp` si falta.
  - Linux no tiene binarios precompilados. Ahí hará falta `@electron/rebuild` y un compilador, pero eso queda para más adelante.

## Sección 3: qué dice la documentación (comprobado el 03/12/2026)

| Tema | Estado | Detalles que afectan al plan |
|---|---|---|
| Flags del CLI | ✅ Existen todos (`--help` y la doc coinciden) | `--permission-mode`: `default` (su alias es `manual`), `acceptEdits`, `plan`, `auto`, `dontAsk` y `bypassPermissions`. `--effort`: `low`, `medium`, `high`, `xhigh` y `max`. `--settings` acepta una ruta o JSON inline. `--model` acepta los alias `sonnet`, `opus`, `haiku`, `fable` o un ID completo. |
| `-w <nombre>` | ✅ | Ruta `<repo>/.claude/worktrees/<nombre>/` y rama `worktree-<nombre>`. Ver ⚠️ más abajo. |
| Hooks | ✅ Existen los 10 eventos y los campos comunes (además `agent_type`, `prompt_id` y `effort`). `Notification` tiene `permission_prompt`, `elicitation_dialog`, `agent_needs_input` (y además `idle_prompt`, `agent_completed`…) | Hooks `http`: `url`, `headers`, `allowedEnvVars` y `timeout`. La variable `$VAR` solo se sustituye si está en `allowedEnvVars`. Un 204 vacío cuenta como éxito; un código que no sea 2xx o una caída cuentan como error **no bloqueante**. El timeout por defecto es de 600 s y usaremos 5 s. |
| Hooks de `--settings` que se **suman** a los del repo | ⚠️ Probablemente sí, pero no está confirmado | La doc dice "Hook entries merge across settings levels" y que "most lists merge", pero no lo afirma para `--settings` en concreto. **Hay que probarlo en la práctica antes de nada en la Fase 2.** |
| Status line | ✅ Existen todos los campos | `used_percentage` puede venir `null` al principio. `rate_limits` solo aparece con suscripción Pro o Max y después de la primera respuesta. `resets_at` está en segundos epoch. Las actualizaciones tienen un debounce de 300 ms y una nueva cancela el script en curso. |
| Settings | ✅ Existen `env`, `hooks`, `model`, `effortLevel`, `permissions` y `statusLine` | Precedencia, de más a menos: managed > línea de comandos > local > proyecto > usuario. Las listas se combinan. |
| Subagentes | ✅ Existen todos los campos del frontmatter, más `color`, `initialPrompt`, `omitClaudeMd` y `autoCompactWindow`. Existen también las 4 variables de entorno | Valores por defecto: concurrencia ≥20 y profundidad 3. Los transcripts están en `~/.claude/projects/<p>/<sesión>.jsonl` y en `<sesión>/subagents/agent-<id>.jsonl`. La codificación de `<p>` no está documentada, así que usaremos el `transcript_path` que llega en los hooks. |
| Skills | ✅ `.claude/skills/<n>/SKILL.md` | El frontmatter usa kebab-case (`allowed-tools`), a diferencia de los agentes, que usan camelCase. |
| MCP | ✅ `.mcp.json` con `mcpServers` | Un servidor `http` **necesita** `type` explícito; sin él se ignora. Hay además `sse` (obsoleto) y `ws`. |

⚠️ **Lo que hay que saber de `-w`** (doc de worktrees):
- **Rama base**:
  - Por defecto (`worktree.baseRef: "fresh"`), la rama sale de la rama por defecto del remoto (`origin/HEAD`).
  - Si no hay remoto o no se puede resolver, sale de `HEAD` local.
  - Con `worktree.baseRef: "head"`, sale siempre de `HEAD` local.
- El repo tiene que tener al menos un commit.
- La confianza del workspace tiene que estar aceptada antes en ese repo.
- Como lanzamos con `--name`, al salir Claude **pregunta** si conserva el worktree. Con cambios sin guardar, pregunta si conservarlo o borrarlo.
- Para reanudar en la Fase 5, desde el checkout principal: `claude --worktree <n> --resume <id>`.

## Cambios respecto al HANDOFF (aprobados)

1. **El repo va fuera de OneDrive**, en `C:\Users\luisb\dev\orquesta`. Los originales de `Documentos` no se tocan; Luis decide qué hacer con ellos.
2. **No se usa `@electron/rebuild` en Windows**, porque los binarios N-API precompilados ya funcionan. Queda como script para Linux.
3. **TypeScript 6.0.x en lugar de 7.0.** `typescript-eslint` 8.74 solo admite TS `<6.1.0`.
4. **La persistencia es un JSON propio** en `userData`, validado con zod y con escritura atómica, en lugar de `electron-store`, que es solo ESM.
5. **Como mucho 3 subagentes a la vez**, por la regla global, aunque el HANDOFF dice 5.

## Ajustes de Luis al aprobar (obligatorios)

1. **Carpeta.** Primero solo el paso 0.1 y guardar este plan. La sesión se reabre en esta carpeta para seguir desde el 0.2.
2. **Shift+Enter** en el terminal envía `"\x1b\r"`, para que Claude Code inserte un salto de línea en vez de enviar el mensaje.
3. **Ajuste de tamaño y redibujado.**
   - Al mostrar una pestaña que estaba oculta, se hace **siempre** fit y luego `pty.resize`.
   - Después de repetir el buffer tras recargar el renderer, hay que forzar que el TUI se redibuje. Por ejemplo, con un resize de ida y vuelta: `cols-1` y después `cols`.
4. **Cerrar un agente.**
   - Primero se intenta una salida limpia con un tiempo límite y después `pty.kill`.
   - Hay que comprobar en Windows que no quedan procesos huérfanos: servidores MCP, `node`, shells.
   - Si quedan, se adelanta `tree-kill` a esta fase.
5. **Entrecomillado de argumentos.** Tests de `buildArgs`, más una prueba real con títulos que lleven espacios, tildes y comillas, por ejemplo `Revisión "UI" home`. En Windows los argumentos se entrecomillan de otra forma.
6. **Worktree.**
   - El diálogo muestra de qué rama base saldrá.
   - Si el repo no tiene commits, la opción queda desactivada con una explicación.
   - En la verificación manual hay que comprobar si `.claude/worktrees/` aparece como no rastreado en el `git status` del repo.
7. **Verificador** con esfuerzo `medium`, no `low`.
8. **Fase 2.** No se pone `onFailure` salvo que la documentación confirme ese valor. Un hook `http` que falla ya no bloquea por defecto.
   - En la consulta del 03/12, un subagente leyó en la página de hooks `onFailure: "continue" | "block"` (desde la v2.1.295).
   - Hay que confirmarlo leyendo la página directamente antes de usarlo. Si no se confirma, se omite.

## Dependencias (versiones consultadas en npm el 03/12/2026)

| Paquete | Versión | Notas |
|---|---|---|
| `node-pty` | 1.1.0 | N-API con binarios precompilados para Windows y macOS |
| `@xterm/xterm` | 6.0.0 | |
| `@xterm/addon-fit` | 0.11.0 | |
| `@xterm/addon-web-links` | 0.12.0 | |
| `@xterm/addon-unicode11` | 0.9.0 | anchos correctos de los caracteres del TUI |
| `@xterm/addon-webgl` | 0.19.0 | rendimiento, con vuelta al render DOM si falla |
| `react`, `react-dom` | 19.3.1 | `@types/react` 19.3.3, `@types/react-dom` 19.3.0 |
| `zod` | 4.6.7 | |
| `zustand` | 5.1.0 | store del renderer (~1 KB) |
| `electron` | 45.6.0 | |
| `electron-vite` | 6.0.0 | admite vite `^6 \|\| ^7 \|\| ^8` |
| `vite` | 8.4.1 | |
| `@vitejs/plugin-react` | 6.3.1 | necesita vite `^8` |
| `tailwindcss`, `@tailwindcss/vite` | 4.3.5 | |
| `typescript` | ~6.0.3 | **no** 7.x |
| `eslint` | 10.16.0 | `@eslint/js` 10.0.1, `globals` 17.15.0 |
| `typescript-eslint` | 8.74.0 | |
| `eslint-plugin-react-hooks` | 7.1.1 | |
| `vitest` | 5.1.2 | |
| `@types/node` | ^24 | igual que Node 24 |

**Se añaden en su fase:** `chokidar` y `yaml` en la Fase 4, `tree-kill` en la Fase 3 (o en la 1 si el ajuste 4 lo exige) y Playwright en la Fase 5.

## Estructura del repo

```
orquesta/
├─ CLAUDE.md · HANDOFF.md · docs/ · package.json · electron.vite.config.ts
├─ tsconfig.json (+ tsconfig.node.json, tsconfig.web.json) · eslint.config.js · vitest.config.ts
├─ resources/                 icono
└─ src/
   ├─ shared/                 tipos del dominio y contrato IPC (sin Node ni DOM)
   │  ├─ types.ts             Space, Project, AgentRecord, AgentRuntimeState, opciones de lanzamiento
   │  ├─ ipc.ts               canales y payloads con esquemas zod, y tipo de la API expuesta en window
   │  └─ slug.ts              título → slug del worktree
   ├─ main/
   │  ├─ index.ts             ciclo de vida, BrowserWindow seguro, confirmación al salir
   │  ├─ ipc.ts               handlers que validan con zod
   │  ├─ env/shellEnv.ts      PATH de la shell de login (mac/linux) o del entorno de Windows
   │  ├─ env/claudeBin.ts     localiza claude (where/which; .exe o .cmd)
   │  ├─ store/appStore.ts    orquesta.json en userData, zod, tmp + rename y copia si está corrupto
   │  ├─ spaces/scanRepos.ts  repos de un space
   │  ├─ agents/buildArgs.ts  argv de claude (función pura)
   │  ├─ agents/agentManager.ts  PTYs, buffer de repetición, lotes de salida, salida limpia y kill
   │  ├─ agents/worktree.ts   slug único, rama base, repo sin commits, detección de la rama
   │  └─ pty/ptyFactory.ts    envoltorio inyectable de node-pty (para los tests)
   ├─ preload/index.ts        contextBridge → window.orquesta (tipado desde shared/ipc)
   └─ renderer/
      ├─ index.html           con CSP estricta
      └─ src/  main.tsx · App.tsx · styles.css · state/ · lib/api.ts
         └─ components/  layout/ (TopBar, LeftSidebar, CenterTabs, RightPanel) ·
                         terminal/TerminalView.tsx · dialogs/ (NewAgentDialog, ConfirmDialog)
```

Los tests van junto al código (`*.test.ts`) en `main/` y `shared/`.

## Comportamiento de la Fase 1

### Spaces
- Se añaden con `dialog.showOpenDialog` y se quitan pidiendo confirmación.
- Se listan los repos: las subcarpetas de primer nivel con `.git` (carpeta o archivo) y la propia raíz si también es un repo.
- Se ignoran las ocultas, `node_modules` y `.claude/worktrees`.

### Nuevo agente
- **Título**: obligatorio.
- **Tipo**: *Orquestador* por defecto si existe `.claude/agents/orquestador.md`; si no, *Claude normal*. El valor de `--agent` sale del `name` del frontmatter (leído con regex, porque `yaml` llega en la Fase 4).
- **Aislar en worktree** (ajuste 6):
  - Está activado si ya hay otro agente vivo en ese repo.
  - El diálogo muestra la rama `worktree-<slug>` y **la rama base de la que saldrá**:
    - `worktree.baseRef`, leído en solo lectura de `.claude/settings.local.json`, luego `.claude/settings.json` y luego `~/.claude/settings.json`.
    - Si vale `"fresh"`, la base es `origin/HEAD`, resuelto con `git symbolic-ref refs/remotes/origin/HEAD`. Si no se puede resolver, `HEAD` local.
    - Si vale `"head"`, la base es la rama local actual.
  - Si `git rev-parse --verify HEAD` falla (repo sin commits), la opción queda **desactivada** con este texto: "Este repo aún no tiene commits; Claude Code no puede crear un worktree. Haz un primer commit."
- **Opcionales**: modelo (por defecto, sonnet, opus, haiku, fable o texto libre), esfuerzo y modo de permisos. `bypassPermissions` no se ofrece.
- **Al lanzar**:
  - Se ejecuta `claude --session-id <uuid> --name "<título>" [--agent <n>] [-w <slug>] [--model] [--effort] [--permission-mode]` con `cwd` en la raíz del repo y `TERM=xterm-256color` / `COLORTERM=truecolor`.
  - El `.exe` se lanza directamente. Un `.cmd` se lanza con `cmd.exe /d /s /c`, escapando los metacaracteres de cmd (`"`, `%`, `^`, `&`, `|`, `<`, `>`).
  - La rama se confirma con `git rev-parse --abbrev-ref HEAD` en el worktree cuando este aparece.
- **Entrecomillado** (ajuste 5):
  - Tests unitarios de `buildArgs`.
  - **Prueba de integración real en Windows**: `node-pty` lanza `node -e "console.log(JSON.stringify(process.argv.slice(1)))"` con títulos como `Revisión "UI" home`, `con espacios`, `ñandú & co` y `100% "listo"`, y se comprueba que el argv llega idéntico.
  - Además, en la app, el nombre debe verse bien en la caja de entrada y en el título del terminal de Claude.

### Terminales
- Hay una instancia de xterm por agente. Se monta una sola vez y se oculta con CSS, **nunca se desmonta** al cambiar de pestaña.
- **Ajuste de tamaño** (ajuste 3):
  - Se usa ResizeObserver con debounce: fit → IPC → `pty.resize`.
  - Las pestañas ocultas no se ajustan.
  - Al **mostrar** una pestaña que estaba oculta, se hace **siempre** fit y `pty.resize`.
- **Buffer**:
  - El proceso principal agrupa la salida del PTY cada ~10 ms y guarda un buffer de ~2 MB por agente.
  - Si se recarga el renderer, se repite el buffer y luego se **fuerza el redibujado** con un resize de ida y vuelta (`cols-1` y después `cols`).
- **Teclado**:
  - **Shift+Enter** envía `"\x1b\r"` (ajuste 2).
  - `Ctrl+C` copia si hay selección y, si no, envía `^C`.
  - `Ctrl+V` pega texto.
- **Enlaces**: se abren en el navegador por IPC con `shell.openExternal`, solo `http` y `https`.

### Cerrar (ajuste 4)
- **Cerrar un agente** pide confirmación. Luego:
  1. **Salida limpia**: dos `Ctrl+C` (`\x03`, separados ~150 ms) y espera de hasta ~3 s a que el proceso salga.
  2. Si no sale, se ejecuta `pty.kill()`.
  - Si Claude muestra la pregunta "¿conservar el worktree?", el tiempo límite lo mata y **el worktree se conserva**. Nunca se borra nada sin que el usuario lo confirme.
- **Comprobación de procesos huérfanos en Windows**:
  - Antes de cerrar, se toma una foto del árbol de procesos del PID del PTY (`Get-CimInstance Win32_Process`, por `ParentProcessId`, de forma recursiva).
  - Después se comprueba que no sigue vivo ningún descendiente: servidores MCP, `node`, `bash`/`pwsh`.
  - **Si queda alguno, `tree-kill` se adelanta a esta fase** y se aplica sobre el PID del PTY tras `pty.kill()`.
- **Cerrar la app** con agentes vivos pide confirmación y los cierra todos con el mismo procedimiento.
- Si el PTY termina solo, la pestaña pasa a "cerrado", o a rojo si el código de salida no es 0.

### Resto
- **Estados en la Fase 1**: solo hay vivo, cerrado y error. Los colores por hooks llegan en la Fase 2.
- **Interfaz**:
  - Tres columnas y barra superior, según la sección 5 del HANDOFF, con tema oscuro y fuentes Cascadia Mono → JetBrains Mono → Consolas → monospace.
  - La barra superior muestra 5h/7d como "—" hasta la Fase 2.
  - Las pestañas Servidor y ⚙ Ajustes son marcadores de la Fase 3 y la Fase 4.
- **Persistencia**: spaces, space activo y registro de agentes (id, título, proyecto, worktree, rama, fecha y último estado). Los agentes "dormidos" y Reanudar llegan en la Fase 5.
- **Seguridad**:
  - `contextIsolation`, `sandbox` y sin `nodeIntegration`.
  - `setWindowOpenHandler` en deny y `will-navigate` bloqueado.
  - CSP y ningún contenido remoto.
  - De `~/.claude` solo se lee `settings.json`, y solo para `worktree.baseRef`. Nada de credenciales ni de `~/.claude.json`.

## Ejecución y reparto

**Paso 0, en secuencia, lo hace el orquestador**
1. ✅ `git init` (rama `main`), copia de `CLAUDE.md` y `HANDOFF.md` y `.gitignore`.
2. Andamiaje de electron-vite, React, TS y Tailwind, con todas las dependencias de la tabla instaladas. Los subagentes no tocan `package.json`.
3. **Prueba rápida**: Electron 45 carga `node-pty` y ejecuta `claude --version` en un PTY. Si falla, se para y se proponen dos salidas: Build Tools con `@electron/rebuild` o `@lydell/node-pty`.
4. Escribir `src/shared/` (tipos, contrato IPC y slug).
5. Commits:
   - `chore: scaffold electron-vite react app` (incluye `.gitignore`, los docs y este plan)
   - `feat(shared): domain types and typed IPC contract`

**Paso 1, dos subagentes en paralelo** (Opus 5.5, esfuerzo `medium`)
- **Reglas para ambos**:
  - Cada uno es dueño solo de sus carpetas.
  - No tocan `package.json` ni `shared/`; si necesitan un cambio ahí, se lo piden al orquestador.
  - No hacen commits.
  - Verifican con `tsc` y con los tests de su módulo.
- **electron-main**: `src/main/**` y `src/preload/**`. Backend completo, incluidos la salida limpia y la foto de procesos huérfanos, con tests vitest de:
  - `buildArgs`, `slug` y el slug único.
  - La integración real del entrecomillado en Windows (ajuste 5).
  - `scanRepos`, sobre carpetas temporales.
  - La rama base y el repo sin commits, sobre repos temporales.
  - `appStore`: ida y vuelta, archivo corrupto y escritura atómica.
  - El parseo de `shellEnv` y la resolución de `claudeBin`.
  - `agentManager` con un PTY falso:
    - Cambiar de pestaña no mata el proceso.
    - Al cerrar: salida limpia, kill al vencer el tiempo límite y kill solo si hace falta.
    - `resize` se reenvía.
    - `exit` actualiza el estado.
    - El buffer respeta su tope.
- **frontend**: `src/renderer/**`. Layout, terminales (con Shift+Enter, fit al mostrar y redibujado tras repetir el buffer), pestañas, diálogos (con la rama base y la opción desactivada si no hay commits) y el store de zustand, contra el tipo de `window.orquesta`.

**Paso 2, integración** (el orquestador)
- `npm run dev` y corrección de los desajustes.
- Prueba real de procesos huérfanos al cerrar un agente con MCP. Si hace falta, se añade `tree-kill`.
- Un commit por módulo: `feat(main): ...`, `feat(preload): ...`, `feat(renderer): ...`.

**Paso 3, subagente verificador** (Sonnet, esfuerzo **`medium`**, solo lectura y ejecución)
- Pasa `typecheck`, `lint`, `test` y `build`.
- Arranca `npm run dev` y comprueba que la ventana abre sin errores.
- Revisa la lista de seguridad, los criterios de la Fase 1 y los 8 ajustes de esta lista.
- Lo que encuentre lo corrige el orquestador o el subagente correspondiente.

**Cierre**
- Rellenar las secciones Estructura y Comandos de `CLAUDE.md` (cortas) y hacer el commit `docs: ...`.
- **Parar ahí.**

## Verificación

- **Automática**: `npm run typecheck`, `npm run lint`, `npm test` (vitest) y `npm run build`, más `npm run dev` arrancando. Se reportan con su salida.
- **Manual, para Luis** (criterio de aceptación de la Fase 1):
  1. En `C:\Users\luisb\dev\orquesta`, ejecuta `npm run dev`.
  2. Añade el space `C:\Users\luisb\dev`. Deben aparecer sus repos.
  3. En el repo A, abre el agente `Revisión "UI" home`. Acepta la confianza si la pide y comprueba que el nombre se ve bien.
  4. En el mismo repo A, abre "Dos" con worktree. Comprueba que el diálogo mostraba la rama base, que existe `.claude/worktrees/dos` y que la tarjeta muestra `worktree-dos`. Mira también si `.claude/worktrees/` sale como no rastreado en `git status` del repo A.
  5. En el repo B, abre "Tres".
  6. Alterna entre las pestañas y escribe en las tres. Ninguna debe reiniciarse. Shift+Enter debe insertar un salto de línea.
  7. Redimensiona la ventana y cambia de pestaña. El TUI de Claude debe reajustarse.
  8. Cierra un agente: pide confirmación, sale limpio y no quedan procesos huérfanos en el Administrador de tareas. Cierra la app con agentes vivos: también pide confirmación.
