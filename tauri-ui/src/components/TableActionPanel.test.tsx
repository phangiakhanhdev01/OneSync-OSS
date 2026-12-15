import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { Filter } from 'lucide-react'
import TableActionPanel from './TableActionPanel'

afterEach(cleanup)

function Panel({ compact }: { compact: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <TableActionPanel
      compact={compact}
      active
      kind="filter"
      label="Filter"
      closeLabel="Close filter"
      icon={<Filter />}
      open={open}
      onOpenChange={setOpen}
      actions={(close) => <button onClick={close}>Apply filter</button>}
    >
      {() => <input aria-label="Draft search" />}
    </TableActionPanel>
  )
}

describe('TableActionPanel', () => {
  it('wires the compact trigger to its Radix dialog without losing the applied state', async () => {
    render(<Panel compact />)
    const trigger = screen.getByRole('button', { name: 'Filter' })
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog')
    expect(trigger.getAttribute('aria-pressed')).toBe('true')
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: 'Filter' })
    expect(trigger.getAttribute('aria-controls')).toBe(dialog.id)
    fireEvent.click(screen.getByRole('button', { name: 'Close filter' }))
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })

  it('keeps one open surface when the breakpoint changes and returns focus on Apply', async () => {
    const { rerender } = render(<Panel compact />)
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    await screen.findByRole('dialog', { name: 'Filter' })
    rerender(<Panel compact={false} />)
    await waitFor(() => expect(screen.getAllByRole('dialog', { name: 'Filter' })).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Apply filter' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Filter' })).toBeNull())
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Filter' })),
    )
  })
})
