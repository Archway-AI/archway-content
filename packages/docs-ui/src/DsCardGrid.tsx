import Link from 'next/link.js'
import type { ReactNode } from 'react'
import { DsIcon } from './DsIcon.js'
import type { DsIconConcept } from './icons.js'

export interface DsCardItem {
  title: string
  description?: string
  href: string

  icon?: DsIconConcept | (string & {}) | ReactNode
}

export type DsCardVariant = 'card' | 'hairline'

export function DsCardGrid({
  items,
  layout = 'grid',
  columns = 2,
  variant = 'card',
  iconSize = 'lg',
  className,
}: {
  items: DsCardItem[]
  layout?: 'grid' | 'rows'
  columns?: 2 | 3
  variant?: DsCardVariant

  iconSize?: 'md' | 'lg'
  className?: string
}) {
  const hasIcons = items.some((item) => item.icon != null && item.icon !== false)
  return (
    <ul
      className={className ? `ds-cards ${className}` : 'ds-cards'}
      data-ds-card-layout={layout}
      data-ds-card-columns={layout === 'grid' ? columns : undefined}
      data-ds-card-variant={variant === 'hairline' ? 'hairline' : undefined}
      data-ds-icons={hasIcons || undefined}
      data-ds-icon-size={hasIcons ? iconSize : undefined}
    >
      {items.map((item) => (
        <li key={item.href} className="ds-card">
          <Link href={item.href} className="ds-card__link ds-unstyled">
            {item.icon ? (
              <span className="ds-card__icon" aria-hidden="true">
                {typeof item.icon === 'string' ? (
                  <DsIcon concept={item.icon} size={iconSize} />
                ) : (
                  item.icon
                )}
              </span>
            ) : null}
            <span className="ds-card__body">
              <span className="ds-card__title">{item.title}</span>
              {item.description ? <span className="ds-card__desc">{item.description}</span> : null}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}
