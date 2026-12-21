'use client'

import { useRef } from 'react'
import { DsIcon } from './DsIcon.js'
import { prefetchDsSearchDialog, useDsSearch } from './DsSearchProvider.js'

export interface HelpSearchFieldProps {
  /** Visible label inside the field-shaped trigger. */
  placeholder?: string
  /** Screen-reader text announcing the keyboard shortcut when one is registered. */
  shortcutLabel?: string
  className?: string
}

/**
 * A field-shaped button that opens the shared DsSearchProvider dialog, so it
 * shares the ⌘K shortcut, focus return and single focus trap with every other
 * DsSearchTrigger. Must render inside a DsSearchProvider.
 */
export function HelpSearchField({
  placeholder = 'Search help articles',
  shortcutLabel = '(Ctrl+K or Cmd+K)',
  className,
}: HelpSearchFieldProps) {
  const { enabled, open, openSearch, shortcut } = useDsSearch()
  const triggerRef = useRef<HTMLButtonElement>(null)

  return (
    <button
      ref={triggerRef}
      type="button"
      className={className ? `ds-help-search ${className}` : 'ds-help-search'}
      data-ds-search-trigger=""
      disabled={!enabled}
      onMouseEnter={prefetchDsSearchDialog}
      onFocus={prefetchDsSearchDialog}
      onClick={() => openSearch(triggerRef)}
      aria-haspopup="dialog"
      aria-expanded={open}
    >
      <DsIcon concept="search" size="sm" className="ds-help-search__glyph" />
      <span className="ds-help-search__label">{placeholder}</span>
      {shortcut ? (
        <>
          <kbd className="ds-help-search__kbd" aria-hidden="true">
            ⌘K
          </kbd>
          <span className="ds-sr-only">{shortcutLabel}</span>
        </>
      ) : null}
    </button>
  )
}
