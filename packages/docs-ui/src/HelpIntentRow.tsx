import Link from 'next/link.js'
import type { ReactNode } from 'react'
import { DsIcon } from './DsIcon.js'

export interface HelpIntentRowProps {
  /** The reader's job in their own words, e.g. "I need to change my plan". */
  label: ReactNode
  href: string
  /** Wrap the label in curly quotes so it reads as the reader's sentence. */
  quoted?: boolean
  /** Render a plain anchor that opens in a new tab instead of a Next.js Link. */
  external?: boolean
  className?: string
}

/** One full-width intent link with a trailing chevron, for the most common job. */
export function HelpIntentRow({
  label,
  href,
  quoted = false,
  external,
  className,
}: HelpIntentRowProps) {
  const cls = className ? `ds-help-intent ds-unstyled ${className}` : 'ds-help-intent ds-unstyled'
  const content = (
    <>
      <span className="ds-help-intent__label">{quoted ? <>&ldquo;{label}&rdquo;</> : label}</span>
      <span className="ds-help-intent__glyph" aria-hidden="true">
        <DsIcon concept="next" size="sm" />
      </span>
    </>
  )
  if (external) {
    return (
      <a href={href} className={cls} target="_blank" rel="noreferrer">
        {content}
      </a>
    )
  }
  return (
    <Link href={href} className={cls}>
      {content}
    </Link>
  )
}
