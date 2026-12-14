// Cuándo se emite la salida agrupada de un PTY (agentes y procesos auxiliares). Cada lote es un mensaje del anfitrión a
// cada visor y de ahí al renderer: mientras la salida no para, como mucho uno cada `batchMs` (unos dos fotogramas);
// tras un silencio, el primero sale casi enseguida (`quietMs`), para que el eco de lo que se teclea no espere.

export const OUTPUT_BATCH_MS = 32
export const OUTPUT_QUIET_BATCH_MS = 4

/** Espera hasta emitir lo pendiente, sabiendo cuándo se emitió el último lote. */
export function batchDelay(lastFlushAt: number, now: number, batchMs: number, quietMs: number): number {
  return Math.max(quietMs, lastFlushAt + batchMs - now)
}
