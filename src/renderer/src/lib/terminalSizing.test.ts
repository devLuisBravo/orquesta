import { describe, expect, it } from 'vitest'
import { focusClaims, sameSize, TerminalSizing } from './terminalSizing'

const FITTED = { cols: 100, rows: 30 }

describe('TerminalSizing', () => {
  describe('al abrir la terminal', () => {
    it('sin tamaño (un anfitrión anterior) manda ella, como siempre, y su xterm va con su contenedor', () => {
      const sizing = new TerminalSizing()
      sizing.open(undefined)
      expect(sizing.role).toBe('owner')
      expect(sizing.ptySize).toBeNull()
      expect(sizing.target(FITTED)).toEqual(FITTED)
      expect(sizing.anchorBottom(FITTED)).toBe(false)
    })

    it('si lo marcó ella o nadie, manda ella', () => {
      for (const owner of ['you', 'none', undefined] as const) {
        const sizing = new TerminalSizing()
        sizing.open({ cols: 120, rows: 40, owner })
        expect(sizing.role).toBe('owner')
        expect(sizing.ptySize).toEqual({ cols: 120, rows: 40 })
        expect(sizing.target(FITTED)).toEqual(FITTED)
      }
    })

    it('si lo marcó otro visor conectado, sigue el tamaño del PTY', () => {
      const sizing = new TerminalSizing()
      sizing.open({ cols: 120, rows: 40, owner: 'other' })
      expect(sizing.role).toBe('follower')
      expect(sizing.target(FITTED)).toEqual({ cols: 120, rows: 40 })
    })

    it('un tamaño sin sentido no cuenta', () => {
      const sizing = new TerminalSizing()
      sizing.open({ cols: 0, rows: 40, owner: 'other' })
      sizing.open({ cols: 1.5, rows: 40, owner: 'other' })
      sizing.open({ cols: 5000, rows: 40, owner: 'other' })
      expect(sizing.role).toBe('owner')
      expect(sizing.ptySize).toBeNull()
    })
  })

  describe('avisos de tamaño', () => {
    it('otro visor lo marca: pasa a seguir su tamaño, también si ya lo seguía y cambia', () => {
      const sizing = new TerminalSizing()
      sizing.open({ cols: 100, rows: 30, owner: 'you' })
      expect(sizing.update({ cols: 80, rows: 24, owner: 'other' }, FITTED)).toBe('follow')
      expect(sizing.role).toBe('follower')
      expect(sizing.target(FITTED)).toEqual({ cols: 80, rows: 24 })
      expect(sizing.update({ cols: 90, rows: 24, owner: 'other' }, FITTED)).toBe('follow')
      expect(sizing.target(FITTED)).toEqual({ cols: 90, rows: 24 })
    })

    it('su propio aviso siendo la dueña (p. ej. el `cols - 1` del redibujado) no hace nada', () => {
      const sizing = new TerminalSizing()
      sizing.open({ cols: 100, rows: 30, owner: 'you' })
      expect(sizing.update({ cols: 99, rows: 30, owner: 'you' }, FITTED)).toBeNull()
      expect(sizing.role).toBe('owner')
    })

    it('su propio aviso siendo seguidora la vuelve dueña y vuelve a mandar su tamaño', () => {
      // Reclamó, llegó antes un aviso más viejo de otro visor (la dejó seguidora) y después el suyo.
      const sizing = new TerminalSizing()
      sizing.open({ cols: 80, rows: 24, owner: 'other' })
      expect(sizing.claim(FITTED)).toBe('redraw')
      expect(sizing.update({ cols: 80, rows: 24, owner: 'other' }, FITTED)).toBe('follow')
      expect(sizing.update({ cols: 99, rows: 30, owner: 'you' }, FITTED)).toBe('fit')
      expect(sizing.role).toBe('owner')
      expect(sizing.target(FITTED)).toEqual(FITTED)
    })

    it('`none` no cambia el papel: la seguidora sigue el tamaño nuevo', () => {
      const sizing = new TerminalSizing()
      sizing.open({ cols: 80, rows: 24, owner: 'other' })
      expect(sizing.update({ cols: 70, rows: 20, owner: 'none' }, FITTED)).toBe('follow')
      expect(sizing.role).toBe('follower')
      expect(sizing.target(FITTED)).toEqual({ cols: 70, rows: 20 })
    })

    it('`none` con la dueña: lo vuelve a ajustar solo si no coincide con su contenedor', () => {
      const sizing = new TerminalSizing()
      sizing.open({ cols: 100, rows: 30, owner: 'you' })
      expect(sizing.update({ cols: 100, rows: 30, owner: 'none' }, FITTED)).toBeNull()
      expect(sizing.update({ cols: 120, rows: 32 }, FITTED)).toBe('fit')
      // Oculta (sin medida): nada hasta que se muestre.
      expect(sizing.update({ cols: 120, rows: 32 }, null)).toBeNull()
      expect(sizing.role).toBe('owner')
    })

    it('un aviso sin sentido se ignora', () => {
      const sizing = new TerminalSizing()
      sizing.open({ cols: 100, rows: 30, owner: 'you' })
      expect(sizing.update({ cols: -1, rows: 30, owner: 'other' }, FITTED)).toBeNull()
      expect(sizing.update(null, FITTED)).toBeNull()
      expect(sizing.role).toBe('owner')
      expect(sizing.ptySize).toEqual({ cols: 100, rows: 30 })
    })
  })

  describe('reclamar al usarla', () => {
    it('la dueña no tiene nada que reclamar', () => {
      const sizing = new TerminalSizing()
      expect(sizing.claim(FITTED)).toBeNull()
      sizing.open({ cols: 120, rows: 40, owner: 'you' })
      expect(sizing.claim(FITTED)).toBeNull()
    })

    it('la seguidora pasa a mandar: con otro tamaño, con redibujado; con el mismo, solo el aviso', () => {
      const other = new TerminalSizing()
      other.open({ cols: 120, rows: 40, owner: 'other' })
      expect(other.claim(FITTED)).toBe('redraw')
      expect(other.role).toBe('owner')
      expect(other.target(FITTED)).toEqual(FITTED)

      const same = new TerminalSizing()
      same.open({ cols: 100, rows: 30, owner: 'other' })
      expect(same.claim(FITTED)).toBe('resize')
      expect(same.role).toBe('owner')
    })
  })

  it('la seguidora con un PTY de más filas que su contenedor enseña las de abajo', () => {
    const sizing = new TerminalSizing()
    sizing.open({ cols: 80, rows: 50, owner: 'other' })
    expect(sizing.anchorBottom(FITTED)).toBe(true)
    expect(sizing.anchorBottom(null)).toBe(false)
    sizing.update({ cols: 80, rows: 20, owner: 'other' }, FITTED)
    expect(sizing.anchorBottom(FITTED)).toBe(false)
    sizing.claim(FITTED)
    expect(sizing.anchorBottom({ cols: 10, rows: 5 })).toBe(false)
  })

  it('el foco reclama solo si lo pone el usuario con la ventana activa, no si lo da la app al mostrarla', () => {
    expect(focusClaims(true, false)).toBe(true)
    expect(focusClaims(true, true)).toBe(false)
    expect(focusClaims(false, false)).toBe(false)
    expect(focusClaims(false, true)).toBe(false)
  })

  it('sameSize', () => {
    expect(sameSize({ cols: 1, rows: 2 }, { cols: 1, rows: 2 })).toBe(true)
    expect(sameSize({ cols: 1, rows: 2 }, { cols: 2, rows: 2 })).toBe(false)
    expect(sameSize(null, { cols: 1, rows: 2 })).toBe(false)
  })
})
