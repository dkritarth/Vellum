// Read Mode: the paper as reflowed text in reading order, over the pages, which
// stay where they were. Text comes from core/tools (Darkline, else paper.md).
import { useEffect, useMemo, useRef, useState } from 'react'
import { MarkdownText } from './MarkdownText'
import styles from './ReadMode.module.css'

interface ReadModeProps {
  slug: string
  /** Page to start at. */
  page: number
}

const SUPERSCRIPTS = '⁰¹²³⁴⁵⁶⁷⁸⁹'

/** Split at Darkline's page markers and undo Markdown escapes the renderer does
 * not know: `\[13\]` is a citation here, not a formula. */
export function readingPages(markdown: string): Array<{ page: number; text: string }> {
  const parts = markdown.split(/^<!-- page (\d+) -->$/m)
  const pages = [{ page: 1, text: parts[0] }]
  for (let i = 1; i < parts.length; i += 2) pages.push({ page: Number(parts[i]), text: parts[i + 1] })
  return pages
    .map(({ page, text }) => ({
      page,
      text: text
        .replace(/\[\^(\d+)\]/g, (_, n: string) => Array.from(n, (digit) => SUPERSCRIPTS[Number(digit)]).join(''))
        .replace(/\\\*/g, '∗')
        .replace(/\\([!-/:-@[-`{-~])/g, '$1')
        .trim(),
    }))
    .filter(({ text }) => text !== '')
}

export function ReadMode({ slug, page }: ReadModeProps): JSX.Element {
  const [markdown, setMarkdown] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const startPage = useRef(page)

  useEffect(() => {
    let current = true
    setMarkdown(null)
    setFailed(false)
    window.vellum
      .paperText(slug)
      .then((text) => current && setMarkdown(text.markdown))
      .catch(() => current && setFailed(true))
    return () => {
      current = false
    }
  }, [slug])

  const pages = useMemo(() => (markdown === null ? [] : readingPages(markdown)), [markdown])
  useEffect(() => {
    const root = rootRef.current
    if (!root || pages.length === 0) return
    const start = Array.from(root.querySelectorAll<HTMLElement>('[data-read-page]')).find((el) => Number(el.dataset.readPage) >= startPage.current)
    root.scrollTop = start && startPage.current > 1 ? start.offsetTop : 0
    root.focus()
  }, [pages])

  return (
    <div ref={rootRef} className={styles.readMode} tabIndex={0} role="region" aria-label="Read mode">
      {failed ? (
        <p role="alert">Could not read this paper as text.</p>
      ) : markdown === null ? (
        <p role="status">Preparing the text…</p>
      ) : (
        <article className={styles.article}>
          {pages.map((section) => (
            <section key={section.page} data-read-page={section.page}>
              <MarkdownText text={section.text} />
            </section>
          ))}
        </article>
      )}
    </div>
  )
}
