// Owns every drawn page raster of one open paper: asks the raster worker for
// the most urgent missing one (rasterPlan), keeps finished ones in a
// byte-bounded cache, and places them into the page slots on screen. Outside
// React on purpose: a raster arriving must not re-render the reader.
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { clipAroundPhotos, photoBoxes } from './darkPages'
import { bandVisible, planRasters, previewJob, rasterBytes, sharpJobs, thumbnailJob, type PageExtent, type RasterJob, type RasterView } from './rasterPlan'
import type { RasterReply, RasterRequest } from './rasterWorker'
import styles from './Reader.module.css'

/** Memory for drawn pages. A US-Letter page at 100% on a 2x screen is 7.8 MB,
 * a preview 1.3 MB. Rasters on screen are kept even beyond this. */
export const CACHE_BYTES = 48 * 1024 * 1024

interface Raster {
  job: RasterJob
  canvas: HTMLCanvasElement
}

interface Running {
  id: number
  job: RasterJob
  /** Set while the UI thread is drawing the job itself. */
  task: RenderTask | null
  cancelled: boolean
}

export interface RasterWorker {
  thread: Worker
  /** Why it stopped, if it did before a PageRaster was there to be told. */
  failure: string | null
}

/** Start the drawing worker on its own copy of the PDF, which moves to it.
 * Separate from PageRaster so it can load while the reader measures pages.
 * Null where there are no workers (jsdom): pages are drawn on this thread. */
export function openRasterWorker(bytes: ArrayBuffer, standardFontDataUrl: string, wasmUrl: string): RasterWorker | null {
  if (typeof Worker === 'undefined') return null
  const thread = new Worker(new URL('./rasterWorker.ts', import.meta.url), { type: 'module' })
  const worker: RasterWorker = { thread, failure: null }
  thread.onerror = (event) => {
    worker.failure = event.message || 'the worker could not start'
  }
  const open: RasterRequest = { type: 'open', bytes, standardFontDataUrl, wasmUrl }
  thread.postMessage(open, [bytes])
  return worker
}

export class PageRaster {
  private readonly doc: PDFDocumentProxy
  private readonly sizes: PageExtent[]
  private worker: Worker | null = null
  /** Least recently used first. */
  private readonly cache = new Map<string, Raster>()
  private readonly hosts = new Map<number, HTMLElement>()
  /** What each slot showed when its visible part was last fully sharp. */
  private readonly settled = new Map<number, HTMLCanvasElement[]>()
  /** Pages the worker cannot draw faithfully (SVG filters). */
  private readonly domPages = new Set<number>()
  private readonly failed = new Set<string>()
  /** Sidebar thumbnails on screen, and those already drawn. */
  private readonly thumbnails = new Map<number, HTMLElement>()
  private readonly drawnThumbnails = new Set<number>()
  /** Clip that keeps photos out of the dark page filter, by page. */
  private readonly photoClips = new Map<number, string>()
  private view: RasterView | null = null
  private plan: RasterJob[] = []
  private running: Running | null = null
  private nextId = 1
  private destroyed = false

  constructor(doc: PDFDocumentProxy, sizes: PageExtent[], worker: RasterWorker | null) {
    this.doc = doc
    this.sizes = sizes
    if (!worker) return
    this.worker = worker.thread
    this.worker.onmessage = (event: MessageEvent<RasterReply>) => this.receive(event.data)
    this.worker.onerror = (event) => this.abandonWorker(event.message)
    if (worker.failure) this.abandonWorker(worker.failure)
  }

  /** Show `page` in `host` from now on, starting with whatever is cached. */
  attach(page: number, host: HTMLElement): void {
    this.hosts.set(page, host)
    this.applyPhotoClip(page, host)
    this.place(page)
  }

  detach(page: number, host: HTMLElement): void {
    if (this.hosts.get(page) === host) {
      this.hosts.delete(page)
      this.settled.delete(page)
    }
    host.replaceChildren()
  }

  attachThumbnail(page: number, host: HTMLElement): void {
    this.thumbnails.set(page, host)
    this.applyPhotoClip(page, host)
    this.drawNext()
  }

  detachThumbnail(page: number): void {
    this.thumbnails.get(page)?.replaceChildren()
    this.thumbnails.delete(page)
    this.drawnThumbnails.delete(page)
  }

