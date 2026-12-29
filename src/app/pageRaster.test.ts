// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { RasterView } from './rasterPlan'
import type { RasterReply, RasterRequest } from './rasterWorker'
import { CACHE_BYTES, PageRaster } from './pageRaster'

const SIZES = Array.from({ length: 12 }, () => ({ width: 612, height: 792 }))

/** Stands in for the drawing worker; the test decides when a raster arrives. */
class FakeWorker {
  onmessage: ((event: { data: RasterReply }) => void) | null = null
  onerror: ((event: { message: string }) => void) | null = null
  readonly sent: RasterRequest[] = []
  terminated = false
  postMessage(message: RasterRequest): void {
    this.sent.push(message)
  }
  terminate(): void {
    this.terminated = true
  }
  get draws(): Array<Extract<RasterRequest, { type: 'draw' }>> {
    return this.sent.filter((m) => m.type === 'draw')
  }
  reply(type: 'drawn' | 'needs-dom' | 'cancelled'): void {
    const { id, job } = this.draws[this.draws.length - 1]
    const bitmap = { width: job.width, height: job.height, close: () => {} } as ImageBitmap
    this.onmessage?.({ data: type === 'drawn' ? { type, id, bitmap } : { type, id } })
  }
}

function view(page: number, overrides: Partial<RasterView> = {}): RasterView {
  return { scale: 1, devicePixelRatio: 2, direction: 1, zooming: false, visible: [{ page, from: 0, to: 1 }], ...overrides }
}

let worker: FakeWorker
let host: HTMLElement
const render = vi.fn(() => ({ promise: Promise.resolve(), cancel: () => {} }))
const doc = {
  getPage: () => Promise.resolve({ getViewport: () => ({ width: 612, height: 792 }), render }),
} as unknown as PDFDocumentProxy

/** Let the worker finish everything it is asked for; fails if it never stops. */
function drain(): void {
  for (let i = 0; i < 100; i += 1) {
    const before = worker.draws.length
    worker.reply('drawn')
    if (worker.draws.length === before) return
  }
  throw new Error('still drawing after 100 rasters')
}

beforeEach(() => {
  worker = new FakeWorker()
  host = document.createElement('div')
  render.mockClear()
  HTMLCanvasElement.prototype.getContext = (() => ({ transferFromImageBitmap: () => {} })) as unknown as typeof HTMLCanvasElement.prototype.getContext
})
afterEach(() => vi.restoreAllMocks())

function open(failure: string | null = null): PageRaster {
  return new PageRaster(doc, SIZES, { thread: worker as unknown as Worker, failure })
}

describe('PageRaster', () => {
  it('shows a preview until the sharp page replaces it', () => {
    const raster = open()
    raster.attach(3, host)
    raster.setView(view(3))
    worker.reply('drawn')
    expect(host.querySelector('canvas')?.width).toBeLessThan(612)
    worker.reply('drawn')
    expect(host.querySelectorAll('canvas')).toHaveLength(1)
    expect(host.querySelector('canvas')?.width).toBe(1224)
  })

  it('shows a page it has already drawn at once, without drawing it again', () => {
    const raster = open()
    raster.attach(3, host)
    raster.setView(view(3))
    drain()
    const drawn = worker.draws.length
    raster.detach(3, host)
    expect(host.childElementCount).toBe(0)
    raster.attach(3, host)
    expect(host.querySelector('canvas')?.width).toBe(1224)
    expect(worker.draws).toHaveLength(drawn)
  })

  it('stops drawing once the screen and look-ahead are done, even when zoomed past the cache size', () => {
    const raster = open()
    raster.attach(3, host)
    const scale = 3
    expect(612 * scale * 2 * 792 * scale * 2 * 4).toBeGreaterThan(CACHE_BYTES)
    raster.setView(view(3, { scale }))
    drain()
    expect(host.querySelectorAll('canvas').length).toBeGreaterThan(1)
  })

  it('keeps the stretched page on screen until the new zoom is drawn', () => {
    const raster = open()
    raster.attach(3, host)
    raster.setView(view(3))
    drain()
    raster.setView(view(3, { scale: 1.25 }))
    expect([...host.querySelectorAll('canvas')].some((c) => c.width === 1224)).toBe(true)
    drain()
    expect(host.querySelectorAll('canvas')).toHaveLength(1)
    expect(host.querySelector('canvas')?.width).toBe(1530)
  })

  it('does not pile up half-drawn zoom steps during a long pinch', () => {
    const raster = open()
    raster.attach(3, host)
    raster.setView(view(3, { scale: 2 }))
    drain()
    const settled = host.querySelectorAll('canvas').length
    for (let step = 1; step <= 10; step += 1) {
      raster.setView(view(3, { scale: 2 + step * 0.1, zooming: true }))
      worker.reply('drawn') // preview, or the first band only
      worker.reply('drawn')
      // The settled picture, one preview, and the bands of this step alone.
      expect(host.querySelectorAll('canvas').length).toBeLessThanOrEqual(settled + 1 + 4)
    }
    const widths = new Set([...host.querySelectorAll('canvas')].map((c) => c.width))
    expect(widths.size).toBeLessThanOrEqual(3)
    drain()
    expect(new Set([...host.querySelectorAll('canvas')].map((c) => c.width)).size).toBe(1)
  })

  it('cancels a drawing the reader has scrolled away from', () => {
    const raster = open()
    raster.setView(view(1))
    raster.setView(view(11))
    expect(worker.sent[worker.sent.length - 1]).toEqual({ type: 'cancel', id: worker.draws[0].id })
    worker.reply('cancelled')
    expect(worker.draws[1].job.page).toBe(11)
  })

  it('draws a page itself when the worker cannot draw it faithfully', async () => {
    const raster = open()
    raster.attach(3, host)
    raster.setView(view(3, { zooming: true }))
    worker.reply('needs-dom')
    await vi.waitFor(() => expect(host.querySelector('canvas')?.width).toBe(1224))
    expect(render).toHaveBeenCalled()
    expect(worker.draws).toHaveLength(1)
  })

  it.each([
    ['while drawing', null],
    ['before the paper was ready', 'boom'],
  ])('carries on in the window when the worker dies %s', async (_when, failure) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const raster = open(failure)
    raster.attach(3, host)
    raster.setView(view(3, { zooming: true }))
    if (!failure) worker.onerror?.({ message: 'boom' })
    await vi.waitFor(() => expect(host.querySelector('canvas')?.width).toBe(1224))
    expect(worker.terminated).toBe(true)
    expect(error).toHaveBeenCalledOnce()
  })

  it('draws thumbnails only when no page is waiting, and gives way when one is', () => {
    const raster = new PageRaster(doc, SIZES, { thread: worker as unknown as Worker, failure: null })
    raster.attach(1, host)
    raster.setView(view(1))
    raster.attachThumbnail(9, document.createElement('span'))
    expect(worker.draws.some((d) => d.job.kind === 'thumbnail')).toBe(false)
    for (let i = 0; i < 100 && worker.draws[worker.draws.length - 1].job.kind !== 'thumbnail'; i += 1) worker.reply('drawn')
    expect(worker.draws[worker.draws.length - 1].job).toMatchObject({ kind: 'thumbnail', page: 9 })
    raster.setView(view(12))
    expect(worker.sent[worker.sent.length - 1].type).toBe('cancel')
    worker.reply('cancelled')
    expect(worker.draws[worker.draws.length - 1].job.page).toBe(12)
    drain()
    expect(worker.draws.filter((d) => d.job.kind === 'thumbnail')).toHaveLength(2)
    raster.destroy()
  })
})
