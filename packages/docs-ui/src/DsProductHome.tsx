import type { ReactNode } from 'react'
import { DsCardGrid, type DsCardItem } from './DsCardGrid.js'
import {
  DsHomeButton,
  DsHomeProofRow,
  DsHomeSection,
  type DsHomeProofItem,
} from './DsHomePrimitives.js'

export interface DsHomeAction {
  label: string
  href: string
  variant?: 'primary' | 'secondary'
  external?: boolean
}

/** The template's platform homepage. Publishers own copy, evidence and content;
 * geometry, action treatment and tokens remain one maintained implementation. */
export function DsProductHome({
  hero,
  heroObject,
  proof = [],
  surfaces = [],
  children,
}: {
  hero: {
    eyebrow?: string
    title: string
    description: string
    actions?: readonly DsHomeAction[]
    note?: string
  }
  heroObject?: ReactNode
  proof?: Array<DsHomeProofItem | undefined>
  surfaces?: DsCardItem[]
  children?: ReactNode
}) {
  return (
    <main id="main-content" className="ds-hv-platform" tabIndex={-1}>
      <div className="ds-hv-wrap">
        <section className="ds-hv-hero" aria-labelledby="ds-hv-title">
          {hero.eyebrow ? <p className="ds-eyebrow">{hero.eyebrow}</p> : null}
          <h1 id="ds-hv-title" className="ds-hv-h1">
            {hero.title}
          </h1>
          <p className="ds-hv-sub">{hero.description}</p>
          {hero.actions?.length ? (
            <div className="ds-hv-actions">
              {hero.actions.map((action) => (
                <DsHomeButton
                  key={action.href}
                  href={action.href}
                  variant={action.variant}
                  external={action.external}
                >
                  {action.label}
                </DsHomeButton>
              ))}
            </div>
          ) : null}
          {hero.note ? <p className="ds-hv-frame__caption">{hero.note}</p> : null}
        </section>
        {heroObject ? <div className="ds-hv-frame-wrap">{heroObject}</div> : null}
        <DsHomeProofRow items={proof} />
        {surfaces.length ? (
          <DsHomeSection label="Surfaces">
            <DsCardGrid items={surfaces} layout="grid" columns={3} />
          </DsHomeSection>
        ) : null}
        {children}
      </div>
    </main>
  )
}
