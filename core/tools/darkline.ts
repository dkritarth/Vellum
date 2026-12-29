// Runs the Darkline command-line tool for the Tools tab and Read Mode. Every
// result is a new file under papers/<slug>/exports: the paper's own PDF never
// changes, because highlights and citations are anchored to its text.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, extname, isAbsolute, join } from 'node:path'
import { PDF_TOOLS, type ToolExport, type ToolRequest, type ToolResult, type ToolValues } from './catalog.js'
import { parseOutput, reportOf } from './report.js'

const TIMEOUT_MS = 5 * 60_000
/** Commands one request may run in a row (a stroke of a drawing each). */
const MAX_STEPS = 60
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024
const SLUG = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

/** VELLUM_DARKLINE_PATH, then the copy shipped with the app, then PATH and
 * where its installers put it: an app started from the Dock does not get the
 * shell's PATH. */
export function findDarkline(bundled?: string, env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = existsSync): string | null {
  const override = env.VELLUM_DARKLINE_PATH?.trim()
  if (override) return exists(override) ? override : null
  if (bundled && exists(bundled)) return bundled
  const name = process.platform === 'win32' ? 'darkline.exe' : 'darkline'
  const folders = [...(env.PATH ?? '').split(delimiter), join(env.HOME ?? homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
  return folders.filter((folder) => folder !== '').map((folder) => join(folder, name)).find((path) => exists(path)) ?? null
}

interface Run {
  code: number
  stdout: string
  stderr: string
}

function run(command: string, args: string[], cwd: string): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { cwd, timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES }, (error, stdout, stderr) => {
      if (!error) resolve({ code: 0, stdout, stderr })
      else if (child.killed) reject(new Error('Darkline took too long and was stopped.'))
      else if (typeof error.code === 'number') resolve({ code: error.code, stdout, stderr })
      else reject(new Error('Darkline could not be started.'))
    })
    child.stdin?.end()
  })
}

/** Darkline's own message for a failed run, without its JSON around it. */
function failure({ stdout, stderr }: Run): string {
  for (const out of [stderr, stdout]) {
    try {
      const error = (JSON.parse(out) as { error?: { message?: unknown } }).error
      if (typeof error?.message !== 'string') continue
      const cut = /characters? remains? in the areas \("(.*?)"\)/.exec(error.message)
      if (cut) return `An area cuts through text (“${cut[1]}”), so nothing was saved. Mark whole lines, with a little space around them.`
      return error.message
    } catch {
      // Not JSON: a usage error from the argument parser.
    }
  }
  return /^error: (.+)$/m.exec(stderr)?.[1] ?? 'Darkline could not do that.'
}

function required(command: string | null): string {
  if (!command) throw new Error('Darkline is not installed.')
  return command
}

const paperFolder = (dataDir: string, slug: string): string => join(dataDir, 'papers', slug)
const exportsFolder = (dataDir: string, slug: string): string => join(paperFolder(dataDir, slug), 'exports')

async function paperPdf(dataDir: string, slug: string): Promise<string> {
  const path = join(paperFolder(dataDir, slug), 'paper.pdf')
  if (!SLUG.test(slug) || !existsSync(path)) throw new Error('No PDF found for this paper.')
  return path
}

/** Earlier results for a paper, newest first. */
export async function listExports(dataDir: string, slug: string): Promise<ToolExport[]> {
  const folder = exportsFolder(dataDir, slug)
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  const files = await Promise.all(
    entries.filter((entry) => entry.isFile()).map(async ({ name }) => {
      const path = join(folder, name)
      const { size, mtimeMs } = await stat(path)
      return { name, path, bytes: size, mtimeMs }
    }),
  )
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name, undefined, { numeric: true })).map(({ name, path, bytes }) => ({ name, path, bytes }))
}

/** The path of an earlier result, only if it really is one. */
export async function exportPath(dataDir: string, slug: string, name: string): Promise<string> {
  const found = (await listExports(dataDir, slug)).find((file) => file.name === name)
  if (!found) throw new Error('That file is no longer there.')
  return found.path
}

/** Check what the renderer sent against the tool's own fields. */
async function readValues(dataDir: string, fields: (typeof PDF_TOOLS)[number]['fields'], sent: ToolValues): Promise<ToolValues> {
  const values: ToolValues = {}
  for (const field of fields) {
    const raw = sent[field.id] ?? ''
    const value = field.kind === 'password' || field.kind === 'lines' ? raw : raw.trim()
    if (value === '') {
      if (field.required) throw new Error(`${field.label} is needed.`)
      if (field.kind === 'choice' && field.options) values[field.id] = field.options[0][0]
      continue
    }
    if (value.includes('\0') || (field.kind === 'password' && /[\r\n]/.test(value))) throw new Error(`${field.label} has characters that cannot be used.`)
    if (field.kind === 'choice' && !field.options?.some(([option]) => option === value)) throw new Error(`${field.label}: unknown choice.`)
    if (field.kind === 'file' && !(isAbsolute(value) && existsSync(value))) throw new Error(`${field.label}: that file could not be read.`)
    values[field.id] = field.kind === 'paper' ? await paperPdf(dataDir, value) : value
  }
  return values
}

