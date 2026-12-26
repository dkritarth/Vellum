import { describe, expect, it } from 'vitest'
import { BAND_PIXELS, planRasters, rasterBytes, sharpJobs, type RasterView } from './rasterPlan'

const LETTER = Array.from({ length: 20 }, () => ({ width: 612, height: 792 }))
const NO_LIMIT = Number.POSITIVE_INFINITY

function view(overrides: Partial<RasterView> = {}): RasterView {
  return { scale: 1, devicePixelRatio: 1, direction: 1, zooming: false, visible: [{ page: 5, from: 0, to: 1 }], ...overrides }
}

describe('sharpJobs', () => {
  it('draws a page at ordinary zoom in one piece', () => {
    expect(sharpJobs(1, LETTER[0], 1, 2)).toMatchObject([{ y: 0, width: 1224, height: 1584 }])
  })

  it('cuts a large page into bands that cover it exactly, each within the limit', () => {
    const bands = sharpJobs(1, LETTER[0], 3, 2)
    expect(bands.length).toBeGreaterThan(1)
    let next = 0
    for (const band of bands) {
      expect(band.y).toBe(next)
      expect(band.width * band.height).toBeLessThanOrEqual(BAND_PIXELS + band.width)
      next += band.height
    }
    expect(next).toBe(bands[0].pageHeight)
  })
})

describe('planRasters', () => {
  const summary = (v: RasterView, budget = NO_LIMIT): string[] => planRasters(LETTER, v, budget).map((job) => `${job.kind} ${job.page}`)

  it('puts previews of visible pages first, then their sharp pixels, then pages ahead', () => {
    const plan = summary(view({ visible: [{ page: 5, from: 0.5, to: 1 }, { page: 6, from: 0, to: 0.4 }] }))
    expect(plan.slice(0, 5)).toEqual(['preview 5', 'preview 6', 'sharp 5', 'sharp 6', 'preview 7'])
  })

  it('looks ahead in the direction of reading', () => {
    expect(summary(view({ direction: -1 })).slice(2, 4)).toEqual(['preview 4', 'preview 3'])
  })

  it('stays inside the paper at both ends', () => {
    const pages = [1, 20].flatMap((page) => planRasters(LETTER, view({ visible: [{ page, from: 0, to: 1 }] }), NO_LIMIT).map((job) => job.page))
    expect(Math.min(...pages)).toBe(1)
    expect(Math.max(...pages)).toBe(20)
  })

  it('draws only what is on screen while zooming', () => {
    expect(summary(view({ zooming: true }))).toEqual(['preview 5', 'sharp 5'])
  })

  it('draws the visible bands of a zoomed page before its hidden ones', () => {
    const plan = planRasters(LETTER, view({ scale: 3, devicePixelRatio: 2, visible: [{ page: 5, from: 0.9, to: 1 }] }), NO_LIMIT)
    const bands = plan.filter((job) => job.kind === 'sharp' && job.page === 5)
    expect(bands[0].y + bands[0].height).toBe(bands[0].pageHeight)
  })

  it('never plans further ahead than the cache can hold, but always plans the screen', () => {
    const zoomed = view({ scale: 2, devicePixelRatio: 2 })
    const budget = 48 * 1024 * 1024
    expect(planRasters(LETTER, zoomed, budget).reduce((sum, job) => sum + rasterBytes(job), 0)).toBeLessThanOrEqual(budget)
    expect(summary(view(), 1)).toEqual(['preview 5', 'sharp 5'])
  })
})
