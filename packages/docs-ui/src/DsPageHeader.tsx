import type { ReactNode } from 'react'

export function DsPageHeader({
  eyebrow,
  title,
  dek,
  meta,
}: {
  eyebrow?: string
  title: string

  dek?: string

  meta?: ReactNode
}) {
  return (
    <header className="ds-page-header">
      {eyebrow ? <p className="ds-eyebrow">{eyebrow}</p> : null}
      <h1>{title}</h1>
      {dek ? <p className="ds-dek">{dek}</p> : null}
      {meta ? <p className="ds-meta">{meta}</p> : null}
    </header>
  )
}