  /** The reader scrolled, zoomed or resized. */
  setView(view: RasterView): void {
    const rescaled = this.view?.scale !== view.scale || this.view.devicePixelRatio !== view.devicePixelRatio
    this.view = view
    this.plan = planRasters(this.sizes, view, CACHE_BYTES)
    if (rescaled) {
      for (const page of this.hosts.keys()) this.place(page)
      this.dropOldScales()
    }
    // Work that is no longer wanted gives way to work that is.
    const running = this.running
    // A thumbnail gives way only to a page that needs drawing now.
    const unwanted =
      running?.job.kind === 'thumbnail'
        ? this.plan.some((job) => this.wanted(job))
        : !this.plan.some((job) => job.key === running?.job.key)
    if (running && !running.cancelled && unwanted) this.cancel(running)
    this.drawNext()
  }

  destroy(): void {
    this.destroyed = true
    this.running?.task?.cancel()
    this.worker?.terminate()
    this.worker = null
    for (const page of [...this.hosts.keys()]) this.hosts.get(page)?.replaceChildren()
    this.hosts.clear()
    for (const page of [...this.thumbnails.keys()]) this.detachThumbnail(page)
    this.settled.clear()
    this.cache.clear()
  }

  private send(message: RasterRequest): void {
    this.worker?.postMessage(message)
  }

  private abandonWorker(reason: string): void {
    if (this.destroyed || !this.worker) return
    console.error('[Reader] Background page drawing stopped, drawing in the window instead:', reason)
    this.worker.terminate()
    this.worker = null
    if (this.running && !this.running.task) this.running = null
    this.drawNext()
  }

  private cancel(running: Running): void {
    running.cancelled = true
    if (running.task) running.task.cancel()
    else this.send({ type: 'cancel', id: running.id })
  }

  private wanted(job: RasterJob): boolean {
    if (this.cache.has(job.key) || this.failed.has(job.key)) return false
    // A preview only stands in for sharp pixels that are not there yet.
    return job.kind === 'sharp' || !this.sharp(job.page).every((band) => this.cache.has(band.key))
  }

  private sharp(page: number): RasterJob[] {
    if (!this.view) return []
    return sharpJobs(page, this.sizes[page - 1], this.view.scale, this.view.devicePixelRatio)
  }

  private drawNext(): void {
    if (this.destroyed || this.running) return
    const job = this.plan.find((candidate) => this.wanted(candidate)) ?? this.nextThumbnail()
    if (!job) return
    const running: Running = { id: this.nextId++, job, task: null, cancelled: false }
    this.running = running
    if (this.worker && !this.domPages.has(job.page)) this.send({ type: 'draw', id: running.id, job })
    else void this.drawHere(running)
  }

  private nextThumbnail(): RasterJob | undefined {
    if (this.view?.zooming) return undefined
    for (const page of this.thumbnails.keys()) {
      if (this.drawnThumbnails.has(page)) continue
      const job = thumbnailJob(page, this.sizes[page - 1])
      if (!this.failed.has(job.key)) return job
    }
    return undefined
  }

  private notePhotos(page: number, images: ArrayLike<number> | null | undefined): void {
    if (!images || this.photoClips.has(page)) return
    this.photoClips.set(page, clipAroundPhotos(photoBoxes(images)))
    for (const host of [this.hosts.get(page), this.thumbnails.get(page)]) if (host) this.applyPhotoClip(page, host)
  }

  private applyPhotoClip(page: number, host: HTMLElement): void {
    const clip = this.photoClips.get(page)
    if (clip) host.style.setProperty('--photo-clip', clip)
  }

  private finish(running: Running): void {
    if (this.running === running) this.running = null
    this.drawNext()
  }

  private receive(reply: RasterReply): void {
    if (this.destroyed) return
    if (reply.type === 'open-failed') return this.abandonWorker(reply.message)
    const running = this.running
    if (!running || running.id !== reply.id) {
      if (reply.type === 'drawn') reply.bitmap.close()
      return
    }
    if (reply.type === 'drawn') {
      const canvas = document.createElement('canvas')
      canvas.width = reply.bitmap.width
      canvas.height = reply.bitmap.height
      canvas.getContext('bitmaprenderer')?.transferFromImageBitmap(reply.bitmap)
      this.notePhotos(running.job.page, reply.images)
      this.store(running.job, canvas)
    } else if (reply.type === 'needs-dom') {
      this.domPages.add(running.job.page)
    } else if (reply.type === 'failed') {
      this.failed.add(running.job.key)
      console.error(`[Reader] Failed to render page ${running.job.page}:`, reply.message)
    }
    this.finish(running)
  }

