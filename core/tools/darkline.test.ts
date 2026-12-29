import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PDF_TOOLS } from './catalog'
import { exportPath, findDarkline, listExports, readPaperText, runTool } from './darkline'

// Stands in for Darkline: notes its arguments and any password file's contents,
// writes the output it was asked for, and prints FAKE_REPLY.
const FAKE = `#!/usr/bin/env node
const fs = require('fs'), path = require('path')
const args = process.argv.slice(2), here = __dirname
const flag = (name) => (args.find((a) => a.startsWith('--' + name + '=')) || '').split('=')[1]
const secret = flag('password-file') || flag('user-password-file')
fs.writeFileSync(path.join(here, 'call.json'), JSON.stringify({ args, secret: secret && fs.readFileSync(secret, 'utf8'), mode: secret && (fs.statSync(secret).mode & 0o777), secretPath: secret }))
const reply = JSON.parse(fs.readFileSync(path.join(here, 'reply.json'), 'utf8'))
if (reply.code !== 2 && flag('output')) fs.writeFileSync(flag('output').replace('{n}', '1'), 'made')
process.stdout.write(reply.stdout || ''); process.stderr.write(reply.stderr || ''); process.exitCode = reply.code || 0
`

let root: string
let bin: string
const paper = (): string => join(root, 'papers', 'p1', 'paper.pdf')
const reply = (value: { code?: number; stdout?: string; stderr?: string }): void => writeFileSync(join(root, 'reply.json'), JSON.stringify(value))
const call = (): { args: string[]; secret?: string; mode?: number; secretPath?: string } => JSON.parse(readFileSync(join(root, 'call.json'), 'utf8'))
const run = (tool: string, values: Record<string, string> = {}, source?: string) => runTool(root, { slug: 'p1', tool, values, source }, bin)

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vellum-tools-'))
  bin = join(root, 'darkline')
  writeFileSync(bin, FAKE)
  chmodSync(bin, 0o755)
  for (const slug of ['p1', 'p2']) {
    mkdirSync(join(root, 'papers', slug), { recursive: true })
    writeFileSync(join(root, 'papers', slug, 'paper.pdf'), `pdf ${slug}`)
    writeFileSync(join(root, 'papers', slug, 'paper.md'), `# ${slug}`)
  }
  reply({ stdout: '{}' })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('running a tool', () => {
  it('writes a new file, leaves the paper alone, and can work on that file next', async () => {
    const first = await run('compress')
    expect(first.files).toHaveLength(1)
    expect(call().args[0]).toBe('compress')
    expect(call().args).toContain(paper())
    await run('greyscale', {}, first.files[0].name)
    expect(call().args).toContain(first.files[0].path)
    expect(readFileSync(paper(), 'utf8')).toBe('pdf p1')
    expect(await listExports(root, 'p1')).toHaveLength(2)
  })

  it('never puts a password in the arguments, and removes the file that held it', async () => {
    await run('encrypt', { password: ' s3cret ' })
    const { args, secret, mode, secretPath } = call()
    expect(args.join(' ')).not.toContain('s3cret')
    expect(secret).toBe(' s3cret \n')
    if (process.platform !== 'win32') expect(mode).toBe(0o600)
    expect(existsSync(secretPath as string)).toBe(false)
  })

  it.each([
    ['redact', { text: 'x' }, { details: { matches: 0, verification: { verified: true } } }, /Nothing matched/],
    ['redact', { text: 'x' }, { details: { matches: 2, verification: { verified: false } } }, /still found/],
    ['replace', { query: 'x' }, { details: { replaced: 0 } }, /not in the PDF/],
  ])('%s that did not do its job is a failure and keeps no file', async (tool, values, doc, message) => {
    reply({ stdout: JSON.stringify(doc) })
    await expect(run(tool, values as unknown as Record<string, string>)).rejects.toThrow(message)
    expect(readdirSync(join(root, 'papers', 'p1', 'exports'))).toEqual([])
  })

  it('tries each part of a redaction alone, so one cannot hide that another removed nothing', async () => {
    reply({ stdout: JSON.stringify({ details: { matches: 3, removed: { glyphs_removed: 9 }, verification: { verified: true } } }) })
    await run('redact', { text: 'x', areas: '1:1,1,9,9' })
    const redact = PDF_TOOLS.find(({ id }) => id === 'redact')
    const parts = redact?.call('/p.pdf', { text: 'x', areas: '1:1,1,9,9\n2:1,1,9,9' }).parts
    expect(parts?.map(({ args }) => args.filter((arg) => /^--(text|area)=/.test(arg)))).toEqual([['--text=x'], ['--area=1:1,1,9,9'], ['--area=2:1,1,9,9']])
    reply({ stdout: JSON.stringify({ details: { matches: 0, removed: { glyphs_removed: 9 }, verification: { verified: true } } }) })
    await expect(run('redact', { text: 'x', areas: '1:1,1,9,9' })).rejects.toThrow('Nothing matched')
    expect(call().args).toContain('--dry-run')
  })

  it('says when a replacement is incomplete or broke a signature', async () => {
    reply({ stdout: JSON.stringify({ details: { replaced: 2, left: 1 }, warnings: ['this invalidates 1 signature'] }) })
    expect((await run('replace', { query: 'x' })).report).toEqual(['Replaced 2.', expect.stringContaining('still there in 1 place.'), 'this invalidates 1 signature'])
  })

  it('gives results that finish together different names', async () => {
    const now = new Date()
    const same = () => runTool(root, { slug: 'p1', tool: 'compress', values: {} }, bin, new Set(), now)
    // The stand-in notes one call at a time; only the outputs matter here.
    const results = await Promise.all([same(), same(), same()])
    expect(new Set(results.flatMap(({ files }) => files.map(({ name }) => name))).size).toBe(3)
  })

  it('draws each stroke on the file the one before made', async () => {
    const { files } = await run('draw', { page: '1', strokes: '1,1;2,2\n3,3;4,4' })
    expect(files).toHaveLength(1)
    expect(call().args).toContain('--points=3,3;4,4')
    expect(call().args.some((arg) => arg.endsWith('result.pdf') && !arg.startsWith('--'))).toBe(true)
    await expect(run('draw', { page: '1', strokes: Array(61).fill('1,1;2,2').join('\n') })).rejects.toThrow('strokes')
  })

  it('shows what Darkline said when it fails', async () => {
    reply({ code: 2, stderr: '{"error":{"message":"wrong password"}}' })
    await expect(run('decrypt', { password: 'x' })).rejects.toThrow(/^wrong password$/)
    reply({ code: 1, stderr: '{"error":{"message":"after redaction, 3 characters remain in the areas (\\"abc\\"), 0 matches remain"}}' })
    await expect(run('redact', { areas: '1:1,1,9,9' })).rejects.toThrow('cuts through text (“abc”)')
    reply({ code: 2, stderr: "error: invalid value 'x' for '--every'\n\nFor more information" })
    await expect(run('split', { every: 'x' })).rejects.toThrow("invalid value 'x' for '--every'")
  })

  it('takes exit code 1 as an answer only from commands that report', async () => {
    reply({ code: 1, stdout: '{"signatures":[]}' })
    expect((await run('verify')).report).toEqual(['This PDF is not signed.'])
    reply({ code: 1, stdout: '{}' })
    await expect(run('compress')).rejects.toThrow()
  })

  it('refuses unknown tools, papers, results and choices, and passes odd text as plain values', async () => {
    await expect(run('rm')).rejects.toThrow('Unknown tool')
    await expect(runTool(root, { slug: '../p1', tool: 'compress', values: {} }, bin)).rejects.toThrow('No PDF')
    await expect(run('merge', { other: '../../etc' })).rejects.toThrow('No PDF')
    await expect(run('compress', {}, '../paper.pdf')).rejects.toThrow('no longer there')
    await expect(exportPath(root, 'p1', '../paper.pdf')).rejects.toThrow('no longer there')
    await expect(run('rotate', { degrees: '45' })).rejects.toThrow('unknown choice')
    const image = join(root, 'private.png')
    writeFileSync(image, 'png')
    const values = { image, page: '1', x: '1', y: '1', w: '1', h: '1' }
    await expect(run('add-image', values)).rejects.toThrow('could not be read')
    await runTool(root, { slug: 'p1', tool: 'add-image', values }, bin, new Set([image]))
    expect(call().args).toContain(`--image=${image}`)
    await expect(run('split')).rejects.toThrow('is needed')
    await expect(run('redact')).rejects.toThrow('mark an area')
    reply({ stdout: '{"details":{"replaced":1}}' })
    await run('replace', { query: '--in-place', with: '-x' })
    expect(call().args).toEqual(expect.arrayContaining(['--query=--in-place', '--with=-x']))
    expect(call().args).not.toContain('--in-place')
    reply({ stdout: '' })
    await run('find', { pattern: '--in-place' })
    const { args } = call()
    expect(args.indexOf('--in-place')).toBeGreaterThan(args.indexOf('--'))
  })
})

