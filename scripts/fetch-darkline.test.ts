import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fetchDarkline } from './fetch-darkline.cjs'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vellum-darkline-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

it('refuses a download with the wrong checksum and keeps nothing of it', async () => {
  vi.stubGlobal('fetch', async () => new Response('not darkline'))
  await expect(fetchDarkline('linux-x64', root)).rejects.toThrow(/SHA-256 is .*, expected/)
  expect(existsSync(join(root, 'darkline-1.5.15-linux-x64-musl.tar.gz'))).toBe(false)
  expect(existsSync(join(root, 'linux-x64'))).toBe(false)
})

it('checks a kept archive again before unpacking it', async () => {
  writeFileSync(join(root, 'darkline-1.5.15-linux-x64-musl.tar.gz'), 'tampered')
  await expect(fetchDarkline('linux-x64', root)).rejects.toThrow('SHA-256')
})

it('names a platform that has no pinned build', async () => {
  await expect(fetchDarkline('win32-x64', root)).rejects.toThrow('win32-x64')
})
