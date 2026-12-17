'use client'

import { useRef } from 'react'
import { SearchIcon } from 'lucide-react'
import { cn } from './utils.js'
import { prefetchDsSearchDialog, useDsSearch } from './DsSearchProvider.js'

export interface DsSearchTriggerProps {
  className?: string

  variant?: 'compact' | 'full'
}

export function DsSearchTrigger({ className, variant = 'compact' }: DsSearchTriggerProps) {
  const { enabled, open, openSearch, shortcut } = useDsSearch()
  const triggerRef = useRef<HTMLButtonElement>(null)

  return (
    <button
      ref={triggerRef}
      type="button"
      data-ds-search-trigger=""
      disabled={!enabled}
      onMouseEnter={prefetchDsSearchDialog}
      onFocus={prefetchDsSearchDialog}
      onClick={() => openSearch(triggerRef)}
      aria-label="Search"
      aria-haspopup="dialog"
      aria-expanded={open}
      className={cn(
        'ds-u-64 ds-u-28 ds-u-29 ds-u-41 ds-u-20 ds-u-21',
        'ds-u-22 ds-u-50 ds-u-82 ds-u-53 ds-u-54',
        'ds-u-83 ds-u-76 ds-u-84',
        'ds-u-85 ds-u-86 ds-u-87 ds-u-88',
        className
      )}
    >
      <SearchIcon className="ds-u-32 ds-u-33" aria-hidden="true" />
      <span
        className={
          variant === 'full' ? 'ds-search-label' : 'ds-search-label ds-search-label--compact'
        }
      >
        Search
      </span>
      {shortcut ? (
        <>
          <kbd
            className={cn(
              'ds-u-89 ds-u-28 ds-u-90 ds-u-41 ds-u-20 ds-u-21',
              'ds-u-66 ds-u-42 ds-u-43 ds-u-44 ds-u-45',
              variant === 'full' ? 'ds-u-92 ds-u-64' : 'ds-u-40 ds-u-93',

              'ds-u-54'
            )}
          >
            <span aria-hidden="true">⌘K</span>
          </kbd>
          <span className="ds-u-27">(Ctrl+K or Cmd+K)</span>
        </>
      ) : null}
    </button>
  )
}
