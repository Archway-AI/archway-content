'use client'

import { useCallback, useEffect, useRef } from 'react'

import {
  DS_SEARCH_CLICK_EVENT,
  DS_SEARCH_EVENT,
  newSignalId,
  type DsSearchEventDetail,
  type DsSearchSignalHandler,
} from './search-events.js'

export const SEARCH_SETTLE_MS = 800
const MIN_QUERY_LENGTH = 2

export function useSearchSignals(
  query: string,
  resultCount: number,
  ready: boolean,
  onSignal?: DsSearchSignalHandler,
  /**
   * The result count for a query, once the index has loaded. A query typed and
   * left before the index arrived (`ready` never true for it) is counted with
   * this when the dialog closes, so it is never dropped.
   */
  resolveCount?: (query: string) => Promise<number>
) {
  const settled = useRef<DsSearchEventDetail | null>(null)
  // The latest query typed while the index was still loading (cleared once it is ready).
  const unready = useRef<string | null>(null)
  const latest = useRef({ onSignal, resolveCount })
  useEffect(() => {
    latest.current = { onSignal, resolveCount }
  })
  const pending = useRef<{ query: string; resultCount: number } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const settle = useCallback((): DsSearchEventDetail | null => {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
    const next = pending.current
    pending.current = null
    if (
      next &&
      (settled.current?.query !== next.query || settled.current.resultCount !== next.resultCount)
    ) {
      settled.current = { searchId: newSignalId('srch'), ...next }
      onSignal?.({ type: DS_SEARCH_EVENT, detail: settled.current })
    }
    return settled.current
  }, [onSignal])

  useEffect(() => {
    const trimmed = query.trim()
    if (!ready || trimmed.length < MIN_QUERY_LENGTH) {
      pending.current = null
      unready.current = !ready && trimmed.length >= MIN_QUERY_LENGTH ? trimmed : null
      return
    }
    unready.current = null
    pending.current = { query: trimmed, resultCount }
    timer.current = setTimeout(settle, SEARCH_SETTLE_MS)
    return () => {
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
    }
  }, [query, resultCount, ready, settle])

  useEffect(() => () => void settle(), [settle])

  // Closed before the index arrived: count the query against the index as soon as it loads
  // (the same load the dialog started), then emit it once. A failed load emits nothing: the
  // result count would be invented.
  useEffect(
    () => () => {
      const query = unready.current
      const { onSignal: emit, resolveCount: count } = latest.current
      unready.current = null
      if (!query || !count) return
      count(query)
        .then((resultCount) => {
          emit?.({
            type: DS_SEARCH_EVENT,
            detail: { searchId: newSignalId('srch'), query, resultCount },
          })
        })
        .catch(() => {})
    },
    []
  )

  return useCallback(
    (choice: { url: string; contentId?: string; position: number }) => {
      const search = settle()
      if (!search) return
      onSignal?.({
        type: DS_SEARCH_CLICK_EVENT,
        detail: {
          searchId: search.searchId,
          query: search.query,
          ...choice,
        },
      })
    },
    [settle, onSignal]
  )
}
