'use client'

import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from 'react'
import { AlertDialog, Checkbox, DropdownMenu } from 'radix-ui'
import {
  columnFacetingFeature,
  columnFilteringFeature,
  columnVisibilityFeature,
  createFacetedRowModel,
  createFacetedUniqueValues,
  createFilteredRowModel,
  createSortedRowModel,
  filterFn_includesString,
  functionalUpdate,
  globalFilteringFeature,
  rowSelectionFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  tableFeatures,
  useTable,
  type ColumnDef,
  type ColumnFiltersState,
  type Row,
  type RowSelectionState,
  type SortingState,
  type Updater,
  type ColumnVisibilityState as VisibilityState,
  type RowData,
} from '@tanstack/react-table'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Columns3,
  Ellipsis,
  Minus,
  Search,
} from 'lucide-react'
import { cn } from './utils.js'
import { useDsPortalContainer } from './DsPortalContainer.js'
import {
  dsDataTableClampPage,
  dsDataTableConfirmCopy,
  dsDataTableFacetOptions,
  dsDataTableFocusTarget,
  dsDataTablePageRange,
  dsDataTableReadyWidths,
  dsDataTableReduce,
  type DsDataTableAction,
  type DsDataTableConfirm,
  type DsDataTableFacetOption,
  type DsDataTableQuery,
  type DsDataTableViewState,
} from './dsDataTableModel.js'

/**
 * Generic DataTable for admin and entity lists. Built on TanStack Table v9
 * (MIT) for sort, filter, facet, visibility, pagination and selection state, with radix-ui menus and
 * checkboxes; the toolbar, row-action and pagination anatomy follow the shadcn/ui data-table
 * example (MIT), restyled onto docs-ui tokens (styles/ds-data-table.css). The report-table wrapper
 * (pinned first column, governed headers, withheld cells) is a separate, later piece.
 */

/** A facet value matches when it is one of the selected options (exact, not substring). */
function inSet(row: { getValue: (id: string) => unknown }, columnId: string, value: unknown) {
  return Array.isArray(value) && value.includes(String(row.getValue(columnId)))
}

function createTableFeatures() {
  return tableFeatures({
    columnFilteringFeature,
    globalFilteringFeature,
    filteredRowModel: createFilteredRowModel(),
    filterFns: { includesString: filterFn_includesString, inSet },
    columnFacetingFeature,
    facetedRowModel: createFacetedRowModel(),
    facetedUniqueValues: createFacetedUniqueValues(),
    rowSortingFeature,
    sortedRowModel: createSortedRowModel(),
    sortFns: { alphanumeric: sortFn_alphanumeric, basic: sortFn_basic },
    columnVisibilityFeature,
    rowSelectionFeature,
  })
}
type Features = ReturnType<typeof createTableFeatures>
let cachedFeatures: Features | undefined
function getTableFeatures(): Features {
  return (cachedFeatures ??= createTableFeatures())
}

export type DsDataTableValue = string | number | null | undefined

export interface DsDataTableColumn<TData> {
  /** Stable id: the sort, filter and visibility key. */
  id: string
  /** Plain-text header: the sort button, the View menu and the facet button read it. */
  header: string
  /** Shown once in the header, e.g. "USD" → "Monthly revenue (USD)"; never repeated per cell. */
  unit?: string
  /** The comparable value: sorting, search and facets use it (never rendered output). */
  accessor: (row: TData) => DsDataTableValue
  /** Custom cell content; defaults to the accessor value as text. */
  cell?: (row: TData) => ReactNode
  /** Right-aligned with tabular figures, header included. */
  numeric?: boolean
  /** Renders the cell as `<th scope="row">`: the column that names the row. */
  rowHeader?: boolean
  /** Default true. One sorted column at a time. */
  sortable?: boolean
  /** Default true, except the row-header column. */
  hideable?: boolean
  /**
   * A CSS width for the column (`<col>`). Optional: while loading, the table freezes every column at
   * the width it last had when ready (measured on the client), so loading never reflows columns.
   */
  width?: string
  /**
   * A faceted filter in the toolbar. Client mode: options default to the column's distinct values
   * (null and undefined are not offered), each with its row count. Server mode (`serverPage`):
   * `options` is REQUIRED (the table only sees one page; it throws without them), and a count is
   * shown only where the host supplies `count`.
   */
  facet?: { label?: string; options?: readonly DsDataTableFacetOption[] }
}

export interface DsDataTableRowAction<TData> {
  id: string
  label: string
  onSelect: (row: TData) => void
  /**
   * Listed after a separator, in danger text, and confirmed before it runs. The confirm is built
   * from `confirm` (see DsDataTableConfirm): "Delete 1 member?", "This removes the member from
   * {context}. You can't undo this.", [Cancel] [Delete 1 member]. Cancel takes default focus.
   */
  destructive?: boolean
  /**
   * The noun (one/other), and optionally the verb (default: `label`), an org/context name and the
   * closing `consequence` (default "You can't undo this."; `null` for a reversible verb).
   */
  confirm?: DsDataTableConfirm
}

