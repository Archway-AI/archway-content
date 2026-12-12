import type { ReactNode } from 'react'
import { cn } from './utils.js'
import { DsHeader } from './DsHeader.js'
import { DsFooter } from './DsFooter.js'
import { DsSearchTrigger } from './DsSearchTrigger.js'
import { DsScopeRoot } from './DsScopeRoot.js'
import { DsMobileNav } from './DsMobileNav.js'
import { DsSearchProvider, type DsSearchShortcut } from './DsSearchProvider.js'
import type { DsTab } from './DsTabs.js'

export type DsSurface = 'docs' | 'kb' | 'blog' | 'changelog' | 'reference' | 'hub' | 'data'

interface DsShellProps {
  site?: {
    name: string
    url?: string
    tabs?: readonly DsTab[]
    logo?: ReactNode
    utilities?: ReactNode
    footerGroups?: Array<{ label: string; href: string }>
    footerNote?: string
  }
  children: ReactNode
  surface: DsSurface

  sidebar?: ReactNode

  rail?: ReactNode

  tabrow?: ReactNode
  header?: ReactNode

  footer?: ReactNode
  className?: string

  loadIndex?: () => Promise<import('@archwayai/cms-core/search').SearchDoc[]>
  utilities?: ReactNode
  searchShortcut?: DsSearchShortcut

  logo?: ReactNode

  tabs?: readonly DsTab[]

  siteName?: string
}

export function DsShell({
  children,
  site,
  surface,
  sidebar,
  rail,
  tabrow,
  header = site ? (
    <DsHeader
      title={site.name}
      href={site.url}
      tabs={site.tabs}
      logo={site.logo}
      actions={<DsSearchTrigger />}
    />
  ) : undefined,
  footer = site ? <DsFooter links={site.footerGroups} note={site.footerNote} /> : undefined,
  className,
  searchShortcut,
  loadIndex,
  utilities = site?.utilities,
  logo = site?.logo,
  tabs = site?.tabs ?? [],
  siteName = site?.name ?? '',
}: DsShellProps) {
  const drawerLogo = logo

  const showRail = Boolean(rail) && surface !== 'hub' && surface !== 'data'

  return (
    <DsScopeRoot className={cn('ds-surface', className)} surface={surface}>
      <DsSearchProvider shortcut={searchShortcut} loadIndex={loadIndex}>
        <a href="#main-content" className="ds-skip">
          Skip to content
        </a>
        {header ? (
          <header className="ds-header">
            {header}
            <DsMobileNav
              tabs={tabs}
              utilities={utilities}
              tree={sidebar}
              siteName={siteName}
              logo={drawerLogo}
            />
          </header>
        ) : sidebar ? (
          <div className="ds-header ds-header--drawer-only">
            <DsMobileNav
              tabs={tabs}
              utilities={utilities}
              tree={sidebar}
              siteName={siteName}
              logo={drawerLogo}
            />
          </div>
        ) : null}
        {tabrow ? <div className="ds-tabrow">{tabrow}</div> : null}

        <div
          className="ds-shell"
          data-ds-sidebar={sidebar ? 'yes' : 'none'}
          data-ds-rail={showRail ? 'yes' : 'none'}
          data-ds-tabrow={tabrow ? 'yes' : 'none'}
          data-ds-header={header ? 'yes' : 'none'}
        >
          {sidebar ? (
            <nav className="ds-shell__sidebar" aria-label="Section navigation">
              {sidebar}
            </nav>
          ) : null}
          <main id="main-content" className="ds-shell__main">
            <div className="ds-article">{children}</div>
          </main>

          {showRail ? (
            <aside className="ds-shell__rail" aria-label="On this page">
              {rail}
            </aside>
          ) : null}
        </div>

        {footer}
      </DsSearchProvider>
    </DsScopeRoot>
  )
}
