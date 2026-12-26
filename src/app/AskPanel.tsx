import { SuggestedQuestions } from './SuggestedQuestions'
// AskPanel — [P1-10] grounded chat over ACP. Mounted in RightPanel's Ask tab
// once a paper is open (bound to its slug). Talks only to `window.vellum`
// (preload bridge) — never imports Node/core directly, per AGENTS.md.
//
// Flow:
//   1. On mount / slug change: `askOpen(slug)` reloads the most recent chat
//      session + its persisted history (electron/main.ts's `vellum:ask-open`).
//   2. Sending a turn: optimistically appends the user's message, then
//      `askStart(...)` kicks off the turn and returns a `requestId`
//      immediately (the turn itself streams). `onAskUpdate` is subscribed
//      once for the panel's lifetime and routes events by that id — text
//      chunks append to a growing assistant bubble, `done` swaps it for the
//      persisted message, `error` surfaces inline without losing the thread.
//   3. "New chat": `askNewChat(slug)` starts a fresh session + fresh agent
//      conversation (main process disposes the cached ACP session).
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AskUpdatePayload } from '../../electron/preload'
import { ModelSelector, isChatBackend } from './ModelSelector'
import type { ChatBackend } from './ModelSelector'
import { QuickActions } from './QuickActions'
import { MarkdownText } from './MarkdownText'
import styles from './AskPanel.module.css'

type Role = 'user' | 'assistant'

interface DisplayMessage {
  /** Numeric = a persisted chat_messages.id. String = a client-local,
   * not-yet-persisted placeholder (the optimistic user echo, or the
   * in-progress streaming assistant bubble). */
  id: number | string
  role: Role
  content: string
}

const STREAMING_ID = 'streaming-reply'

export interface InjectedPrompt {
  text: string
  autoSend?: boolean
  nonce: number
  /** Paper the prompt was created for; another paper's Ask panel ignores it. */
  slug?: string
}

interface AskPanelProps {
  /** Slug of the currently open paper — the chat is scoped to it. */
  slug: string
  /** [R1-05] Contextual prompt injected from PDF text selection (Add to chat or Explain) */
  injectedPrompt?: InjectedPrompt | null
  /** Called once a prompt is consumed, with its nonce. */
  onInjectedPromptHandled?: (nonce: number) => void
  /** Successful deletions retained by App across Ask tab remounts. */
  deletedSessionIds?: readonly number[]
  /** [L2-02] Target chat session ID to restore from Chats library */
  targetSessionId?: number | null
  /** Changes on every Chats-list click, so re-selecting the same chat reloads it. */
  targetSessionNonce?: number
  /** Reports the conversation the panel shows, e.g. after New chat. */
  onSessionDisplayed?: (sessionId: number | null) => void
}

