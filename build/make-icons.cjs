// Genera build/icon.png (1024) y build/icon.ico (256…16) a partir de build/icon.svg.
// Uso: npx electron build/make-icons.cjs --user-data-dir=<carpeta temporal>
const { app, BrowserWindow, nativeImage } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

/** ICO con imágenes PNG dentro (válido desde Windows Vista). */
function toIco(pngs) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(pngs.length, 4)
  const entries = []
  let offset = 6 + 16 * pngs.length
  for (const { size, data } of pngs) {
    const e = Buffer.alloc(16)
    e.writeUInt8(size >= 256 ? 0 : size, 0)
    e.writeUInt8(size >= 256 ? 0 : size, 1)
    e.writeUInt8(0, 2)
    e.writeUInt8(0, 3)
    e.writeUInt16LE(1, 4)
    e.writeUInt16LE(32, 6)
    e.writeUInt32LE(data.length, 8)
    e.writeUInt32LE(offset, 12)
    offset += data.length
    entries.push(e)
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)])
}

app.whenReady().then(async () => {
  const dir = __dirname
  const svg = readFileSync(join(dir, 'icon.svg'), 'utf8')
  const html = `<html><body style="margin:0;background:transparent">${svg}</body></html>`
  const win = new BrowserWindow({
    show: false,
    width: 1024,
    height: 1024,
    useContentSize: true,
    transparent: true,
    frame: false,
    webPreferences: { offscreen: true }
  })
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
  await new Promise((r) => setTimeout(r, 500))
  const full = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 })
  writeFileSync(join(dir, 'icon.png'), full.toPNG())
  const png = nativeImage.createFromBuffer(full.toPNG())
  const sizes = [256, 64, 48, 32, 24, 16]
  const ico = toIco(sizes.map((size) => ({ size, data: png.resize({ width: size, height: size, quality: 'best' }).toPNG() })))
  writeFileSync(join(dir, 'icon.ico'), ico)
  console.log('icon.png e icon.ico generados')
  app.quit()
})