  private async drawHere(running: Running): Promise<void> {
    const { job } = running
    try {
      const page = await this.doc.getPage(job.page)
      if (this.destroyed || running.cancelled) return
      const canvas = document.createElement('canvas')
      canvas.width = job.width
      canvas.height = job.height
      const canvasContext = canvas.getContext('2d')
      // jsdom (unit tests) has no 2d context; real Chromium always does.
      if (canvasContext) {
        running.task = page.render({
          canvas,
          canvasContext,
          viewport: page.getViewport({ scale: job.scale }),
          transform: [job.outputScale, 0, 0, job.outputScale, 0, -job.y],
          recordImages: job.height === job.pageHeight,
        })
        await running.task.promise
        if (job.height === job.pageHeight) this.notePhotos(job.page, page.imageCoordinates as ArrayLike<number> | null)
      }
      if (!this.destroyed) this.store(job, canvas)
    } catch (err: unknown) {
      if (this.destroyed || running.cancelled) return
      this.failed.add(job.key)
      console.error(`[Reader] Failed to render page ${job.page}:`, err)
    } finally {
      running.task = null
      this.finish(running)
    }
  }

  private store(job: RasterJob, canvas: HTMLCanvasElement): void {
    canvas.className = styles.canvas
    if (job.kind === 'thumbnail') {
      // Not cached: it lives as long as its place in the sidebar is on screen.
      const host = this.thumbnails.get(job.page)
      if (!host) return
      this.drawnThumbnails.add(job.page)
      host.replaceChildren(canvas)
      return
    }
    canvas.style.top = `${(job.y / job.pageHeight) * 100}%`
    canvas.style.height = `${(job.height / job.pageHeight) * 100}%`
    this.cache.set(job.key, { job, canvas })
    this.place(job.page)
    if (job.kind === 'sharp') this.dropOldScales()
    this.trim()
  }

  private drop(key: string, canvas: HTMLCanvasElement): void {
    this.cache.delete(key)
    // Frees the pixels now rather than at the next garbage collection.
    canvas.width = canvas.height = 0
  }

  /** Off-screen pages drawn for another zoom will not be shown again. */
  private dropOldScales(): void {
    for (const [key, { job, canvas }] of this.cache) {
      if (job.kind === 'sharp' && !canvas.parentNode && !this.sharp(job.page).some((band) => band.key === key)) this.drop(key, canvas)
    }
  }

  private trim(): void {
    const planned = new Set(this.plan.map((job) => job.key))
    let total = 0
    for (const { job } of this.cache.values()) total += rasterBytes(job)
    for (const [key, { job, canvas }] of this.cache) {
      if (total <= CACHE_BYTES) return
      if (canvas.parentNode || planned.has(key)) continue
      this.drop(key, canvas)
      total -= rasterBytes(job)
    }
  }

  private touch(key: string): HTMLCanvasElement | null {
    const raster = this.cache.get(key)
    if (!raster) return null
    this.cache.delete(key)
    this.cache.set(key, raster)
    return raster.canvas
  }

  /** Put the best available rasters of `page` in its slot. Until every visible
   * band is sharp, what was there (stretched, or a preview) stays beneath. */
  private place(page: number): void {
    const host = this.hosts.get(page)
    if (!host) return
    const visible = this.view?.visible.find((v) => v.page === page)
    const bands = this.sharp(page)
    const ready = bands.filter((band) => this.cache.has(band.key))
    const sharp = ready.flatMap((band) => this.touch(band.key) ?? [])
    if (bands.length > 0 && ready.length === bands.length) {
      host.replaceChildren(...sharp)
      this.settled.set(page, sharp)
      return
    }
    const preview = this.touch(previewJob(page, this.sizes[page - 1]).key)
    const missing = visible ? bands.some((band) => bandVisible(band, visible) && !ready.includes(band) && !this.failed.has(band.key)) : true
    // Only the last settled picture: half-drawn zoom steps in between would
    // pile up in the slot, where the cache limit cannot reach them.
    const kept = missing ? (this.settled.get(page) ?? []).filter((c) => c !== preview && !sharp.includes(c)) : []
    const shown = [...(preview ? [preview] : []), ...kept, ...sharp]
    host.replaceChildren(...shown)
    if (!missing) this.settled.set(page, shown)
  }
}
