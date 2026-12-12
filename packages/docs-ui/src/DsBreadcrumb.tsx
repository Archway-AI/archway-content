import Link from 'next/link.js'

export interface DsCrumb {
  label: string
  href?: string
}

export function DsBreadcrumb({ items }: { items: DsCrumb[] }) {
  if (items.length === 0) return null
  return (
    <nav className="ds-breadcrumb" aria-label="Breadcrumb">
      <ol className="ds-breadcrumb__list">
        {items.map((item, i) => {
          const isLast = i === items.length - 1
          return (
            <li key={`${item.label}-${i}`}>
              {item.href && !isLast ? (
                <Link href={item.href} className="ds-unstyled">
                  {item.label}
                </Link>
              ) : (
                <span aria-current={isLast ? 'page' : undefined}>{item.label}</span>
              )}
              {!isLast ? (
                <span className="ds-breadcrumb__sep" aria-hidden="true">
                  /
                </span>
              ) : null}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
