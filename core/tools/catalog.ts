// Every PDF tool Vellum offers, as data: what to ask for and how to call the
// Darkline command-line tool (https://github.com/anomalyco/darkline). Shared by
// the Tools tab and the main process, so it imports nothing from Node.
//
// Values always travel as `--flag=value`, so text that starts with a dash can
// never become an option of its own.

import { lines, type PlaceKind } from './place.js'

export interface ToolField {
  id: string
  label: string
  /** paper: another paper in the library. file: a file on this computer.
   * password: never put in arguments (see ToolCall.secrets). */
  kind: 'text' | 'lines' | 'choice' | 'check' | 'password' | 'paper' | 'file'
  required?: boolean
  placeholder?: string
  options?: Array<[value: string, label: string]>
  accept?: string
}

export type ToolValues = Record<string, string>

export interface ToolCall {
  args: string[]
  /** Extension of the output file, passed as -o. Without it the command only reports. */
  output?: string
  /** Parts of the request that must each do something on their own, tried
   * first without writing. Run together, one could hide that another did not. */
  parts?: Array<{ args: string[]; values: ToolValues }>
  /** More commands, each run on the file the one before wrote. */
  then?: Array<(file: string) => string[]>
  /** Output name parts, for commands that write several files. */
  pattern?: string
  /** The command writes into a folder given by this flag instead of -o. */
  folderFlag?: string
  /** Where each password goes: the flag that takes a file holding it, by field id. */
  secrets?: Record<string, string>
}

export interface PdfTool {
  id: string
  group: 'Edit' | 'Pages' | 'Mark and sign' | 'Protect' | 'Forms' | 'Export' | 'Check and compare'
  label: string
  hint: string
  fields: ToolField[]
  /** The place can be chosen on the page instead of typed. */
  place?: PlaceKind
  /** `file` is the PDF; paper and file values are already absolute paths. */
  call: (file: string, values: ToolValues) => ToolCall
}

const pages: ToolField = { id: 'pages', label: 'Pages', kind: 'text', placeholder: 'All, or 1-3,7,last' }
const position: ToolField = {
  id: 'position',
  label: 'Position',
  kind: 'choice',
  options: ['bottom', 'bottom-left', 'bottom-right', 'top', 'top-left', 'top-right', 'center'].map((p) => [p, p.replace('-', ' ')]),
}
const page: ToolField = { id: 'page', label: 'Page', kind: 'text', required: true, placeholder: '1' }
const left: ToolField = { id: 'x', label: 'From left (points, 72 to an inch)', kind: 'text', required: true, placeholder: '72' }
const top: ToolField = { id: 'y', label: 'From top (points)', kind: 'text', required: true, placeholder: '72' }
const KINDS: Array<[string, string]> = [
  ['', 'The text above'],
  ['email', 'Every email address'],
  ['phone', 'Every phone number'],
  ['url', 'Every web address'],
  ['date', 'Every date'],
  ['card', 'Every card number'],
  ['iban', 'Every IBAN'],
]

/** `--flag=value` for each value that was filled in. */
function flags(values: ToolValues, names: Record<string, string>): string[] {
  return Object.entries(names).flatMap(([id, flag]) => (values[id] ? [`--${flag}=${values[id]}`] : []))
}
const on = (value: string | undefined, flag: string): string[] => (value === 'on' ? [`--${flag}`] : [])

/** A command that takes the PDF and a few flags and writes a PDF. */
function simple(command: string, names: Record<string, string> = {}, extra: string[] = []): PdfTool['call'] {
  return (file, values) => ({ args: [command, ...extra, ...flags(values, names), file], output: 'pdf' })
}
function exportTo(format: string): PdfTool['call'] {
  return (file, values) => ({
    args: ['export', `--to=${format}`, ...(format === 'md' ? ['--images=none'] : []), ...flags(values, { pages: 'pages', ocr: 'ocr' }), file],
    output: format,
  })
}
const ocr: ToolField = {
  id: 'ocr',
  label: 'Scanned pages',
  kind: 'choice',
  options: [['', 'Use the text in the PDF'], ['auto', 'Recognise text where there is none'], ['force', 'Recognise every page']],
}

