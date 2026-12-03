<img src="build/icon.png" width="96" alt="Orquesta">

# Orquesta

Panel de escritorio para trabajar con **varios agentes de Claude Code a la vez**, en varios proyectos.

Cada agente es el `claude` de siempre en su propia terminal: Orquesta solo es la interfaz. Todo se ejecuta en tu ordenador, con tu propia sesión de Claude. No hay servidor ni cuenta de Orquesta.

## Qué hace

- **Proyectos y agentes.** Eliges la carpeta donde tienes tus repos. A la izquierda ves los proyectos y a la derecha los agentes de cada uno.
- **Varias terminales a la vez.** Una rejilla de hasta 6 paneles por proyecto, cada agente con su color.
- **Estado de un vistazo.** Cada agente tiene un color: en espera, trabajando, te necesita, terminado o error. Suena y avisa con una notificación de Windows cuando te necesita.
- **Consumo.** Por agente: % de contexto, tokens, esfuerzo y parte estimada del límite de 5 horas. Arriba, los límites de 5 h y 7 días y cuánto falta para que se reinicie la sesión.
- **Subagentes.** Ves los subagentes que lanza cada agente y qué está haciendo cada uno.
- **Servidor de desarrollo con un clic.** Detecta cómo se arranca el proyecto (`npm run dev`, comandos documentados, FastAPI…), lo levanta y enseña su log.
- **Ajustes del proyecto.** CLAUDE.md, límites de subagentes, orquestador, agentes, hooks, skills y MCP. Se editan los archivos reales de Claude Code y siempre ves el diff antes de guardar.
- **Reanudar.** Al cerrar y volver a abrir Orquesta, los agentes reaparecen y siguen con su conversación.
- **Actualizaciones.** Avisa cuando hay una versión nueva.

## Instalar (Windows 10 y 11)

1. Descarga el último `Orquesta-x.y.z-win-x64.zip` desde [Releases](https://github.com/devLuisBravo/orquesta/releases/latest).
2. Clic derecho en el ZIP → **Propiedades** → marca **Desbloquear** → Aceptar.
3. Descomprímelo fuera de OneDrive, por ejemplo en `%LOCALAPPDATA%\Programs\Orquesta`.
4. Abre `Orquesta.exe`. La primera vez crea su acceso en el menú Inicio.
5. La bienvenida te guía en tres pasos: instalar Claude Code (si no lo tienes), iniciar sesión con tu cuenta de Claude y elegir tu carpeta de proyectos.

**Requisitos**
- Una cuenta de Claude con acceso a Claude Code (Pro, Max, Team…).
- Recomendado: [Git para Windows](https://git-scm.com). Orquesta lista los proyectos que son repos git y usa git para las ramas y los worktrees.

Orquesta aún no está firmada. Si Windows muestra «Windows protegió tu PC», pulsa «Más información» y después «Ejecutar de todas formas».

## Actualizar

Cuando haya una versión nueva, Orquesta te avisa. Para instalarla:

1. Cierra Orquesta.
2. Descomprime el ZIP nuevo encima de la carpeta anterior.

No se pierde nada: tus proyectos, agentes y ajustes se guardan en `%APPDATA%\Orquesta`.

## Privacidad

- Orquesta **nunca lee tus credenciales de Claude**. El inicio de sesión lo hace Claude Code.
- Tus proyectos y conversaciones no salen de tu equipo más allá de lo que ya hace Claude Code.
- La única conexión propia de Orquesta es comprobar en GitHub si hay una versión nueva: como mucho cada 6 horas, sin enviar ningún dato tuyo. Se puede desactivar en ⚙.

## Desarrollo

Necesitas Node 24 o superior y Git. No hacen falta las herramientas de compilación de Visual Studio.

```
npm install
npm run dev          # la app en desarrollo
npm test             # tests unitarios
npm run test:e2e     # tests de extremo a extremo (abre ventanas)
npm run dist:win     # ZIP portátil en dist/
npm run release      # compila y publica una versión en GitHub (necesita gh)
```

Stack: Electron, React, TypeScript, xterm.js y node-pty. Más detalles en [`CLAUDE.md`](CLAUDE.md).

## Licencia

[MIT](LICENSE).
