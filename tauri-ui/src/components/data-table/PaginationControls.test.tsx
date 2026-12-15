import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import PaginationControls from './PaginationControls'

afterEach(cleanup)

describe('PaginationControls', () => {
  it('jumps directly to a typed page and provides first and last shortcuts', () => {
    const onPageChange = vi.fn()
    render(
      <PaginationControls
        ariaLabel="Page navigation"
        currentPage={20}
        pageCount={500}
        locale="en"
        onPageChange={onPageChange}
      />,
      { wrapper: TooltipProvider },
    )

    expect(
      screen.getByRole('navigation', { name: 'Page navigation' }).getAttribute('data-slot'),
    ).toBe('pagination')
    const pageInput = screen.getByRole('textbox', { name: 'Page number' }) as HTMLInputElement
    for (const label of ['First page', 'Previous', 'Next', 'Last page', 'Go to page']) {
      expect(screen.getByRole('button', { name: label }).textContent?.trim()).toBe('')
    }
    expect(pageInput.value).toBe('20')
    expect(pageInput.placeholder).toBe('Page')
    fireEvent.input(pageInput, { target: { value: '275' } })
    fireEvent.click(screen.getByRole('button', { name: 'Go to page' }))
    expect(onPageChange).toHaveBeenLastCalledWith(275)

    fireEvent.click(screen.getByRole('button', { name: 'Last page' }))
    expect(onPageChange).toHaveBeenLastCalledWith(500)
    fireEvent.click(screen.getByRole('button', { name: 'First page' }))
    expect(onPageChange).toHaveBeenLastCalledWith(1)
  })

  it('disables direct navigation for blank or out-of-range page values', () => {
    const onPageChange = vi.fn()
    render(
      <PaginationControls
        ariaLabel="Page navigation"
        currentPage={1}
        pageCount={10}
        locale="en"
        onPageChange={onPageChange}
      />,
      { wrapper: TooltipProvider },
    )

    const pageInput = screen.getByRole('textbox', { name: 'Page number' })
    const goButton = screen.getByRole('button', { name: 'Go to page' }) as HTMLButtonElement
    expect(goButton.disabled).toBe(true)

    fireEvent.input(pageInput, { target: { value: '11' } })
    expect(goButton.disabled).toBe(true)
    expect(pageInput.getAttribute('aria-invalid')).toBe('true')
    const errorMessage = screen.getByText('Enter a page number from 1 to 10.')
    expect(pageInput.getAttribute('aria-describedby')?.split(' ')).toContain(errorMessage.id)
    fireEvent.click(goButton)
    expect(onPageChange).not.toHaveBeenCalled()

    fireEvent.input(pageInput, { target: { value: '3' } })
    expect(pageInput.getAttribute('aria-invalid')).toBe('false')
    expect(screen.queryByText('Enter a page number from 1 to 10.')).toBeNull()
    expect(goButton.disabled).toBe(false)
  })

  it('localizes page range errors', () => {
    render(
      <PaginationControls
        ariaLabel="Điều hướng trang"
        currentPage={1}
        pageCount={10}
        locale="vi"
        onPageChange={vi.fn()}
      />,
      { wrapper: TooltipProvider },
    )

    const pageInput = screen.getByRole('textbox', { name: 'Số trang' }) as HTMLInputElement
    expect(pageInput.placeholder).toBe('Trang')
    fireEvent.input(pageInput, { target: { value: '11' } })
    expect(screen.getByText('Nhập số trang từ 1 đến 10.')).toBeTruthy()
  })

  it('keeps previous and next controls on a single page without showing jump controls', () => {
    render(
      <PaginationControls
        ariaLabel="Page navigation"
        currentPage={1}
        pageCount={1}
        locale="en"
        onPageChange={vi.fn()}
      />,
      { wrapper: TooltipProvider },
    )

    expect((screen.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('textbox', { name: 'Page number' })).toBeNull()
  })
})
