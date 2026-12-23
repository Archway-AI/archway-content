'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { useDsPortalContainer } from './DsPortalContainer.js'
import { useDsPortalScope } from './useDsPortalScope.js'
import { ensureSearchDialogBodyLoaded } from './searchBodyLoader.js'
import type { DsSearchDialogProps } from './DsSearchDialog.js'

type DialogComponent = ComponentType<DsSearchDialogProps>
type DialogLoaderState =
  | { status: 'idle'; Component: null }
  | { status: 'loading'; Component: null }
  | { status: 'ready'; Component: DialogComponent }
  | { status: 'error'; Component: null }

const IDLE_STATE: DialogLoaderState = { status: 'idle', Component: null }
let dialogState: DialogLoaderState = IDLE_STATE
let dialogPromise: Promise<void> | null = null
const loaderListeners = /* @__PURE__ */ new Set<() => void>()

function emitLoaderState() {
  for (const listener of [...loaderListeners]) listener()
}

function ensureSearchDialogLoaded({ retry = false }: { retry?: boolean } = {}): void {
  const bodyLoad = ensureSearchDialogBodyLoaded({ retry })
  if (dialogState.status === 'ready' || dialogPromise) {
    return
  }
  if (dialogState.status === 'error' && !retry) {
    return
  }
  dialogState = { status: 'loading', Component: null }
  emitLoaderState()
  dialogPromise = Promise.all([import('./DsSearchDialog.js'), bodyLoad])
    .then(([mod]) => {
      dialogState = { status: 'ready', Component: mod.DsSearchDialog }
    })
    .catch(() => {
      dialogState = { status: 'error', Component: null }
    })
    .finally(() => {
      dialogPromise = null
      emitLoaderState()
    })
}

function subscribeLoader(listener: () => void): () => void {
  loaderListeners.add(listener)
  return () => {
    loaderListeners.delete(listener)
  }
}

function getLoaderSnapshot(): DialogLoaderState {
  return dialogState
}

function getServerLoaderSnapshot(): DialogLoaderState {
  return IDLE_STATE
}

export function prefetchDsSearchDialog(): void {
  ensureSearchDialogLoaded()
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
const NON_INERT_TAGS = /* @__PURE__ */ new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'LINK', 'META'])

function isSafelyFocusable(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false
  if (el.getClientRects().length === 0) return false
  if (el.closest('[aria-hidden="true"], [inert]')) return false
  return true
}

function restorePendingFocus(target: HTMLElement | null, scope: ParentNode): void {
  const focusTarget = () => {
    if (isSafelyFocusable(target)) {
      target.focus({ preventScroll: true })
      return true
    }
    const fallback = Array.from(
      scope.querySelectorAll<HTMLElement>('[data-ds-search-trigger]')
    ).find(isSafelyFocusable)
    if (fallback) {
      fallback.focus({ preventScroll: true })
      return true
    }
    return false
  }
  focusTarget()
  requestAnimationFrame(() => {
    const active = document.activeElement
    if (
      active === null ||
      active === document.body ||
      (target && active !== target && !active.closest('[role="dialog"]'))
    ) {
      focusTarget()
    }
  })
}

