import Link from 'next/link.js'
import type { ReactNode } from 'react'
import { DsTabs, type DsTab } from './DsTabs.js'

export function DsHeader({
  title,
  href = '/',
  tabs,
  actions,
  variant = 'content',
  logo,
}: {
  title: string
  href?: string
  tabs?: readonly DsTab[]

  actions?: ReactNode
  variant?: 'content' | 'marketing'

  /** No default mark at this layer; pass a mark or use the site shells. */
  logo?: ReactNode
}) {
  return (
    <>
      <Link href={href} className="ds-wordmark ds-unstyled" data-ds-variant={variant}>
        {logo}
        <span>{title}</span>
      </Link>
      {tabs?.length ? <DsTabs tabs={tabs} /> : null}
      {actions ? <div className="ds-header__actions">{actions}</div> : null}
    </>
  )
}
