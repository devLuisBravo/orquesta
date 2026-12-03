// Cuenta atrás hasta el reinicio de una ventana de límites («2 h 14 min», «3 d 4 h»).

/** Tiempo que falta hasta `resetsAt` (epoch en segundos). null si ya pasó. */
export function formatCountdown(resetsAt: number, now: number): string | null {
  const ms = resetsAt * 1000 - now
  if (ms <= 0) return null
  const totalMinutes = Math.ceil(ms / 60_000)
  if (totalMinutes < 1) return '<1 min'
  const days = Math.floor(totalMinutes / 1440)
  const hours = Math.floor((totalMinutes % 1440) / 60)
  const minutes = totalMinutes % 60
  if (days > 0) return hours > 0 ? `${days} d ${hours} h` : `${days} d`
  if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`
  return `${minutes} min`
}
