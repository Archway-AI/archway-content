'use client'

import { useState, type MouseEvent, type ReactNode } from 'react'
import Link from 'next/link.js'
import { usePathname, useRouter } from 'next/navigation.js'
import { Menu } from 'lucide-react'
import { Button } from './primitives.js'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from './primitives.js'
import { useDsTheme } from './DsThemeProvider.js'
import { useDsPortalContainer } from './DsPortalContainer.js'
import { DsSearchTrigger } from './DsSearchTrigger.js'
import type { DsTab } from './DsTabs.js'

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
  const pathname = usePathname() || '/'
  const router = useRouter()

  const { hrefFor } = useDsTheme()
  const container = useDsPortalContainer()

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
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Open navigation"
          className="ds-mobilenav__trigger"
        >
          <Menu className="ds-u-0" />
        </Button>
      </SheetTrigger>

      <SheetContent side="right" className="ds-surface ds-mobilenav" container={container}>
        <SheetHeader className="ds-mobilenav__head">
          <SheetTitle className="ds-mobilenav__brand">
            {logo}
            <span>{siteName}</span>
          </SheetTitle>
        </SheetHeader>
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
      </SheetContent>
    </Sheet>
  )
}
