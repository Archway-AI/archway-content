/**
 * The DsDataTable state model: the pure part of DsDataTable.tsx, kept free of React and the DOM so
 * the unit suite (bare node --test, no DOM) can drive it. The component holds one view state and
 * routes every user change through `dsDataTableReduce`, so a combined change (Clear filters resets
 * search AND facets) is one transition with one query notification carrying the final state.
 *
 * Public from the barrel: the types DsDataTableQuery, DsDataTableConfirm and DsDataTableFacetOption,
 * and dsDataTablePageRange and dsDataTableConfirmCopy. Everything else here is internal and
 * reachable only through the unstable `@archwayai/docs-ui/data-table-model` subpath.
 */

export interface DsDataTableQuery {
  sorting: readonly { id: string; desc: boolean }[]
  search: string
  filters: Readonly<Record<string, readonly string[]>>
}

export interface DsDataTableViewState extends DsDataTableQuery {
  /** Client mode only; with `serverPage` the host owns the page index. */
  pageIndex: number
  selection: Readonly<Record<string, boolean>>
  /** Set when a non-empty selection was dropped, for the polite "Selection cleared". */
  selectionCleared: boolean
}

export type DsDataTableAction =
  | { type: 'sort'; sorting: readonly { id: string; desc: boolean }[] }
  | { type: 'search'; search: string }
  | { type: 'filters'; filters: Readonly<Record<string, readonly string[]>> }
  | { type: 'clearFilters' }
  | { type: 'page'; pageIndex: number }
  | { type: 'select'; selection: Readonly<Record<string, boolean>> }
  | { type: 'clearSelection' }
  /** The host's data changed: keep only selected ids still in it, so ghosts never return. */
  | { type: 'prune'; ids: ReadonlySet<string> }
  /** Client mode: commit the clamped page, so the page does not jump back when data grows. */
  | { type: 'clampPage'; rowCount: number; pageSize: number }

/** What the component must tell the host after a transition, in order. */
export type DsDataTableEffect =
  | { type: 'query'; query: DsDataTableQuery }
  | { type: 'page'; pageIndex: number }

const hasSelection = (s: Readonly<Record<string, boolean>>) => Object.values(s).some(Boolean)

function dropSelection(state: DsDataTableViewState): DsDataTableViewState {
  return hasSelection(state.selection) ? { ...state, selection: {}, selectionCleared: true } : state
}

function withoutEmpty(
  filters: Readonly<Record<string, readonly string[]>>
): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = {}
  for (const [id, values] of Object.entries(filters)) if (values.length > 0) out[id] = [...values]
  return out
}

function queryOf(state: DsDataTableViewState): DsDataTableQuery {
  return { sorting: state.sorting, search: state.search, filters: state.filters }
}

/**
 * Client mode: a search or facet change returns to page 1. Server mode: every query change (sort
 * included) clears the selection (rows on other pages must never drop silently out of a bulk
 * action), notifies the host ONCE with the final query, then asks for page 1.
 */
function changeQuery(
  state: DsDataTableViewState,
  patch: Partial<DsDataTableQuery>,
  server: boolean,
  resetClientPage: boolean
): { state: DsDataTableViewState; effects: DsDataTableEffect[] } {
  const next: DsDataTableViewState = { ...state, ...patch }
  if (!server) return { state: resetClientPage ? { ...next, pageIndex: 0 } : next, effects: [] }
  const cleared = dropSelection(next)
  return {
    state: cleared,
    effects: [
      { type: 'query', query: queryOf(cleared) },
      { type: 'page', pageIndex: 0 },
    ],
  }
}

export function dsDataTableReduce(
  state: DsDataTableViewState,
  action: DsDataTableAction,
  { server }: { server: boolean }
): { state: DsDataTableViewState; effects: DsDataTableEffect[] } {
  switch (action.type) {
    case 'sort':
      return changeQuery(state, { sorting: action.sorting.slice(0, 1) }, server, false)
    case 'search':
      return changeQuery(state, { search: action.search }, server, true)
    case 'filters':
      return changeQuery(state, { filters: withoutEmpty(action.filters) }, server, true)
    case 'clearFilters':
      return changeQuery(state, { search: '', filters: {} }, server, true)
    case 'page':
      if (!server) return { state: { ...state, pageIndex: action.pageIndex }, effects: [] }
      return {
        state: dropSelection(state),
        effects: [{ type: 'page', pageIndex: action.pageIndex }],
      }
    case 'select': {
      const was = hasSelection(state.selection)
      const now = hasSelection(action.selection)
      return {
        state: {
          ...state,
          selection: action.selection,
          selectionCleared: now ? false : was || state.selectionCleared,
        },
        effects: [],
      }
    }
    case 'clearSelection':
      return { state: dropSelection(state), effects: [] }
    case 'prune': {
      const ids = Object.keys(state.selection)
      const kept = ids.filter((id) => action.ids.has(id))
      if (kept.length === ids.length) return { state, effects: [] }
      if (!kept.some((id) => state.selection[id]))
        return { state: dropSelection(state), effects: [] }
      const selection: Record<string, boolean> = {}
      for (const id of kept) selection[id] = state.selection[id]
      return { state: { ...state, selection }, effects: [] }
    }
    case 'clampPage': {
      const pageIndex = dsDataTableClampPage(state.pageIndex, action.rowCount, action.pageSize)
      return { state: pageIndex === state.pageIndex ? state : { ...state, pageIndex }, effects: [] }
    }
  }
}

