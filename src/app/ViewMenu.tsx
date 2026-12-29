// The reader's view options in one menu, so the toolbar stays a single row.
import { useEffect, useRef, useState } from 'react'
import styles from './Reader.module.css'

export interface ViewOption {
  label: string
  title?: string
  /** On or off, for options that stay on. */
  checked?: boolean
  onSelect: () => void
}

export function ViewMenu({ options }: { options: ViewOption[] }): JSX.Element {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    rootRef.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus()
    function closeOutside(event: PointerEvent): void {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [open])

  function close(): void {
    setOpen(false)
    buttonRef.current?.focus()
  }

  return (
    <div
      ref={rootRef}
      className={styles.viewMenu}
      onKeyDown={(event) => {
        if (!open) return
        if (event.key === 'Escape') {
          event.stopPropagation()
          close()
        } else if (event.key === 'Tab') setOpen(false)
        else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]'))
          const step = event.key === 'ArrowDown' ? 1 : -1
          items[(items.indexOf(document.activeElement as HTMLElement) + step + items.length) % items.length]?.focus()
        }
      }}
    >
      <button ref={buttonRef} type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((on) => !on)}>
        View ▾
      </button>
      {open ? (
        <div role="menu" aria-label="View" className={styles.viewMenuList}>
          {options.map(({ label, title, checked, onSelect }) => (
            <button
              key={label}
              type="button"
              role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={checked}
              tabIndex={-1}
              title={title}
              onClick={() => {
                close()
                onSelect()
              }}
            >
              <span aria-hidden="true">{checked ? '✓' : ''}</span>
              {label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