export function AskPanel({
  slug,
  injectedPrompt,
  onInjectedPromptHandled,
  targetSessionId,
  targetSessionNonce,
  onSessionDisplayed,
  deletedSessionIds,
}: AskPanelProps): JSX.Element {
  const sessionDisplayed = useRef(onSessionDisplayed)
  sessionDisplayed.current = onSessionDisplayed
  // Unmounted (another tab): nothing is displayed, so the Chats list falls back to the selection.
  useEffect(() => () => sessionDisplayed.current?.(null), [])
  const [deletionRevision, setDeletionRevision] = useState(0)
  const [loadRevision, setLoadRevision] = useState(0)
  // Durable IDs are never reused. Keep tombstones across Ask tab remounts.
  const deletedIds = useRef(deletedSessionIds)
  deletedIds.current = deletedSessionIds
  const [sessionId, setSessionId] = useState<number | null>(null)
  const [messages, setMessages] = useState<DisplayMessage[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [backend, setBackend] = useState<ChatBackend>('codex')
  const [switchingSession, setSwitchingSession] = useState(false)
  const activeRequestId = useRef<string | null>(null)
  const activeTurnSessionId = useRef<number | null>(null)
  const displayedSessionId = useRef<number | null>(null)
  // Async starts can settle after navigation. They may only update the
  // paper/session generation that initiated them.
  const contextGeneration = useRef(0)
  const awaitingRequest = useRef(false)
  const queuedUpdates = useRef<AskUpdatePayload[]>([])
  const lastSequence = useRef(0)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)
  const lastHandledNonce = useRef<number | null>(null)

  // Restore main-process ownership on open. Queue updates during IPC calls
  // and replay only events newer than the snapshot for the active request.
  const applyUpdate = useCallback(({ requestId, event }: AskUpdatePayload) => {
    if (requestId !== activeRequestId.current) return
    if (event.sequence !== undefined) {
      if (event.sequence <= lastSequence.current) return
      lastSequence.current = event.sequence
    }

    if (event.kind === 'text') {
      if (activeTurnSessionId.current !== displayedSessionId.current) return
      setMessages((current) => {
        const last = current[current.length - 1]
        if (last && last.id === STREAMING_ID) {
          return [...current.slice(0, -1), { ...last, content: last.content + event.text }]
        }
        return [...current, { id: STREAMING_ID, role: 'assistant', content: event.text }]
      })
    } else if (event.kind === 'done') {
      const persisted = event.message
      if (activeTurnSessionId.current === displayedSessionId.current) {
        setMessages((current) => [
          ...current.filter((m) => m.id !== STREAMING_ID),
          { id: persisted.id, role: persisted.role, content: persisted.content },
        ])
      }
      setSending(false)
      activeRequestId.current = null
    } else if (event.kind === 'error') {
      setMessages((current) => current.filter((m) => m.id !== STREAMING_ID))
      setError(event.message)
      setSending(false)
      activeRequestId.current = null
    }
    // 'tool_activity' has no dedicated UI yet — ignored.
  }, [])

  const replayUpdates = useCallback(() => {
    awaitingRequest.current = false
    const queued = queuedUpdates.current
    queuedUpdates.current = []
    for (const payload of queued) applyUpdate(payload)
  }, [applyUpdate])

  useEffect(() => window.vellum.onAskUpdate((payload) => {
    if (awaitingRequest.current) queuedUpdates.current.push(payload)
    else applyUpdate(payload)
  }), [applyUpdate])

  useEffect(() => {
    if (displayedSessionId.current !== null && deletedSessionIds?.includes(displayedSessionId.current)) {
      // Invalidate pending starts/New chat immediately, before reopening.
      contextGeneration.current += 1
      activeRequestId.current = null
      setDeletionRevision((revision) => revision + 1)
    }
  }, [deletedSessionIds])

  // Reload history whenever the open paper changes.
  useEffect(() => {
    let cancelled = false
    const generation = ++contextGeneration.current
    awaitingRequest.current = true
    queuedUpdates.current = []
    lastSequence.current = 0
    setSessionId(null)
    displayedSessionId.current = null
    // Nothing is shown until this load lands, so a click on the chat shown
    // before it is a navigation, not a no-op (App's alreadyShown check).
    sessionDisplayed.current?.(null)
    setInput('')
    setMessages([])
    setError(null)
    setLoadError(null)
    setSending(false)
    setSwitchingSession(false)
    activeRequestId.current = null

    const open = async () => {
      const target = targetSessionId && !deletedIds.current?.includes(targetSessionId) ? targetSessionId : null
      let result = await window.vellum.askOpen(target ? { slug, sessionId: target } : slug)
      // A delete may finish while this snapshot is in flight.
      while (!cancelled && generation === contextGeneration.current && deletedIds.current?.includes(result.session.id)) {
        result = await window.vellum.askOpen(slug)
      }
      return result
    }
    open()
      .then((result) => {
        if (cancelled || generation !== contextGeneration.current) return
        setSessionId(result.session.id)
        displayedSessionId.current = result.session.id
        sessionDisplayed.current?.(result.session.id)
        setBackend(isChatBackend(result.session.backend) ? result.session.backend : 'codex')
        const turn = result.activeTurn
        activeRequestId.current = turn?.requestId ?? null
        activeTurnSessionId.current = turn?.chatSessionId ?? null
        lastSequence.current = turn?.sequence ?? 0
        setSending(!!turn)
        const history: DisplayMessage[] = result.messages.map((m) => ({ id: m.id, role: m.role, content: m.content }))
        if (turn?.text && turn.chatSessionId === result.session.id) {
          history.push({ id: STREAMING_ID, role: 'assistant', content: turn.text })
        }
        setMessages(history)
        replayUpdates()
      })
      .catch((err: unknown) => {
        if (!cancelled && generation === contextGeneration.current) {
          awaitingRequest.current = false
          queuedUpdates.current = []
          setLoadError(err instanceof Error ? err.message : String(err))
        }
      })

    return () => {
      cancelled = true
      contextGeneration.current += 1
      activeRequestId.current = null
      queuedUpdates.current = []
      awaitingRequest.current = false
    }
  }, [slug, targetSessionId, targetSessionNonce, deletionRevision, loadRevision, replayUpdates])

  const sendTurn = useCallback(async (prompt?: string) => {
    const text = (prompt ?? input).trim()
    if (!text || sessionId === null || sending || awaitingRequest.current || activeRequestId.current) return
    const generation = contextGeneration.current
    awaitingRequest.current = true
    queuedUpdates.current = []
    lastSequence.current = 0

    setError(null)
    if (!prompt) setInput('')
    setSending(true)
    setMessages((current) => [...current, { id: `local-user-${Date.now()}`, role: 'user', content: text }])

    try {
      const { requestId } = await window.vellum.askStart({ chatSessionId: sessionId, slug, text })
      if (generation !== contextGeneration.current) return
      activeRequestId.current = requestId
      activeTurnSessionId.current = sessionId
      replayUpdates()
    } catch (err) {
      if (generation !== contextGeneration.current) return
      awaitingRequest.current = false
      queuedUpdates.current = []
      setError(err instanceof Error ? err.message : String(err))
      setSending(false)
    }
  }, [input, sessionId, sending, slug, replayUpdates])

  // [R1-05] Process injected prompt from PDF text selection actions
  useEffect(() => {
    if (!injectedPrompt || sessionId === null) return
    if (injectedPrompt.slug !== undefined && injectedPrompt.slug !== slug) return
    if (lastHandledNonce.current === injectedPrompt.nonce) return
    lastHandledNonce.current = injectedPrompt.nonce
    // App clears the prompt so a remounted panel (tab switch) never replays it.
    onInjectedPromptHandled?.(injectedPrompt.nonce)

    if (injectedPrompt.autoSend) {
      void sendTurn(injectedPrompt.text)
    } else {
      setInput((current) => (current ? `${current}\n\n${injectedPrompt.text}` : injectedPrompt.text))
      inputRef.current?.focus()
    }
  }, [injectedPrompt, sessionId, sendTurn, slug, onInjectedPromptHandled])

  const startNewChat = useCallback((nextBackend?: ChatBackend) => {
    const generation = ++contextGeneration.current
    setError(null)
    setSending(false)
    setSwitchingSession(true)
    sessionDisplayed.current?.(null)
    activeRequestId.current = null

    window.vellum
      .askNewChat(nextBackend ? { slug, backend: nextBackend } : { slug })
      .then((result) => {
        if (generation !== contextGeneration.current) return
        setSessionId(result.session.id)
        displayedSessionId.current = result.session.id
        sessionDisplayed.current?.(result.session.id)
        setBackend(isChatBackend(result.session.backend) ? result.session.backend : 'codex')
        setMessages([])
      })
      .catch((err: unknown) => {
        if (generation === contextGeneration.current) {
          sessionDisplayed.current?.(displayedSessionId.current)
          setError(err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (generation === contextGeneration.current) setSwitchingSession(false)
      })
  }, [slug])

  const selectBackend = useCallback(
    (nextBackend: ChatBackend) => {
      if (nextBackend !== backend) startNewChat(nextBackend)
    },
    [backend, startNewChat],
  )

  const disabled = sessionId === null || sending || switchingSession

  return (
    <div className={styles.askPanel}>
      <div className={styles.header}>
        <ModelSelector backend={backend} disabled={disabled} onChange={selectBackend} />
        <button type="button" className={styles.newChatButton} disabled={disabled} onClick={() => startNewChat()}>
          New chat
        </button>
      </div>

      <div className={styles.thread} aria-live="polite">
        {loadError ? (
          <>
            <p className={styles.error} role="alert">
              Could not load chat: {loadError}
            </p>
            <button type="button" className={styles.newChatButton} onClick={() => setLoadRevision((revision) => revision + 1)}>
              Retry
            </button>
          </>
        ) : sessionId === null ? (
          <p className={styles.placeholder} role="status">Loading chat…</p>
        ) : messages.length === 0 ? (
          <p className={styles.placeholder}>Ask a question about this paper.</p>
        ) : (
          messages.map((message) => (
            <div
              key={message.id}
              className={message.role === 'user' ? styles.userMessage : styles.assistantMessage}
            >
              {message.role === 'assistant' ? <MarkdownText text={message.content} /> : message.content}
            </div>
          ))
        )}
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
      </div>

      <SuggestedQuestions
        slug={slug}
        backend={backend}
        disabled={disabled}
        onSelectQuestion={(prompt) => void sendTurn(prompt)}
      />
      <QuickActions disabled={disabled} onPrompt={(prompt) => void sendTurn(prompt)} />

      <form
        className={styles.inputRow}
        onSubmit={(event) => {
          event.preventDefault()
          void sendTurn()
        }}
      >
        <textarea
          ref={inputRef}
          rows={3}
          className={styles.textInput}
          placeholder="Ask a question about this paper…"
          aria-label="Ask a question"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={() => { composing.current = false }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey) return
            // Composition may end before its commit keydown in some engines;
            // keyCode 229 still identifies that IME event.
            if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            event.preventDefault()
            if (!disabled && !event.repeat) event.currentTarget.form?.requestSubmit()
          }}
          disabled={disabled}
        />
        <button type="submit" className={styles.sendButton} disabled={disabled || !input.trim()}>
          {sending ? 'Sending…' : 'Send'}
        </button>
      </form>
    </div>
  )
}
