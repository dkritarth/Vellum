// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { ViewMenu } from './ViewMenu'

it('works by keyboard: opens, moves, chooses, and gives focus back', async () => {
  const user = userEvent.setup()
  const onSelect = vi.fn()
  render(<ViewMenu options={[{ label: 'Fit width', onSelect: vi.fn() }, { label: 'Dark pages', checked: true, onSelect }]} />)
  const button = screen.getByRole('button', { name: /^View/ })
  button.focus()
  await user.keyboard('{Enter}')
  expect(screen.getByRole('menuitem', { name: 'Fit width' })).toHaveFocus()
  await user.keyboard('{ArrowDown}')
  expect(screen.getByRole('menuitemcheckbox', { name: 'Dark pages' })).toBeChecked()
  await user.keyboard('{Enter}')
  expect(onSelect).toHaveBeenCalledOnce()
  expect(button).toHaveFocus()
  await user.keyboard('{Enter}{Escape}')
  expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  expect(button).toHaveFocus()
})
