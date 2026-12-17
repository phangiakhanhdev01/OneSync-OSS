import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react'
import { ThemeScope } from '@/components/primitives'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  HistoryDeletePreview,
  HistoryDeleteResult,
  HistoryDeleteScope,
  HistoryEventType,
} from '../../services/desktop'

const desktopApi = vi.hoisted(() => ({
  previewHistoryDeletion: vi.fn(),
  deleteHistory: vi.fn(),
}))

vi.mock('../../services/desktop', () => desktopApi)

import HistoryDeletionDialog from './HistoryDeletionDialog'

const allTypes: HistoryEventType[] = ['success', 'warning', 'error', 'info']

function preview(
  count: number,
  scope: HistoryDeleteScope = { startMs: null, endExclusiveMs: null, types: allTypes },
): HistoryDeletePreview {
  return { scope, count, throughId: '9007199254740993' }
}

function renderDialog() {
  const onClose = vi.fn()
  const onDeleted = vi.fn()
  const dialog = (open: boolean) => (
    <ThemeScope dark={false}>
      <HistoryDeletionDialog open={open} locale="en" onClose={onClose} onDeleted={onDeleted} />
    </ThemeScope>
  )
  const result = render(dialog(true))
  return {
    ...result,
    onClose,
    onDeleted,
    setOpen: (open: boolean) => result.rerender(dialog(open)),
  }
}

async function choosePeriod(optionName: string) {
  fireEvent.click(screen.getByRole('combobox', { name: 'History deletion period' }))
  fireEvent.click(await screen.findByRole('option', { name: optionName }))
}

function dateAtLocalMidnight(value: string): Date {
  const [year, month, day] = value.split('-').map(Number)
  const result = new Date(year, month - 1, day)
  result.setHours(0, 0, 0, 0)
  return result
}

