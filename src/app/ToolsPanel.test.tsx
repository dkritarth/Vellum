// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readingPages } from './ReadMode'
import { ToolsPanel } from './ToolsPanel'

const file = { name: 'replace-1.pdf', path: '/x/replace-1.pdf', bytes: 2048 }
const api = {
  toolsAvailable: vi.fn(),
  toolsExports: vi.fn(),
  toolsRun: vi.fn(),
  toolsReveal: vi.fn(),
  listPapers: vi.fn(),
  ingest: vi.fn(),
}
beforeEach(() => {
  vi.resetAllMocks()
  api.toolsAvailable.mockResolvedValue(true)
  api.toolsExports.mockResolvedValue([])
  api.listPapers.mockResolvedValue([])
  Object.defineProperty(window, 'vellum', { configurable: true, value: api })
})
afterEach(cleanup)

it('says how to install Darkline, and looks again when asked', async () => {
  api.toolsAvailable.mockResolvedValueOnce(false)
  render(<ToolsPanel slug="p" />)
  await userEvent.click(await screen.findByRole('button', { name: 'Check again' }))
  expect(await screen.findByRole('button', { name: 'Run' })).toBeEnabled()
})

it('runs a tool with its values, lists the result and opens it as a paper', async () => {
  const onOpenPaper = vi.fn()
  api.toolsRun.mockResolvedValue({ files: [file], report: ['Replaced 3.'] })
  render(<ToolsPanel slug="p" onOpenPaper={onOpenPaper} />)
  await userEvent.type(await screen.findByLabelText('Find'), 'cat')
  await userEvent.type(screen.getByLabelText('Replace with'), 'dog')
  api.toolsExports.mockResolvedValue([file])
  await userEvent.click(screen.getByRole('button', { name: 'Run' }))
  expect(await screen.findByText('Replaced 3.')).toBeVisible()
  expect(api.toolsRun).toHaveBeenCalledWith({ slug: 'p', tool: 'replace', source: undefined, values: { query: 'cat', with: 'dog' } })
  api.ingest.mockResolvedValue({ slug: 'new', title: 'New' })
  await userEvent.click(screen.getByRole('button', { name: 'Open replace-1.pdf' }))
  expect(api.ingest).toHaveBeenCalledWith(file.path)
  expect(onOpenPaper).toHaveBeenCalledWith({ slug: 'new', title: 'New' })
})

it('shows why a tool failed, without the bridge wording', async () => {
  api.toolsRun.mockRejectedValue(new Error("Error invoking remote method 'vellum:tools-run': Error: That text is not in the PDF."))
  render(<ToolsPanel slug="p" />)
  await userEvent.type(await screen.findByLabelText('Find'), 'cat')
  await userEvent.click(screen.getByRole('button', { name: 'Run' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(/^That text is not in the PDF\.$/)
})

it('splits Read Mode text by page and undoes Markdown escapes', () => {
  expect(readingPages('Intro \\[13\\][^2]\n<!-- page 2 -->\nx\\_1 \\(a\\)\n<!-- page 3 -->\n')).toEqual([
    { page: 1, text: 'Intro [13]²' },
    { page: 2, text: 'x_1 (a)' },
  ])
})

it('takes a place from the page, and stops asking when the tool changes', async () => {
  const onPlacement = vi.fn()
  render(<ToolsPanel slug="p" onPlacement={onPlacement} />)
  await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Tool' }), 'note')
  await userEvent.click(screen.getByRole('button', { name: 'Choose the place on the page' }))
  const placement = onPlacement.mock.lastCall?.[0]
  expect(placement.kind).toBe('point')
  act(() => placement.onPlace({ page: 3, points: [[10, 20]] }))
  expect(screen.getByRole('textbox', { name: 'Page' })).toHaveValue('3')
  expect(onPlacement).toHaveBeenLastCalledWith(null)
  await userEvent.click(screen.getByRole('button', { name: 'Choose the place on the page' }))
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Tool' }), 'draw')
  expect(onPlacement).toHaveBeenLastCalledWith(null)
})

it('offers no place on the page for another file, and forgets one already chosen', async () => {
  api.toolsExports.mockResolvedValue([file])
  render(<ToolsPanel slug="p" onPlacement={vi.fn()} />)
  await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Tool' }), 'redact')
  const areas = screen.getByRole('textbox', { name: /^Areas/ })
  await userEvent.type(areas, '1:1,1,9,9')
  await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Work on' }), file.name)
  expect(areas).toHaveValue('')
  expect(screen.queryByRole('button', { name: 'Mark areas on the page' })).not.toBeInTheDocument()
})
