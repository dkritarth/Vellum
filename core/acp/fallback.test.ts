import { describe, expect, it, vi } from 'vitest'

import type { AcpBackend, AcpClient, AcpSession } from './client'
import { backendOrder, runWithFallback } from './fallback'

function clientWith(working: AcpBackend[]): AcpClient & { tried: AcpBackend[] } {
  const tried: AcpBackend[] = []
  return {
    tried,
    async newSession(backend: AcpBackend): Promise<AcpSession> {
      tried.push(backend)
      if (!working.includes(backend)) throw new Error(`failed to spawn ACP adapter for ${backend}`)
      return { id: backend, prompt: async function* () {}, dispose: async () => {} } as unknown as AcpSession
    },
  } as AcpClient & { tried: AcpBackend[] }
}

describe('backendOrder', () => {
  it('defaults to Codex, then Claude, then Gemini', () => {
    expect(backendOrder()).toEqual(['codex', 'claude', 'antigravity'])
  })

  it('puts the preferred backend first without duplicates', () => {
    expect(backendOrder('claude')).toEqual(['claude', 'codex', 'antigravity'])
    expect(backendOrder(['antigravity', 'codex'])).toEqual(['antigravity', 'codex', 'claude'])
  })
})

describe('session selection', () => {
  it('uses the first backend whose session starts', async () => {
    const client = clientWith(['codex'])
    const result = await runWithFallback(client, ['claude', 'codex', 'antigravity'], async () => true, Boolean)
    expect(result?.backend).toBe('codex')
    expect(client.tried).toEqual(['claude', 'codex'])
  })

  it('returns undefined when no backend starts', async () => {
    const client = clientWith([])
    expect(await runWithFallback(client, backendOrder(), async () => true, Boolean)).toBeUndefined()
    expect(client.tried).toEqual(['codex', 'claude', 'antigravity'])
  })
})

describe('runWithFallback', () => {
  it('ends a stalled turn at the shared deadline and disposes its session', async () => {
    vi.useFakeTimers()
    const dispose = vi.fn(async () => {})
    const client: AcpClient = {
      async newSession() { return { prompt: async function* () {}, dispose } },
    }
    try {
      const run = runWithFallback(client, ['codex'], () => new Promise<string>(() => {}), Boolean, { deadlineMs: 100 })
      await vi.advanceTimersByTimeAsync(100)
      expect(dispose).toHaveBeenCalledOnce()
      expect(await run).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('retries on the next backend when a started session produces no usable result', async () => {
    const client = clientWith(['codex', 'claude', 'antigravity'])
    const seen: string[] = []
    const run = await runWithFallback(
      client,
      ['codex', 'claude', 'antigravity'],
      async (session) => { seen.push((session as unknown as { id: string }).id); return seen.length === 1 ? '' : 'metadata' },
      (result) => result.length > 0,
    )
    expect(run).toEqual({ result: 'metadata', backend: 'claude', accepted: true })
    expect(seen).toEqual(['codex', 'claude'])
  })

  it('stops after the turn limit and returns the last result', async () => {
    const client = clientWith(['codex', 'claude', 'antigravity'])
    const run = await runWithFallback(client, ['codex', 'claude', 'antigravity'], async () => '', (result) => result.length > 0, { maxTurns: 2 })
    expect(run).toEqual({ result: '', backend: 'claude', accepted: false })
    expect(client.tried).toEqual(['codex', 'claude'])
  })

  it('retries the only working backend once when its first turn is not accepted', async () => {
    // Codex-only install: an unparseable answer must not end the import with
    // no metadata while the turn budget still allows another try.
    const client = clientWith(['codex'])
    let turns = 0
    const run = await runWithFallback(
      client,
      ['codex', 'claude', 'antigravity'],
      async () => (++turns === 1 ? '' : 'metadata'),
      (result) => result.length > 0,
    )
    expect(run).toEqual({ result: 'metadata', backend: 'codex', accepted: true })
    expect(client.tried).toEqual(['codex', 'claude', 'antigravity', 'codex'])
  })

  it('does not retry the same backend once another backend has taken a turn', async () => {
    const client = clientWith(['codex', 'claude'])
    const run = await runWithFallback(client, ['codex', 'claude', 'antigravity'], async () => '', (result) => result.length > 0)
    expect(run).toEqual({ result: '', backend: 'claude', accepted: false })
    expect(client.tried).toEqual(['codex', 'claude'])
  })

  it('stops at the deadline and disposes a session that starts too late', async () => {
    let lateDisposed = false
    let resolveLate!: (session: AcpSession) => void
    const client: AcpClient = {
      newSession: () => new Promise<AcpSession>((resolve) => { resolveLate = resolve }),
    }
    const started = Date.now()
    const run = await runWithFallback(client, ['claude', 'codex'], async () => 'x', () => true, { deadlineMs: 50 })
    expect(run).toBeUndefined()
    expect(Date.now() - started).toBeLessThan(1000)
    resolveLate({ prompt: async function* () {}, dispose: async () => { lateDisposed = true } } as unknown as AcpSession)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(lateDisposed).toBe(true)
  })
})
