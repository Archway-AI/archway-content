'use client'

import Link from 'next/link.js'
import { usePathname } from 'next/navigation.js'
import { useDsTheme } from './DsThemeProvider.js'

export interface DsTab {
  label: string
  href: string

  match?: readonly string[]
}

export function DsTabs({ tabs }: { tabs: readonly DsTab[] }) {
  const pathname = usePathname() || '/'
  const { hrefFor } = useDsTheme()

  const isCurrent = (tab: DsTab) => {
    const candidates = [tab.href, ...(tab.match ?? [])]
    return candidates.some((base) =>
      base === '/' ? pathname === '/' : pathname === base || pathname.startsWith(base + '/')
    )
  }

  return (
    <nav className="ds-tabs" aria-label="Sections">
      {tabs.map((tab) => (
        <Link
          key={tab.href}
          href={hrefFor(tab.href)}
          className="ds-tab ds-unstyled"
          aria-current={isCurrent(tab) ? 'page' : undefined}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  )
}
