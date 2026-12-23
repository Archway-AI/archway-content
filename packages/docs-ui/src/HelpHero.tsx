import { useId, type ReactNode } from 'react'
import { HelpSearchField } from './HelpSearchField.js'

export interface HelpHeroMeta {
  label: string
  value: ReactNode
}

export interface HelpHeroProps {
  title: ReactNode
  /** Left end of the eyebrow rule, e.g. "Help center". */
  eyebrow?: ReactNode
  /** Right end of the eyebrow rule, e.g. the tenant's brand name. */
  brand?: ReactNode
  dek?: ReactNode
  /**
   * Search slot. Defaults to a HelpSearchField (requires a DsSearchProvider);
   * pass your own node to replace it, or `false` to render no search.
   */
  search?: ReactNode | false
  /** Label/value strip along the band's foot. Pass real values only. */
  meta?: HelpHeroMeta[]
  /** Decorative low-opacity mark bleeding off the band's edge (an SVG). */
  watermark?: ReactNode
  className?: string
}

/**
 * Help center hero: an inverted band (scoped `--ds-*` override, so it works in
 * every theme and mode), one headline, an optional dek, and a search slot.
 */
export function HelpHero({
  title,
  eyebrow,
  brand,
  dek,
  search,
  meta,
  watermark,
  className,
}: HelpHeroProps) {
  const titleId = useId()
  const searchSlot = search === undefined ? <HelpSearchField /> : search
  return (
    <section
      className={className ? `ds-help-hero ${className}` : 'ds-help-hero'}
      aria-labelledby={titleId}
    >
      <div className="ds-help-hero__band">
        {watermark ? (
          <div className="ds-help-hero__ghost" aria-hidden="true">
            {watermark}
          </div>
        ) : null}
        <div className="ds-help-hero__inner">
          {eyebrow || brand ? (
            <p className="ds-help-hero__rule">
              <span className="ds-help-hero__dot" aria-hidden="true" />
              {eyebrow ? <span className="ds-help-eyebrow">{eyebrow}</span> : null}
              <span className="ds-help-hero__spacer" aria-hidden="true" />
              {brand ? <span className="ds-help-eyebrow">{brand}</span> : null}
            </p>
          ) : null}

          <div className="ds-help-hero__lede">
            <h1 id={titleId} className="ds-help-hero__title">
              {title}
            </h1>
            {dek ? <p className="ds-help-hero__dek">{dek}</p> : null}
            {searchSlot ? <div className="ds-help-hero__search">{searchSlot}</div> : null}
          </div>

          {meta && meta.length > 0 ? (
            <dl className="ds-help-hero__meta">
              {meta.map((m) => (
                <div key={m.label}>
                  <dt>{m.label}</dt>
                  <dd>{m.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      </div>
    </section>
  )
}
