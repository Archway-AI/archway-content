'use client'

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type MouseEvent,
  type ReactNode,
} from 'react'
import Link from 'next/link.js'
import { usePathname, useRouter } from 'next/navigation.js'
import { Menu } from 'lucide-react'
import { useDsTheme } from './DsThemeProvider.js'
import { useDsPortalContainer } from './DsPortalContainer.js'
import { DsSearchTrigger } from './DsSearchTrigger.js'
import type { DsTab } from './DsTabs.js'
import type { DsMobileNavDrawerProps } from './DsMobileNavDrawer.js'

type DrawerComponent = ComponentType<DsMobileNavDrawerProps>

let loadedDrawer: DrawerComponent | null = null
let drawerPromise: Promise<boolean> | null = null
const drawerListeners = /* @__PURE__ */ new Set<() => void>()

function emitDrawerChange() {
  for (const listener of [...drawerListeners]) listener()
}

function ensureDrawerLoaded(): Promise<boolean> {
  if (loadedDrawer) return Promise.resolve(true)
  if (drawerPromise) return drawerPromise
  const pending = import('./DsMobileNavDrawer.js')
    .then((mod) => {
      loadedDrawer = mod.DsMobileNavDrawer
      return true
    })
    .catch(() => {
      // Leave loadedDrawer null so the next tap can retry.
      return false
    })
    .finally(() => {
      drawerPromise = null
      emitDrawerChange()
    })
  drawerPromise = pending
  return pending
}

function subscribeDrawer(listener: () => void): () => void {
  drawerListeners.add(listener)
  return () => {
    drawerListeners.delete(listener)
  }
}

function getDrawerSnapshot(): DrawerComponent | null {
  return loadedDrawer
}

function getServerDrawerSnapshot(): DrawerComponent | null {
  return null
}

export function DsMobileNav({
  tabs,
  tree,
  siteName,
  logo,
  utilities,
}: {
  utilities?: ReactNode
  tabs: readonly DsTab[]

  tree?: ReactNode
  siteName: string

  /** No default mark at this layer; pass a mark or use the site shells. */
  logo?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [hasOpened, setHasOpened] = useState(false)
  const openerRef = useRef<HTMLButtonElement | null>(null)
  const LoadedDrawer = useSyncExternalStore(
    subscribeDrawer,
    getDrawerSnapshot,
    getServerDrawerSnapshot
  )
  const pathname = usePathname() || '/'
  const router = useRouter()

  const { hrefFor } = useDsTheme()
  const container = useDsPortalContainer()

  useEffect(() => {
    if (!open || LoadedDrawer) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [LoadedDrawer, open])

  const handleTreeLinkClick = (event: MouseEvent<HTMLDivElement>) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      !(event.target instanceof Element)
    ) {
      return
    }

    const link = event.target.closest('a[href]')
    const href = link?.getAttribute('href')
    if (!href || !href.startsWith('/') || href.startsWith('//')) return

    setOpen(false)

    if (event.defaultPrevented) return

    const decorated = hrefFor(href)
    if (decorated === href) return

    event.preventDefault()
    router.push(decorated)
  }

  const isCurrent = (tab: DsTab) =>
    [tab.href, ...(tab.match ?? [])].some((base) =>
      base === '/' ? pathname === '/' : pathname === base || pathname.startsWith(base + '/')
    )

  return (
    <>
      <button
        ref={openerRef}
        data-slot="button"
        data-variant="ghost"
        type="button"
        aria-label="Open navigation"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="ds-button ds-button--ghost ds-button--icon ds-mobilenav__trigger"
        onMouseEnter={() => {
          void ensureDrawerLoaded()
        }}
        onFocus={() => {
          void ensureDrawerLoaded()
        }}
        onClick={() => {
          setHasOpened(true)
          setOpen(true)
          void ensureDrawerLoaded().then((loaded) => {
            if (!loaded) setOpen(false)
          })
        }}
      >
        <Menu className="ds-u-0" aria-hidden="true" />
      </button>

      {hasOpened && LoadedDrawer ? (
        <LoadedDrawer
          open={open}
          onOpenChange={setOpen}
          openerRef={openerRef}
          container={container}
          siteName={siteName}
          logo={logo}
        >
          <div className="ds-mobilenav__search">
            <DsSearchTrigger className="ds-u-1 ds-u-2" variant="full" />
          </div>

          <nav className="ds-mobilenav__nav" aria-label="Sections">
            {tabs.map((tab) => {
              const current = isCurrent(tab)
              return (
                <div key={tab.href} className="ds-mobilenav__group">
                  <Link
                    href={hrefFor(tab.href)}
                    onClick={() => setOpen(false)}
                    className="ds-mobilenav__link ds-unstyled"
                    aria-current={current ? 'page' : undefined}
                  >
                    {tab.label}
                  </Link>
                  {current && tree ? (
                    <div className="ds-mobilenav__tree" onClickCapture={handleTreeLinkClick}>
                      {tree}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </nav>

          <div className="ds-mobilenav__utils">{utilities}</div>
        </LoadedDrawer>
      ) : null}
    </>
  )
}
