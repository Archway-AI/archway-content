import type { ReactNode } from 'react'
import { DsHeader } from './DsHeader.js'
import { DsFooter } from './DsFooter.js'
import { DsSearchTrigger } from './DsSearchTrigger.js'
import { DsScopeRoot } from './DsScopeRoot.js'
import { DsMobileNav } from './DsMobileNav.js'
import { DsSearchProvider, type DsSearchShortcut } from './DsSearchProvider.js'
import type { DsTab } from './DsTabs.js'

export function DsSiteShell({
  children,
  site,
  surface = 'hub',
  variant = 'content',
  searchShortcut,
  loadIndex,
  utilities = site?.utilities,
  logo = site?.logo,
  header = site ? (
    <DsHeader
      variant={variant}
      title={site.name}
      href={site.url}
      tabs={site.tabs}
      logo={site.logo}
      actions={<DsSearchTrigger />}
    />
  ) : undefined,
  footer = site ? <DsFooter links={site.footerGroups} note={site.footerNote} /> : undefined,
  tabs = site?.tabs ?? [],
  siteName = site?.name ?? '',
  className,
}: {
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
  variant?: 'content' | 'marketing'

  surface?: 'hub' | 'blog' | 'docs' | 'kb' | 'changelog' | 'reference'

  loadIndex?: () => Promise<import('@archwayai/cms-core/search').SearchDoc[]>
  utilities?: ReactNode
  searchShortcut?: DsSearchShortcut

  logo?: ReactNode

  header?: ReactNode

  footer?: ReactNode

  tabs?: readonly DsTab[]

  siteName?: string

  className?: string
}) {
  return (
    <DsScopeRoot className={className ? `ds-surface ${className}` : 'ds-surface'} surface={surface}>
      <DsSearchProvider shortcut={searchShortcut} loadIndex={loadIndex}>
        <a href="#main-content" className="ds-skip">
          Skip to content
        </a>

        <header className="ds-header">
          {header}
          <DsMobileNav tabs={tabs} utilities={utilities} siteName={siteName} logo={logo} />
        </header>
        {children}
        {footer}
      </DsSearchProvider>
    </DsScopeRoot>
  )
}