function SearchPendingDialog({
  failed,
  onClose,
  onReload,
}: {
  failed: boolean
  onClose: () => void
  onReload?: () => void
}) {
  const container = useDsPortalContainer()
  const scope = useDsPortalScope(container)
  const portalTarget = scope.container ?? (typeof document !== 'undefined' ? document.body : null)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useIsomorphicLayoutEffect(() => {
    const wrapper = wrapperRef.current
    const dialog = dialogRef.current
    if (!wrapper || !dialog) return

    // Mark background siblings inert and aria-hidden up to document.body,
    // including any open mobile drawer sibling inside the same portal root.
    const saved: Array<{ el: HTMLElement; inert: boolean; ariaHidden: string | null }> = []
    let cursor: HTMLElement | null = wrapper
    while (cursor && cursor !== document.body) {
      const parent: HTMLElement | null = cursor.parentElement
      if (!parent) break
      for (const child of Array.from(parent.children)) {
        if (
          child === cursor ||
          !(child instanceof HTMLElement) ||
          NON_INERT_TAGS.has(child.tagName) ||
          child.hasAttribute('data-ds-search-pending')
        ) {
          continue
        }
        saved.push({
          el: child,
          inert: child.inert,
          ariaHidden: child.getAttribute('aria-hidden'),
        })
        child.inert = true
        child.setAttribute('aria-hidden', 'true')
      }
      cursor = parent
    }

    function focusInitial() {
      const target = cancelRef.current ?? dialogRef.current
      target?.focus({ preventScroll: true })
    }

    function onFocusIn(event: FocusEvent) {
      const activeDialog = dialogRef.current
      if (!activeDialog) return
      const target = event.target
      if (target instanceof Node && activeDialog.contains(target)) {
        // Prevent an underlying FocusScope (such as DsMobileNavDrawer) from pulling focus back.
        event.stopImmediatePropagation()
        return
      }
      event.stopPropagation()
      focusInitial()
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        onClose()
        return
      }
      if (event.key === 'Tab') {
        const activeDialog = dialogRef.current
        if (!activeDialog) return
        event.preventDefault()
        event.stopImmediatePropagation()
        const focusables = Array.from(
          activeDialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        )
        if (focusables.length === 0) {
          activeDialog.focus({ preventScroll: true })
          return
        }
        const currentIndex = focusables.indexOf(document.activeElement as HTMLElement)
        const nextIndex = event.shiftKey
          ? currentIndex <= 0
            ? focusables.length - 1
            : currentIndex - 1
          : currentIndex === -1 || currentIndex >= focusables.length - 1
            ? 0
            : currentIndex + 1
        focusables[nextIndex]?.focus({ preventScroll: true })
      }
    }

    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('keydown', onKeyDown, true)
    focusInitial()

    return () => {
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('keydown', onKeyDown, true)
      for (const entry of saved) {
        entry.el.inert = entry.inert
        if (entry.ariaHidden === null) entry.el.removeAttribute('aria-hidden')
        else entry.el.setAttribute('aria-hidden', entry.ariaHidden)
      }
    }
  }, [onClose])

  if (!portalTarget) return null

  return createPortal(
    <div ref={wrapperRef} data-ds-search-pending="">
      <div
        data-ds-search-pending=""
        style={{ pointerEvents: 'auto' }}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          onClose()
        }}
        className="ds-u-3 ds-u-4 ds-u-5 ds-u-6 ds-u-7 ds-u-8 ds-u-9 ds-u-10"
      />
      <div
        ref={dialogRef}
        tabIndex={-1}
        data-ds-search-pending=""
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        style={{ pointerEvents: 'auto' }}
        onPointerDown={(event) => event.stopPropagation()}
        className="ds-u-3 ds-u-11 ds-u-12 ds-u-5 ds-u-13 ds-u-14 ds-u-15 ds-u-16 ds-u-17 ds-u-18 ds-u-19 ds-u-20 ds-u-21 ds-u-22 ds-u-23 ds-u-24 ds-u-25 ds-u-7 ds-u-8 ds-u-26 ds-u-9 ds-u-10"
      >
        <div className="ds-search-feedback">
          <p role={failed ? 'alert' : 'status'} aria-live={failed ? 'assertive' : 'polite'}>
            {failed ? 'Search couldn’t load. Reload this page to try again.' : 'Loading search…'}
          </p>
          <button
            ref={cancelRef}
            type="button"
            className="ds-search-feedback__cancel"
            onClick={(event) => {
              event.stopPropagation()
              onClose()
            }}
          >
            Cancel search
          </button>
          {failed && onReload ? (
            <button
              type="button"
              className="ds-search-feedback__reload"
              onClick={(event) => {
                event.stopPropagation()
                onReload()
              }}
            >
              Reload page
            </button>
          ) : null}
        </div>
      </div>
    </div>,
    portalTarget
  )
}

interface DsSearchContextValue {
  open: boolean
  enabled: boolean
  openSearch: (triggerRef: RefObject<HTMLElement | null>) => void

  shortcut: DsSearchShortcut
}

export type DsSearchShortcut = 'mod+k' | false

