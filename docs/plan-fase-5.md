# Orquesta: plan de la Fase 5 (reanudar, archivar, atajos y pulido)

## Contexto
Es la última fase del HANDOFF. El árbol de subagentes y la vista dividida ya están hechos (se adelantaron). Falta lo principal:
- **Que no se pierda nada al cerrar la app.** Los agentes de la sesión anterior vuelven como «dormidos» y se **reanudan con su conversación**.
- **Archivar** agentes viejos, con su worktree si quieres.
- **Atajos** de teclado.
- **Tema** de la app.
- **Recordar la interfaz** entre sesiones.
- **Tests de extremo a extremo** con Playwright.

**Criterio de aceptación (HANDOFF):** cierro la app con 3 agentes, la reabro, los reanudo y siguen con su conversación.

## Comprobado en la doc de Claude Code (03/12/2026)
- `claude --resume <id>` **reutiliza el mismo id de sesión** (solo `--fork-session` crea otro), así que los hooks y los tokens siguen asociados al mismo agente.
- **`--settings` no se restaura**: hay que volver a pasarlo, igual que el entorno `ORQUESTA_*`.
- **`--permission-mode`** sí se puede pasar al reanudar.
- **El modelo** se mantiene: no hace falta pasar `--model`.
- **Worktrees:** `claude --worktree <nombre> --resume <id>`, lanzado desde la raíz del repo, es lo documentado.
- **Sesión que no existe:** «No conversation found with session ID…».
- **Caducidad:** las conversaciones se borran a los 30 días (`cleanupPeriodDays`).
- **Sin documentar**, se comprueba en la integración: combinar `--resume` con `--agent`, `--effort` y `--name`. `--session-id` no se pasa nunca al reanudar.

## Diseño

**1. Dormidos y Reanudar**
- **Al abrir la app**, los agentes guardados de la última vez (sin archivar) aparecen en su proyecto como **dormidos**: tarjeta atenuada con un icono de luna, debajo de los vivos, con los botones **Reanudar** y **Archivar**.
- **Aviso al abrir:** «Tienes N agentes de la última vez», con «Reanudar todos».
- **Reanudar** relanza el mismo agente de Orquesta, con el mismo id, título y color:
  - `claude --resume <último session_id> --settings … [--permission-mode]`.
  - Si tenía worktree: `--worktree <slug>`, desde la raíz del repo.
  - Se abre en un panel al lado.
- **Si la conversación ya no existe** (caducada o borrada): mensaje claro y la opción de archivarlo.
- **Reiniciar con la configuración nueva:** los avisos de la Fase 4 («puede necesitar una sesión nueva») ofrecen este botón, que cierra el agente y lo reanuda. La conversación se conserva.

**2. Archivar**
- Archivar quita el agente de la lista. Va a «Archivados (N)», plegado al final de cada proyecto, con **Restaurar** y **Quitar del historial**.
- **Worktree:** al archivar un agente con worktree, la casilla «Borrar también su worktree».
  - Antes se comprueba si tiene **cambios sin commitear o commits sin subir**. Si los tiene, se enseñan y hay que confirmar a propósito con «Borrar igualmente».
  - Se usa `git worktree remove`, nunca un borrado recursivo a mano.
  - La rama se conserva.

**3. Atajos**
- En Windows y Linux van con **Ctrl+Mayús**, para no robarle teclas a la terminal: en Claude, `Ctrl+W` borra palabra y `Ctrl+N` navega el historial. En macOS, con **Cmd**.

| Atajo | Acción |
|---|---|
| Ctrl+Mayús+N | Nuevo agente (con un clic, como el botón) |
| Ctrl+1…9 | Ir al agente 1…9 del proyecto |
| Ctrl+, | Ajustes del proyecto |
| Ctrl+Mayús+W | Cerrar el agente del panel activo (con confirmación) |
| Ctrl+Mayús+D | Abrir al lado el agente seleccionado |

- La lista se ve en ⚙ app.

**4. Tema:** Oscuro, Claro o Sistema, para la interfaz y las terminales. Se guarda en los ajustes de la app.

**5. Recordar la interfaz:** space y proyecto seleccionados, la pestaña del panel derecho y los paneles de cada proyecto. Al reanudar, cada agente vuelve a su panel.

