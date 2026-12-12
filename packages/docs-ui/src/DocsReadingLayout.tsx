import type { ReactNode } from 'react'
import { DsScopeRoot } from './DsScopeRoot.js'
import { DsToc, type DsTocItem } from './DsToc.js'
import { DsFeedback } from './DsArticleFooter.js'
import { DsPageHeader } from './DsPageHeader.js'

export function DocsReadingLayout({
  renderer,
  pageId = '',
  onVote,
  contentRoot,
  header,
  actions,
  related,
  nav,
  toc,
  tocItems,
  tocPlacement = 'layout',
  title,
  description,
  className,
}: {
  pageId?: string
  onVote?: (vote: 'yes' | 'no', pageId: string) => void
  contentRoot?: HTMLElement | null
  renderer: ReactNode
  header?: ReactNode
  actions?: ReactNode
  related?: ReactNode
  nav?: ReactNode
  tocItems?: DsTocItem[]
  toc?: ReactNode
  tocPlacement?: 'layout' | 'external'
  title?: string
  description?: string
  className?: string
}) {
  const tocContent = toc ?? (tocItems ? <DsToc items={tocItems} contentRoot={contentRoot} /> : null)
  const showToc = tocPlacement === 'layout' && Boolean(tocContent)
  return (
    <DsScopeRoot className={className ? `ds-surface ${className}` : 'ds-surface'} surface="docs">
      <div
        className="ds-shell"
        data-ds-sidebar={nav ? 'yes' : 'none'}
        data-ds-rail={showToc ? 'yes' : 'none'}
      >
        {nav ? (
          <nav className="ds-shell__sidebar" aria-label="Section navigation">
            {nav}
          </nav>
        ) : null}
        <main className="ds-shell__main">
          <article className="ds-article">
            {header ?? (title ? <DsPageHeader title={title} dek={description} /> : null)}
            {actions}
            {renderer}
            {related}
            {pageId.trim() ? <DsFeedback pageId={pageId} onVote={onVote} /> : null}
          </article>
        </main>
        {showToc ? (
          <aside className="ds-shell__rail" aria-label="On this page">
            {tocContent}
          </aside>
        ) : null}
      </div>
    </DsScopeRoot>
  )
}
