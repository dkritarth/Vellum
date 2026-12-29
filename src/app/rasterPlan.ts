// What the Reader should draw next, and in which order.
//
// Adapted from Darkline's tile planner (crates/view-core/src/tiles.rs, MIT /
// Apache-2.0, https://github.com/anomalyco/darkline): cheap previews of what is
// on screen first, then the sharp pixels on screen from the middle out, then
// previews and sharp pixels ahead of the reading direction.
//
// Darkline cuts pages into 2D tiles. pdf.js replays a page's whole operator
// list for every raster, so pages are cut into as few full-width bands as fit
// BAND_PIXELS instead; at ordinary zoom that is a single band.

/** Largest raster drawn in one go, in device pixels. */
export const BAND_PIXELS = 4_194_304
/** Long side of a preview, in device pixels, whatever the zoom. */
const PREVIEW_PIXELS = 640
/** Long side of a sidebar thumbnail, in device pixels. */
const THUMBNAIL_PIXELS = 320
/** Previews kept ready beyond the visible pages, ahead of / behind the reader. */
const PREVIEWS_AHEAD = 6
const PREVIEWS_BEHIND = 1

export interface RasterJob {
  key: string
  page: number
  kind: 'preview' | 'sharp' | 'thumbnail'
  /** pdf.js viewport scale, and device pixels per viewport unit. */
  scale: number
  outputScale: number
  /** Raster size, and the vertical offset of this band, in device pixels. */
  y: number
  width: number
  height: number
  /** Height of the whole page at this scale, in device pixels. */
  pageHeight: number
}

export interface PageExtent {
  width: number
  height: number
}

export interface VisiblePage {
  page: number
  /** Visible part of the page, as fractions of its height. */
  from: number
  to: number
}

export interface RasterView {
  scale: number
  devicePixelRatio: number
  visible: VisiblePage[]
  /** 1 when reading down the paper, -1 when scrolling back up. */
  direction: 1 | -1
  /** Mid-zoom: this scale is about to change, so draw only what is on screen. */
  zooming: boolean
}

export const rasterBytes = (job: RasterJob): number => job.width * job.height * 4

export function previewJob(page: number, size: PageExtent): RasterJob {
  return wholePageJob(page, size, 'preview', PREVIEW_PIXELS)
}

export function thumbnailJob(page: number, size: PageExtent): RasterJob {
  return wholePageJob(page, size, 'thumbnail', THUMBNAIL_PIXELS)
}

function wholePageJob(page: number, size: PageExtent, kind: 'preview' | 'thumbnail', pixels: number): RasterJob {
  const scale = pixels / Math.max(size.width, size.height, 1)
  const width = Math.max(1, Math.floor(size.width * scale))
  const height = Math.max(1, Math.floor(size.height * scale))
  return { key: `${page}:${kind}`, page, kind, scale, outputScale: 1, y: 0, width, height, pageHeight: height }
}

/** Every sharp band of a page, top to bottom. */
export function sharpJobs(page: number, size: PageExtent, scale: number, devicePixelRatio: number): RasterJob[] {
  const outputScale = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1
  const width = Math.max(1, Math.floor(size.width * scale * outputScale))
  const pageHeight = Math.max(1, Math.floor(size.height * scale * outputScale))
  const count = Math.max(1, Math.ceil((width * pageHeight) / BAND_PIXELS))
  const bandHeight = Math.ceil(pageHeight / count)
  const jobs: RasterJob[] = []
  for (let y = 0; y < pageHeight; y += bandHeight) {
    jobs.push({
      key: `${page}:${scale}@${outputScale}:${y}`,
      page,
      kind: 'sharp',
      scale,
      outputScale,
      y,
      width,
      height: Math.min(bandHeight, pageHeight - y),
      pageHeight,
    })
  }
  return jobs
}

/** Whether any part of `job` lies in the visible part of its page. */
export function bandVisible(job: RasterJob, visible: VisiblePage): boolean {
  return job.y < visible.to * job.pageHeight && job.y + job.height > visible.from * job.pageHeight
}

/** All the rasters worth having for `view`, most urgent first. What is on
 * screen is always included; drawing ahead stops at `budget` bytes, because
 * planning more than the cache holds would evict and redraw pages forever. */
export function planRasters(sizes: PageExtent[], view: RasterView, budget: number): RasterJob[] {
  const { visible, scale, devicePixelRatio, direction } = view
  if (visible.length === 0) return []
  const sharp = (page: number): RasterJob[] => sharpJobs(page, sizes[page - 1], scale, devicePixelRatio)
  const first = visible[0].page
  const last = visible[visible.length - 1].page

  const onScreen: Array<{ job: RasterJob; distance: number }> = []
  const offScreen: RasterJob[] = []
  // Distances are in page heights from the middle of the visible range.
  const heights = visible.map((v) => v.to - v.from)
  const middle = heights.reduce((sum, h) => sum + h, 0) / 2
  let above = 0
  visible.forEach((v, i) => {
    for (const job of sharp(v.page)) {
      if (!bandVisible(job, v)) {
        offScreen.push(job)
        continue
      }
      const top = Math.max(job.y / job.pageHeight, v.from)
      const bottom = Math.min((job.y + job.height) / job.pageHeight, v.to)
      onScreen.push({ job, distance: Math.abs(above + (top + bottom) / 2 - v.from - middle) })
    }
    above += heights[i]
  })
  onScreen.sort((a, b) => a.distance - b.distance)

  const urgent = [...visible.map((v) => previewJob(v.page, sizes[v.page - 1])), ...onScreen.map((entry) => entry.job)]
  if (view.zooming) return urgent

  const inPaper = (page: number): boolean => page >= 1 && page <= sizes.length
  const ahead = (n: number): number => (direction === 1 ? last + n : first - n)
  const behind = (n: number): number => (direction === 1 ? first - n : last + n)
  const previews: number[] = []
  for (let n = 1; n <= PREVIEWS_AHEAD; n += 1) previews.push(ahead(n))
  for (let n = 1; n <= PREVIEWS_BEHIND; n += 1) previews.push(behind(n))

  const later = [
    ...previews.filter(inPaper).map((page) => previewJob(page, sizes[page - 1])),
    ...offScreen,
    ...[ahead(1), behind(1)].filter(inPaper).flatMap(sharp),
  ]
  const plan = [...urgent]
  let bytes = urgent.reduce((sum, job) => sum + rasterBytes(job), 0)
  for (const job of later) {
    bytes += rasterBytes(job)
    if (bytes > budget) break
    plan.push(job)
  }
  return plan
}
