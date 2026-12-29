// Dark pages: light text on dark paper, by filtering what is already drawn.
// Photographs keep their colours: the filter is clipped around them.
import { useCallback, useState } from 'react'

const STORAGE_KEY = 'vellum.darkPages.v1'

/** Left, top, right, bottom, as fractions of the page. */
export type PhotoBox = [number, number, number, number]

/** An image this large is the page itself (a scan), not a photo on it. */
const SCAN_AREA = 0.85

/** Boxes of the images pdf.js recorded: three corners (six numbers) an image.
 * Touching boxes are joined, because the clip below is an even-odd one. */
export function photoBoxes(coordinates: ArrayLike<number>): PhotoBox[] {
  const boxes: PhotoBox[] = []
  for (let i = 0; i + 5 < coordinates.length; i += 6) {
    const [x0, y0, x1, y1, x2, y2] = Array.from({ length: 6 }, (_, k) => coordinates[i + k])
    const xs = [x0, x1, x2, x1 + x2 - x0]
    const ys = [y0, y1, y2, y1 + y2 - y0]
    const clamp = (value: number): number => Math.min(1, Math.max(0, value))
    let box: PhotoBox = [clamp(Math.min(...xs)), clamp(Math.min(...ys)), clamp(Math.max(...xs)), clamp(Math.max(...ys))]
    if (!(box[2] > box[0] && box[3] > box[1])) continue
    // Joining can make the box reach another one, so look again until it doesn't.
    for (let j = 0; j < boxes.length; ) {
      const other = boxes[j]
      if (box[0] <= other[2] && other[0] <= box[2] && box[1] <= other[3] && other[1] <= box[3]) {
        box = [Math.min(box[0], other[0]), Math.min(box[1], other[1]), Math.max(box[2], other[2]), Math.max(box[3], other[3])]
        boxes.splice(j, 1)
        j = 0
      } else j += 1
    }
    boxes.push(box)
  }
  return boxes.filter(([left, top, right, bottom]) => (right - left) * (bottom - top) < SCAN_AREA)
}

/** CSS clip-path covering the page except its photos. */
export function clipAroundPhotos(boxes: PhotoBox[]): string {
  if (boxes.length === 0) return 'none'
  const at = (x: number, y: number): string => `${(x * 100).toFixed(2)}% ${(y * 100).toFixed(2)}%`
  const holes = boxes.flatMap(([l, t, r, b]) => [at(l, t), at(r, t), at(r, b), at(l, b), at(l, t), at(0, 0)])
  return `polygon(evenodd, ${[at(0, 0), at(1, 0), at(1, 1), at(0, 1), at(0, 0), ...holes].join(', ')})`
}

/** The Dark pages setting, kept across restarts. */
export function useDarkPages(): [boolean, () => void] {
  const [dark, setDark] = useState(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEY) === 'on'
    } catch {
      return false
    }
  })
  const toggle = useCallback(() => {
    setDark((current) => {
      try {
        window.localStorage.setItem(STORAGE_KEY, current ? 'off' : 'on')
      } catch {
        // Storage can be unavailable; the setting then lasts for this session.
      }
      return !current
    })
  }, [])
  return [dark, toggle]
}