describe('Read Mode text', () => {
  it('comes from Darkline, or from paper.md without it or when it fails', async () => {
    reply({ stdout: '<!-- page 1 -->\n# From Darkline' })
    expect(await readPaperText(root, 'p1', bin)).toEqual({ markdown: '<!-- page 1 -->\n# From Darkline', paged: true })
    reply({ code: 2 })
    expect((await readPaperText(root, 'p1', bin)).markdown).toBe('# p1')
    expect((await readPaperText(root, 'p1', null)).markdown).toBe('# p1')
  })
})

it('finds Darkline by override, in the app, on PATH, then its install folders', () => {
  const at = (path: string) => (candidate: string) => candidate === path
  expect(findDarkline('/app/darkline', { VELLUM_DARKLINE_PATH: '/x/darkline', PATH: '/bin' }, at('/x/darkline'))).toBe('/x/darkline')
  expect(findDarkline(undefined, { VELLUM_DARKLINE_PATH: '/missing', PATH: '/bin' }, at(join('/bin', 'darkline')))).toBeNull()
  expect(findDarkline('/app/darkline', { PATH: '/bin' }, () => true)).toBe('/app/darkline')
  if (process.platform !== 'win32') expect(findDarkline('/app/darkline', { PATH: '/bin', HOME: '/home/k' }, at('/home/k/.local/bin/darkline'))).toBe('/home/k/.local/bin/darkline')
})

it('has a unique id for every tool', () => {
  expect(new Set(PDF_TOOLS.map((tool) => tool.id)).size).toBe(PDF_TOOLS.length)
})
