// Draws PDF pages off the UI thread. pdf.js runs here in full (it parses in its
// own nested worker) and each raster is handed back as an ImageBitmap, so a
// slow page can never hold up scrolling, zooming or typing.
import { PDFWorker, getDocument, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs'
import pdfWorkerSrc from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url'
import type { RasterJob } from './rasterPlan'

export type RasterRequest =
  | { type: 'open'; bytes: ArrayBuffer; standardFontDataUrl: string; wasmUrl: string }
  | { type: 'draw'; id: number; job: RasterJob }
  | { type: 'cancel'; id: number }

export type RasterReply =
  /** `images`: where the page's images are, when the raster was a whole page
   * (pdf.js's imageCoordinates, see darkPages). */
  | { type: 'drawn'; id: number; bitmap: ImageBitmap; images?: number[] }
  /** The page uses a feature only the DOM can draw; draw it on the UI thread. */
  | { type: 'needs-dom'; id: number }
  | { type: 'cancelled'; id: number }
  | { type: 'failed'; id: number; message: string }
  | { type: 'open-failed'; message: string }

/** The parts of DedicatedWorkerGlobalScope used here; the project compiles
 * against the DOM lib, which does not declare it. */
interface WorkerScope {
  window?: unknown
  fonts: FontFaceSet
  postMessage(message: RasterReply, transfer?: Transferable[]): void
  onmessage: ((event: MessageEvent<RasterRequest>) => void) | null
}
const scope = globalThis as unknown as WorkerScope

// pdf.js paces rendering with window.requestAnimationFrame. Nothing is painted
// here, so continue on the next task instead; cancel messages still get in.
const nextTask = new MessageChannel()
const continuations: Array<() => void> = []
nextTask.port1.onmessage = () => continuations.shift()?.()
scope.window = {
  requestAnimationFrame(callback: () => void): number {
    continuations.push(callback)
    nextTask.port2.postMessage(null)
    return 0
  },
  cancelAnimationFrame(): void {},
}

/** Set when the raster in progress asked for an SVG filter, which needs a DOM. */
let usedDomFilter = false

/** pdf.js draws luminosity soft masks and transfer functions through SVG
 * filters. "none" would silently draw them wrong, so note the request. */
class NoDomFilterFactory {
  private request(maps: unknown): string {
    if (maps) usedDomFilter = true
    return 'none'
  }
  addFilter(maps: unknown): string {
    return this.request(maps)
  }
  addAlphaFilter(map: unknown): string {
    return this.request(map)
  }
  addLuminosityFilter(): string {
    return this.request(true)
  }
  // pdf.js computes knockout masks itself when there is no filter.
  addKnockoutFilter(): string {
    return 'none'
  }
  addHCMFilter(): string {
    return 'none'
  }
  addHighlightHCMFilter(): string {
    return 'none'
  }
  addSelectionHCMFilter(): string {
    return 'none'
  }
  addSelectionFilter(): string {
    return 'none'
  }
  createSelectionStyle(): null {
    return null
  }
  destroy(): void {}
}

/** pdf.js's own loader resolves URLs against document.baseURI. XHR also reads
 * the packaged app's file:// assets, which fetch() refuses. */
class XhrBinaryDataFactory {
  private readonly urls: Record<string, string | null>
  constructor(urls: Record<string, string | null>) {
    this.urls = urls
  }
  fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const base = this.urls[kind]
    if (!base) return Promise.reject(new Error(`No ${kind} configured`))
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest()
      request.open('GET', `${base}${filename}`)
      request.responseType = 'arraybuffer'
      request.onload = () => {
        const ok = request.status === 200 || request.status === 0
        if (ok && request.response) resolve(new Uint8Array(request.response as ArrayBuffer))
        else reject(new Error(`Could not load ${filename}`))
      }
      request.onerror = () => reject(new Error(`Could not load ${filename}`))
      request.send()
    })
  }
}

/** Pages whose operator lists stay in memory for the next zoom or band. */
const KEPT_PAGES = 3

let opened: Promise<PDFDocumentProxy> | null = null
let current: { id: number; task: RenderTask | null; cancelled: boolean } | null = null
let recentPages: number[] = []

async function draw(id: number, job: RasterJob): Promise<void> {
  const run = { id, task: null as RenderTask | null, cancelled: false }
  current = run
  let doc: PDFDocumentProxy
  try {
    if (!opened) throw new Error('No document open')
    doc = await opened
  } catch (err: unknown) {
    return scope.postMessage({ type: 'open-failed', message: err instanceof Error ? err.message : String(err) })
  }
  try {
    const page = await doc.getPage(job.page)
    if (run.cancelled) return scope.postMessage({ type: 'cancelled', id })
    const canvas = new OffscreenCanvas(job.width, job.height)
    const wholePage = job.height === job.pageHeight
    usedDomFilter = false
    run.task = page.render({
      canvas: canvas as unknown as HTMLCanvasElement,
      canvasContext: canvas.getContext('2d') as unknown as CanvasRenderingContext2D,
      viewport: page.getViewport({ scale: job.scale }),
      transform: [job.outputScale, 0, 0, job.outputScale, 0, -job.y],
      recordImages: wholePage,
    })
    await run.task.promise
    run.task = null
    if (usedDomFilter) scope.postMessage({ type: 'needs-dom', id })
    else {
      const bitmap = canvas.transferToImageBitmap()
      const images = wholePage ? Array.from((page.imageCoordinates as ArrayLike<number> | null) ?? []) : undefined
      scope.postMessage({ type: 'drawn', id, bitmap, images }, [bitmap])
    }
    recentPages = [...recentPages.filter((n) => n !== job.page), job.page]
    if (recentPages.length > KEPT_PAGES) {
      const oldest = recentPages.shift()
      if (oldest !== undefined) (await doc.getPage(oldest)).cleanup()
    }
  } catch (err: unknown) {
    if (run.cancelled) scope.postMessage({ type: 'cancelled', id })
    else scope.postMessage({ type: 'failed', id, message: err instanceof Error ? err.message : String(err) })
  }
}

scope.onmessage = ({ data }) => {
  if (data.type === 'open') {
    const port = new Worker(pdfWorkerSrc, { type: 'module' })
    // pdf.js does not watch a worker it is handed: without this, a parser that
    // fails to load or crashes would leave every draw waiting forever.
    const parserFailed = new Promise<never>((_resolve, reject) => {
      port.onerror = (event) => {
        const message = event.message || 'the PDF parser could not start'
        reject(new Error(message))
        scope.postMessage({ type: 'open-failed', message })
      }
    })
    const document = getDocument({
      data: data.bytes,
      worker: PDFWorker.create({ port }),
      standardFontDataUrl: data.standardFontDataUrl,
      wasmUrl: data.wasmUrl,
      useWorkerFetch: false,
      ownerDocument: {
        fonts: scope.fonts,
        createElement: () => new OffscreenCanvas(1, 1),
      } as unknown as HTMLDocument,
      FilterFactory: NoDomFilterFactory,
      BinaryDataFactory: XhrBinaryDataFactory,
    }).promise
    opened = Promise.race([document, parserFailed])
    // Also reported by the first draw, when someone is sure to be listening.
    opened.catch(() => undefined)
  } else if (data.type === 'draw') {
    void draw(data.id, data.job)
  } else if (current?.id === data.id) {
    current.cancelled = true
    current.task?.cancel()
  }
}