export async function runTool(dataDir: string, request: ToolRequest, command: string | null, now = new Date()): Promise<ToolResult> {
  const darkline = required(command)
  const tool = PDF_TOOLS.find(({ id }) => id === request.tool)
  if (!tool) throw new Error('Unknown tool.')
  const paper = await paperPdf(dataDir, request.slug)
  const source = request.source ? await exportPath(dataDir, request.slug, request.source) : paper
  const values = await readValues(dataDir, tool.fields, request.values)
  const call = tool.call(source, values)
  if ((call.then?.length ?? 0) >= MAX_STEPS) throw new Error(`That is more than ${MAX_STEPS} strokes. Draw it in parts.`)

  const folder = exportsFolder(dataDir, request.slug)
  await mkdir(folder, { recursive: true })
  // Written aside and moved in when done, so a failed run leaves nothing.
  const work = await mkdtemp(join(folder, '.work-'))
  const secrets = await mkdtemp(join(tmpdir(), 'vellum-'))
  try {
    const args = [...call.args]
    const options = ['--json']
    if (call.output) options.push(`--output=${join(work, `${call.pattern ?? 'result'}.${call.output}`)}`)
    if (call.folderFlag) options.push(`--${call.folderFlag}=${work}`)
    for (const [field, flag] of Object.entries(call.secrets ?? {})) {
      if (!values[field]) continue
      const path = join(secrets, field)
      await writeFile(path, `${values[field]}\n`, { mode: 0o600 })
      options.push(`--${flag}=${path}`)
    }
    // Options go right after the command words, before any `--`.
    const words = args.findIndex((arg) => arg.startsWith('-') || isAbsolute(arg))
    args.splice(words === -1 ? args.length : words, 0, ...options)

    const result = await run(darkline, args, work)
    // Exit 1 is an answer for commands that only report: unsigned, different, not found.
    const answered = result.code === 0 || (result.code === 1 && !call.output && !/"error"/.test(result.stderr))
    if (!answered) throw new Error(failure(result))
    const report = reportOf(tool.id, parseOutput(result.stdout), values)
    for (const [index, step] of (call.then ?? []).entries()) {
      const [from, to] = [join(work, `result.${call.output}`), join(secrets, `step-${index}.${call.output}`)]
      const next = await run(darkline, [...step(from), '--json', `--output=${to}`], work)
      if (next.code !== 0) throw new Error(failure(next))
      await copyFile(to, from)
    }

    const made = (await readdir(work)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, '-')
    const files: ToolExport[] = []
    for (const name of made) {
      const suffix = call.folderFlag ? `-${name}` : call.pattern ? `-${name}` : extname(name)
      const path = await freePath(join(folder, `${tool.id}-${stamp}`), suffix)
      await rename(join(work, name), path)
      files.push({ name: path.slice(folder.length + 1), path, bytes: (await stat(path)).size })
    }
    if (files.length === 0 && call.folderFlag) report.push('There are none in this PDF.')
    return { files, report }
  } finally {
    await rm(work, { recursive: true, force: true })
    await rm(secrets, { recursive: true, force: true })
  }
}

async function freePath(base: string, suffix: string): Promise<string> {
  let path = `${base}${suffix}`
  for (let n = 2; existsSync(path); n += 1) path = `${base}-${n}${suffix}`
  return path
}

export interface PaperText {
  markdown: string
  /** Whether page markers (`<!-- page N -->`) are in it. */
  paged: boolean
}

/** The paper as Markdown for Read Mode: Darkline's reading order, headings and
 * tables when it is installed, else the text stored at import. */
export async function readPaperText(dataDir: string, slug: string, command: string | null): Promise<PaperText> {
  const paper = await paperPdf(dataDir, slug)
  if (command) {
    const result = await run(command, ['export', '--to=md', '--images=none', '--page-markers', paper], paperFolder(dataDir, slug)).catch(() => null)
    if (result?.code === 0 && result.stdout.trim() !== '') return { markdown: result.stdout, paged: true }
  }
  return { markdown: await readFile(join(paperFolder(dataDir, slug), 'paper.md'), 'utf8'), paged: false }
}
