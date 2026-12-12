'use client'
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { useRouter } from 'next/navigation.js'
import { SearchIcon } from 'lucide-react'
import { cn } from './utils.js'
import { useDsTheme } from './DsThemeProvider.js'
import {
  groupMatches,
  highlightTerms,
  searchDocs,
  type SearchDoc as DsSearchDoc,
  type SearchMatch as DsSearchMatch,
} from '@archwayai/cms-core/search'
import { useSearchSignals } from './useSearchSignals.js'
import { DS_SEARCH_COPY, type DsSearchCopy } from './search-copy.js'
/** The grouped matches the list shows for `query`: one rule for the list and for the count. */
function groupedMatches(
  index: DsSearchDoc[],
  query: string,
  groupConfig?: import('@archwayai/cms-core/search').SearchGroupConfig
) {
  const results = searchDocs(index, query)
  return groupMatches(
    results,
    groupConfig ?? {
      order: Array.from(new Set(results.map((result) => result.doc.group))),
      labels: {},
    }
  )
}

export function DsSearchDialogBody({
  open,
  peekIndex,
  onSignal,
  inputRef,
  groupConfig,
  loadIndex,
  onClose,
  onReload,
  copy,
}: {
  copy?: Partial<DsSearchCopy>
  onSignal?: import('./search-events.js').DsSearchSignalHandler
  peekIndex?: () => DsSearchDoc[] | null
  onReload?: () => void
  open: boolean
  groupConfig?: import('@archwayai/cms-core/search').SearchGroupConfig
  loadIndex?: () => Promise<DsSearchDoc[]>
  inputRef: RefObject<HTMLInputElement | null>
  onClose: () => void
}) {
  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open, inputRef])
  const router = useRouter()
  const { hrefFor } = useDsTheme()
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)

  const [index, setIndex] = useState<DsSearchDoc[] | null>(() => peekIndex?.() ?? null)
  const [loadFailed, setLoadFailed] = useState(false)
  // The load THIS dialog started. The late count (resolveCount) awaits exactly this promise,
  // never a second `loadIndex()`: a host's loader may not be cached, and a failed load must
  // report nothing and refetch nothing.
  const loadPromise = useRef<Promise<DsSearchDoc[]> | null>(null)
  const listId = useId()
  const statusId = useId()

  useEffect(() => {
    if (!open || index) return
    let cancelled = false
    const load = Promise.resolve().then(() => {
      if (!cancelled) setLoadFailed(false)
      return loadIndex?.() ?? []
    })
    loadPromise.current = load
    load
      .then((loaded) => {
        if (!cancelled) setIndex(loaded)
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [index, loadIndex, open])

  const groups = useMemo(
    () => (index ? groupedMatches(index, query, groupConfig) : []),
    [index, query, groupConfig]
  )
  const flat = useMemo(() => groups.flatMap((g) => g.matches), [groups])
  // A query left before the index arrived is counted by the same rule as the list.
  const resolveCount = useMemo(
    () =>
      loadIndex
        ? async (q: string) => {
            // Await the dialog's own load: a failure (before or after close) rejects it, so
            // nothing is reported and nothing is refetched.
            if (!loadPromise.current) throw new Error('no search index load started')
            return groupedMatches(await loadPromise.current, q, groupConfig).reduce(
              (n, g) => n + g.matches.length,
              0
            )
          }
        : undefined,
    [loadIndex, groupConfig]
  )
  const recordChoice = useSearchSignals(query, flat.length, index !== null, onSignal, resolveCount)

  function navigate(url: string) {
    onClose()
    router.push(hrefFor(url))
  }

  function choose(match: DsSearchMatch, handled = false) {
    recordChoice({
      url: match.doc.url,
      contentId: match.doc.contentId,
      position: flat.indexOf(match) + 1,
    })
    if (handled) onClose()
    else navigate(match.doc.url)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (flat.length === 0 && event.key !== 'Escape') return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((i) => (i + 1) % flat.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((i) => (i - 1 + flat.length) % flat.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const match = flat[activeIndex]
      if (match) choose(match)
    }
  }

  const activeMatch = flat[activeIndex]
  const activeOptionId = activeMatch ? `ds-search-option-${activeMatch.doc.id}` : undefined
  const trimmedQuery = query.trim()

  return (
    <>
      <div className="ds-u-13 ds-u-28 ds-u-29 ds-u-30 ds-u-21 ds-u-31">
        <SearchIcon className="ds-u-32 ds-u-33 ds-u-34 ds-u-35" aria-hidden="true" />
        <input
          data-ds-no-ring=""
          ref={inputRef}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setActiveIndex(0)
          }}
          onKeyDown={handleKeyDown}
          role="combobox"
          aria-expanded={true}
          aria-controls={listId}
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={copy?.placeholder ?? DS_SEARCH_COPY.placeholder}
          className={cn(
            'ds-u-36 ds-u-1 ds-u-37 ds-u-38 ds-u-23',

            'ds-u-39 ds-u-25'
          )}
        />
        <kbd
          className={cn(
            'ds-u-40 ds-u-34 ds-u-41 ds-u-20 ds-u-21 ds-u-42 ds-u-43',
            'ds-u-44 ds-u-45 ds-u-35 ds-u-46'
          )}
        >
          Esc
        </kbd>
      </div>

      <div
        id={listId}
        role="listbox"
        aria-label="Search results"
        className="ds-u-47 ds-u-48 ds-u-49"
      >
        {loadFailed ? (
          <div className="ds-search-feedback" role="alert">
            <p>Search could not load.</p>
            <button type="button" className="ds-search-feedback__cancel" onClick={onClose}>
              Cancel
            </button>
            {onReload ? (
              <button type="button" className="ds-search-feedback__reload" onClick={onReload}>
                Reload page
              </button>
            ) : null}
          </div>
        ) : trimmedQuery === '' ? (
          <DsSearchEmptyState text={copy?.emptyState ?? DS_SEARCH_COPY.emptyState} />
        ) : !index ? (
          <p className="ds-u-50 ds-u-51 ds-u-52 ds-u-53 ds-u-54">Loading…</p>
        ) : flat.length === 0 ? (
          <DsSearchNoResults query={trimmedQuery} />
        ) : (
          groups.map((group) => (
            <div key={group.group} role="group" aria-labelledby={`ds-search-group-${group.group}`}>
              <div
                id={`ds-search-group-${group.group}`}
                className={cn('ds-u-55 ds-u-56 ds-u-57 ds-u-44 ds-u-58', 'ds-u-59 ds-u-60 ds-u-54')}
              >
                {group.groupLabel}
              </div>
              {group.matches.map((match) => {
                const flatIndex = flat.indexOf(match)
                const isActive = flatIndex === activeIndex
                return (
                  <DsSearchResultRow
                    key={match.doc.id}
                    match={match}
                    href={hrefFor(match.doc.url)}
                    isActive={isActive}
                    onHover={() => setActiveIndex(flatIndex)}
                    onSelect={(handled) => choose(match, handled)}
                  />
                )
              })}
            </div>
          ))
        )}
      </div>

      <div id={statusId} role="status" aria-live="polite" className="ds-u-27">
        {index && trimmedQuery !== ''
          ? `${flat.length} result${flat.length === 1 ? '' : 's'} found`
          : ''}
      </div>

      <div
        className={cn(
          'ds-u-13 ds-u-28 ds-u-61 ds-u-62 ds-u-21 ds-u-31 ds-u-63',
          'ds-u-44 ds-u-45 ds-u-35'
        )}
      >
        <span className="ds-u-64 ds-u-28 ds-u-65">
          <DsKeyHint>↑</DsKeyHint>
          <DsKeyHint>↓</DsKeyHint> navigate
        </span>
        <span className="ds-u-64 ds-u-28 ds-u-65">
          <DsKeyHint>Enter</DsKeyHint> open
        </span>
        <span className="ds-u-64 ds-u-28 ds-u-65">
          <DsKeyHint>Esc</DsKeyHint> close
        </span>
      </div>
    </>
  )
}

function DsKeyHint({ children }: { children: React.ReactNode }) {
  return <kbd className="ds-u-41 ds-u-20 ds-u-21 ds-u-66 ds-u-67 ds-u-43">{children}</kbd>
}

function DsSearchEmptyState({ text }: { text: string }) {
  return (
    <div className="ds-u-50 ds-u-68 ds-u-52 ds-u-53 ds-u-54">
      <p>{text}</p>
      <p className="ds-u-69 ds-u-70 ds-u-54">Start typing to see results.</p>
    </div>
  )
}

function DsSearchNoResults({ query }: { query: string }) {
  return (
    <div className="ds-u-50 ds-u-68 ds-u-52 ds-u-53 ds-u-54">
      No results for <span className="ds-u-71 ds-u-23">&ldquo;{query}&rdquo;</span>.
    </div>
  )
}

function DsSearchResultRow({
  match,
  href,
  isActive,
  onHover,
  onSelect,
}: {
  match: DsSearchMatch
  href: string
  isActive: boolean
  onHover: () => void

  onSelect: (handled: boolean) => void
}) {
  const titleParts = match.field === 'title' ? highlightTerms(match.doc.title, match.terms) : null

  return (
    <a
      id={`ds-search-option-${match.doc.id}`}
      role="option"
      aria-selected={isActive}
      href={href}
      onMouseEnter={onHover}
      onClick={(event) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return
        event.preventDefault()
        onSelect(false)
      }}
      className={cn(
        'ds-u-72 ds-u-73 ds-u-41 ds-u-55 ds-u-63 ds-u-74',
        isActive ? 'ds-u-75' : 'ds-u-76'
      )}
    >
      <div className="ds-u-77 ds-u-53 ds-u-71 ds-u-23">
        {titleParts ? <DsSnippet parts={titleParts} /> : match.doc.title}
      </div>
      <div className="ds-u-78 ds-u-79 ds-u-70 ds-u-54">
        {match.field === 'title' ? match.doc.description : <DsSnippet parts={match.snippet} />}
      </div>
    </a>
  )
}

function DsSnippet({ parts }: { parts: { text: string; highlight: boolean }[] }) {
  return (
    <>
      {parts.map((part, i) =>
        part.highlight ? (
          <mark key={i} className="ds-u-80 ds-u-75 ds-u-81 ds-u-23">
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        )
      )}
    </>
  )
}
