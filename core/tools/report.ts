// Turns Darkline's JSON into the few lines worth reading, and catches runs that
// "succeeded" without doing what was asked.

type Json = Record<string, unknown>
const object = (value: unknown): Json => (typeof value === 'object' && value !== null ? (value as Json) : {})
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : [])
const text = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' ? String(value) : '')

/** Longest report shown; a whole-paper comparison can run to thousands of lines. */
const MAX_LINES = 200

/** Darkline prints one JSON document, or one a line for commands that stream. */
export function parseOutput(stdout: string): Json[] {
  if (stdout.trim() === '') return []
  try {
    return [object(JSON.parse(stdout))]
  } catch {
    return stdout.split('\n').filter((line) => line.trim() !== '').map((line) => object(JSON.parse(line)))
  }
}

export function reportOf(tool: string, docs: Json[], values: Record<string, string> = {}): string[] {
  const doc = docs[0] ?? {}
  // Redaction has its own wording for the only thing Darkline always warns of.
  const warnings = (Array.isArray(doc.warnings) ? doc.warnings : []).map(text).filter((line) => line !== '' && !/^redact is experimental/.test(line))
  const all = [...lines(tool, doc, docs, values), ...warnings]
  return all.length > MAX_LINES ? [...all.slice(0, MAX_LINES), `… and ${all.length - MAX_LINES} more`] : all
}

function lines(tool: string, doc: Json, docs: Json[], values: Record<string, string>): string[] {
  const details = object(doc.details)
  switch (tool) {
    case 'replace': {
      const refused = list(details.refused)
      if (!details.replaced) throw new Error(refused.length ? `Nothing was replaced: ${text(refused[0].reason)}` : 'That text is not in the PDF.')
      return [
        `Replaced ${text(details.replaced)}.`,
        ...(Number(details.left) > 0 ? [`NOT everything was changed: the text is still there in ${text(details.left)} place${Number(details.left) === 1 ? '' : 's'}.`] : []),
        ...refused.map((r) => `Page ${text(r.page)} left as it was: ${text(r.reason)}`),
      ]
    }
    case 'redact': {
      const searched = Boolean(values.text || values.kind)
      if (searched && !details.matches) throw new Error('Nothing matched, so nothing was redacted.')
      if (object(details.verification).verified !== true) throw new Error('The check after redacting still found the text, so no file was kept.')
      const removed = Object.values(object(details.removed)).reduce<number>((sum, n) => sum + (typeof n === 'number' ? n : 0), 0)
      if (removed === 0) throw new Error('There was nothing to remove in that area.')
      return [
        ...(searched ? [`Removed ${text(details.matches)}, and checked that none is left.`, 'Text inside pictures is not searched.'] : []),
        ...(values.areas ? ['Cleared the areas, and checked that no text is left in them.'] : []),
        'Look the result over before sharing it.',
      ]
    }
    case 'verify': {
      const signatures = list(doc.signatures)
      if (signatures.length === 0) return ['This PDF is not signed.']
      return signatures.flatMap((s) => [
        `${text(s.signer) || 'Unknown signer'}, ${text(s.signing_time) || 'no time given'}`,
        s.integrity !== 'valid' ? 'The signature is NOT valid.' : s.content_changed ? 'Valid, but the PDF was changed after signing.' : 'Not changed since it was signed.',
        s.trust === 'trusted' ? 'The certificate is trusted.' : `The certificate is not trusted (${(text(s.trust_reason) || text(s.trust)).replace(/_/g, ' ')}).`,
      ])
    }
    case 'compare': {
      if (doc.identical === true) return ['No differences found.']
      return list(doc.changes).map((change) => {
        const [a, b] = [object(change.a), object(change.b)]
        const where = `p. ${text(b.page) || text(a.page) || text(change.page)}`
        if (a.text !== undefined && b.text !== undefined) return `${where}: “${text(a.text)}” → “${text(b.text)}”`
        if (a.text !== undefined) return `${where}: removed “${text(a.text)}”`
        if (b.text !== undefined) return `${where}: added “${text(b.text)}”`
        return `${where}: ${text(change.on)} ${text(change.kind)}`
      })
    }
    case 'find': {
      if (docs.length === 0) return ['Nothing found.']
      return docs.map((hit) => `p. ${text(hit.page)}: ${text(hit.text)}`)
    }
    case 'form-list': {
      const fields = list(doc.fields)
      if (fields.length === 0) return ['This PDF has no form fields.']
      return fields.map((f) => `${text(f.name)} (${text(f.type)}) = ${Array.isArray(f.value) ? f.value.join(', ') : text(f.value) || (typeof f.value === 'boolean' ? String(f.value) : 'empty')}`)
    }
    case 'standards': {
      const open = list(doc.checks).filter((c) => c.status === 'fail' || c.status === 'warn' || c.status === 'review')
      if (open.length === 0) return ['No problems found.']
      return open.map((c) => `${c.status === 'fail' ? 'Problem' : 'Check'}: ${text(c.title)}${text(c.value) ? ` (${text(c.value)})` : ''}`)
    }
    case 'info':
      return [
        `${text(doc.page_count)} pages, PDF ${text(doc.pdf_version)}, ${doc.encrypted ? 'password protected' : 'no password'}`,
        ...['title', 'author', 'subject', 'keywords', 'creator', 'producer', 'creation_date', 'modification_date'].flatMap((key) =>
          text(doc[key]) ? [`${key.replace('_', ' ')}: ${text(doc[key])}`] : [],
        ),
      ]
    case 'compress': {
      const [before, after] = [Number(details.input_bytes), Number(details.output_bytes)]
      return before > 0 && after > 0 ? [`${size(before)} → ${size(after)}`] : []
    }
    default:
      return []
  }
}

export function size(bytes: number): string {
  return bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}