**6. Tests de extremo a extremo** con `@playwright/test`:
- **Dependencia de desarrollo nueva.** Usa el Electron instalado, sin descargar navegadores.
- **Cómo funcionan:** arrancan la app compilada con un `userData` temporal y un repo de prueba, sin gastar API. Usan un **`claude` falso** (un script que simula la terminal y responde a `--resume`), así se prueba lanzar, cerrar y reanudar.
- **Qué cubren:**
  - La distribución de la interfaz.
  - Crear y renombrar un agente.
  - Dormir y reanudar, comprobando que se pasa `--resume` con el id correcto.
  - Archivar.
  - Editar CLAUDE.md con el diff.
  - El servidor con un clic, sin huérfanos al parar.
- `npm run test:e2e` abre una ventana mientras corre. Lo ejecutas tú o yo, con el perfil de pruebas.

## Ejecución

**Paso 0 (yo)**
- Contrato:
  - `AgentRecord.archivedAt`.
  - IPC: `agentsHistory`, `agentResume`, `agentArchive`, `agentRestore`, `agentForget`, `worktreeStatus` y `worktreeRemove`.
  - Ajuste `theme`.
- Instalar `@playwright/test`.
- Commit.

**Paso 1: tres subagentes en paralelo**
- **main** (Opus 5.5, esfuerzo `high`):
  - Reanudar: argumentos, misma sesión y worktree.
  - Historial y archivado.
  - Estado y borrado seguro del worktree.
  - Reiniciar con la configuración nueva.
  - Con tests.
- **frontend** (Opus 5.5, `medium`): dormidos y archivados, aviso al abrir, atajos, tema, interfaz recordada y botón de reiniciar en los avisos de ajustes.
- **e2e** (Sonnet, `medium`): Playwright, el `claude` falso y los tests, escritos contra el contrato.

**Paso 2: integración (yo, por CDP, perfil de pruebas)**
- **Criterio de aceptación:**
  1. 3 agentes `haiku` (uno en worktree), a cada uno le doy una palabra clave.
  2. Cierro la app.
  3. La reabro y pulso «Reanudar todos».
  4. Les pregunto la palabra y cada uno responde la suya.
  
  Unos 6 prompts de `haiku`.
- **Además:**
  - Archivar con worktree sucio: aviso y confirmación.
  - Atajos, con eventos de teclado dentro de la página, nunca del sistema.
  - Tema claro.
  - Ejecutar `npm run test:e2e`.

**Paso 3: verificador** (Sonnet).

**Cierre**
- Versión **1.0.0**.
- `CLAUDE.md` y `docs/plan-fase-5.md`.
- ZIP portátil.
- **Parar.**

## Verificación

**Automática:** `typecheck`, `lint`, `test`, `test:e2e`, `build` y `dist:win`.

**Para ti** (con el ZIP nuevo):
1. Con 3 agentes trabajando, cierra Orquesta y vuelve a abrirla. Aparecen dormidos; «Reanudar todos» y cada uno sigue su conversación.
2. Archiva uno con worktree: si tiene cambios, te avisa antes de borrar nada.
3. Atajos: Ctrl+Mayús+N, Ctrl+1/2/3, Ctrl+, y Ctrl+Mayús+W.
4. ⚙ app → tema claro.

---

**Estado (03/12/2026):** implementado y verificado. Versión 1.0.0. Pendiente de tu prueba manual.

**Criterio de aceptación comprobado con Claude real.** Tres agentes, dos de ellos en worktree, recibieron una palabra clave. Cerré la app, la reabrí y pulsé «Reanudar todos». Cada uno respondió su palabra en la **misma** sesión (mismo id), lo que confirman los transcripts.

**Cambios y hallazgos respecto al plan:**
- **Worktrees bloqueados.** Claude Code bloquea con `git worktree lock` los worktrees que crea, y el bloqueo sobrevive a la sesión.
  - Un bloqueo de una sesión de Claude ya terminada se quita antes de borrar.
  - Si la sesión sigue viva, o el bloqueo lo puso el usuario a mano, no se toca.
- **Borrar un worktree sin forzar se niega en estos casos:**
  - Cambios sin commitear.
  - Commits sin subir.
  - Estado que no se pudo comprobar.
  - **Archivos ignorados que se perderían**, como `.env`. `git worktree remove` también los borra.
- **Reanudar un agente cuyo worktree ya no existe se niega**, en vez de reanudarlo en la rama principal.
- **Los atajos no saltan mientras escribes** en un campo de texto (salvo Ctrl+,).
- **Tema claro.** Los colores del propio Claude dentro de la terminal se cambian con `/theme`.
- **E2E con un `claude` falso:** 8 tests, sin coste de API.
