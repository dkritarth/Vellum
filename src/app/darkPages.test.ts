import { describe, expect, it } from 'vitest'
import { clipAroundPhotos, photoBoxes } from './darkPages'

/** Corners as pdf.js records them: top left, bottom left, top right. */
const image = (l: number, t: number, r: number, b: number): number[] => [l, t, l, b, r, t]

describe('dark pages', () => {
  it('leaves each photo out of the filter', () => {
    const boxes = photoBoxes([...image(0.1, 0.1, 0.3, 0.2), ...image(0.5, 0.5, 0.9, 0.7)])
    expect(boxes).toHaveLength(2)
    expect(clipAroundPhotos(boxes)).toContain('10.00% 10.00%, 30.00% 10.00%, 30.00% 20.00%')
    expect(clipAroundPhotos([])).toBe('none')
  })

  it('joins overlapping images, which an even-odd clip would otherwise filter again', () => {
    const boxes = photoBoxes([...image(0, 0, 0.25, 0.25), ...image(0.5, 0, 0.75, 0.25), ...image(0.125, 0.125, 0.625, 0.375)])
    expect(boxes).toEqual([[0, 0, 0.75, 0.375]])
  })

  it('darkens a scan, whose only image is the page itself', () => {
    expect(photoBoxes(image(0, 0, 1, 1))).toEqual([])
  })
})
