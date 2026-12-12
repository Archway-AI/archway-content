'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { DsSearchDialog } from './DsSearchDialog.js'

interface DsSearchContextValue {
  open: boolean
  enabled: boolean
  openSearch: (triggerRef: RefObject<HTMLButtonElement | null>) => void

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
const DsSearchConfig = createContext<SearchConfig | undefined>(undefined)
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

const DsSearchContext = createContext<DsSearchContextValue | null>(null)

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
  const [open, setOpen] = useState(false)

  const [activeTrigger, setActiveTrigger] = useState<RefObject<HTMLElement | null> | null>(null)

  useEffect(() => {
    if (!enabled || shortcut === false) return
    function onKeyDown(event: KeyboardEvent) {
      const isMod = event.metaKey || event.ctrlKey
      if (isMod && event.key.toLowerCase() === 'k') {
        event.preventDefault()

        if (!open) {
          const focused = document.activeElement
          setActiveTrigger({
            current: focused instanceof HTMLElement && focused !== document.body ? focused : null,
          })
        }
        setOpen(!open)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [enabled, open, shortcut])

  const openSearch = useCallback(
    (triggerRef: RefObject<HTMLButtonElement | null>) => {
      if (!enabled) return
      setActiveTrigger(triggerRef)
      setOpen(true)
    },
    [enabled]
  )

  return (
    <DsSearchContext.Provider
      value={{ enabled, open: enabled && open, openSearch, shortcut: enabled ? shortcut : false }}
    >
      {children}
      {enabled ? (
        <DsSearchDialog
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
