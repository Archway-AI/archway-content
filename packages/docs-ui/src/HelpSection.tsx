import { useId, type ReactNode } from 'react'

export interface HelpSectionProps {
  /** Anchor id for in-page links. */
  id?: string
  eyebrow?: ReactNode
  title?: ReactNode
  /** Heading level of `title`; defaults to 2. */
  headingLevel?: 2 | 3
  dek?: ReactNode
  /** A control that sits on the heading's baseline, e.g. a view toggle. */
  aside?: ReactNode
  className?: string
  children: ReactNode
}

/** A help hub section: optional eyebrow, heading and dek over its content. */
export function HelpSection({
  id,
  eyebrow,
  title,
  headingLevel = 2,
  dek,
  aside,
  className,
  children,
}: HelpSectionProps) {
  const headingId = useId()
  const Heading = headingLevel === 3 ? 'h3' : 'h2'
  return (
    <section
      id={id}
      className={className ? `ds-help-section ${className}` : 'ds-help-section'}
      aria-labelledby={title ? headingId : undefined}
    >
      {eyebrow || title || dek || aside ? (
        <div className="ds-help-section__bar">
          <div className="ds-help-section__head">
            {eyebrow ? <p className="ds-help-eyebrow">{eyebrow}</p> : null}
            {title ? (
              <Heading id={headingId} className="ds-help-section__title">
                {title}
              </Heading>
            ) : null}
            {dek ? <p className="ds-help-dek">{dek}</p> : null}
          </div>
          {aside}
        </div>
      ) : null}
      {children}
    </section>
  )
}
