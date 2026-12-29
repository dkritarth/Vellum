// Covers the pages while a tool waits for a place on one: takes the click, drag
// or pen strokes and reports them in the page's own points.
import { useEffect, useRef, useState } from 'react'
import type { Placed, PlaceKind } from '../../core/tools/place'
import type { PageExtent } from './rasterPlan'
import styles from './Reader.module.css'

export interface Placement {
  kind: PlaceKind
  onPlace: (placed: Placed) => void
  onCancel: () => void
}

interface PlacementLayerProps {
  placement: Placement
  sizes: PageExtent[]
}

interface Drawing {
  page: number
  slot: HTMLElement
  points: Array<[number, number]>
}

/** A drag shorter than this is a slip, not a box. */
const SMALLEST_DRAG = 3

export function PlacementLayer({ placement, sizes }: PlacementLayerProps): JSX.Element {
  const layerRef = useRef<HTMLDivElement>(null)
  const drawing = useRef<Drawing | null>(null)
  // Shapes already placed, and the one in progress, in page points.
  const [shapes, setShapes] = useState<Placed[]>([])
  const [current, setCurrent] = useState<Placed | null>(null)
  const { kind } = placement
  const several = kind === 'areas' || kind === 'strokes'

  const cancelRef = useRef(placement.onCancel)
  cancelRef.current = placement.onCancel
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return
      event.preventDefault()
      drawing.current = null
      cancelRef.current()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  /** The page under the pointer, held for the whole drag. */
  function slotAt(x: number, y: number): HTMLElement | undefined {
    const slots = layerRef.current?.parentElement?.querySelectorAll<HTMLElement>('[data-page-slot]') ?? []
    return Array.from(slots).find((slot) => {
      const rect = slot.getBoundingClientRect()
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
    })
  }

  function pointOn(slot: HTMLElement, page: number, x: number, y: number): [number, number] {
    const rect = slot.getBoundingClientRect()
    const size = sizes[page - 1]
    const within = (value: number, limit: number): number => Math.min(limit, Math.max(0, value))
    return [
      within(((x - rect.left) / rect.width) * size.width, size.width),
      within(((y - rect.top) / rect.height) * size.height, size.height),
    ]
  }

  function show({ page, points }: Drawing): void {
    setCurrent({ page, points: kind === 'strokes' ? [...points] : [points[0], points[points.length - 1]] })
  }

  function finish(): void {
    const done = drawing.current
    drawing.current = null
    setCurrent(null)
    if (!done) return
    const placed: Placed = { page: done.page, points: kind === 'strokes' ? done.points : [done.points[0], done.points[done.points.length - 1]] }
    const [x, y] = placed.points[0]
    const far = placed.points.some(([px, py]) => Math.hypot(px - x, py - y) >= SMALLEST_DRAG)
    if (kind !== 'point' && !far) return
    // Strokes stay on one page, as the tool's values do.
    if (several) setShapes((all) => [...(kind === 'strokes' ? all.filter((shape) => shape.page === placed.page) : all), placed])
    placement.onPlace(placed)
  }

  return (
    <div
      ref={layerRef}
      className={styles.placement}
      data-placement={kind}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        const slot = slotAt(event.clientX, event.clientY)
        if (!slot) return
        event.preventDefault()
        event.currentTarget.setPointerCapture?.(event.pointerId)
        const page = Number(slot.dataset.pageNumber)
        drawing.current = { page, slot, points: [pointOn(slot, page, event.clientX, event.clientY)] }
        show(drawing.current)
      }}
      onPointerMove={(event) => {
        const active = drawing.current
        if (!active) return
        active.points.push(pointOn(active.slot, active.page, event.clientX, event.clientY))
        show(active)
      }}
      onPointerUp={finish}
      onPointerCancel={() => {
        drawing.current = null
        setCurrent(null)
      }}
    >
      {[...shapes, ...(current ? [current] : [])].map((shape, index) => (
        <Shape key={index} kind={kind} shape={shape} size={sizes[shape.page - 1]} layer={layerRef.current} />
      ))}
    </div>
  )
}

/** One shape, drawn over its page in the page's points so zoom needs no work. */
function Shape({ kind, shape, size, layer }: { kind: PlaceKind; shape: Placed; size: PageExtent; layer: HTMLElement | null }): JSX.Element | null {
  const slot = layer?.parentElement?.querySelector<HTMLElement>(`[data-page-slot][data-page-number="${shape.page}"]`)
  if (!slot || kind === 'point') return null
  const [[x, y], [x2, y2]] = [shape.points[0], shape.points[shape.points.length - 1]]
  return (
    <svg
      className={styles.placementShape}
      viewBox={`0 0 ${size.width} ${size.height}`}
      style={{ left: slot.offsetLeft, top: slot.offsetTop, width: slot.offsetWidth, height: slot.offsetHeight }}
      aria-hidden="true"
    >
      {kind === 'strokes' || kind === 'line' ? (
        <polyline points={shape.points.map((point) => point.join(',')).join(' ')} />
      ) : (
        <rect x={Math.min(x, x2)} y={Math.min(y, y2)} width={Math.abs(x2 - x)} height={Math.abs(y2 - y)} />
      )}
    </svg>
  )
}