function nextLocalDay(value: Date): Date {
  const result = new Date(value)
  result.setDate(result.getDate() + 1)
  result.setHours(0, 0, 0, 0)
  return result
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

describe('HistoryDeletionDialog', () => {
  beforeEach(() => {
    desktopApi.previewHistoryDeletion
      .mockReset()
      .mockImplementation(async (scope: HistoryDeleteScope) => preview(2, scope))
    desktopApi.deleteHistory
      .mockReset()
      .mockResolvedValue({ deleted: 2, legacyCleanup: 'notNeeded' })
  })

  afterEach(() => cleanup())

  it.each([
    { optionName: 'Yesterday', daysBack: 1, yesterday: true },
    { optionName: 'Last 7 days (including today)', daysBack: 7, yesterday: false },
    { optionName: 'Last 30 days (including today)', daysBack: 30, yesterday: false },
    { optionName: 'Last 90 days (including today)', daysBack: 90, yesterday: false },
  ])(
    'previews the correct local range for $optionName',
    async ({ optionName, daysBack, yesterday }) => {
      renderDialog()
      const today = new Date()
      today.setHours(0, 0, 0, 0)
      const start = new Date(today)
      start.setDate(start.getDate() - (yesterday ? daysBack : daysBack - 1))
      const endExclusive = yesterday ? today : nextLocalDay(today)

      await choosePeriod(optionName)

      await waitFor(() =>
        expect(desktopApi.previewHistoryDeletion).toHaveBeenCalledWith({
          startMs: start.getTime(),
          endExclusiveMs: endExclusive.getTime(),
          types: allTypes,
        }),
      )
      expect(await screen.findByText('2 history events will be deleted.')).toBeTruthy()
    },
  )

  it('validates custom ranges and sends inclusive end dates as an exclusive next-day bound', async () => {
    const { onClose, onDeleted } = renderDialog()
    await choosePeriod('Custom range')

    const startInput = screen.getByLabelText('Start date') as HTMLInputElement
    const endInput = screen.getByLabelText('End date') as HTMLInputElement
    fireEvent.input(startInput, { target: { value: '2026-11-12' } })
    fireEvent.input(endInput, { target: { value: '2026-11-02' } })
    expect(screen.getByRole('status').textContent).toBe(
      'The start date must not be after the end date.',
    )
    expect(desktopApi.previewHistoryDeletion).not.toHaveBeenCalled()
    expect(
      (screen.getByRole('button', { name: 'Review deletion' }) as HTMLButtonElement).disabled,
    ).toBe(true)

    fireEvent.input(startInput, { target: { value: '2026-11-01' } })
    fireEvent.input(endInput, { target: { value: '2026-11-03' } })
    const start = dateAtLocalMidnight('2026-11-01')
    const endExclusive = nextLocalDay(dateAtLocalMidnight('2026-11-03'))
    const expectedScope: HistoryDeleteScope = {
      startMs: start.getTime(),
      endExclusiveMs: endExclusive.getTime(),
      types: allTypes,
    }

    await waitFor(() =>
      expect(desktopApi.previewHistoryDeletion).toHaveBeenLastCalledWith(expectedScope),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Review deletion' }))
    const confirmation = await screen.findByRole('alertdialog', {
      name: 'Confirm history deletion',
    })
    const description = confirmation.getAttribute('aria-describedby')
    expect(description).toBeTruthy()
    expect(document.getElementById(description!)?.textContent).toBe(
      'Delete 2 history events? This action cannot be undone.',
    )
    expect(screen.getByRole('button', { name: 'Cancel' })).toBe(document.activeElement)
    fireEvent.click(screen.getByRole('button', { name: 'Delete history' }))

    await waitFor(() =>
      expect(desktopApi.deleteHistory).toHaveBeenCalledWith({
        scope: expectedScope,
        count: 2,
        throughId: '9007199254740993',
      }),
    )
    expect(onDeleted).toHaveBeenCalledWith({ deleted: 2, legacyCleanup: 'notNeeded' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('uses the next local day for a before-date cutoff', async () => {
    renderDialog()
    await choosePeriod('Before a date')
    fireEvent.input(screen.getByLabelText('Delete before'), { target: { value: '2026-11-10' } })
    const endExclusive = dateAtLocalMidnight('2026-11-10')

    await waitFor(() =>
      expect(desktopApi.previewHistoryDeletion).toHaveBeenCalledWith({
        startMs: null,
        endExclusiveMs: endExclusive.getTime(),
        types: allTypes,
      }),
    )
  })

  it('does not preview or allow deletion after all event types are deselected', async () => {
    const stalePreview = deferred<HistoryDeletePreview>()
    desktopApi.previewHistoryDeletion.mockReturnValueOnce(stalePreview.promise)
    renderDialog()
    await choosePeriod('Any date')
    await waitFor(() => expect(desktopApi.previewHistoryDeletion).toHaveBeenCalledOnce())

    for (const checkbox of screen.getAllByRole('checkbox')) fireEvent.click(checkbox)

    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('Select at least one history type.'),
    )
    expect(desktopApi.previewHistoryDeletion).toHaveBeenCalledTimes(4)
    expect(
      (screen.getByRole('button', { name: 'Review deletion' }) as HTMLButtonElement).disabled,
    ).toBe(true)

    await act(async () => {
      stalePreview.resolve(preview(7))
      await stalePreview.promise
    })
    expect(screen.getByRole('status').textContent).toBe('Select at least one history type.')
  })

  it('adds a reselected history type back into the preview scope', async () => {
    renderDialog()
    await choosePeriod('Any date')
    await waitFor(() => expect(desktopApi.previewHistoryDeletion).toHaveBeenCalledOnce())

    const successType = screen.getAllByRole('checkbox')[0]
    fireEvent.click(successType)
    await waitFor(() =>
      expect(desktopApi.previewHistoryDeletion).toHaveBeenLastCalledWith({
        startMs: null,
        endExclusiveMs: null,
        types: ['warning', 'error', 'info'],
      }),
    )
    fireEvent.click(screen.getAllByRole('checkbox')[0])

    await waitFor(() =>
      expect(desktopApi.previewHistoryDeletion).toHaveBeenLastCalledWith({
        startMs: null,
        endExclusiveMs: null,
        types: ['warning', 'error', 'info', 'success'],
      }),
    )
  })

  it('reports preview failure and keeps destructive action disabled', async () => {
    desktopApi.previewHistoryDeletion.mockRejectedValueOnce(new Error('database unavailable'))
    renderDialog()
    await choosePeriod('Any date')

    expect((await screen.findByRole('alert')).textContent).toContain(
      'History could not be deleted.',
    )
    expect(
      (screen.getByRole('button', { name: 'Review deletion' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('keeps confirmation open after deletion fails and lets the user return to the form', async () => {
    desktopApi.deleteHistory.mockRejectedValueOnce(new Error('database unavailable'))
    renderDialog()
    await choosePeriod('Any date')
    await screen.findByText('2 history events will be deleted.')
    fireEvent.click(screen.getByRole('button', { name: 'Review deletion' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete history' }))

    expect((await screen.findByRole('alert')).textContent).toContain(
      'History could not be deleted.',
    )
    expect(screen.getByRole('heading', { name: 'Confirm history deletion' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('combobox', { name: 'History deletion period' })).toBeTruthy()
  })

  it('returns to the unchanged preview when Escape dismisses the confirmation', async () => {
    const { onClose } = renderDialog()
    await choosePeriod('Any date')
    await screen.findByText('2 history events will be deleted.')
    const review = screen.getByRole('button', { name: 'Review deletion' })
    fireEvent.click(review)
    const confirmation = await screen.findByRole('alertdialog', {
      name: 'Confirm history deletion',
    })

    fireEvent.keyDown(confirmation, { key: 'Escape' })

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(review))
    expect(screen.getByText('2 history events will be deleted.')).toBeTruthy()
    expect(desktopApi.deleteHistory).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('ignores a dialog dismiss while deletion is in flight and closes after completion', async () => {
    const pendingDelete = deferred<HistoryDeleteResult>()
    desktopApi.deleteHistory.mockReturnValueOnce(pendingDelete.promise)
    const { onClose, onDeleted } = renderDialog()
    await choosePeriod('Any date')
    await screen.findByText('2 history events will be deleted.')
    fireEvent.click(screen.getByRole('button', { name: 'Review deletion' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete history' }))
    await waitFor(() => expect(desktopApi.deleteHistory).toHaveBeenCalledOnce())

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'Confirm history deletion' })).toBeTruthy()

    await act(async () => {
      pendingDelete.resolve({ deleted: 2, legacyCleanup: 'notNeeded' })
      await pendingDelete.promise
    })
    await waitFor(() =>
      expect(onDeleted).toHaveBeenCalledWith({ deleted: 2, legacyCleanup: 'notNeeded' }),
    )
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('ignores an older preview response after a newer scope is selected', async () => {
    const older = deferred<HistoryDeletePreview>()
    const newer = deferred<HistoryDeletePreview>()
    desktopApi.previewHistoryDeletion
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise)
    renderDialog()
    await choosePeriod('Any date')
    await waitFor(() => expect(desktopApi.previewHistoryDeletion).toHaveBeenCalledTimes(1))
    await choosePeriod('Today')
    await waitFor(() => expect(desktopApi.previewHistoryDeletion).toHaveBeenCalledTimes(2))

    await act(async () => {
      older.resolve(preview(1))
      await older.promise
    })
    expect(screen.getByRole('status').textContent).toBe('Calculating preview')
    await act(async () => {
      newer.resolve(preview(3))
      await newer.promise
    })
    expect(await screen.findByText('3 history events will be deleted.')).toBeTruthy()
  })

  it('invalidates a pending preview when the dialog is closed', async () => {
    const pending = deferred<HistoryDeletePreview>()
    desktopApi.previewHistoryDeletion.mockReturnValueOnce(pending.promise)
    const { onClose } = renderDialog()
    await choosePeriod('Any date')
    await waitFor(() => expect(desktopApi.previewHistoryDeletion).toHaveBeenCalledOnce())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledOnce()

    await act(async () => {
      pending.resolve(preview(9))
      await pending.promise
    })
    expect(screen.queryByText('9 history events will be deleted.')).toBeNull()
  })

  it.each([false, true])(
    'requires a fresh preview after reopening (pending: %s)',
    async (pending) => {
      const old = deferred<HistoryDeletePreview>()
      if (pending) desktopApi.previewHistoryDeletion.mockReturnValueOnce(old.promise)
      const { setOpen } = renderDialog()
      await choosePeriod('Any date')
      await screen.findByText(pending ? 'Calculating preview' : '2 history events will be deleted.')
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      setOpen(false)
      setOpen(true)
      await act(async () => {
        old.resolve(preview(8))
        await old.promise
      })
      expect(screen.getByRole('status').textContent).toBe('Choose a time period')
      expect(
        (screen.getByRole('button', { name: 'Review deletion' }) as HTMLButtonElement).disabled,
      ).toBe(true)
      await choosePeriod('Any date')
      expect(await screen.findByText('2 history events will be deleted.')).toBeTruthy()
      expect(desktopApi.previewHistoryDeletion).toHaveBeenCalledTimes(2)
    },
  )

  it('closes through the Radix dialog dismiss event', async () => {
    const { onClose } = renderDialog()

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })
})
