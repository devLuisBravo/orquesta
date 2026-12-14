// Docs en el main de la ventana (`docs/rediseno/05-documentacion.md` §D6): lo que necesita Electron. Exportar a PDF
// en una ventana oculta sin JS, sin preload y con una sesión propia que cancela toda petición de red; «Guardar como…»;
// «Mostrar en la carpeta», la Papelera y Obsidian (solo con la máquina de esta ventana); y arrastrar el `.md` (de otra
// máquina, copiado antes a una carpeta temporal de aquí). Nunca `shell.openPath` sobre un archivo de un repo.

import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, nativeImage, session, shell } from 'electron'
import type { NativeImage } from 'electron'
import { docBaseName } from '@shared/docs'
import type { DocFile, DocPdfRequest, DocsLevel } from '@shared/docs'
import { pdfFooter, pdfHtml, safeFileName } from '../docs/pdfTemplate'

export const DOCS_LOCAL_ONLY_MESSAGE = 'Eso solo se puede hacer con los docs de este equipo.'

/** Partición en memoria (sin `persist:`): nada se guarda en disco. */
const PDF_PARTITION = 'orquesta-docs-pdf'

/** 18 mm en pulgadas (lo que pide `printToPDF`). */
const MARGIN_IN = 18 / 25.4

let partitionReady = false

/** La sesión del PDF: solo deja pasar la plantilla (archivo temporal) y las imágenes `data:`; cancela el resto. */
function pdfSession(allowedUrl: () => string | null): Electron.Session {
  const ses = session.fromPartition(PDF_PARTITION, { cache: false })
  if (!partitionReady) {
    partitionReady = true
    ses.webRequest.onBeforeRequest((details, callback) => {
      const allowed = details.url.startsWith('data:') || details.url === allowedUrl()
      callback({ cancel: !allowed })
    })
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  }
  return ses
}

let currentTemplateUrl: string | null = null

/** El PDF de una nota (bytes). La ventana se cierra siempre. */
export async function renderPdf(request: DocPdfRequest, now: Date = new Date()): Promise<Buffer> {
  const file = join(tmpdir(), `orquesta-pdf-${randomBytes(6).toString('hex')}.html`)
  await fs.writeFile(file, pdfHtml(request), 'utf8')
  const url = pathToFileURL(file).toString()
  currentTemplateUrl = url
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      javascript: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      session: pdfSession(() => currentTemplateUrl)
    }
  })
  try {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    await win.loadURL(url)
    const date = now.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' })
    return await win.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      margins: { top: MARGIN_IN, bottom: MARGIN_IN, left: MARGIN_IN, right: MARGIN_IN },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: pdfFooter(request.title, date)
    })
  } finally {
    currentTemplateUrl = null
    if (!win.isDestroyed()) win.destroy()
    await fs.rm(file, { force: true }).catch(() => undefined)
  }
}

export interface ClientDocsDeps {
  getWindow(): BrowserWindow | null
  isLocal(machineId: string): boolean
  /** Ruta absoluta en esta máquina (`docs:resolve-path` del anfitrión local). */
  resolveLocal(level: DocsLevel, rel: string | null): Promise<string>
  /** Lee un `.md` de cualquier máquina (`docs:read`). */
  readDoc(machineId: string, level: DocsLevel, rel: string): Promise<DocFile>
  /** Carpeta de la máquina de esta ventana elegida en el diálogo nativo → anfitrión local. */
  setMachineDirPath(path: string): Promise<unknown>
}

/** Lo que hace el visor con los docs. Una instancia por ventana. */
export class ClientDocs {
  private lastSaved: string | null = null
  private drag: { file: string; icon: NativeImage } | null = null

  constructor(private readonly deps: ClientDocsDeps) {}

  private requireLocal(machineId: string): void {
    if (!this.deps.isLocal(machineId)) throw new Error(DOCS_LOCAL_ONLY_MESSAGE)
  }

  async pickMachineDir(): Promise<unknown> {
    const win = this.deps.getWindow()
    const options: Electron.OpenDialogOptions = {
      title: 'Carpeta de docs de este equipo',
      buttonLabel: 'Elegir',
      properties: ['openDirectory', 'createDirectory']
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    const picked = result.filePaths[0]
    if (result.canceled || !picked) return null
    return this.deps.setMachineDirPath(picked)
  }

  async showInFolder(machineId: string, level: DocsLevel, rel: string | null): Promise<void> {
    this.requireLocal(machineId)
    const abs = await this.deps.resolveLocal(level, rel)
    if (rel === null) await shell.openPath(abs).then((error) => {
      if (error) throw new Error(error)
    })
    else shell.showItemInFolder(abs)
  }

  async trash(machineId: string, level: DocsLevel, rel: string): Promise<void> {
    this.requireLocal(machineId)
    await shell.trashItem(await this.deps.resolveLocal(level, rel))
  }

  async openObsidian(machineId: string, level: DocsLevel): Promise<void> {
    this.requireLocal(machineId)
    const abs = await this.deps.resolveLocal(level, null)
    await shell.openExternal(`obsidian://open?path=${encodeURIComponent(abs)}`)
  }

  /** Deja listo el archivo para `dragStart` (que llega en el `dragstart` y no puede esperar). */
  async dragPrepare(machineId: string, level: DocsLevel, rel: string): Promise<void> {
    let file: string
    if (this.deps.isLocal(machineId)) file = await this.deps.resolveLocal(level, rel)
    else {
      const doc = await this.deps.readDoc(machineId, level, rel)
      const dir = join(tmpdir(), 'orquesta-docs', randomBytes(4).toString('hex'))
      await fs.mkdir(dir, { recursive: true })
      file = join(dir, safeFileName(docBaseName(rel), 'md'))
      await fs.writeFile(file, doc.content, 'utf8')
    }
    const icon = await app.getFileIcon(file, { size: 'normal' }).catch(() => nativeImage.createEmpty())
    this.drag = { file, icon }
  }

  dragStart(): void {
    const win = this.deps.getWindow()
    if (!win || !this.drag) return
    win.webContents.startDrag({ file: this.drag.file, icon: this.drag.icon })
  }

  private async saveDialog(defaultName: string, filters: Electron.FileFilter[]): Promise<string | null> {
    const win = this.deps.getWindow()
    const options: Electron.SaveDialogOptions = {
      defaultPath: join(app.getPath('documents'), defaultName),
      filters
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    return result.canceled || !result.filePath ? null : result.filePath
  }

  async exportPdf(request: DocPdfRequest): Promise<string | null> {
    const pdf = await renderPdf(request)
    const target = await this.saveDialog(safeFileName(request.title, 'pdf'), [{ name: 'PDF', extensions: ['pdf'] }])
    if (target === null) return null
    await fs.writeFile(target, pdf)
    this.lastSaved = target
    return basename(target)
  }

  async saveCopy(name: string, content: string): Promise<string | null> {
    const target = await this.saveDialog(safeFileName(name, 'md'), [{ name: 'Markdown', extensions: ['md'] }])
    if (target === null) return null
    await fs.writeFile(target, content, 'utf8')
    this.lastSaved = target
    return basename(target)
  }

  showSaved(): void {
    if (this.lastSaved) shell.showItemInFolder(this.lastSaved)
  }
}
