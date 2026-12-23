import Link from 'next/link.js'
import type { ReactNode } from 'react'

export function DsFooter({
  links = [],
  note,
  logo,
  noteLogo,
  newsletter,
  prefetch,
}: {
  links?: Array<{ label: string; href: string }>
  note?: string

  /** No default mark at this layer; pass a mark or use the site shells. */
  logo?: ReactNode

  noteLogo?: ReactNode

  newsletter?: ReactNode

  prefetch?: boolean
}) {
  return (
    <footer className="ds-footer">
      {logo || newsletter ? (
        <div className="ds-footer__band">
          <div className="ds-footer__brand">
            {logo}
            {newsletter ? (
              <p className="ds-footer__pitch">New posts and release notes, occasionally.</p>
            ) : null}
          </div>
          {newsletter ? newsletter : null}
        </div>
      ) : null}
      <nav aria-label="Footer">
        {links.map((l) => (
          <Link key={l.href} href={l.href} prefetch={prefetch} className="ds-unstyled">
            {l.label}
          </Link>
        ))}
      </nav>
      {note ? (
        <p className="ds-meta ds-footer__note">
          {noteLogo}
          <span>{note}</span>
        </p>
      ) : null}
    </footer>
  )
}
