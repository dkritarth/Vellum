// Tools tab: PDF tools run by the Darkline command-line tool. Each writes a new
// file; the open paper is never changed (see core/tools).
import { useEffect, useRef, useState } from 'react'
import { PDF_TOOLS, type PdfTool, type ToolExport, type ToolField, type ToolValues } from '../../core/tools/catalog'
import { size } from '../../core/tools/report'
import { friendlyIpcError } from './ipcError'
import styles from './ToolsPanel.module.css'

interface ToolsPanelProps {
  slug?: string
  /** Open a finished PDF as a paper of its own. */
  onOpenPaper?: (paper: { slug: string; title: string }) => void
}

const GROUPS = [...new Set(PDF_TOOLS.map((tool) => tool.group))]

export function ToolsPanel({ slug, onOpenPaper }: ToolsPanelProps): JSX.Element {
  const [available, setAvailable] = useState<boolean | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let current = true
    window.vellum
      .toolsAvailable()
      .then((found) => current && setAvailable(found))
      .catch(() => current && setAvailable(false))
    return () => {
      current = false
    }
  }, [attempt])

  if (!slug) return <p className={styles.placeholder}>Open a paper to use PDF tools.</p>
  if (available === null) return <p className={styles.placeholder}>Looking for Darkline…</p>
  if (!available) {
    return (
      <div className={styles.panel}>
        <p>PDF tools run on Darkline, a free, open source program that works on this computer only. It is not installed yet.</p>
        <p>On a Mac with Homebrew:</p>
        <pre className={styles.command}>brew install darkline-cli</pre>
        <p>On Linux, or a Mac without Homebrew, follow the steps at anoma.ly/darkline.</p>
        <button type="button" className={styles.button} onClick={() => setAttempt((n) => n + 1)}>
          Check again
        </button>
      </div>
    )
  }
  return <Tools key={slug} slug={slug} onOpenPaper={onOpenPaper} />
}

