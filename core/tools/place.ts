// Where something goes on a page, chosen on the page itself. Points are PDF
// points from the top left of the page as displayed, as Darkline takes them.

/** point: a click. box: a drag. line: a drag with a direction. areas: any
 * number of boxes. strokes: freehand, any number, on one page. */
export type PlaceKind = 'point' | 'box' | 'line' | 'areas' | 'strokes'

export interface Placed {
  page: number
  /** The corners of a drag, or every point of a stroke. */
  points: Array<[x: number, y: number]>
}

const round = (value: number): string => String(Math.round(value * 10) / 10)

/** Add what was placed to a tool's values. */
export function placeValues(kind: PlaceKind, values: Record<string, string>, { page, points }: Placed): Record<string, string> {
  const [x, y] = points[0]
  const [x2, y2] = points[points.length - 1]
  const box = { x: round(Math.min(x, x2)), y: round(Math.min(y, y2)), w: round(Math.abs(x2 - x)), h: round(Math.abs(y2 - y)) }
  switch (kind) {
    case 'point':
      return { ...values, page: String(page), x: round(x), y: round(y) }
    case 'box':
      return { ...values, page: String(page), ...box }
    case 'line':
      return { ...values, page: String(page), x: round(x), y: round(y), x2: round(x2), y2: round(y2) }
    case 'areas':
      return { ...values, areas: [...lines(values.areas), `${page}:${box.x},${box.y},${box.w},${box.h}`].join('\n') }
    case 'strokes': {
      const stroke = points.map(([px, py]) => `${round(px)},${round(py)}`).join(';')
      // A drawing belongs to one page; starting on another begins again.
      const earlier = values.page === String(page) ? lines(values.strokes) : []
      return { ...values, page: String(page), strokes: [...earlier, stroke].join('\n') }
    }
  }
}

export const lines = (value: string | undefined): string[] =>
  (value ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
