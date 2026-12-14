<img src="build/icon.png" width="96" alt="Orquesta">

# Orquesta

**Trabaja con tus agentes de IA (Claude Code, Grok Build…) más rápido y más a fondo.**
Varios orquestadores atacando un mismo proyecto desde distintos ángulos. Varios proyectos avanzando a la vez. Y todos tus agentes en un solo sitio.

**[⬇ Descargar para Windows](https://github.com/devLuisBravo/orquesta/releases/latest)**

---

## La idea

Un agente de IA en una terminal es potente, pero es un solo hilo de trabajo.

Con Orquesta abres un orquestador para la seguridad, otro para la interfaz y otro para la funcionalidad **del mismo repo**. Cada uno tiene su propio equipo de subagentes y su propia rama. Mientras trabajan, saltas a tu siguiente proyecto y haces lo mismo.

Tú diriges y ellos ejecutan. Es trabajar en ola.

## Lo que ganas

- **Más ángulos en el mismo proyecto.** Varios orquestadores en paralelo, cada uno aislado en su rama para que no se pisen. Al final lo juntas todo.
- **Más proyectos al mismo tiempo.** Saltas de un repo a otro sin perder el hilo: cada agente sigue trabajando y te avisa cuando te necesita.
- **Todo a la vista.** Quién trabaja, quién te espera y quién ha terminado: colores, sonidos y una lista de agentes con lo urgente primero.
- **Contesta sin abrir nada.** Al terminar, cada agente te deja un resumen de dos o tres frases en su tarjeta. Pulsa el micrófono y respóndele de viva voz.
- **Control del consumo.** El contexto, los tokens y el coste de cada agente y, con Claude, tu límite de 5 horas y cuánto falta para que se reinicie.
- **Tus IAs de siempre.** Cada agente es la CLI real (`claude` o `grok`), con tu cuenta, tus ajustes y tus MCP. Usa una o varias, incluso en el mismo proyecto. Orquesta solo lo organiza.
- **Unas instrucciones para todas.** El `AGENTS.md` del repo lo leen todas las IAs; si tienes un `CLAUDE.md`, Orquesta lo pasa a `AGENTS.md` con un botón.
- **Nada se pierde.** Cierras la app y, al volver, tus agentes retoman la conversación donde la dejaron.

## Cómo funciona

1. Elige la carpeta donde tienes tus repos. Con el **+** de Repositorios creas uno nuevo o añades otra carpeta.
2. Pulsa **+ Nuevo agente** en un proyecto. Nace como orquestador: reparte el trabajo entre sus subagentes y te informa al terminar.
3. Abre más agentes, en ese proyecto o en otros, y atiende solo a quien te necesita.

## Instalar (Windows 10 y 11)

1. Descarga el último `Orquesta-Setup-x.y.z.exe` desde [Releases](https://github.com/devLuisBravo/orquesta/releases/latest) y ábrelo. Se instala solo para tu usuario, sin pedir permisos de administrador, y crea sus accesos en el escritorio y en el menú Inicio.
2. Orquesta aún no está firmada: si Windows muestra «Windows protegió tu PC», pulsa **Más información** y después **Ejecutar de todas formas**.
3. La bienvenida te guía: elegir tus IAs (Claude Code, Grok Build o las dos), iniciar sesión en ellas y elegir tu carpeta de repositorios. También puedes conectar GitHub y Tailscale; son opcionales, y Tailscale solo hace falta para manejar otro PC.

Se desinstala desde **Configuración → Aplicaciones → Aplicaciones instaladas**. Tus proyectos y ajustes se conservan.

**Si Smart App Control bloquea el instalador**, usa el ZIP portátil:

1. Descarga `Orquesta-x.y.z-win-x64.zip`. Clic derecho en el ZIP → **Propiedades** → marca **Desbloquear** → Aceptar.
2. Descomprímelo fuera de OneDrive, por ejemplo en `%LOCALAPPDATA%\Programs\Orquesta`.
3. Abre `Orquesta.exe`. La primera vez crea su acceso en el menú Inicio.

**Necesitas** al menos una IA: una cuenta de Claude con acceso a Claude Code (Pro, Max, Team…) o una cuenta de Grok con acceso a Grok Build. Se recomienda tener [Git para Windows](https://git-scm.com).

## Actualizar

Orquesta te avisa cuando hay una versión nueva. Pulsa **Actualizar ahora**: la descarga, se cierra, se instala encima y se vuelve a abrir sola. Funciona igual con el instalador y con el ZIP. Tus proyectos, agentes y ajustes se conservan.

Si vienes de la 1.0.3 o de una anterior, esta vez hazlo a mano: cierra Orquesta y descomprime el ZIP nuevo encima de la carpeta anterior.

## Privacidad

- No hay servidor ni cuenta de Orquesta: todo se ejecuta en tu ordenador.
- Orquesta **nunca lee tus credenciales de Claude ni de Grok**. El inicio de sesión lo hace la CLI de cada IA. Cada cuenta de Grok de Orquesta tiene su propia carpeta, aparte de tu `~/.grok`.
- En los agentes de Grok que lanza, Orquesta apaga la telemetría de Grok.
- Si conectas GitHub, el inicio de sesión lo hace la CLI oficial `gh` de tu equipo. Orquesta solo pregunta si hay sesión y con qué cuenta: nunca lee ni guarda sus credenciales.
- La única conexión propia de Orquesta es con GitHub: comprobar si hay una versión nueva y, si pulsas «Actualizar ahora», descargarla. No envía ningún dato tuyo y se puede desactivar.
- El dictado por voz, solo con Claude Code, es el suyo: el audio lo transcribe Anthropic con tu cuenta, igual que en la terminal. Orquesta no lo graba ni lo guarda.

## Desarrollo

Necesitas Node 24 o superior y Git.

```
npm install
npm run dev          # la app en desarrollo
npm test             # tests unitarios
npm run test:e2e     # tests de extremo a extremo
npm run dist:win     # instalador y ZIP portátil en dist/
npm run release      # publica una versión en GitHub (necesita gh)
```

Stack: Electron, React, TypeScript, xterm.js y node-pty.

## Licencia

[MIT](LICENSE).
