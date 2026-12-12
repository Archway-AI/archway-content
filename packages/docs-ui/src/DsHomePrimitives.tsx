import Link from 'next/link.js'
import type { ReactNode } from 'react'

export function DsHomeButton({
  href,
  children,
  variant = 'primary',
  external,
}: {
  href: string
  children: ReactNode
  variant?: 'primary' | 'secondary'
  external?: boolean
}) {
  const cls = `ds-hv-btn ds-hv-btn--${variant} ds-unstyled`
  if (external) {
    return (
      <a href={href} className={cls} target="_blank" rel="noreferrer">
        {children}
      </a>
    )
  }
  return (
    <Link href={href} className={cls}>
      {children}
    </Link>
  )
}

export interface DsHomeProofItem {
  n: number | string
  label: ReactNode
}

/** Renders only items whose figure exists. A missing number is omitted, never faked. */
export function DsHomeProofRow({ items }: { items: Array<DsHomeProofItem | undefined> }) {
  const live = items.filter((i): i is DsHomeProofItem => Boolean(i))
  if (!live.length) return null
  return (
    <ul className="ds-hv-proof">
      {live.map((i, idx) => (
        <li key={idx}>
          <span className="ds-hv-proof__n">{i.n}</span>
          <span className="ds-hv-proof__label">{i.label}</span>
        </li>
      ))}
    </ul>
  )
}

export function DsHomeSection({
  label,
  more,
  children,
  id,
}: {
  label: string
  more?: { href: string; text: string }
  children: ReactNode
  id?: string
}) {
  return (
    <section className="ds-hv-section" id={id} aria-label={label}>
      <div className="ds-hv-section__head">
        <p className="ds-hv-label">{label}</p>
        {more ? (
          <Link href={more.href} className="ds-hv-more ds-unstyled">
            {more.text}
          </Link>
        ) : null}
      </div>
      {children}
    </section>
  )
}
