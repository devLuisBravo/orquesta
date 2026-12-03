# Orquesta

App de escritorio (Electron) para trabajar con varios agentes de Claude Code a la vez, en varios proyectos. Organiza spaces (carpetas con muchos repos), proyectos y agentes; cada agente es el binario `claude` real dentro de una terminal embebida. Incluye estados con color y sonido, tokens, un servidor de desarrollo por proyecto y ajustes visuales que editan los archivos reales de Claude Code del repo.

El encargo completo, las fases y los criterios de aceptación están en `HANDOFF.md`. Léelo antes de empezar cualquier fase.

## Principios

- No reinventar Claude Code: cada agente es `claude` en un PTY (`node-pty` + `xterm.js`).
- Los ajustes son los archivos reales (`CLAUDE.md`, `.claude/settings*.json`, `.claude/agents/`, `.claude/skills/`, `.mcp.json`). Sin formatos propios dentro de los repos.
- Nunca leer, copiar ni guardar credenciales de Claude. En `~/.claude/` solo lectura.
- Escrituras de configuración: validar con zod, mostrar diff, conservar claves desconocidas, escritura atómica.
- Los hooks de la app solo informan: el servidor de hooks escucha en `127.0.0.1`, exige token y responde 204 vacío. Nunca bloquea ni decide.
- Seguridad de Electron: `contextIsolation`, sin `nodeIntegration`, `sandbox`, IPC tipado por `preload`.
- Multiplataforma (macOS, Windows, Linux). Resolver el `PATH` de la shell de login al arrancar.
- Claude Code cambia rápido: antes de usar un flag, evento de hook, clave de settings o campo de la status line, compruébalo en https://code.claude.com/docs (sección 3 del HANDOFF).

## Stack

Electron + electron-vite + React + TypeScript estricto · `@xterm/xterm` · `node-pty` (recompilado con `@electron/rebuild`) · `chokidar` · `yaml` · `zod` · `tree-kill` · persistencia JSON en `userData` · `vitest` (+ Playwright para E2E más adelante).

## Estructura

<!-- Rellenar al terminar el andamiaje de la Fase 1: carpetas de main, preload, renderer y shared, y qué vive en cada una. -->

## Comandos

<!-- Rellenar al terminar el andamiaje: dev, build, test, lint, rebuild de node-pty. -->

## Forma de trabajar

- La sesión principal es el orquestador: las tareas pequeñas las hace él; las grandes las delega en subagentes (máximo 5 a la vez), cada uno con un módulo y archivos propios.
- Empezar cada fase en modo plan y esperar aprobación antes de escribir código.
- Terminar cada fase con tests en verde, la app arrancando y la lista de lo que debo probar. Parar ahí.
- Commits pequeños, uno por paso lógico.
- No añadir dependencias pesadas ni telemetría sin preguntar.
- Textos de la interfaz y conversación en español; código, identificadores y commits en inglés.