function Tools({ slug, onOpenPaper }: { slug: string; onOpenPaper?: ToolsPanelProps['onOpenPaper'] }): JSX.Element {
  const [toolId, setToolId] = useState(PDF_TOOLS[0].id)
  const [values, setValues] = useState<ToolValues>({})
  const [source, setSource] = useState('')
  const [exports, setExports] = useState<ToolExport[]>([])
  const [papers, setPapers] = useState<Array<{ slug: string; title: string }>>([])
  const [running, setRunning] = useState(false)
  const [opening, setOpening] = useState<string | null>(null)
  const [report, setReport] = useState<string[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)
  const tool = PDF_TOOLS.find(({ id }) => id === toolId) as PdfTool

  useEffect(() => {
    mounted.current = true
    void window.vellum.toolsExports(slug).then((files) => mounted.current && setExports(files)).catch(() => undefined)
    void window.vellum.listPapers().then((all) => mounted.current && setPapers(all)).catch(() => undefined)
    return () => {
      mounted.current = false
    }
  }, [slug])

  function choose(id: string): void {
    setToolId(id)
    setValues({})
    setReport(null)
    setError(null)
  }

  async function run(): Promise<void> {
    setRunning(true)
    setReport(null)
    setError(null)
    try {
      const result = await window.vellum.toolsRun({ slug, tool: tool.id, source: source || undefined, values })
      const files = await window.vellum.toolsExports(slug)
      if (!mounted.current) return
      setExports(files)
      setReport([...result.report, ...result.files.map((file) => `Saved ${file.name}`)])
    } catch (err: unknown) {
      if (mounted.current) setError(friendlyIpcError(err))
    } finally {
      if (mounted.current) setRunning(false)
    }
  }

  async function open(file: ToolExport): Promise<void> {
    setOpening(file.name)
    setError(null)
    try {
      const added = await window.vellum.ingest(file.path)
      if (mounted.current) onOpenPaper?.({ slug: added.slug, title: added.title })
    } catch (err: unknown) {
      if (mounted.current) setError(friendlyIpcError(err))
    } finally {
      if (mounted.current) setOpening(null)
    }
  }

  return (
    <div className={styles.panel}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void run()
        }}
      >
        <label className={styles.field}>
          Tool
          <select value={toolId} onChange={(event) => choose(event.target.value)} disabled={running}>
            {GROUPS.map((group) => (
              <optgroup key={group} label={group}>
                {PDF_TOOLS.filter((t) => t.group === group).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <p className={styles.hint}>{tool.hint}</p>
        {exports.some((file) => file.name.endsWith('.pdf')) ? (
          <label className={styles.field}>
            Work on
            <select value={source} onChange={(event) => setSource(event.target.value)} disabled={running}>
              <option value="">This paper</option>
              {exports
                .filter((file) => file.name.endsWith('.pdf'))
                .map((file) => (
                  <option key={file.name}>{file.name}</option>
                ))}
            </select>
          </label>
        ) : null}
        {tool.fields.map((field) => (
          <Field
            key={`${tool.id}-${field.id}`}
            field={field}
            value={values[field.id] ?? ''}
            papers={papers}
            onChange={(value) => setValues((current) => ({ ...current, [field.id]: value }))}
          />
        ))}
        <button type="submit" className={styles.button} disabled={running}>
          {running ? 'Working…' : 'Run'}
        </button>
      </form>
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      {report ? (
        <ul role="status" className={styles.report}>
          {(report.length > 0 ? report : ['Done.']).map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      ) : null}
      {exports.length > 0 ? (
        <section aria-label="Results">
          <h3 className={styles.heading}>Results</h3>
          <p className={styles.hint}>Copies. The paper itself is never changed.</p>
          <ul className={styles.results}>
            {exports.map((file) => (
              <li key={file.name}>
                <span className={styles.name} title={file.name}>
                  {file.name}
                </span>
                <span className={styles.size}>{size(file.bytes)}</span>
                {file.name.endsWith('.pdf') ? (
                  <button type="button" className={styles.link} disabled={opening !== null} aria-label={`Open ${file.name}`} title="Add it to the library and open it" onClick={() => void open(file)}>
                    {opening === file.name ? 'Opening…' : 'Open'}
                  </button>
                ) : null}
                <button
                  type="button"
                  className={styles.link}
                  aria-label={`Show ${file.name} in its folder`}
                  onClick={() => void window.vellum.toolsReveal(slug, file.name).catch((err: unknown) => setError(friendlyIpcError(err)))}
                >
                  Show
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}

interface FieldProps {
  field: ToolField
  value: string
  papers: Array<{ slug: string; title: string }>
  onChange: (value: string) => void
}

function Field({ field, value, papers, onChange }: FieldProps): JSX.Element {
  const common = { required: field.required, placeholder: field.placeholder }
  if (field.kind === 'check') {
    return (
      <label className={styles.check}>
        <input type="checkbox" checked={value === 'on'} onChange={(event) => onChange(event.target.checked ? 'on' : '')} />
        {field.label}
      </label>
    )
  }
  return (
    <label className={styles.field}>
      {field.label}
      {field.kind === 'choice' ? (
        <select value={value || field.options?.[0][0]} onChange={(event) => onChange(event.target.value)}>
          {field.options?.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      ) : field.kind === 'paper' ? (
        <select value={value} required={field.required} onChange={(event) => onChange(event.target.value)}>
          <option value="">Choose a paper…</option>
          {papers.map((paper) => (
            <option key={paper.slug} value={paper.slug}>
              {paper.title}
            </option>
          ))}
        </select>
      ) : field.kind === 'file' ? (
        <input
          type="file"
          accept={field.accept}
          required={field.required}
          onChange={(event) => {
            const file = event.target.files?.[0]
            onChange(file ? window.vellum.getPathForFile(file) : '')
          }}
        />
      ) : field.kind === 'lines' ? (
        <textarea rows={3} value={value} {...common} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <input
          type={field.kind === 'password' ? 'password' : 'text'}
          autoComplete="off"
          value={value}
          {...common}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </label>
  )
}