export const PDF_TOOLS: PdfTool[] = [
  {
    id: 'replace', group: 'Edit', label: 'Replace text', hint: 'Changes the words inside the PDF, in their own font where it has the letters.',
    fields: [
      { id: 'query', label: 'Find', kind: 'text', required: true },
      { id: 'with', label: 'Replace with', kind: 'text' },
      { id: 'exact', label: 'Match case', kind: 'check' },
      { id: 'word', label: 'Whole words only', kind: 'check' },
      pages,
    ],
    call: (file, v) => ({
      args: ['replace', `--query=${v.query}`, `--with=${v.with ?? ''}`, ...on(v.exact, 'case-sensitive'), ...on(v.word, 'whole-word'), ...flags(v, { pages: 'pages' }), file],
      output: 'pdf',
    }),
  },
  {
    id: 'add-text', group: 'Edit', label: 'Add text', hint: 'Sets new text at a place on a page.', place: 'point',
    fields: [{ id: 'text', label: 'Text', kind: 'lines', required: true }, page, left, top, { id: 'size', label: 'Size', kind: 'text', placeholder: '12' }, { id: 'color', label: 'Colour', kind: 'text', placeholder: 'black or #rrggbb' }],
    call: (file, v) => ({ args: ['add-text', ...flags(v, { page: 'page', text: 'text', size: 'size', color: 'color' }), `--at=${v.x},${v.y}`, file], output: 'pdf' }),
  },
  {
    id: 'add-image', group: 'Edit', label: 'Add an image', hint: 'Places a PNG, JPEG or SVG on a page.', place: 'box',
    fields: [{ id: 'image', label: 'Image', kind: 'file', required: true, accept: '.png,.jpg,.jpeg,.svg' }, page, left, top, { id: 'w', label: 'Width (points)', kind: 'text', required: true }, { id: 'h', label: 'Height (points)', kind: 'text', required: true }],
    call: (file, v) => ({ args: ['add-image', ...flags(v, { page: 'page', image: 'image' }), `--box=${v.x},${v.y},${v.w},${v.h}`, file], output: 'pdf' }),
  },
  {
    id: 'metadata', group: 'Edit', label: 'Title and author', hint: "Changes the document's own properties.",
    fields: ['title', 'author', 'subject', 'keywords'].map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1), kind: 'text' as const })),
    call: (file, v) => ({ args: ['metadata', 'set', ...flags(v, { title: 'title', author: 'author', subject: 'subject', keywords: 'keywords' }), file], output: 'pdf' }),
  },
  { id: 'greyscale', group: 'Edit', label: 'Greyscale', hint: 'Turns every colour grey.', fields: [pages], call: simple('greyscale', { pages: 'pages' }) },

  { id: 'pages-keep', group: 'Pages', label: 'Keep or reorder pages', hint: 'Lists the pages to keep, in the order you want them.', fields: [{ ...pages, required: true, placeholder: '3,1,2 or 1-5' }], call: simple('pages', { pages: 'pages' }) },
  { id: 'pages-delete', group: 'Pages', label: 'Delete pages', hint: 'Leaves these pages out.', fields: [{ ...pages, required: true, placeholder: '2,5-7' }], call: simple('pages', { pages: 'delete' }) },
  { id: 'pages-blank', group: 'Pages', label: 'Insert a blank page', hint: 'Adds an empty page, for notes say.', fields: [{ id: 'before', label: 'Before page', kind: 'text', required: true, placeholder: '1, or end' }], call: simple('pages', { before: 'insert-blank' }) },
  {
    id: 'rotate', group: 'Pages', label: 'Rotate', hint: 'Turns pages clockwise.',
    fields: [{ id: 'degrees', label: 'Turn', kind: 'choice', options: [['90', '90° right'], ['180', '180°'], ['-90', '90° left']] }, pages],
    call: simple('rotate', { degrees: 'degrees', pages: 'pages' }),
  },
  {
    id: 'crop', group: 'Pages', label: 'Crop margins', hint: 'Trims white margins, so text is larger on screen.',
    fields: [{ id: 'padding', label: 'Space to keep (points)', kind: 'text', placeholder: '12' }, pages],
    call: simple('crop', { padding: 'padding', pages: 'pages' }, ['--auto']),
  },
  {
    id: 'resize', group: 'Pages', label: 'Paper size', hint: 'Scales pages to another paper.',
    fields: [{ id: 'size', label: 'Paper', kind: 'choice', options: [['letter', 'Letter'], ['a4', 'A4'], ['legal', 'Legal'], ['a3', 'A3'], ['a5', 'A5']] }],
    call: simple('resize', { size: 'size' }),
  },
  {
    id: 'merge', group: 'Pages', label: 'Merge with a paper', hint: 'Adds another paper after this one.',
    fields: [{ id: 'other', label: 'Paper', kind: 'paper', required: true }],
    call: (file, v) => ({ args: ['merge', file, v.other], output: 'pdf' }),
  },
  {
    id: 'split', group: 'Pages', label: 'Split', hint: 'Cuts the PDF into several files.',
    fields: [{ id: 'every', label: 'Pages in each file', kind: 'text', required: true, placeholder: '10' }],
    call: (file, v) => ({ args: ['split', `--every=${v.every}`, file], output: 'pdf', pattern: '{n}' }),
  },
  {
    id: 'nup', group: 'Pages', label: 'Several pages on a sheet', hint: 'For printing on less paper.',
    fields: [{ id: 'per', label: 'Pages a sheet', kind: 'choice', options: ['2', '4', '6', '9', '16'].map((n) => [n, n]) }, { id: 'sheet', label: 'Paper', kind: 'choice', options: [['letter', 'Letter'], ['a4', 'A4']] }],
    call: simple('nup', { per: 'per-sheet', sheet: 'sheet' }),
  },
  { id: 'booklet', group: 'Pages', label: 'Booklet', hint: 'Orders pages to print, fold and staple.', fields: [{ id: 'sheet', label: 'Paper', kind: 'choice', options: [['letter', 'Letter'], ['a4', 'A4']] }], call: simple('booklet', { sheet: 'sheet' }) },
  { id: 'number', group: 'Pages', label: 'Page numbers', hint: 'Numbers pages, or Bates numbers with a prefix.', fields: [position, { id: 'start', label: 'First number', kind: 'text', placeholder: '1' }, { id: 'bates', label: 'Bates prefix', kind: 'text' }], call: simple('number', { position: 'position', start: 'start', bates: 'bates' }) },
  {
    id: 'header-footer', group: 'Pages', label: 'Header and footer', hint: '{page}, {pages}, {date} and {title} are filled in.',
    fields: [{ id: 'header', label: 'Header', kind: 'text' }, { id: 'footer', label: 'Footer', kind: 'text', placeholder: '{page} of {pages}' }],
    call: simple('header-footer', { header: 'top-center', footer: 'bottom-center' }),
  },

  { id: 'watermark', group: 'Mark and sign', label: 'Watermark', hint: 'Large, light text across every page.', fields: [{ id: 'text', label: 'Text', kind: 'text', required: true, placeholder: 'DRAFT' }, pages], call: simple('stamp', { text: 'text', pages: 'pages' }, ['--diagonal']) },
  {
    id: 'stamp', group: 'Mark and sign', label: 'Stamp', hint: 'Adds a standard stamp with today’s date.',
    fields: [{ id: 'standard', label: 'Stamp', kind: 'choice', options: ['approved', 'rejected', 'draft', 'final', 'confidential', 'received', 'reviewed', 'for-comment'].map((s) => [s, s.replace('-', ' ')]) }, { id: 'name', label: 'Name', kind: 'text' }, { ...pages, placeholder: '1' }],
    call: (file, v) => ({ args: ['stamp', ...flags({ ...v, pages: v.pages || '1' }, { standard: 'standard', name: 'name', pages: 'pages' }), file], output: 'pdf' }),
  },
  {
    id: 'note', group: 'Mark and sign', label: 'Sticky note', hint: 'A note other PDF readers show too.', place: 'point',
    fields: [{ id: 'text', label: 'Note', kind: 'lines', required: true }, page, left, top],
    call: (file, v) => ({ args: ['annotate', 'add', '--type=note', ...flags(v, { page: 'page', text: 'text' }), `--at=${v.x},${v.y}`, file], output: 'pdf' }),
  },
  {
    id: 'shape', group: 'Mark and sign', label: 'Draw a shape', hint: 'A box, ellipse, line or arrow between two corners.', place: 'line',
    fields: [{ id: 'type', label: 'Shape', kind: 'choice', options: [['square', 'Rectangle'], ['circle', 'Ellipse'], ['line', 'Line'], ['arrow', 'Arrow']] }, page, left, top, { id: 'x2', label: 'To, from left', kind: 'text', required: true }, { id: 'y2', label: 'To, from top', kind: 'text', required: true }, { id: 'color', label: 'Colour', kind: 'text', placeholder: 'red' }],
    call: (file, v) => {
      const [x, y, x2, y2] = [v.x, v.y, v.x2, v.y2].map(Number)
      const place = v.type === 'line' || v.type === 'arrow'
        ? [`--from=${x},${y}`, `--to=${x2},${y2}`]
        : [`--box=${Math.min(x, x2)},${Math.min(y, y2)},${Math.abs(x2 - x)},${Math.abs(y2 - y)}`]
      return { args: ['annotate', 'add', ...flags(v, { type: 'type', page: 'page', color: 'color' }), ...place, file], output: 'pdf' }
    },
  },
  {
    id: 'draw', group: 'Mark and sign', label: 'Draw by hand', hint: 'A signature, circle or sketch, on one page.', place: 'strokes',
    fields: [{ ...page, id: 'page' }, { id: 'strokes', label: 'Strokes (x,y;x,y, one a line)', kind: 'lines', required: true }, { id: 'color', label: 'Colour', kind: 'text', placeholder: 'black, red or #rrggbb' }, { id: 'width', label: 'Line width (points)', kind: 'text', placeholder: '1.5' }],
    call: (file, v) => {
      const pen = (points: string) => (target: string): string[] => [
        'annotate', 'add', '--type=ink', ...flags({ color: 'black', width: '1.5', ...v }, { page: 'page', color: 'color', width: 'width' }), `--points=${points}`, target,
      ]
      const [first, ...rest] = lines(v.strokes).map(pen)
      return { args: first(file), output: 'pdf', then: rest }
    },
  },
  {
    id: 'sign-typed', group: 'Mark and sign', label: 'Handwritten signature', hint: 'Your typed name in a handwriting style, or a picture of your signature.', place: 'point',
    fields: [{ id: 'typed', label: 'Name', kind: 'text' }, { id: 'image', label: 'Or a picture', kind: 'file', accept: '.png,.jpg,.jpeg' }, page, left, top],
    call: (file, v) => ({ args: ['annotate', 'sign', ...flags(v.image ? { ...v, typed: '' } : v, { page: 'page', typed: 'typed', image: 'image' }), `--box=${v.x},${v.y},180,48`, file], output: 'pdf' }),
  },
  {
    id: 'sign-cert', group: 'Mark and sign', label: 'Sign with a certificate', hint: 'A digital signature that shows later changes. Needs a .p12, .pfx or .pem certificate.',
    fields: [{ id: 'cert', label: 'Certificate', kind: 'file', required: true, accept: '.p12,.pfx,.pem' }, { id: 'password', label: 'Its password', kind: 'password' }, { id: 'reason', label: 'Reason', kind: 'text' }],
    call: (file, v) => ({ args: ['sign', ...flags(v, { cert: 'cert', reason: 'reason' }), file], output: 'pdf', secrets: { password: 'password-file' } }),
  },

  {
    id: 'redact', group: 'Protect', label: 'Redact', hint: 'Removes text for good, then checks that none is left. Look the result over before sharing it.', place: 'areas',
    fields: [{ id: 'text', label: 'Text', kind: 'text' }, { id: 'kind', label: 'Remove', kind: 'choice', options: KINDS }, pages, { id: 'areas', label: 'Areas (page:left,top,width,height, one a line)', kind: 'lines' }],
    call: (file, v) => {
      if (!v.text && !v.kind && !v.areas) throw new Error('Give the text to remove, choose a kind, or mark an area on the page.')
      const command = (what: string[]): string[] => ['redact', '--remove-hidden', ...what, ...flags(v, { pages: 'pages' }), file]
      const search = v.kind ? [`--pattern=${v.kind}`] : flags(v, { text: 'text' })
      const areas = lines(v.areas).map((area) => `--area=${area}`)
      const parts = [
        ...(search.length > 0 ? [{ args: command(search), values: { ...v, areas: '' } }] : []),
        ...areas.map((area) => ({ args: command([area]), values: { ...v, text: '', kind: '' } })),
      ]
      return { args: command([...search, ...areas]), output: 'pdf', parts: parts.length > 1 ? parts : [] }
    },
  },
  { id: 'encrypt', group: 'Protect', label: 'Add a password', hint: '256-bit AES. A forgotten password cannot be recovered.', fields: [{ id: 'password', label: 'New password', kind: 'password', required: true }], call: (file) => ({ args: ['encrypt', file], output: 'pdf', secrets: { password: 'user-password-file' } }) },
  { id: 'decrypt', group: 'Protect', label: 'Remove the password', hint: 'Writes a copy that opens without one.', fields: [{ id: 'password', label: 'Password', kind: 'password', required: true }], call: (file) => ({ args: ['decrypt', file], output: 'pdf', secrets: { password: 'password-file' } }) },

  { id: 'form-list', group: 'Forms', label: 'List form fields', hint: 'Names and values of the fields.', fields: [], call: (file) => ({ args: ['forms', file] }) },
  { id: 'form-fill', group: 'Forms', label: 'Fill a form', hint: 'One field a line. List the fields first to see their names.', fields: [{ id: 'values', label: 'Values', kind: 'lines', required: true, placeholder: 'Name = Kritarth' }], call: (file, v) => ({ args: ['form', 'fill', '--no-scripts', ...lines(v.values).map((line) => `--set=${line.replace(/\s*=\s*/, '=')}`), file], output: 'pdf' }) },
  { id: 'form-flatten', group: 'Forms', label: 'Flatten a form', hint: 'Makes filled-in values part of the page.', fields: [], call: (file) => ({ args: ['form', 'flatten', file], output: 'pdf' }) },

  { id: 'to-docx', group: 'Export', label: 'Word', hint: 'Headings, lists, tables and figures.', fields: [pages, ocr], call: exportTo('docx') },
  { id: 'to-xlsx', group: 'Export', label: 'Excel', hint: 'Every table on its own sheet.', fields: [pages, ocr], call: exportTo('xlsx') },
  { id: 'to-md', group: 'Export', label: 'Markdown', hint: 'Text with headings and tables.', fields: [pages, ocr], call: exportTo('md') },
  { id: 'to-txt', group: 'Export', label: 'Plain text', hint: 'In reading order.', fields: [pages, ocr], call: exportTo('txt') },
  { id: 'to-json', group: 'Export', label: 'JSON', hint: 'Every block and where it is on the page.', fields: [pages, ocr], call: exportTo('json') },
  { id: 'to-png', group: 'Export', label: 'Pages as images', hint: 'A PNG for each page.', fields: [pages, { id: 'dpi', label: 'Dots per inch', kind: 'text', placeholder: '144' }], call: (file, v) => ({ args: ['render', ...flags(v, { pages: 'pages', dpi: 'dpi' }), file], output: 'png', pattern: '{page}' }) },
  { id: 'images', group: 'Export', label: 'Images in the paper', hint: 'Saves figures stored as images, at full size.', fields: [pages], call: (file, v) => ({ args: ['images', '--min-size=32', ...flags(v, { pages: 'pages' }), file], folderFlag: 'extract' }) },
  { id: 'attachments', group: 'Export', label: 'Attached files', hint: 'Saves files embedded in the PDF.', fields: [], call: (file) => ({ args: ['attachments', file], folderFlag: 'extract' }) },
  {
    id: 'compress', group: 'Export', label: 'Smaller file', hint: 'Lossless unless you set a size to reach.',
    fields: [{ id: 'target', label: 'No larger than', kind: 'text', placeholder: '2M' }],
    call: simple('compress', { target: 'target' }),
  },
  { id: 'pdfa', group: 'Export', label: 'PDF/A archive copy', hint: 'The format archives and some publishers ask for.', fields: [], call: simple('pdfa') },
  { id: 'repair', group: 'Export', label: 'Repair', hint: 'Writes a clean copy of a damaged file.', fields: [], call: simple('repair') },
  { id: 'accessibility', group: 'Export', label: 'Accessible copy', hint: 'Adds the tags and title that screen readers use.', fields: [{ id: 'title', label: 'Title', kind: 'text' }, { id: 'lang', label: 'Language', kind: 'text', placeholder: 'en' }], call: simple('accessibility-repair', { title: 'title', lang: 'lang' }) },

  {
    id: 'find', group: 'Check and compare', label: 'Find with patterns', hint: 'Regular expressions, in this paper.',
    fields: [{ id: 'pattern', label: 'Pattern', kind: 'text', required: true, placeholder: 'BLEU of \\d+' }, { id: 'plain', label: 'Plain text, not a pattern', kind: 'check' }],
    call: (file, v) => ({ args: ['grep', ...on(v.plain, 'fixed-strings'), '--', v.pattern, file] }),
  },
  { id: 'compare', group: 'Check and compare', label: 'Compare', hint: 'What changed from the chosen paper to this PDF.', fields: [{ id: 'other', label: 'Compare with', kind: 'paper', required: true }], call: (file, v) => ({ args: ['diff', v.other, file] }) },
  { id: 'verify', group: 'Check and compare', label: 'Check signatures', hint: 'Who signed, whether it is trusted, and what changed since.', fields: [], call: (file) => ({ args: ['verify', file] }) },
  { id: 'standards', group: 'Check and compare', label: 'Check accessibility', hint: 'PDF/A and PDF/UA problems.', fields: [], call: (file) => ({ args: ['standards', file] }) },
  { id: 'info', group: 'Check and compare', label: 'Document details', hint: 'Pages, properties and security.', fields: [], call: (file) => ({ args: ['info', file] }) },
]

export interface ToolExport {
  name: string
  bytes: number
  path: string
}

export interface ToolResult {
  files: ToolExport[]
  /** What the command found or did, a line each. */
  report: string[]
}

export interface ToolRequest {
  slug: string
  tool: string
  /** An earlier result to work on, by name. The paper itself when absent. */
  source?: string
  values: ToolValues
}
