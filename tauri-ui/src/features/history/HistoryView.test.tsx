import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ThemeScope } from '@/components/primitives'
import type { HistoryPage } from '../../services/desktop'

const desktopApi = vi.hoisted(() => ({
  isDesktopRuntime: vi.fn(() => true),
  logDiagnostic: vi.fn(),
  onCopyActivity: vi.fn<(_callback: () => void) => Promise<() => void>>(async () => () => {}),
  onSyncProgress: vi.fn(async () => () => {}),
  openSyncedFile: vi.fn(),
  queryHistory: vi.fn(),
  previewHistoryDeletion: vi.fn(),
  deleteHistory: vi.fn(),
}))

vi.mock('../../services/desktop', () => desktopApi)

import HistoryView from './HistoryView'

const emptyPage: HistoryPage = {
  items: [],
  summary: { events: 0, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
  page: 1,
  limit: 50,
  sortKey: 'time',
  sortDirection: 'desc',
  totalPages: 0,
  firstItem: 0,
  lastItem: 0,
}

async function renderHistory() {
  desktopApi.queryHistory.mockResolvedValue(emptyPage)
  render(
    <ThemeScope dark={false}>
      <HistoryView profiles={[]} locale="en" formatLocale={null} onHistoryChanged={vi.fn()} />
    </ThemeScope>,
  )
  await screen.findByText('No history events yet.')
}

describe('HistoryView', () => {
  afterEach(() => {
    cleanup()
    window.localStorage.removeItem('onesync.ui.historyDensity')
  })

  it('releases a listener even when its sibling registration fails', async () => {
    const dispose = vi.fn()
    desktopApi.onCopyActivity.mockResolvedValueOnce(dispose)
    desktopApi.onSyncProgress.mockRejectedValueOnce(new Error('unavailable'))
    await renderHistory()
    cleanup()
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('does not report zero files or bytes before history loads', () => {
    desktopApi.queryHistory.mockImplementation(() => new Promise(() => {}))
    render(
      <ThemeScope dark={false}>
        <HistoryView profiles={[]} locale="en" formatLocale={null} onHistoryChanged={vi.fn()} />
      </ThemeScope>,
    )
    expect(screen.queryByText('0 files')).toBeNull()
    expect(screen.queryByText('0 B copied')).toBeNull()
  })

  it('does not call the copied size zero when all file sizes are unknown', async () => {
    desktopApi.queryHistory.mockResolvedValue({
      ...emptyPage,
      summary: { events: 1, files: 1, bytes: 0, unknownByteFiles: 1, issues: 0 },
    })
    render(
      <ThemeScope dark={false}>
        <HistoryView profiles={[]} locale="en" formatLocale={null} onHistoryChanged={vi.fn()} />
      </ThemeScope>,
    )
    expect(await screen.findByText('Copied size unknown')).toBeTruthy()
  })

  it('qualifies the copied size when only some file sizes are known', async () => {
    desktopApi.queryHistory.mockResolvedValue({
      ...emptyPage,
      summary: { events: 3, files: 3, bytes: 400, unknownByteFiles: 2, issues: 0 },
    })
    render(
      <ThemeScope dark={false}>
        <HistoryView profiles={[]} locale="en" formatLocale={null} onHistoryChanged={vi.fn()} />
      </ThemeScope>,
    )
    expect(await screen.findByText('400 B copied (size unknown for 2)')).toBeTruthy()
  })

  it('refreshes during uninterrupted copy events without losing a slow response', async () => {
    await renderHistory()
    const emit = desktopApi.onCopyActivity.mock.lastCall![0]
    vi.useFakeTimers()
    try {
      desktopApi.queryHistory.mockClear()
      let finish!: (page: HistoryPage) => void
      desktopApi.queryHistory.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
      for (let i = 0; i < 9; i++) {
        act(() => emit())
        await act(async () => {
          await vi.advanceTimersByTimeAsync(100)
        })
      }
      expect(desktopApi.queryHistory).toHaveBeenCalledTimes(1)
      await act(async () =>
        finish({
          ...emptyPage,
          items: [
            {
              eventId: 'slow',
              time: '2026-12-14T08:00:00Z',
              level: 'info',
              filePath: 'C:/Test/Batch.txt',
              isImported: true,
            },
          ],
        }),
      )
      expect(screen.getByText('Batch.txt')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('announces the empty History result using the Empty component', async () => {
    await renderHistory()

    const empty = screen.getByText('No history events yet.').closest('[data-slot="empty"]')
    expect(empty?.getAttribute('role')).toBe('status')
  })

  it('exposes one page heading and keeps deletion unavailable for an empty history', async () => {
    await renderHistory()
    expect(screen.getAllByRole('heading', { level: 1, name: 'History' })).toHaveLength(1)
    expect(screen.getByRole('searchbox', { name: 'Search history' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Filter' })).toBeTruthy()
    const trigger = screen.getByRole('button', { name: 'History actions' })
    fireEvent.keyDown(trigger, { key: 'Enter' })
    const deletion = await screen.findByRole('menuitem', { name: 'Clear history' })
    expect(deletion.getAttribute('aria-disabled')).toBe('true')
    expect(desktopApi.deleteHistory).not.toHaveBeenCalled()
  })

  it('replaces a read-only filename tab stop with accessible event details', async () => {
    desktopApi.queryHistory.mockResolvedValue({
      ...emptyPage,
      items: [
        {
          eventId: 'imported-focus-test',
          time: '2026-12-14T08:00:00Z',
          level: 'info',
          operation: 'sync',
          filePath: 'C:/Import/Example.txt',
          isImported: true,
        },
      ],
    })
    render(
      <ThemeScope dark={false}>
        <HistoryView profiles={[]} locale="en" formatLocale={null} onHistoryChanged={vi.fn()} />
      </ThemeScope>,
    )
    const details = await screen.findByRole('button', { name: 'View event details: Example.txt' })
    expect(screen.getByText('Example.txt').hasAttribute('tabindex')).toBe(false)
    fireEvent.click(details)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('C:/Import/Example.txt')).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: 'Open file' })).toBeNull()
  })

  it('keeps both density choices in one radio group and allows keyboard selection', async () => {
    await renderHistory()

    const trigger = screen.getByRole('button', { name: 'History actions' })
    fireEvent.keyDown(trigger, { key: 'Enter' })
    const menu = await screen.findByRole('menu')
    const group = menu.querySelector('[data-slot="dropdown-menu-radio-group"]')
    expect(menu.querySelectorAll('[data-slot="dropdown-menu-radio-group"]')).toHaveLength(1)
    expect(group).toBeTruthy()

    const comfortable = within(group as HTMLElement).getByRole('menuitemradio', {
      name: 'Comfortable',
    })
    const spacious = within(group as HTMLElement).getByRole('menuitemradio', { name: 'Spacious' })
    expect(comfortable.getAttribute('aria-checked')).toBe('true')
    expect(spacious.getAttribute('aria-checked')).toBe('false')

    fireEvent.keyDown(spacious, { key: 'Enter' })
    expect(
      screen
        .getByRole('region', { name: 'Synchronization history' })
        .getAttribute('data-history-density'),
    ).toBe('spacious')
  })
})