type SearchLoader = () => Promise<import('@archwayai/cms-core/search').SearchDoc[]>
interface SearchConfig {
  copy?: Partial<import('./search-copy.js').DsSearchCopy>
  onReload?: () => void
  peekIndex?: () => import('@archwayai/cms-core/search').SearchDoc[] | null
  onSignal?: import('./search-events.js').DsSearchSignalHandler
  loadIndex: SearchLoader
  groups?: import('@archwayai/cms-core/search').SearchGroupConfig
}
const DsSearchConfig = /* @__PURE__ */ createContext<SearchConfig | undefined>(undefined)
export function DsSearchConfigProvider({
  children,
  loadIndex,
  groups,
  onSignal,
  onReload,
  peekIndex,
  copy,
}: {
  copy?: SearchConfig['copy']
  onReload?: SearchConfig['onReload']
  peekIndex?: SearchConfig['peekIndex']
  children: ReactNode
  loadIndex: SearchLoader
  groups?: SearchConfig['groups']
  onSignal?: SearchConfig['onSignal']
}) {
  return (
    <DsSearchConfig.Provider value={{ loadIndex, groups, onSignal, peekIndex, onReload, copy }}>
      {children}
    </DsSearchConfig.Provider>
  )
}

const DsSearchContext = /* @__PURE__ */ createContext<DsSearchContextValue | null>(null)

export function DsSearchProvider({
  children,
  loadIndex: loader,
  shortcut = 'mod+k',
  copy,
}: {
  copy?: SearchConfig['copy']
  children: ReactNode
  loadIndex?: () => Promise<import('@archwayai/cms-core/search').SearchDoc[]>
  shortcut?: DsSearchShortcut
}) {
  const configuredLoader = useContext(DsSearchConfig)
  const loadIndex = loader ?? configuredLoader?.loadIndex
  const enabled = Boolean(loadIndex)
  const container = useDsPortalContainer()
  const portalScope = useDsPortalScope(container)
  const loaderState = useSyncExternalStore(
    subscribeLoader,
    getLoaderSnapshot,
    getServerLoaderSnapshot
  )
  const [open, setOpen] = useState(false)
  const [hasOpened, setHasOpened] = useState(false)

  const [activeTrigger, setActiveTrigger] = useState<RefObject<HTMLElement | null> | null>(null)
  const activeTriggerRef = useRef<RefObject<HTMLElement | null> | null>(null)

  const closePending = useCallback(() => {
    setOpen(false)
    const scopeEl =
      portalScope.container instanceof Element
        ? portalScope.container.closest('[data-ds-root]')
        : null
    restorePendingFocus(activeTriggerRef.current?.current ?? null, scopeEl ?? document)
  }, [portalScope.container])

  useEffect(() => {
    if (!enabled || shortcut === false) return
    function onKeyDown(event: KeyboardEvent) {
      const isMod = event.metaKey || event.ctrlKey
      if (isMod && event.key.toLowerCase() === 'k') {
        event.preventDefault()

        if (!open) {
          const focused = document.activeElement
          const trigger = {
            current: focused instanceof HTMLElement && focused !== document.body ? focused : null,
          }
          activeTriggerRef.current = trigger
          setActiveTrigger(trigger)
          ensureSearchDialogLoaded({ retry: true })
          setHasOpened(true)
          setOpen(true)
        } else if (loaderState.status !== 'ready') {
          closePending()
        } else {
          setOpen(false)
        }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [closePending, enabled, loaderState.status, open, shortcut])

  const openSearch = useCallback(
    (triggerRef: RefObject<HTMLElement | null>) => {
      if (!enabled) return
      activeTriggerRef.current = triggerRef
      setActiveTrigger(triggerRef)
      ensureSearchDialogLoaded({ retry: true })
      setHasOpened(true)
      setOpen(true)
    },
    [enabled]
  )

  const LoadedDialog = loaderState.Component

  return (
    <DsSearchContext.Provider
      value={{ enabled, open: enabled && open, openSearch, shortcut: enabled ? shortcut : false }}
    >
      {children}
      {enabled && open && loaderState.status !== 'ready' ? (
        <SearchPendingDialog
          failed={loaderState.status === 'error'}
          onClose={closePending}
          onReload={configuredLoader?.onReload}
        />
      ) : null}
      {enabled && hasOpened && LoadedDialog ? (
        <LoadedDialog
          copy={{ ...configuredLoader?.copy, ...copy }}
          open={open}
          peekIndex={loader ? undefined : configuredLoader?.peekIndex}
          onReload={configuredLoader?.onReload}
          onOpenChange={setOpen}
          triggerRef={activeTrigger ?? undefined}
          loadIndex={loadIndex}
          groups={configuredLoader?.groups}
          onSignal={configuredLoader?.onSignal}
        />
      ) : null}
    </DsSearchContext.Provider>
  )
}

export function useDsSearch() {
  const ctx = useContext(DsSearchContext)
  if (!ctx) {
    throw new Error('useDsSearch must be used within a DsSearchProvider')
  }
  return ctx
}
