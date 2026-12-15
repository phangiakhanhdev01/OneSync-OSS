import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useServerDataTable } from './data-table'

describe('server-backed Data Table', () => {
  it('keeps the returned order and does not filter or paginate a page a second time', () => {
    const rows = [
      { id: 'z', name: 'Zed' },
      { id: 'a', name: 'Ada' },
    ]
    const { result } = renderHook(() =>
      useServerDataTable({
        rows,
        columns: [
          { id: 'name', label: 'Name', accessor: 'name' },
          { id: 'actions', label: 'Actions' },
        ],
        getRowId: (row) => row.id,
        pagination: { pageIndex: 3, pageSize: 25 },
        pageCount: 5,
        sorting: { id: 'name', desc: false },
        filter: { query: 'Ada' },
        hiddenColumns: { actions: false },
      }),
    )
    expect(result.current.getRowModel().rows.map((row) => row.id)).toEqual(['z', 'a'])
    expect(result.current.getHeaderGroups()[0]?.headers.map((header) => header.column.id)).toEqual([
      'name',
    ])
    expect(result.current.getRowModel().rows[0]?.getVisibleCells()[0]?.getValue()).toBe('Zed')
    expect(result.current.getColumn('name')?.getIsSorted()).toBe('asc')
    expect(result.current.getPageCount()).toBe(5)
  })

  it('dispatches controlled sorting, filtering, page and width changes once', () => {
    const onPageChange = vi.fn()
    const onPageSizeChange = vi.fn()
    const onSortingChange = vi.fn()
    const onFilterChange = vi.fn()
    const onWidthChange = vi.fn()
    const { result } = renderHook(() =>
      useServerDataTable({
        rows: [{ id: 'x' }],
        columns: [{ id: 'name', label: 'Name', accessor: 'id' }],
        getRowId: (row) => row.id,
        pagination: { pageIndex: 1, pageSize: 25 },
        pageCount: 5,
        filter: { query: '' },
        sorting: { id: 'name', desc: false },
        widths: { name: 140 },
        onPageChange,
        onPageSizeChange,
        onSortingChange,
        onFilterChange,
        onWidthChange,
      }),
    )
    act(() => result.current.setPageIndex(3))
    expect(onPageChange).toHaveBeenCalledExactlyOnceWith(4)
    act(() => result.current.setPageSize(50))
    expect(onPageSizeChange).toHaveBeenCalledExactlyOnceWith(50)
    expect(onPageChange).toHaveBeenCalledTimes(1)
    act(() => result.current.setSorting([{ id: 'name', desc: false }]))
    expect(onSortingChange).not.toHaveBeenCalled()
    act(() => result.current.setSorting([{ id: 'name', desc: true }]))
    expect(onSortingChange).toHaveBeenCalledExactlyOnceWith({ id: 'name', desc: true })
    act(() => result.current.setGlobalFilter({ query: 'Zed' }))
    expect(onFilterChange).toHaveBeenCalledExactlyOnceWith({ query: 'Zed' })
    act(() => result.current.setColumnSizing({ name: 250 }))
    expect(onWidthChange).toHaveBeenCalledExactlyOnceWith({ name: 250 })
  })
})
