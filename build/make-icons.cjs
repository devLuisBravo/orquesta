// Genera los iconos a partir de build/icon-source.jpg (el logo de Orquesta):
// build/icon.png (1024), build/icon.ico (256…16) y src/renderer/src/assets/logo.png (128, para la barra superior).
// Esquinas redondeadas, como los iconos de Windows 11; el resto, tal cual.
// Uso: npx electron build/make-icons.cjs --user-data-dir=<carpeta temporal>
const { app, BrowserWindow, nativeImage } = require('electron')
const { readFileSync, writeFileSync, mkdirSync } = require('node:fs')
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
  const source = `data:image/jpeg;base64,${readFileSync(join(dir, 'icon-source.jpg')).toString('base64')}`
  const win = new BrowserWindow({ show: false, width: 400, height: 400, webPreferences: { offscreen: true } })
  await win.loadURL('data:text/html;charset=utf-8,<html><body></body></html>')
  // Dibuja en un canvas de 1024 con esquinas redondeadas y devuelve el PNG en base64.
  const base64 = await win.webContents.executeJavaScript(`
    new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => {
        const size = 1024, r = size * 0.22
        const c = document.createElement('canvas')
        c.width = size
        c.height = size
        const g = c.getContext('2d')
        g.imageSmoothingEnabled = true
        g.imageSmoothingQuality = 'high'
        g.beginPath()
        g.roundRect(0, 0, size, size, r)
        g.clip()
        g.drawImage(img, 0, 0, size, size)
        resolve(c.toDataURL('image/png').split(',')[1])
      }
      img.onerror = () => reject(new Error('No se pudo cargar icon-source.jpg'))
      img.src = ${JSON.stringify(source)}
    })
  `)
  const png = nativeImage.createFromBuffer(Buffer.from(base64, 'base64'))
  writeFileSync(join(dir, 'icon.png'), png.toPNG())
  const sizes = [256, 64, 48, 32, 24, 16]
  writeFileSync(
    join(dir, 'icon.ico'),
    toIco(sizes.map((size) => ({ size, data: png.resize({ width: size, height: size, quality: 'best' }).toPNG() })))
  )
  const assets = join(dir, '..', 'src', 'renderer', 'src', 'assets')
  mkdirSync(assets, { recursive: true })
  writeFileSync(join(assets, 'logo.png'), png.resize({ width: 128, height: 128, quality: 'best' }).toPNG())
  console.log('icon.png, icon.ico y assets/logo.png generados')
  app.quit()
})
