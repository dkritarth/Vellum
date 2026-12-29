import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { openDb } from './db.js'

describe('openDb', () => {
  let tmpDir: string | undefined

  afterEach(() => {
    vi.restoreAllMocks()
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = undefined
    }
  })

  it('opens an in-memory DB and applies schema', () => {
    const db = openDb({ path: ':memory:' })
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => (row as { name: string }).name)
      expect(tables).toEqual(
        expect.arrayContaining(['papers', 'collections', 'chat_sessions', 'chat_messages']),
      )
    } finally {
      db.close()
    }
  })

  it('creates the containing directory if missing, at a temp path', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'vellum-db-test-'))
    const dbPath = join(tmpDir, 'nested', 'dir', 'app.db')
    expect(existsSync(join(tmpDir, 'nested'))).toBe(false)

    const db = openDb({ path: dbPath })
    try {
      expect(existsSync(dbPath)).toBe(true)
    } finally {
      db.close()
    }
  })

  it('applying schema twice (two opens of the same file) is idempotent', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'vellum-db-test-'))
    const dbPath = join(tmpDir, 'app.db')

    const db1 = openDb({ path: dbPath })
    db1.prepare(
      `INSERT INTO papers (slug, title, added_at) VALUES ('p1', 'Paper One', '2026-01-01')`,
    ).run()
    db1.close()

    // Re-opening (e.g. next app launch) must not error and must preserve data.
    const db2 = openDb({ path: dbPath })
    try {
      const row = db2.prepare('SELECT * FROM papers WHERE slug = ?').get('p1')
      expect(row).toBeTruthy()
      const version = db2.pragma('user_version', { simple: true })
      expect(version).toBe(9)
    } finally {
      db2.close()
    }
  })

  it('retries WAL setup after another opener releases the write lock', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'vellum-db-race-'))
    const path = join(tmpDir, 'app.db')
    const first = new Database(path)
    try {
      first.exec('BEGIN IMMEDIATE')
      // Release the real SQLite lock only after the competing opener hits it.
      const pragma = Database.prototype.pragma
      let failed: Database.Database | undefined
      vi.spyOn(Database.prototype, 'pragma').mockImplementation(function (this: Database.Database, source, options) {
        try {
          return pragma.call(this, source, options)
        } catch (error) {
          if (source === 'journal_mode = WAL' && first.inTransaction) {
            failed = this
            first.exec('COMMIT')
          }
          throw error
        }
      })
      const second = openDb({ path })
      try {
        expect(failed).toBeDefined()
        expect(failed?.open).toBe(false)
        expect(second.pragma('journal_mode', { simple: true })).toBe('wal')
        expect(second.pragma('user_version', { simple: true })).toBe(9)
        expect(second.pragma('busy_timeout', { simple: true })).toBe(5000)
      } finally {
        second.close()
      }
    } finally {
      first.close()
    }
  })

  it('closes the failed connection and gives up when a write lock persists', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'vellum-db-busy-'))
    const path = join(tmpDir, 'app.db')
    const first = new Database(path)
    try {
      first.exec('BEGIN IMMEDIATE')
      const attempts = vi.spyOn(Database.prototype, 'pragma')
      const start = performance.now()
      expect(() => openDb({ path })).toThrow(expect.objectContaining({ code: 'SQLITE_BUSY' }))
      expect(performance.now() - start).toBeLessThan(3000)
      expect(attempts.mock.calls.length).toBeGreaterThan(1)
      for (const connection of attempts.mock.contexts) expect(connection).toMatchObject({ open: false })
      expect(first.inTransaction).toBe(true)
    } finally {
      first.close()
    }
  })
})
