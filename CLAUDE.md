# Orquesta

App de escritorio (Electron) para trabajar con varios agentes de Claude Code a la vez, en varios proyectos. Organiza spaces (carpetas con muchos repos), proyectos y agentes; cada agente es el binario `claude` real dentro de una terminal embebida. Incluye estados con color y sonido, tokens, un servidor de desarrollo por proyecto y ajustes visuales que editan los archivos reales de Claude Code del repo.

El encargo completo, las fases y los criterios de aceptación están en `HANDOFF.md`. Léelo antes de empezar cualquier fase.

## Principios

- No reinventar Claude Code: cada agente es `claude` en un PTY (`node-pty` + `xterm.js`).
- Los ajustes son los archivos reales (`CLAUDE.md`, `.claude/settings*.json`, `.claude/agents/`, `.claude/skills/`, `.mcp.json`). Sin formatos propios dentro de los repos.
- Nunca leer, copiar ni guardar credenciales de Claude. En `~/.claude/` solo lectura.
- Escrituras de configuración: validar con zod, mostrar diff, conservar claves desconocidas y formato (ediciones mínimas, nunca reserializar el archivo entero), escritura atómica. El renderer nunca manda rutas.
- Los hooks de la app solo informan: el servidor de hooks escucha en `127.0.0.1`, exige token y responde 204 vacío. Nunca bloquea ni decide.
- Seguridad de Electron: `contextIsolation`, sin `nodeIntegration`, `sandbox`, IPC tipado por `preload`.
- Multiplataforma (macOS, Windows, Linux). Resolver el `PATH` de la shell de login al arrancar.
- Claude Code cambia rápido: antes de usar un flag, evento de hook, clave de settings o campo de la status line, compruébalo en https://code.claude.com/docs (sección 3 del HANDOFF).

## Stack

Electron 45 + electron-vite 6 + React 19 + TypeScript 6 estricto + Tailwind 4 · `@xterm/xterm` · `node-pty` 1.1 (binarios N-API precompilados en Windows y macOS) · `zod` · `zustand` · `tree-kill` · `yaml` · `jsonc-parser` · `chokidar` 4 (CommonJS) · `diff` · `marked` + `dompurify` · persistencia JSON propia en `userData` · `vitest` · Playwright (e2e) · `electron-builder`.

## Estructura

- `src/shared/`: tipos del dominio (`types.ts`), ajustes del proyecto (`config.ts`: tipos, valores documentados y plantillas), contrato IPC (`ipc.ts`, sin dependencias en ejecución), esquemas zod (`schemas.ts`, nunca en el preload), `frontmatter.ts` y slugs. Sin Node ni DOM.
- `src/main/`: ventana y ciclo de vida (`index.ts`), handlers IPC validados (`ipc.ts`), `agents/` (PTYs, argv, worktrees, árbol de procesos, máquina de estados `activity.ts`, subagentes `subagents.ts`, reanudar/eliminar `agentHistory.ts`, borrado seguro de worktrees `worktreeStatus.ts`, orquestador global `orchestrator.ts`: instrucciones y petición del resumen con `--append-system-prompt-file` y límites de subagentes en el entorno del agente), `hooks/` (servidor de hooks en `127.0.0.1`, `claude-session-settings.json` que se pasa con `--settings` con el dictado en modo `tap` y su idioma, script de status line, resumen del hook `Stop`), `stats/` (tokens de los transcripts, límites 5h/7d de la status line o, sin agentes, de `claude -p /usage` cada 5 min, y parte de 5 h por agente), `servers/` (servidores de desarrollo: detección, PTY, puerto, parada sin huérfanos), `config/` (archivos de Claude Code del repo: rutas confinadas al repo, vista previa con diff, ediciones mínimas de JSON/YAML, escritura atómica, vigilancia), `procs/` (PTYs auxiliares: logs de servidores y tareas de bienvenida), `notify.ts` (notificaciones e insignia), `updates/` (aviso de versión nueva en GitHub Releases y «Actualizar ahora»: descarga el ZIP y un `update.ps1` lo descomprime encima al cerrar), `env/` (PATH, binario de `claude` y `claude auth status`), `spaces/` (repos del space, crear proyecto con `git init` y carpetas externas en `Space.extraProjects`), `store/` (`orquesta.json`), `pty/`.
- `src/preload/`: `window.orquesta` por `contextBridge`. Va con sandbox: solo importa constantes de `@shared/ipc`, nunca zod ni `node_modules`.
- `src/renderer/`: React + zustand (`state/`), `components/` (proyectos a la izquierda; en el centro una rejilla de hasta 6 paneles por proyecto o los ajustes; a la derecha agentes con subagentes, servidor y ajustes; `settings/`; bienvenida; diálogos), `lib/` (`panes.ts`, colores, `settings/`).
- `build/`: iconos (`icon.svg` → `icon.png`/`icon.ico` con `make-icons.cjs`) y `afterPack.cjs`. `electron-builder.yml`: empaquetado.
- Tests junto al código (`*.test.ts`) en `main/`, `shared/` y la lógica pura de `renderer/src/lib/`. E2E en `e2e/` (Playwright + `claude` falso en `e2e/fixtures/fake-claude/`, sin API).

## Comandos

- `npm run dev`: app en desarrollo. Main no se recarga en caliente: reiniciar tras cambiar `src/main/`.
- `npm run typecheck` · `npm run lint` · `npm test` · `npm run build` · `npm run test:e2e` (compila y abre ventanas de la app con perfiles temporales).
- `npm run pack` (app en `dist/win-unpacked`) · `npm run dist:win` (ZIP portátil `dist/Orquesta-<versión>-win-x64.zip`) · `dist:win-installer` (NSIS; no compila con Smart App Control activado) · `dist:mac` y `dist:linux` en esa plataforma.
- `npm run release`: con la versión subida y HEAD igual a `origin/main`, compila el ZIP, sube el tag `vX.Y.Z` y publica la Release con `gh`.
- Sin firma de código: en Windows, `Orquesta.exe` es el `electron.exe` oficial sin modificar (`build/afterPack.cjs` + `signAndEditExecutable: false`), porque Smart App Control bloquea un .exe sin firma ni reputación. Al añadir firma, quitar ambos.
- `npm run rebuild:pty`: solo en Linux.
- Probar sin tocar los datos reales: `npx electron-vite dev --remoteDebuggingPort 9333 -- --user-data-dir=<carpeta temporal>` y manejarla por CDP, nunca simulando ratón o teclado del sistema. Con agentes reales: sonido silenciado en ese userData y notificaciones sustituidas desde el inspector de main (`--inspect`).

## Forma de trabajar

- La sesión principal es el orquestador: las tareas pequeñas las hace él; las grandes las delega en subagentes (máximo 3 a la vez), cada uno con un módulo y archivos propios.
- Empezar cada fase en modo plan y esperar aprobación antes de escribir código.
- Terminar cada fase con tests en verde, la app arrancando y la lista de lo que debo probar. Parar ahí.
- Commits pequeños, uno por paso lógico.
- No añadir dependencias pesadas ni telemetría sin preguntar.
- Textos de la interfaz y conversación en español; código, identificadores y commits en inglés.
