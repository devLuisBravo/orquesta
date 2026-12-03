const BADGE_SIZE = 32
const BADGE_COLOR = '#ff9e3b'

/** Círculo naranja de 32×32 con el número en blanco ("9+" si pasa de 9), como PNG en data URL. */
export function drawBadge(count: number): string | null {
  const canvas = document.createElement('canvas')
  canvas.width = BADGE_SIZE
  canvas.height = BADGE_SIZE
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const r = BADGE_SIZE / 2
  ctx.beginPath()
  ctx.arc(r, r, r, 0, Math.PI * 2)
  ctx.fillStyle = BADGE_COLOR
  ctx.fill()

  const text = count > 9 ? '9+' : String(count)
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `bold ${text.length > 1 ? 16 : 20}px "Segoe UI", system-ui, sans-serif`
  ctx.fillText(text, r, r + 1)

  return canvas.toDataURL('image/png')
}