/** The last page that still has rows, so a shrinking row count never strands an empty page. */
export function dsDataTableClampPage(
  pageIndex: number,
  rowCount: number,
  pageSize: number
): number {
  const pageCount = Math.ceil(Math.max(0, rowCount) / Math.max(1, pageSize))
  return Math.max(0, Math.min(pageIndex, pageCount - 1))
}

/**
 * Header widths measured while ready, or null when they are not worth keeping: no cells, or every
 * width 0 (the table sits under a hidden ancestor, so freezing at 0 would collapse every column).
 */
export function dsDataTableReadyWidths(widths: readonly number[]): number[] | null {
  return widths.some((w) => w > 0) ? [...widths] : null
}

/**
 * The pager's range: an en dash when seen, "to" when spoken. `totalRows: null` means more rows may
 * follow. A page with no rows reads "No rows", never a range like "21–20 of 20".
 */
export function dsDataTablePageRange({
  pageIndex,
  pageSize,
  rowsOnPage,
  totalRows,
}: {
  pageIndex: number
  pageSize: number
  rowsOnPage: number
  totalRows: number | null
}): { visible: string; spoken: string } {
  if (rowsOnPage <= 0) return { visible: 'No rows', spoken: 'No rows' }
  const from = pageIndex * pageSize + 1
  const to = from + rowsOnPage - 1
  return totalRows === null
    ? { visible: `${from}–${to} · more available`, spoken: `Rows ${from} to ${to}, more available` }
    : { visible: `${from}–${to} of ${totalRows}`, spoken: `Rows ${from} to ${to} of ${totalRows}` }
}

/**
 * The copy for a destructive confirm. The caller supplies the noun's two forms and, optionally, the
 * verb (default: the action's label) and an org or context name; nothing else is hard-coded.
 */
export interface DsDataTableConfirm {
  /** e.g. `{ one: 'member', other: 'members' }`. */
  noun: { one: string; other: string }
  /** e.g. "Delete". Defaults to the action's label. */
  verb?: string
  /** e.g. the org name: "This removes the member from {context}. You can't undo this." */
  context?: string
  /**
   * The closing line. Undefined keeps the default "You can't undo this."; null omits it (for a
   * reversible verb such as Archive); a string replaces it, e.g. "You can restore it later."
   */
  consequence?: string | null
}

export function dsDataTableConfirmCopy(
  label: string,
  confirm: DsDataTableConfirm | undefined,
  count: number
): { title: string; description: string; confirmLabel: string } {
  const noun = confirm?.noun ?? { one: 'row', other: 'rows' }
  const verb = confirm?.verb ?? label
  const phrase = count === 1 ? `1 ${noun.one}` : `${count} ${noun.other}`
  const object = count === 1 ? `the ${noun.one}` : 'them'
  const removes = confirm?.context
    ? `This removes ${object} from ${confirm.context}.`
    : `This removes ${object}.`
  const consequence =
    confirm?.consequence === undefined ? "You can't undo this." : confirm.consequence
  return {
    title: `${verb} ${phrase}?`,
    description: consequence ? `${removes} ${consequence}` : removes,
    confirmLabel: `${verb} ${phrase}`,
  }
}

export interface DsDataTableFacetOption {
  value: string
  label: string
  /** Shown beside the option. In server mode only a host-supplied count is shown. */
  count?: number
}

/**
 * A facet's options. Client mode: the column's distinct values (null and undefined are skipped, not
 * offered as an option), counted by the value's string form so numeric facets count correctly.
 * Server mode: the table only sees one page, so the host must list the options and any counts.
 * While `loading`, every count is withheld (the options stay): a pending table states no count.
 */
export function dsDataTableFacetOptions(
  columnId: string,
  provided: readonly DsDataTableFacetOption[] | undefined,
  counts: ReadonlyMap<unknown, number>,
  server: boolean,
  loading = false
): DsDataTableFacetOption[] {
  const options = facetOptions(columnId, provided, counts, server)
  return loading ? options.map(({ value, label }) => ({ value, label })) : options
}

function facetOptions(
  columnId: string,
  provided: readonly DsDataTableFacetOption[] | undefined,
  counts: ReadonlyMap<unknown, number>,
  server: boolean
): DsDataTableFacetOption[] {
  if (server) {
    if (!provided)
      throw new Error(
        `DsDataTable: column "${columnId}" has a facet but no facet.options. With serverPage the ` +
          'table only sees the current page, so the host must supply facet.options (and counts, if any).'
      )
    return provided.map((o) => ({ ...o }))
  }
  const byValue = new Map<string, number>()
  for (const [key, n] of counts) {
    if (key === null || key === undefined) continue
    const value = String(key)
    byValue.set(value, (byValue.get(value) ?? 0) + n)
  }
  if (provided) return provided.map((o) => ({ ...o, count: o.count ?? byValue.get(o.value) ?? 0 }))
  return [...byValue]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .map(([value, count]) => ({ value, label: value, count }))
}

/** What the focus fallback needs from an element (an HTMLElement satisfies it). */
export interface DsDataTableFocusCandidate {
  isConnected: boolean
  closest: (selector: string) => unknown
  focus: () => void
  disabled?: boolean
}

/** The first candidate that is still in the document, not inside an [inert] subtree, not disabled. */
export function dsDataTableFocusTarget<T extends DsDataTableFocusCandidate>(
  candidates: readonly (T | null | undefined)[]
): T | null {
  for (const c of candidates)
    if (c && c.isConnected && !c.disabled && !c.closest('[inert]')) return c
  return null
}
