// Quién marca el tamaño del PTY de una terminal, visto desde este visor (como `window-size latest` de tmux). Varias
// ventanas (de este equipo o de otros) pueden ver el mismo agente; si cada una ajustara el PTY a su contenedor, se
// pelearían y la que no ganó pintaría la salida con otras columnas (líneas partidas, el TUI roto).
//
// - Dueña: ajusta el xterm a su contenedor y manda su tamaño al PTY, como siempre. Con un solo visor nunca deja de
//   serlo: todo igual que antes.
// - Seguidora: pone su xterm en el tamaño del PTY y no manda `resize` (ni al mostrarse, ni al cambiar su contenedor).
//   Lo que sobra queda con el fondo; lo que falta se recorta (con más filas, se ven las de abajo: el prompt).
// - El anfitrión dice el tamaño del PTY y quién lo marcó, visto desde esta conexión (`you`, `other` o `none`): al abrir
//   la terminal (en la foto del buffer) y cada vez que un visor lo marca (`agent:size` / `proc:size`).
// - Al abrirla: si lo marcó otro visor que sigue conectado, seguidora; si no (este, nadie o un anfitrión anterior que no
//   dice nada), dueña.
// - Después: `other` la hace seguidora y `you` dueña. `none` (el dueño se desconectó o el PTY volvió a arrancar) no
//   cambia el papel: un corte breve del dueño no le cambia el tamaño a nadie.
// - Al usarla de verdad (una tecla, un pegado, un clic o el foco que pone el usuario), reclama: pasa a ser la dueña y
//   manda su tamaño. Si el PTY tenía otro, con el redibujado de ida y vuelta para que Claude Code repinte. El foco que
//   le da la propia app (al volver a mostrarla o al elegir su panel) no cuenta: verla no es usarla.
//
// Sin DOM ni xterm: lo usa `terminalController.ts`.

import type { PtySize, TerminalSize } from '@shared/types'

export type SizeRole = 'owner' | 'follower'

/**
 * Qué hacer tras un aviso de tamaño:
 * - `follow`: poner el xterm en el tamaño del PTY (seguidora, aunque ya lo fuera: el PTY puede tener otro tamaño);
 * - `fit`: ajustar el xterm al contenedor y mandar su tamaño (dueña con un PTY de otro tamaño);
 * - null: nada.
 */
export type SizingAction = 'follow' | 'fit' | null

/**
 * Qué hacer al reclamar: `redraw`, mandar el tamaño con el redibujado de ida y vuelta (el PTY tenía otro); `resize`,
 * mandarlo tal cual (el mismo tamaño: solo para que el anfitrión sepa que ahora es de este visor).
 */
export type ClaimAction = 'redraw' | 'resize'

const MAX_DIMENSION = 1000

function validDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_DIMENSION
}

/** El tamaño de una foto o un aviso si tiene la forma esperada; null si no. */
function parse(size: TerminalSize | null | undefined): Required<TerminalSize> | null {
  if (!size || !validDimension(size.cols) || !validDimension(size.rows)) return null
  const owner = size.owner === 'you' || size.owner === 'other' ? size.owner : 'none'
  return { cols: size.cols, rows: size.rows, owner }
}

export function sameSize(a: PtySize | null, b: PtySize | null): boolean {
  return !!a && !!b && a.cols === b.cols && a.rows === b.rows
}

/**
 * Si el foco que entra en la terminal cuenta como usarla (y reclama): solo con la ventana activa (el usuario está en
 * ella) y si no se lo ha dado la propia app al mostrarla o al elegir su panel.
 */
export function focusClaims(windowFocused: boolean, givenByApp: boolean): boolean {
  return windowFocused && !givenByApp
}

export class TerminalSizing {
  private currentRole: SizeRole = 'owner'
  private pty: PtySize | null = null

  get role(): SizeRole {
    return this.currentRole
  }

  get isOwner(): boolean {
    return this.currentRole === 'owner'
  }

  /** Último tamaño conocido del PTY; null si no se sabe (un anfitrión anterior). */
  get ptySize(): PtySize | null {
    return this.pty ? { ...this.pty } : null
  }

  /** Foto del buffer al abrir la terminal (sin tamaño, un anfitrión anterior: dueña, como siempre). */
  open(size: TerminalSize | null | undefined): void {
    const parsed = parse(size)
    if (!parsed) return
    this.pty = { cols: parsed.cols, rows: parsed.rows }
    this.currentRole = parsed.owner === 'other' ? 'follower' : 'owner'
  }

  /**
   * Aviso de tamaño del PTY. `fitted`: el tamaño que cabe en el contenedor ahora (null si no se ve o no se puede medir).
   */
  update(size: TerminalSize | null | undefined, fitted: PtySize | null): SizingAction {
    const parsed = parse(size)
    if (!parsed) return null
    this.pty = { cols: parsed.cols, rows: parsed.rows }
    if (parsed.owner === 'other') {
      this.currentRole = 'follower'
      return 'follow'
    }
    if (parsed.owner === 'you') {
      if (this.isOwner) return null
      // Su propio `resize` (p. ej. tras reclamar, si antes llegó un aviso más viejo de otro): vuelve a mandar.
      this.currentRole = 'owner'
      return 'fit'
    }
    if (!this.isOwner) return 'follow'
    // Nadie lo marcó (el PTY arrancó con otro tamaño): la dueña lo vuelve a ajustar si no coincide.
    return fitted && !sameSize(fitted, this.pty) ? 'fit' : null
  }

  /** El usuario usó esta terminal: null si ya era la dueña; si no, pasa a serlo y dice cómo mandar su tamaño. */
  claim(fitted: PtySize): ClaimAction | null {
    if (this.isOwner) return null
    this.currentRole = 'owner'
    return sameSize(this.pty, fitted) ? 'resize' : 'redraw'
  }

  /** Tamaño del xterm: el ajustado a su contenedor (dueña) o el del PTY (seguidora). */
  target(fitted: PtySize): PtySize {
    return !this.isOwner && this.pty ? { ...this.pty } : { ...fitted }
  }

  /** Seguidora con un PTY de más filas que su contenedor: se enseñan las de abajo, donde está el prompt. */
  anchorBottom(fitted: PtySize | null): boolean {
    return !this.isOwner && !!this.pty && !!fitted && this.pty.rows > fitted.rows
  }
}
