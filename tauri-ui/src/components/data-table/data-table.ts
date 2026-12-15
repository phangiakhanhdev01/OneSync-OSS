import {
  columnFilteringFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  functionalUpdate,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
  type ColumnDef,
  type ColumnSizingState,
  type ColumnSort,
  type PaginationState,
  type ColumnVisibilityState,
} from '@tanstack/react-table'
import { createElement, Fragment, useMemo, type ReactNode } from 'react'

const serverFeatures = tableFeatures({
  columnFilteringFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSortingFeature,
})

const emptyRows: never[] = []
const emptyWidths: ColumnSizingState = {}
const allVisible: ColumnVisibilityState = {}

export type DataTableColumn<T> = {
  id: string
  label: string
  accessor?: keyof T
  minSize?: number
}

type ServerDataTableOptions<T, TFilter> = {
  rows?: T[]
  columns: DataTableColumn<T>[]
  getRowId: (row: T) => string
  pagination: PaginationState
  pageCount: number
  sorting?: ColumnSort
  filter?: TFilter
  widths?: ColumnSizingState
  hiddenColumns?: ColumnVisibilityState
  onPageChange?: (page: number) => void
  onPageSizeChange?: (size: number) => void
  onSortingChange?: (sort: ColumnSort) => void
  onFilterChange?: (filters: TFilter) => void
  onWidthChange?: (widths: ColumnSizingState) => void
}

/** Rust/LAN return an already filtered, sorted and paged result. TanStack owns
 * the UI model and dispatches intent; never process the returned page again. */
export function useServerDataTable<T extends object, TFilter>({
  rows,
  columns,
  getRowId,
  pagination,
  pageCount,
  sorting,
  filter,
  widths = emptyWidths,
  hiddenColumns = allVisible,
  onPageChange,
  onPageSizeChange,
  onSortingChange,
  onFilterChange,
  onWidthChange,
}: ServerDataTableOptions<T, TFilter>) {
  const definitions = useMemo<ColumnDef<typeof serverFeatures, T>[]>(
    () =>
      columns.map(({ id, label, accessor, minSize }) =>
        accessor === undefined
          ? { id, header: label, minSize }
          : { id, header: label, minSize, accessorFn: (row: T) => row[accessor] },
      ),
    [columns],
  )
  const sortState = useMemo(() => (sorting ? [sorting] : []), [sorting])

  return useTable({
    features: serverFeatures,
    columns: definitions,
    data: rows ?? emptyRows,
    getRowId,
    manualFiltering: true,
    manualSorting: true,
    manualPagination: true,
    enableMultiSort: false,
    enableSortingRemoval: false,
    autoResetPageIndex: false,
    pageCount,
    state: {
      pagination,
      sorting: sortState,
      globalFilter: filter,
      columnVisibility: hiddenColumns,
      columnSizing: widths,
    },
    onPaginationChange: (updater) => {
      const next = functionalUpdate(updater, pagination)
      // A new page size resets to the first page at the query boundary;
      // avoid a second request for TanStack's computed page index.
      if (next.pageSize !== pagination.pageSize) onPageSizeChange?.(next.pageSize)
      else if (next.pageIndex !== pagination.pageIndex) onPageChange?.(next.pageIndex + 1)
    },
    onSortingChange: (updater) => {
      const next = functionalUpdate(updater, sortState)[0]
      if (next && (next.id !== sorting?.id || next.desc !== sorting.desc)) {
        onSortingChange?.(next)
      }
    },
    onGlobalFilterChange: (updater) =>
      onFilterChange?.(functionalUpdate(updater, filter) as TFilter),
    onColumnSizingChange: (updater) => onWidthChange?.(functionalUpdate(updater, widths)),
  })
}

/** The column model supplies order and stable keys; feature views still own
 * the Rhea cell markup and application actions for each visible column. */
export function renderDataTableCells(
  model: ReadonlyArray<{ id: string; column: { id: string } }>,
  renderers: Readonly<Record<string, () => ReactNode>>,
) {
  return model.map(({ id, column }) =>
    createElement(Fragment, { key: id }, renderers[column.id]?.()),
  )
}