export interface DsDataTableBulkAction<TData> {
  id: string
  label: string
  /** Client mode: every selected row, on every page. Server mode: the current page's selection. */
  onSelect: (rows: TData[]) => void
  /** Confirmed first, with the selected count: "Delete 4 members?" (see DsDataTableConfirm). */
  destructive?: boolean
  confirm?: DsDataTableConfirm
}

/**
 * Server-owned pages: `data` is the current page; `totalRows: null` means the total is unknown.
 * Any search, facet or sort change calls `onQueryChange` once with the final query, then
 * `onPageChange(0)`. Search notifies on every keystroke: the HOST debounces the fetch (the table
 * does not), so the field never lags its own input. A page or query change clears the selection
 * ("Selection cleared" is announced), so a bulk action only ever covers rows the user can see.
 */
export interface DsDataTableServerPage {
  pageIndex: number
  pageSize: number
  totalRows: number | null
  hasNextPage: boolean
  onPageChange: (pageIndex: number) => void
}

export interface DsDataTableProps<TData> {
  /** Names the table (the `<caption>`) and, by default, its scroll region. */
  caption: string
  /** The caption is visually hidden unless this is set. */
  captionVisible?: boolean
  regionLabel?: string
  data: readonly TData[]
  columns: readonly DsDataTableColumn<TData>[]
  getRowId: (row: TData) => string
  /** The row's human name, for "Actions for <name>" and "Select <name>". */
  getRowName: (row: TData) => string
  rowActions?: (row: TData) => readonly DsDataTableRowAction<TData>[]
  /** Bulk actions turn on the selection column and the bulk bar. */
  bulkActions?: readonly DsDataTableBulkAction<TData>[]
  /** Search field label and placeholder; `false` hides the field. */
  search?: false | { label?: string; placeholder?: string }
  /** Loading draws one skeleton row per page row (the page size), so ready only ever shrinks. */
  status?: 'ready' | 'loading' | 'error'
  /**
   * The error state's retry. The copy is fixed ("Couldn't load rows." and Retry) and never shows a
   * raw message or code: log those in the host. Prior rows stay visible under the banner.
   */
  error?: { onRetry: () => void }
  /** The no-records empty state (the filtered one is fixed copy with "Clear filters"). */
  empty?: { title?: string; description?: ReactNode; action?: ReactNode }
  /** Client page size (default 25). Ignored with `serverPage`. */
  pageSize?: number
  /**
   * Server pagination. Sorting, search and facets then become the server's too (`onQueryChange`),
   * and every facet column must list `facet.options`.
   */
  serverPage?: DsDataTableServerPage
  /**
   * Server mode only (with `serverPage`): called once per sort, search or facet change with the
   * final query. Client mode never calls it (the table sorts and filters `data` itself). Search
   * calls it on every keystroke, so the host debounces its fetch.
   */
  onQueryChange?: (query: DsDataTableQuery) => void
  initialState?: {
    sorting?: readonly { id: string; desc: boolean }[]
    search?: string
    filters?: Readonly<Record<string, readonly string[]>>
    selection?: readonly string[]
    hidden?: readonly string[]
  }
}

interface PendingConfirm {
  title: string
  description: string
  confirmLabel: string
  run: () => void
  /** Where focus returns: this, else select-all, else the next row's actions, else the region. */
  returnTo: HTMLElement | null
  nextRowId: string | null
}

type TableColumnDef<TData extends RowData> = ColumnDef<Features, TData, unknown>

const toColumnFilters = (filters: DsDataTableQuery['filters']): ColumnFiltersState =>
  Object.entries(filters).map(([id, value]) => ({ id, value: [...value] }))

function fromColumnFilters(state: ColumnFiltersState): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = {}
  for (const f of state) if (Array.isArray(f.value)) out[f.id] = f.value as string[]
  return out
}

function displayValue(value: DsDataTableValue): ReactNode {
  return value == null ? '' : String(value)
}

