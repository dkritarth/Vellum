// Right panel — Ask / Notes / Details / Annotations, switchable via client
// state.
//   - Ask: [P1-10] grounded chat (AskPanel) once a paper is open (bound to
//     its slug); the [P1-07] empty-state placeholder + stubbed AskInput bar
//     still cover the no-paper-open case.
//   - Notes: [P2-01] per-paper markdown note (NotesPanel), bound to slug.
//   - Details renders an empty-state placeholder (real logic: [P1-12]).
//   - Annotations: [P2-02] this paper's highlights (AnnotationsPanel), bound
//     to slug; clicking one jumps the Reader to its page via
//     `onJumpToHighlight` (threaded down from App — Reader and this panel
//     are siblings under it, not parent/child).
import { useState } from 'react'
import { AnnotationsPanel } from './AnnotationsPanel'
import { AskInput } from './AskInput'
import { AskPanel } from './AskPanel'
import type { InjectedPrompt } from './AskPanel'
import { DetailsPanel } from './DetailsPanel'
import { NotesPanel } from './NotesPanel'
import { ToolsPanel } from './ToolsPanel'
import type { HighlightRecord } from '../../core/highlights/repo'
import type { Placement } from './PlacementLayer'
import styles from './RightPanel.module.css'

const RIGHT_PANEL_TABS = ['Ask', 'Notes', 'Details', 'Annotations', 'Tools'] as const
export type RightPanelTab = (typeof RIGHT_PANEL_TABS)[number]

interface RightPanelProps {
  defaultTab?: RightPanelTab
  activeTab?: RightPanelTab
  onTabChange?: (tab: RightPanelTab) => void
  /** Slug of the currently open paper, if any — scopes the Ask/Notes/
   * Annotations tabs. Undefined = no paper open, each tab shows its own
   * empty state instead. */
  slug?: string
  /** [P2-02] Drives the Reader to a clicked annotation's page. Undefined =
   * jump seam not wired (e.g. tests rendering RightPanel standalone). */
  onJumpToHighlight?: (highlight: HighlightRecord) => void
  onHighlightDeleted?: (paperSlug: string) => void
  /** Opens a finished tool result as a paper. */
  onOpenPaper?: (paper: { slug: string; title: string }) => void
  /** Asks the reader for a place on the page, or stops asking. */
  onPlacement?: (placement: Placement | null) => void
  /** Changes after a persisted highlight change for `slug`; refreshes an open list. */
  highlightsRevision?: number
  /** [R1-05] Injected prompt from PDF text selection actions */
  injectedPrompt?: InjectedPrompt | null
  onInjectedPromptHandled?: (nonce: number) => void
  /** Successful deletions retained by App across Ask tab remounts. */
  deletedSessionIds?: readonly number[]
  /** [L2-02] Target chat session to open in AskPanel */
  targetSessionId?: number | null
  /** Changes on every Chats-list click so re-selecting a chat reloads it. */
  targetSessionNonce?: number
  /** AskPanel reports the conversation it shows. */
  onSessionDisplayed?: (sessionId: number | null) => void
}

export function RightPanel({
  defaultTab = 'Ask',
  activeTab: controlledActiveTab,
  onTabChange,
  slug,
  onJumpToHighlight,
  highlightsRevision,
  onHighlightDeleted,
  injectedPrompt,
  onInjectedPromptHandled,
  targetSessionId,
  targetSessionNonce,
  onSessionDisplayed,
  deletedSessionIds,
  onOpenPaper,
  onPlacement,
}: RightPanelProps): JSX.Element {
  const [internalTab, setInternalTab] = useState<RightPanelTab>(defaultTab)
  const activeTab = controlledActiveTab ?? internalTab

  function handleTabSelect(tab: RightPanelTab): void {
    if (onTabChange) {
      onTabChange(tab)
    } else {
      setInternalTab(tab)
    }
  }

  return (
    <aside className={styles.rightPanel} aria-label="Paper panel">
      <div className={styles.tabList} role="tablist" aria-label="Right panel views">
        {RIGHT_PANEL_TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={tab === activeTab}
            className={tab === activeTab ? `${styles.tabButton} ${styles.tabButtonActive}` : styles.tabButton}
            onClick={() => handleTabSelect(tab)}
          >
            {tab}
          </button>
        ))}
      </div>

      <div className={styles.tabPanel} role="tabpanel">
        {renderTabContent(activeTab, slug, onJumpToHighlight, injectedPrompt, { targetSessionId, targetSessionNonce, onSessionDisplayed }, deletedSessionIds, highlightsRevision, onHighlightDeleted, onInjectedPromptHandled, onOpenPaper, onPlacement)}
      </div>
    </aside>
  )
}

function renderTabContent(
  tab: RightPanelTab,
  slug: string | undefined,
  onJumpToHighlight: ((highlight: HighlightRecord) => void) | undefined,
  injectedPrompt: InjectedPrompt | null | undefined,
  target: { targetSessionId?: number | null; targetSessionNonce?: number; onSessionDisplayed?: (sessionId: number | null) => void },
  deletedSessionIds?: readonly number[],
  highlightsRevision?: number,
  onHighlightDeleted?: (paperSlug: string) => void,
  onInjectedPromptHandled?: (nonce: number) => void,
  onOpenPaper?: RightPanelProps['onOpenPaper'],
  onPlacement?: RightPanelProps['onPlacement'],
): JSX.Element {
  switch (tab) {
    case 'Ask':
      if (slug) return <AskPanel slug={slug} injectedPrompt={injectedPrompt} onInjectedPromptHandled={onInjectedPromptHandled} targetSessionId={target.targetSessionId} targetSessionNonce={target.targetSessionNonce} onSessionDisplayed={target.onSessionDisplayed} deletedSessionIds={deletedSessionIds} />
      return (
        <div className={styles.askTab}>
          <p className={styles.placeholder}>Open a paper to start asking questions.</p>
          <AskInput />
        </div>
      )
    case 'Notes':
      return <NotesPanel slug={slug} />
    case 'Details':
      return <DetailsPanel slug={slug} />
    case 'Annotations':
      return <AnnotationsPanel onHighlightDeleted={onHighlightDeleted} slug={slug} onJump={onJumpToHighlight} highlightsRevision={highlightsRevision} />
    case 'Tools':
      return <ToolsPanel slug={slug} onOpenPaper={onOpenPaper} onPlacement={onPlacement} />
  }
}
