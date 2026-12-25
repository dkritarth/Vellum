// Page thumbnails beside the reader. Only those scrolled into view are drawn,
// by the same PageRaster as the pages, whenever it has nothing better to do.
import { memo, useEffect, useRef, useState } from 'react'
import type { PageRaster } from './pageRaster'
import type { PageExtent } from './rasterPlan'
import styles from './Reader.module.css'

interface ThumbnailsProps {
  raster: PageRaster
  sizes: PageExtent[]
  currentPage: number
  onSelect: (page: number) => void
}

export function Thumbnails({ raster, sizes, currentPage, onSelect }: ThumbnailsProps): JSX.Element {
  const [rail, setRail] = useState<HTMLElement | null>(null)

  useEffect(() => {
    rail?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [rail, currentPage])

  // onSelect is a new function each render; the memoised rows call the latest.
  const selectRef = useRef(onSelect)
  selectRef.current = onSelect
  const [select] = useState(() => (page: number) => selectRef.current(page))

  return (
    <nav ref={setRail} className={`${styles.toc} ${styles.thumbnails}`} aria-label="Page thumbnails">
      {rail
        ? sizes.map((size, index) => (
            <Thumbnail
              key={index}
              raster={raster}
              rail={rail}
              page={index + 1}
              ratio={size.width / Math.max(1, size.height)}
              current={index + 1 === currentPage}
              onSelect={select}
            />
          ))
        : null}
    </nav>
  )
}

interface ThumbnailProps {
  raster: PageRaster
  rail: HTMLElement
  page: number
  ratio: number
  current: boolean
  onSelect: (page: number) => void
}

const Thumbnail = memo(function Thumbnail({ raster, rail, page, ratio, current, onSelect }: ThumbnailProps): JSX.Element {
  const hostRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const host = hostRef.current
    if (!host || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      ([entry]) => (entry.isIntersecting ? raster.attachThumbnail(page, host) : raster.detachThumbnail(page)),
      { root: rail, rootMargin: '200px 0px' },
    )
    observer.observe(host)
    return () => {
      observer.disconnect()
      raster.detachThumbnail(page)
    }
  }, [raster, rail, page])
  return (
    <button
      type="button"
      className={styles.thumbnail}
      aria-label={`Go to page ${page}`}
      aria-current={current ? 'page' : undefined}
      onClick={() => onSelect(page)}
    >
      <span ref={hostRef} className={styles.thumbnailPage} style={{ aspectRatio: String(ratio) }} />
      {page}
    </button>
  )
})
