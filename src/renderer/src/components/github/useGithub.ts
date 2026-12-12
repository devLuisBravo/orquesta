import { useCallback, useEffect, useRef, useState } from 'react'
import type { GithubDeviceEvent, GithubSetupTask, GithubStatus } from '@shared/github'
import type { SetupTaskInfo } from '@shared/types'
import { errorMessage, getApi, machineApi } from '@renderer/lib/api'
import { activeDevice, GITHUB_TASK_SIZE, githubView, type GithubView } from '@renderer/lib/github'
import { useStore } from '@renderer/state/store'

export interface GithubController {
  machineId: string
  view: GithubView
  status: GithubStatus | null
  /** Últimas tareas de GitHub de esa máquina (en el store, como las de Claude Code). */
  install: SetupTaskInfo | null
  login: SetupTaskInfo | null
  /** Código y página del inicio de sesión en marcha (null si no hay o aún no han salido). */
  device: { taskId: string; code: string; url: string } | null
  /** No se pudo lanzar una tarea (p. ej. sin winget): cuál y por qué. */
  runError: { task: GithubSetupTask; message: string } | null
  /** El botón del estado: conecta (instala si falta y sigue con el inicio de sesión), vuelve a iniciar o reintenta. */
  act(): void
  /** «Abrir GitHub»: la página en el navegador de este equipo y Enter a la terminal de `gh` para que espere. */
  openGithub(): Promise<void>
}

/** La tarea de esa máquina en el store (las de la de esta ventana van aparte de las de las demás). */
function useTask(machineId: string, task: GithubSetupTask): SetupTaskInfo | null {
  return useStore((s) => (machineId === s.localMachineId ? s.setupTasks : s.remoteSetupTasks[machineId])?.[task] ?? null)
}

/**
 * GitHub de una máquina (su `gh`): el estado, sus tareas con terminal y el código del inicio de sesión. Al montarse
 * recupera lo que ya esté en marcha (`github.tasks()`), así que la bienvenida y Ajustes → General enseñan lo mismo. Con
 * `enabled` false (una remota sin conexión) no pregunta nada.
 */
export function useGithub(machineId: string, enabled = true): GithubController {
  const [status, setStatus] = useState<GithubStatus | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [device, setDevice] = useState<GithubDeviceEvent | null>(null)
  const [runError, setRunError] = useState<GithubController['runError']>(null)
  const [starting, setStarting] = useState<GithubSetupTask | null>(null)
  const install = useTask(machineId, 'install-gh')
  const login = useTask(machineId, 'gh-login')
  const alive = useRef(true)
  /** «Conectar GitHub» sin `gh`: al terminar bien la instalación, sigue el inicio de sesión. */
  const loginAfterInstall = useRef(false)

  const run = useCallback(
    async (task: GithubSetupTask) => {
      setStarting(task)
      setRunError(null)
      try {
        const info = await machineApi(machineId).setup.run(task, GITHUB_TASK_SIZE.cols, GITHUB_TASK_SIZE.rows)
        useStore.getState().upsertSetupTask(info, machineId)
      } catch (err) {
        if (task === 'install-gh') loginAfterInstall.current = false
        if (alive.current) setRunError({ task, message: errorMessage(err) })
      } finally {
        if (alive.current) setStarting(null)
      }
    },
    [machineId]
  )

  useEffect(() => {
    alive.current = true
    if (!enabled) return
    const api = machineApi(machineId).github
    const offChanged = api.onChanged((next) => {
      if (!alive.current) return
      setStatus(next)
      setLoadError(null)
      // Al terminar la instalación el anfitrión vuelve a comprobar y avisa siempre: con `gh` ya encontrada y sin
      // sesión, sigue el inicio de sesión; si no se instaló, se acaba ahí.
      if (!loginAfterInstall.current) return
      const tasks = useStore.getState()
      const install = (machineId === tasks.localMachineId ? tasks.setupTasks : tasks.remoteSetupTasks[machineId])?.[
        'install-gh'
      ]
      if (install?.status === 'running') return
      loginAfterInstall.current = false
      if (next.installed && !next.loggedIn) void run('gh-login')
    })
    const offDevice = api.onDevice((event) => alive.current && setDevice(event))
    api
      .status()
      .then((next) => {
        if (!alive.current) return
        setStatus(next)
        setLoadError(null)
      })
      .catch((err: unknown) => alive.current && setLoadError(errorMessage(err)))
    // Lo que ya estaba en marcha (p. ej. tras recargar la ventana): sus terminales y su código.
    api
      .tasks()
      .then((tasks) => {
        if (!alive.current) return
        const store = useStore.getState()
        if (tasks.install) store.upsertSetupTask(tasks.install, machineId)
        if (tasks.login) store.upsertSetupTask(tasks.login, machineId)
        if (tasks.device) setDevice(tasks.device)
      })
      .catch(() => undefined)
    return () => {
      alive.current = false
      offChanged()
      offDevice()
    }
  }, [machineId, enabled, run])

  const installing = starting === 'install-gh' || install?.status === 'running'
  const loggingIn = starting === 'gh-login' || login?.status === 'running'
  const view = githubView({ status, loadError, offline: !enabled, installing, loggingIn })

  function act(): void {
    if (view.button === 'retry') {
      setLoadError(null)
      setStatus(null)
      machineApi(machineId)
        .github.status({ refresh: true })
        .then((next) => alive.current && setStatus(next))
        .catch((err: unknown) => alive.current && setLoadError(errorMessage(err)))
      return
    }
    if (view.button === null || !status) return
    if (!status.installed) {
      loginAfterInstall.current = true
      void run('install-gh')
    } else {
      void run('gh-login')
    }
  }

  const current = activeDevice(device, login)

  async function openGithub(): Promise<void> {
    if (!current) return
    try {
      await getApi().github.openDevice(current.url)
    } finally {
      // Aunque no se abriera, `gh` sigue: la página se puede abrir a mano con el código.
      machineApi(machineId).procs.write(current.taskId, '\r')
    }
  }

  return { machineId, view, status, install, login, device: current, runError, act, openGithub }
}
