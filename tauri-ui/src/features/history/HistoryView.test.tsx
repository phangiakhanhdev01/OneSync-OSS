import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ThemeScope } from '@/components/primitives'
import type { HistoryPage } from '../../services/desktop'

const desktopApi = vi.hoisted(() => ({
  isDesktopRuntime: vi.fn(() => true),
  logDiagnostic: vi.fn(),
  onCopyActivity: vi.fn(async () => () => {}),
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
