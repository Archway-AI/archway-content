'use client'

import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { cn } from './utils.js'
import { useDsPortalContainer } from './DsPortalContainer.js'
import {
  ensureSearchDialogBodyLoaded,
  getSearchDialogBodySnapshot,
  getServerSearchDialogBodySnapshot,
  subscribeSearchDialogBody,
} from './searchBodyLoader.js'
import type { SearchDoc as DsSearchDoc } from '@archwayai/cms-core/search'

import { DS_SEARCH_COPY, type DsSearchCopy } from './search-copy.js'

function SearchBodyFeedback({
  failed = false,
  onClose,
  onReload,
}: {
  onReload?: () => void
  failed?: boolean
  onClose: () => void
}) {
  return (
    <div className="ds-search-feedback">
      <p role={failed ? 'alert' : 'status'} aria-live={failed ? 'assertive' : 'polite'}>
        {failed ? 'Search couldn’t load. Reload this page to try again.' : 'Loading search…'}
      </p>
      <button type="button" className="ds-search-feedback__cancel" onClick={onClose}>
        Cancel search
      </button>
      {failed && onReload ? (
        <button type="button" className="ds-search-feedback__reload" onClick={onReload}>
          Reload page
        </button>
      ) : null}
    </div>
  )
}

export interface DsSearchDialogProps {
  copy?: Partial<DsSearchCopy>
  onReload?: () => void
  peekIndex?: () => DsSearchDoc[] | null
  onSignal?: import('./search-events.js').DsSearchSignalHandler
  groups?: import('@archwayai/cms-core/search').SearchGroupConfig
  loadIndex?: () => Promise<DsSearchDoc[]>
  open: boolean
  onOpenChange: (open: boolean) => void

  triggerRef?: RefObject<HTMLElement | null>
}

function isSafelyFocusable(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false
  if (el.getClientRects().length === 0) return false
  if (el.closest('[aria-hidden="true"]')) return false
  return true
}

const RESTORE_FRAMES = 3

function restoreFocus(
  target: HTMLElement | null,
  scope: ParentNode,

  generations: { current: number }
) {
  const generation = ++generations.current
  let frames = 0
  const focusUnowned = () =>
    document.activeElement === null || document.activeElement === document.body
  const attempt = () => {
    if (generation !== generations.current || !focusUnowned()) return
    const connected = target?.isConnected ?? false
    if (isSafelyFocusable(target)) {
      target.focus({ preventScroll: true })
      return
    }
    if (connected && frames++ < RESTORE_FRAMES) {
      requestAnimationFrame(attempt)
      return
    }
    const fallback = Array.from(
      scope.querySelectorAll<HTMLElement>('[data-ds-search-trigger]')
    ).find(isSafelyFocusable)
    fallback?.focus({ preventScroll: true })
  }
  attempt()
}

export function DsSearchDialog({
  open,
  onOpenChange,
  triggerRef,
  loadIndex,
  onSignal,
  groups,
  peekIndex,
  onReload,
  copy,
}: DsSearchDialogProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const container = useDsPortalContainer()
  const restoreGenerations = useRef(0)
  const bodyState = useSyncExternalStore(
    subscribeSearchDialogBody,
    getSearchDialogBodySnapshot,
    getServerSearchDialogBodySnapshot
  )

  useEffect(() => {
    if (open) {
      void ensureSearchDialogBodyLoaded({ retry: true })
    }
  }, [open])

  const LoadedSearchBody = bodyState.Component

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal container={container}>
        <DialogPrimitive.Overlay
          className={cn('ds-u-3 ds-u-4 ds-u-5 ds-u-6', 'ds-u-7 ds-u-8', 'ds-u-9 ds-u-10')}
        />
        <DialogPrimitive.Content
          onOpenAutoFocus={(event) => {
            if (inputRef.current) {
              event.preventDefault()
              inputRef.current.focus()
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()

            const scope = container?.closest('[data-ds-root]') ?? document
            restoreFocus(triggerRef?.current ?? null, scope, restoreGenerations)
          }}
          className={cn(
            'ds-u-3 ds-u-11 ds-u-12 ds-u-5 ds-u-13 ds-u-14 ds-u-15 ds-u-16 ds-u-17',
            'ds-u-18 ds-u-19 ds-u-20 ds-u-21',
            'ds-u-22 ds-u-23 ds-u-24 ds-u-25',
            'ds-u-7 ds-u-8 ds-u-26',
            'ds-u-9 ds-u-10'
          )}
        >
          <DialogPrimitive.Title className="ds-u-27">Search</DialogPrimitive.Title>
          <DialogPrimitive.Description className="ds-u-27">
            {copy?.description ?? DS_SEARCH_COPY.description}
          </DialogPrimitive.Description>

          {LoadedSearchBody ? (
            <LoadedSearchBody
              copy={copy}
              open={open}
              peekIndex={peekIndex}
              onReload={onReload}
              groupConfig={groups}
              onSignal={onSignal}
              loadIndex={loadIndex}
              inputRef={inputRef}
              onClose={() => onOpenChange(false)}
            />
          ) : (
            <SearchBodyFeedback
              failed={bodyState.status === 'error'}
              onClose={() => onOpenChange(false)}
              onReload={onReload}
            />
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
