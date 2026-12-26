// SQLite connection bootstrap for Vellum's structured state.
//
// Storage split (locked, see AGENTS.md): SQLite holds state the UI queries
// (library, collections, chat sessions/messages); paper content itself
// stays on disk at data/papers/<slug>/{paper.md,paper.pdf}. This module only
// ever touches the state DB — never write paper markdown/PDF bytes here.

import { existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import Database from 'better-sqlite3'

import { runMigrations } from './migrate.js'

export interface OpenDbOptions {
  /** Override the DB file path. Defaults to `data/app.db` under `cwd`. Pass `:memory:` for tests. */
  path?: string
  /** Override the native binding location. Auto-detected for Electron if omitted. */
  nativeBinding?: string
}

const DEFAULT_DB_PATH = 'data/app.db'

function resolveNativeBinding(): string | undefined {
  if (process.versions.electron) {
    // Use import.meta.url to derive a cwd-independent base path.
    // This avoids the bindings package falling back to process.cwd() during
    // module-root detection (which fails when the app is launched with a cwd
    // other than the repo root).
    const url = fileURLToPath(import.meta.url)
    const base = dirname(url)
    // In Electron, the native binding is bundled at
    // <project-root>/resources/native/better_sqlite3.electron.node
    // Resolve from db.ts's location (core/store/) two levels up to the project root.
    const electronBinding = resolve(base, '../../resources', 'native', 'better_sqlite3.electron.node')
    if (existsSync(electronBinding)) {
      return electronBinding
    }
  }
  return undefined
}

/**
 * Open (creating if needed) the Vellum state database and bring its schema
 * up to date. Safe to call repeatedly — schema application is idempotent via
 * the migration runner's `user_version` tracking.
 */
export function openDb(options: OpenDbOptions = {}): Database.Database {
  const path = options.path ?? DEFAULT_DB_PATH

  if (path !== ':memory:') {
    const dir = dirname(path)
    if (dir && dir !== '.' && !existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
    }
  }

  const nativeBinding = options.nativeBinding ?? resolveNativeBinding()
  // Use one retry budget for WAL setup instead of stacking native timeouts.
  const db = new Database(path, { timeout: 0, nativeBinding })
  try {
    enableWal(db)
    db.pragma('busy_timeout = 5000') // Restore better-sqlite3's default for normal work.
    db.pragma('foreign_keys = ON')
    runMigrations(db)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

// Concurrent first opens can both hold a read lock while switching journal
// modes. SQLite can return BUSY immediately, without invoking its busy handler.
function enableWal(db: Database.Database): void {
  const deadline = performance.now() + 1000
  const wait = new Int32Array(new SharedArrayBuffer(4))
  for (let delay = 10; ; delay = Math.min(delay * 2, 50)) {
    try {
      db.pragma('journal_mode = WAL')
      return
    } catch (error) {
      const remaining = deadline - performance.now()
      if (!(error instanceof Database.SqliteError) || error.code !== 'SQLITE_BUSY' || remaining <= 0) throw error
      Atomics.wait(wait, 0, 0, Math.min(delay, remaining))
    }
  }
}