export function DsDataTable<TData extends RowData>({
  caption,
  captionVisible = false,
  regionLabel,
  data,
  columns,
  getRowId,
  getRowName,
  rowActions,
  bulkActions,
  search = {},
  status = 'ready',
  error,
  empty,
  pageSize = 25,
  serverPage,
  onQueryChange,
  initialState,
}: DsDataTableProps<TData>) {
  const searchId = useId()
  const portal = useDsPortalContainer()
  const selectable = (bulkActions?.length ?? 0) > 0
  const manual = serverPage !== undefined

  const [view, setView] = useState<DsDataTableViewState>(() => ({
    sorting: (initialState?.sorting ?? []).slice(0, 1).map((s) => ({ id: s.id, desc: s.desc })),
    search: initialState?.search ?? '',
    filters: Object.fromEntries(
      Object.entries(initialState?.filters ?? {})
        .filter(([, v]) => v.length > 0)
        .map(([id, v]) => [id, [...v]])
    ),
    pageIndex: 0,
    selection: Object.fromEntries((initialState?.selection ?? []).map((id) => [id, true])),
    selectionCleared: false,
  }))
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>(() =>
    Object.fromEntries((initialState?.hidden ?? []).map((id) => [id, false]))
  )
  const [pending, setPending] = useState<PendingConfirm | null>(null)
  const actionTriggers = useRef(new Map<string, HTMLButtonElement>())
  const rowCheckboxes = useRef(new Map<string, HTMLButtonElement>())
  const selectAllRef = useRef<HTMLButtonElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const tableRef = useRef<HTMLTableElement>(null)
  /** Header cell widths from the last ready render, frozen onto the columns while loading. */
  const readyWidths = useRef<number[] | null>(null)
  /** The checkbox that started the selection ('all' for select-all): Clear selection returns there. */
  const selectionOrigin = useRef<string | null>(null)
  /** The open confirm, kept past its close for the focus fallback. */
  const confirming = useRef<PendingConfirm | null>(null)
  const bulkRef = useRef<HTMLDivElement>(null)
  /** Focus was in the bulk bar and has not left it for another element (see the inert effect). */
  const focusInBulk = useRef(false)
  /** Set by a pagination action, cleared by any other: only then is the new range spoken. */
  const [announceRange, setAnnounceRange] = useState(false)

  // New data from the host: drop selected ids that are no longer in it, so a removed row's
  // selection can never come back (and "Selection cleared" is said when that empties it). Adjusted
  // during render, React's pattern for state derived from a changed prop: no extra commit.
  const [seenData, setSeenData] = useState(data)
  if (seenData !== data) {
    setSeenData(data)
    const ids = new Set(data.map((row) => getRowId(row)))
    setView((v) => dsDataTableReduce(v, { type: 'prune', ids }, { server: manual }).state)
  }

  /** Every change goes through the model: one transition, then the host hears it once. */
  const dispatch = (action: DsDataTableAction) => {
    const { state, effects } = dsDataTableReduce(view, action, { server: manual })
    setView(state)
    setAnnounceRange(action.type === 'page')
    for (const effect of effects) {
      if (effect.type === 'query') onQueryChange?.(effect.query)
      else serverPage?.onPageChange(effect.pageIndex)
    }
  }

  const sorting = useMemo<SortingState>(() => view.sorting.map((s) => ({ ...s })), [view.sorting])
  const columnFilters = useMemo(() => toColumnFilters(view.filters), [view.filters])

  const tableColumns = useMemo(() => {
    const defs: TableColumnDef<TData>[] = columns.map((col) => ({
      id: col.id,
      // null is a missing value, like undefined: it sorts last in both directions.
      accessorFn: (row: TData) => col.accessor(row) ?? undefined,
      header: col.header,
      enableSorting: col.sortable ?? true,
      enableHiding: col.hideable ?? !col.rowHeader,
      enableGlobalFilter: !col.numeric,
      sortFn: col.numeric ? 'basic' : 'alphanumeric',
      sortUndefined: 'last',
      filterFn: 'inSet',
    }))
    return defs
  }, [columns])
  const columnById = useMemo(() => new Map(columns.map((c) => [c.id, c])), [columns])

  const table = useTable<Features, TData>({
    features: getTableFeatures(),
    columns: tableColumns,
    data: data as TData[],
    getRowId: (row: TData) => getRowId(row),
    state: {
      sorting,
      globalFilter: view.search,
      columnFilters,
      columnVisibility,
      rowSelection: view.selection as RowSelectionState,
    },
    onSortingChange: (u: Updater<SortingState>) =>
      dispatch({ type: 'sort', sorting: functionalUpdate(u, sorting) }),
    onGlobalFilterChange: (u: Updater<string>) =>
      dispatch({ type: 'search', search: functionalUpdate(u, view.search) ?? '' }),
    onColumnFiltersChange: (u: Updater<ColumnFiltersState>) =>
      dispatch({ type: 'filters', filters: fromColumnFilters(functionalUpdate(u, columnFilters)) }),
    onColumnVisibilityChange: (u: Updater<VisibilityState>) =>
      setColumnVisibility((prev: VisibilityState) => functionalUpdate(u, prev)),
    onRowSelectionChange: (u: Updater<RowSelectionState>) =>
      dispatch({
        type: 'select',
        selection: functionalUpdate(u, view.selection as RowSelectionState),
      }),
    globalFilterFn: 'includesString',
    enableMultiSort: false,
    enableRowSelection: selectable,
    manualSorting: manual,
    manualFiltering: manual,
  })

  // ── rows and pages: the table sorts and filters; the page is sliced here, so a client page that
  // a shrinking row count left empty clamps to the last page with rows ──
  const allRows = table.getRowModel().rows
  const size = manual ? serverPage.pageSize : pageSize
  const pageIndex = manual
    ? serverPage.pageIndex
    : dsDataTableClampPage(view.pageIndex, allRows.length, size)
  // Commit the clamped page, so a page that shrank away stays where it landed when rows return.
  if (!manual && pageIndex !== view.pageIndex)
    setView(
      (v) =>
        dsDataTableReduce(
          v,
          { type: 'clampPage', rowCount: allRows.length, pageSize: size },
          { server: false }
        ).state
    )
  const rows = manual ? allRows : allRows.slice(pageIndex * size, (pageIndex + 1) * size)
  const totalRows = manual
    ? (serverPage.totalRows ?? (serverPage.hasNextPage ? null : pageIndex * size + rows.length))
    : allRows.length
  const canPrev = pageIndex > 0
  const canNext = manual ? serverPage.hasNextPage : (pageIndex + 1) * size < allRows.length
  // Loading keeps the pager mounted, so its frame stays and focus has a home.
  const showPager = rows.length > 0 || (manual && pageIndex > 0) || status === 'loading'
  const pageRange = dsDataTablePageRange({
    pageIndex,
    pageSize: size,
    rowsOnPage: rows.length,
    totalRows,
  })

  const visibleColumns = table.getVisibleLeafColumns()
  const leafCount = visibleColumns.length + (selectable ? 1 : 0) + (rowActions ? 1 : 0)
  const filtersActive = view.search !== '' || Object.keys(view.filters).length > 0
  const loading = status === 'loading'
  // While loading, the controls that can start a load (pager, sort, select-all) stay focusable:
  // aria-disabled plus a no-op handler, never `disabled`, which would drop the focus of the control
  // the user just pressed to <body>. Even a boundary pager button is aria-disabled only while
  // loading (a host may move the page in the same render); once ready it is `disabled` again.
  const busy = loading || undefined
  const failed = status === 'error'

  // Client mode: every selected row that is still in the (filtered) data, on any page. Server mode:
  // the data is the current page, and the selection is cleared whenever the page changes.
  const selectedRows = selectable
    ? allRows.filter((r) => view.selection[r.id]).map((r) => r.original)
    : []
  const bulkActive = selectedRows.length > 0
  const liveText = bulkActive
    ? `${selectedRows.length} selected`
    : view.selectionCleared
      ? 'Selection cleared'
      : ''
  const allPage = rows.length > 0 && rows.every((r) => view.selection[r.id])
  const somePage = !allPage && rows.some((r) => view.selection[r.id])

  const select = (ids: readonly string[], on: boolean, origin: string) => {
    const next: Record<string, boolean> = { ...view.selection }
    for (const id of ids) {
      if (on) next[id] = true
      else delete next[id]
    }
    if (!bulkActive) selectionOrigin.current = origin
    dispatch({ type: 'select', selection: next })
  }

  const clearSelection = () => {
    const origin = selectionOrigin.current
    selectionOrigin.current = null
    dispatch({ type: 'clearSelection' })
    dsDataTableFocusTarget([
      origin && origin !== 'all' ? rowCheckboxes.current.get(origin) : null,
      selectAllRef.current,
    ])?.focus()
  }

  // The bulk bar goes inert whenever the selection empties: Clear selection, a confirmed delete,
  // a non-destructive action whose rows leave the data, a page change. If focus was inside it,
  // it would fall to body; send it where Clear selection sends it instead (the checkbox that
  // started the selection, else select-all, else the scroll region). A browser may already have
  // blurred the inert control to body, which is what `focusInBulk` remembers.
  useLayoutEffect(() => {
    if (bulkActive) return
    const bar = bulkRef.current
    const active = bar?.ownerDocument.activeElement ?? null
    const inside = bar !== null && active !== null && bar.contains(active)
    const dropped = focusInBulk.current && (active === null || active === bar?.ownerDocument.body)
    focusInBulk.current = false
    if (!inside && !dropped) return
    const origin = selectionOrigin.current
    selectionOrigin.current = null
    dsDataTableFocusTarget([
      origin && origin !== 'all' ? rowCheckboxes.current.get(origin) : null,
      selectAllRef.current,
      scrollRef.current,
    ])?.focus()
  }, [bulkActive])

  const onBulkBlur = (e: FocusEvent<HTMLDivElement>) => {
    const to = e.relatedTarget
    // Focus moved to another element, or the user blurred a live bar: no longer ours to restore.
    // A blur to nothing while the bar is inert is the browser dropping focus: keep the flag.
    if (to ? !e.currentTarget.contains(to) : bulkActive) focusInBulk.current = false
  }

  // Loading never reflows the columns: while ready, remember each header cell's width; while
  // loading, pin the columns at those widths with table-layout: fixed. Client-only (SSR renders the
  // declared `width`s), and undone the moment the table is ready again. It re-measures only when
  // the status, the visible columns or the row count change, not on every render.
  const columnKey = `${leafCount}:${visibleColumns.map((c) => c.id).join('|')}`
  const rowCount = data.length
  useLayoutEffect(() => {
    const el = tableRef.current
    if (!el) return
    const cols = [...el.querySelectorAll<HTMLElement>(':scope > colgroup > col')]
    const heads = [...(el.tHead?.rows[0]?.cells ?? [])]
    if (!loading) {
      el.style.tableLayout = ''
      for (const col of cols) col.style.width = col.dataset.width ?? ''
      // All zero means a hidden ancestor: keep the last real widths instead.
      const measured = dsDataTableReadyWidths(heads.map((th) => th.getBoundingClientRect().width))
      if (measured) readyWidths.current = measured
      return
    }
    const widths = readyWidths.current
    if (!widths || widths.length !== cols.length) return
    el.style.tableLayout = 'fixed'
    cols.forEach((col, i) => {
      col.style.width = `${widths[i]}px`
    })
  }, [loading, columnKey, rowCount])

  const confirmThen = (
    label: string,
    confirm: DsDataTableConfirm | undefined,
    count: number,
    run: () => void,
    returnTo: HTMLElement | null,
    nextRowId: string | null
  ) => {
    const next: PendingConfirm = {
      ...dsDataTableConfirmCopy(label, confirm, count),
      run,
      returnTo,
      nextRowId,
    }
    confirming.current = next
    setPending(next)
  }

  const facetColumns = columns.filter((c) => c.facet)
  const hideable = table.getAllLeafColumns().filter((c) => c.getCanHide())

  const renderState = (): ReactNode => {
    if (loading) {
      return Array.from({ length: size }, (_, i) => (
        <tr key={`skeleton-${i}`} className="ds-dt__row ds-dt__row--skeleton" aria-hidden="true">
          {Array.from({ length: leafCount }, (_, j) => (
            <td key={j} className="ds-dt__cell">
              <span className="ds-dt__skeleton" />
            </td>
          ))}
        </tr>
      ))
    }
    if (rows.length > 0) return null
    let body: ReactNode
    if (failed)
      body = (
        <div className="ds-dt__state-body" role="alert">
          <p className="ds-dt__state-title">Couldn&apos;t load rows.</p>
          {error ? (
            <button type="button" className="ds-dt__btn" onClick={error.onRetry}>
              Retry
            </button>
          ) : null}
        </div>
      )
    else if (manual && pageIndex > 0)
      body = (
        <div className="ds-dt__state-body">
          <p className="ds-dt__state-title">No rows</p>
        </div>
      )
    else if (filtersActive)
      body = (
        <div className="ds-dt__state-body">
          <p className="ds-dt__state-title">No results for these filters</p>
          <p className="ds-dt__state-text">Try a different search or clear the filters.</p>
          <button
            type="button"
            className="ds-dt__btn"
            onClick={() => dispatch({ type: 'clearFilters' })}
          >
            Clear filters
          </button>
        </div>
      )
    else
      body = (
        <div className="ds-dt__state-body">
          <p className="ds-dt__state-title">{empty?.title ?? 'No records yet'}</p>
          {empty?.description ? <p className="ds-dt__state-text">{empty.description}</p> : null}
          {empty?.action}
        </div>
      )
    return (
      <tr className="ds-dt__row ds-dt__row--state">
        <td colSpan={leafCount} className="ds-dt__state">
          {body}
        </td>
      </tr>
    )
  }

  const renderRow = (row: Row<Features, TData>, index: number) => {
    const name = getRowName(row.original)
    const actions = rowActions?.(row.original) ?? []
    const plain = actions.filter((a) => !a.destructive)
    const danger = actions.filter((a) => a.destructive)
    const selected = selectable && view.selection[row.id] === true
    return (
      <tr key={row.id} className="ds-dt__row" data-selected={selected ? 'true' : undefined}>
        {selectable ? (
          <td className="ds-dt__cell ds-dt__select">
            <Checkbox.Root
              ref={(el) => {
                if (el) rowCheckboxes.current.set(row.id, el)
                else rowCheckboxes.current.delete(row.id)
              }}
              className="ds-dt__checkbox"
              checked={selected}
              onCheckedChange={(v) => select([row.id], v === true, row.id)}
              aria-label={`Select ${name}`}
            >
              <Checkbox.Indicator className="ds-dt__checkbox-mark">
                <Check aria-hidden="true" />
              </Checkbox.Indicator>
            </Checkbox.Root>
          </td>
        ) : null}
        {row.getVisibleCells().map((cell) => {
          const col = columnById.get(cell.column.id)
          const content = col?.cell
            ? col.cell(row.original)
            : displayValue(cell.getValue() as DsDataTableValue)
          const className = cn('ds-dt__cell', col?.numeric && 'ds-dt__num')
          return col?.rowHeader ? (
            <th key={cell.id} scope="row" className={className}>
              {content}
            </th>
          ) : (
            <td key={cell.id} className={className}>
              {content}
            </td>
          )
        })}
        {rowActions ? (
          <td className="ds-dt__cell ds-dt__actions">
            {actions.length > 0 ? (
              <DropdownMenu.Root modal={false}>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    className="ds-dt__icon-btn"
                    aria-label={`Actions for ${name}`}
                    ref={(el) => {
                      if (el) actionTriggers.current.set(row.id, el)
                      else actionTriggers.current.delete(row.id)
                    }}
                  >
                    <Ellipsis aria-hidden="true" />
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal container={portal}>
                  <DropdownMenu.Content className="ds-dt__menu" align="end" sideOffset={4}>
                    {plain.map((a) => (
                      <DropdownMenu.Item
                        key={a.id}
                        className="ds-dt__menu-item"
                        onSelect={() => a.onSelect(row.original)}
                      >
                        {a.label}
                      </DropdownMenu.Item>
                    ))}
                    {plain.length > 0 && danger.length > 0 ? (
                      <DropdownMenu.Separator className="ds-dt__menu-sep" />
                    ) : null}
                    {danger.map((a) => (
                      <DropdownMenu.Item
                        key={a.id}
                        className="ds-dt__menu-item ds-dt__menu-item--danger"
                        onSelect={() =>
                          confirmThen(
                            a.label,
                            a.confirm,
                            1,
                            () => a.onSelect(row.original),
                            actionTriggers.current.get(row.id) ?? null,
                            (rows[index + 1] ?? rows[index - 1])?.id ?? null
                          )
                        }
                      >
                        {`${a.label}…`}
                      </DropdownMenu.Item>
                    ))}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            ) : null}
          </td>
        ) : null}
      </tr>
    )
  }

  const searchLabel = search ? (search.label ?? `Search ${caption}`) : ''
  // An empty or error-without-rows block stays in its td (inside the labelled region, the table
  // keeps its headers), but the modifier makes the scroller its size container so the CSS pins the
  // block to the scroller's visible width instead of centring it on the full table width.
  const stateBlock = !loading && rows.length === 0
  const body = renderState() ?? rows.map(renderRow)

  return (
    <div className="ds-dt" data-status={status}>
      <div className="ds-dt__bar">
        <div className="ds-dt__toolbar" inert={bulkActive || undefined}>
          {search ? (
            <div className="ds-dt__search">
              <label htmlFor={searchId} className="ds-sr-only">
                {searchLabel}
              </label>
              <Search className="ds-dt__search-icon" aria-hidden="true" />
              <input
                id={searchId}
                type="search"
                className="ds-dt__search-input"
                placeholder={search.placeholder ?? 'Search…'}
                value={view.search}
                onChange={(e) => table.setGlobalFilter(e.target.value)}
                autoComplete="off"
              />
            </div>
          ) : null}
          <div className="ds-dt__quiet">
            {facetColumns.map((col) => {
              const column = table.getColumn(col.id)
              if (!column) return null
              const selected = view.filters[col.id] ?? []
              const options = dsDataTableFacetOptions(
                col.id,
                col.facet?.options,
                column.getFacetedUniqueValues(),
                manual,
                loading
              )
              const label = col.facet?.label ?? col.header
              const setValues = (values: string[]) =>
                column.setFilterValue(values.length ? values : undefined)
              const n = selected.length
              return (
                <DropdownMenu.Root key={col.id} modal={false}>
                  <DropdownMenu.Trigger asChild>
                    <button
                      type="button"
                      className="ds-dt__btn"
                      data-active={n > 0 ? 'true' : undefined}
                      aria-label={
                        n > 0 ? `Filter by ${label}, ${n} selected` : `Filter by ${label}`
                      }
                    >
                      <span>{n > 0 ? `${label} · ${n}` : label}</span>
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal container={portal}>
                    <DropdownMenu.Content className="ds-dt__menu" align="start" sideOffset={4}>
                      <DropdownMenu.Label className="ds-dt__menu-label">{`Filter by ${label}`}</DropdownMenu.Label>
                      {options.map((o) => (
                        <DropdownMenu.CheckboxItem
                          key={o.value}
                          className="ds-dt__menu-item ds-dt__menu-check"
                          checked={selected.includes(o.value)}
                          onSelect={(e) => e.preventDefault()}
                          onCheckedChange={(on) =>
                            setValues(
                              on ? [...selected, o.value] : selected.filter((v) => v !== o.value)
                            )
                          }
                        >
                          <DropdownMenu.ItemIndicator className="ds-dt__menu-mark">
                            <Check aria-hidden="true" />
                          </DropdownMenu.ItemIndicator>
                          <span>{o.label}</span>
                          {o.count !== undefined ? (
                            <span className="ds-dt__menu-count">{o.count}</span>
                          ) : null}
                        </DropdownMenu.CheckboxItem>
                      ))}
                      {n > 0 ? (
                        <>
                          <DropdownMenu.Separator className="ds-dt__menu-sep" />
                          <DropdownMenu.Item
                            className="ds-dt__menu-item"
                            onSelect={() => setValues([])}
                          >
                            Clear filter
                          </DropdownMenu.Item>
                        </>
                      ) : null}
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              )
            })}
            {hideable.length > 0 ? (
              <DropdownMenu.Root modal={false}>
                <DropdownMenu.Trigger asChild>
                  <button type="button" className="ds-dt__btn">
                    <Columns3 aria-hidden="true" />
                    <span>View</span>
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal container={portal}>
                  <DropdownMenu.Content className="ds-dt__menu" align="end" sideOffset={4}>
                    <DropdownMenu.Label className="ds-dt__menu-label">
                      Show columns
                    </DropdownMenu.Label>
                    {hideable.map((column) => (
                      <DropdownMenu.CheckboxItem
                        key={column.id}
                        className="ds-dt__menu-item ds-dt__menu-check"
                        checked={column.getIsVisible()}
                        onSelect={(e) => e.preventDefault()}
                        onCheckedChange={(on) => column.toggleVisibility(on === true)}
                      >
                        <DropdownMenu.ItemIndicator className="ds-dt__menu-mark">
                          <Check aria-hidden="true" />
                        </DropdownMenu.ItemIndicator>
                        <span>{columnById.get(column.id)?.header ?? column.id}</span>
                      </DropdownMenu.CheckboxItem>
                    ))}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            ) : null}
          </div>
        </div>
        {selectable ? (
          <div
            ref={bulkRef}
            className="ds-dt__bulk"
            data-active={bulkActive ? 'true' : 'false'}
            inert={!bulkActive || undefined}
            onFocus={() => {
              focusInBulk.current = true
            }}
            onBlur={onBulkBlur}
          >
            <p className="ds-dt__bulk-count">{`${selectedRows.length} selected`}</p>
            <div className="ds-dt__bulk-actions">
              <button
                type="button"
                className="ds-dt__btn ds-dt__btn--quiet"
                onClick={clearSelection}
              >
                Clear selection
              </button>
              {bulkActions!.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className={cn('ds-dt__btn', a.destructive && 'ds-dt__btn--danger')}
                  onClick={(e) => {
                    const chosen = selectedRows
                    if (!a.destructive) return a.onSelect(chosen)
                    const ids = new Set(chosen.map((r) => getRowId(r)))
                    confirmThen(
                      a.label,
                      a.confirm,
                      chosen.length,
                      () => a.onSelect(chosen),
                      e.currentTarget,
                      rows.find((r) => !ids.has(r.id))?.id ?? null
                    )
                  }}
                >
                  {a.destructive ? `${a.label}…` : a.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
      {selectable ? (
        <div className="ds-sr-only" aria-live="polite" aria-atomic="true">
          {liveText}
        </div>
      ) : null}
      {failed && rows.length > 0 ? (
        <div className="ds-dt__alert" role="alert">
          <p>Couldn&apos;t load rows.</p>
          {error ? (
            <button type="button" className="ds-dt__btn" onClick={error.onRetry}>
              Retry
            </button>
          ) : null}
        </div>
      ) : null}
      <div
        ref={scrollRef}
        className={cn('ds-dt__scroll', stateBlock && 'ds-dt__scroll--state')}
        role="region"
        aria-label={regionLabel ?? caption}
        tabIndex={0}
      >
        <table ref={tableRef} className="ds-dt__table" aria-busy={loading || undefined}>
          <caption className={captionVisible ? 'ds-dt__caption' : 'ds-sr-only'}>{caption}</caption>
          <colgroup>
            {selectable ? <col className="ds-dt__col-select" /> : null}
            {visibleColumns.map((c) => {
              const width = columnById.get(c.id)?.width
              return <col key={c.id} data-width={width} style={width ? { width } : undefined} />
            })}
            {rowActions ? <col className="ds-dt__col-actions" /> : null}
          </colgroup>
          <thead>
            <tr className="ds-dt__head">
              {selectable ? (
                <th scope="col" className="ds-dt__th ds-dt__select">
                  <Checkbox.Root
                    ref={selectAllRef}
                    className="ds-dt__checkbox"
                    checked={allPage ? true : somePage ? 'indeterminate' : false}
                    disabled={rows.length === 0 && !loading}
                    aria-disabled={busy}
                    onCheckedChange={() => {
                      if (loading) return
                      select(
                        rows.map((r) => r.id),
                        !allPage,
                        'all'
                      )
                    }}
                    aria-label="Select all rows on this page"
                  >
                    <Checkbox.Indicator className="ds-dt__checkbox-mark">
                      {somePage ? <Minus aria-hidden="true" /> : <Check aria-hidden="true" />}
                    </Checkbox.Indicator>
                  </Checkbox.Root>
                </th>
              ) : null}
              {table.getHeaderGroups()[0]?.headers.map((header) => {
                const col = columnById.get(header.column.id)
                const canSort = header.column.getCanSort()
                const sorted = header.column.getIsSorted()
                const label = (
                  <>
                    {col?.header ?? header.column.id}
                    {col?.unit ? (
                      <>
                        {' '}
                        <span className="ds-dt__unit">{`(${col.unit})`}</span>
                      </>
                    ) : null}
                  </>
                )
                const Icon =
                  sorted === 'asc' ? ArrowUp : sorted === 'desc' ? ArrowDown : ChevronsUpDown
                return (
                  <th
                    key={header.id}
                    scope="col"
                    className={cn('ds-dt__th', col?.numeric && 'ds-dt__num')}
                    aria-sort={
                      canSort
                        ? sorted === 'asc'
                          ? 'ascending'
                          : sorted === 'desc'
                            ? 'descending'
                            : 'none'
                        : undefined
                    }
                  >
                    {canSort ? (
                      <button
                        type="button"
                        className="ds-dt__sort"
                        onClick={() => {
                          if (!loading) header.column.toggleSorting()
                        }}
                        aria-disabled={busy}
                      >
                        <span>{label}</span>
                        <Icon
                          className="ds-dt__sort-icon"
                          aria-hidden="true"
                          data-sorted={sorted || undefined}
                        />
                      </button>
                    ) : (
                      <span className="ds-dt__th-label">{label}</span>
                    )}
                  </th>
                )
              })}
              {rowActions ? (
                <th scope="col" className="ds-dt__th ds-dt__actions">
                  <span className="ds-sr-only">Actions</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>{body}</tbody>
        </table>
      </div>
      {showPager ? (
        <nav className="ds-dt__pager" aria-label={`Pagination for ${caption}`}>
          {/* Not a live region: the range is spoken only after a pagination action (below). A
              pending table states no count: the paragraph stays (the pager keeps its frame) but
              is empty while loading. */}
          <p className="ds-dt__range">
            {loading ? null : rows.length > 0 ? (
              <>
                <span aria-hidden="true">{pageRange.visible}</span>
                <span className="ds-sr-only">{pageRange.spoken}</span>
              </>
            ) : (
              pageRange.visible
            )}
          </p>
          <span className="ds-sr-only" aria-live="polite" aria-atomic="true">
            {announceRange && !loading && rows.length > 0 ? pageRange.spoken : ''}
          </span>
          <div className="ds-dt__pager-buttons">
            <button
              type="button"
              className="ds-dt__icon-btn"
              aria-label="Previous page"
              disabled={!canPrev && !loading}
              aria-disabled={busy}
              onClick={() => {
                if (!loading) dispatch({ type: 'page', pageIndex: pageIndex - 1 })
              }}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <button
              type="button"
              className="ds-dt__icon-btn"
              aria-label="Next page"
              disabled={!canNext && !loading}
              aria-disabled={busy}
              onClick={() => {
                if (!loading) dispatch({ type: 'page', pageIndex: pageIndex + 1 })
              }}
            >
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
        </nav>
      ) : null}
      <AlertDialog.Root open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialog.Portal container={portal}>
          <AlertDialog.Overlay className="ds-dt__dialog-overlay" />
          <AlertDialog.Content
            className="ds-dt__dialog"
            onCloseAutoFocus={(e) => {
              // Never body: the opener, else select-all, else the next row's actions, else the
              // region; each only if still in the document and not inside an inert subtree.
              const closed = confirming.current
              confirming.current = null
              e.preventDefault()
              dsDataTableFocusTarget([
                closed?.returnTo,
                selectAllRef.current,
                closed?.nextRowId ? actionTriggers.current.get(closed.nextRowId) : null,
                scrollRef.current,
              ])?.focus()
            }}
          >
            <AlertDialog.Title className="ds-dt__dialog-title">{pending?.title}</AlertDialog.Title>
            <AlertDialog.Description className="ds-dt__dialog-text">
              {pending?.description}
            </AlertDialog.Description>
            <div className="ds-dt__dialog-actions">
              <AlertDialog.Cancel className="ds-dt__btn">Cancel</AlertDialog.Cancel>
              <AlertDialog.Action
                className="ds-dt__btn ds-dt__btn--danger-fill"
                onClick={() => pending?.run()}
              >
                {pending?.confirmLabel}
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  )
}
