import type { CSSProperties } from 'react'
import {
  DS_ICON_GROUPS,
  DS_ICON_REGISTRY,
  DS_ICON_SIZES,
  isDsIconConcept,
  warnUnknownDsIconConcept,
  type DsIconConcept,
  type DsIconGroup,
  type DsIconSize,
} from './icons.js'

export type DsTone = 'success' | 'warning' | 'danger' | 'info'

export interface DsIconProps {
  concept: DsIconConcept | (string & {})

  size?: DsIconSize

  tone?: DsTone

  label?: string
  className?: string
}

export function DsIcon({ concept, size = 'sm', tone, label, className }: DsIconProps) {
  const isDev = process.env.NODE_ENV !== 'production'
  const spec = DS_ICON_SIZES[size] ?? DS_ICON_SIZES.sm
  const style = { '--ds-icon-px': spec.px, '--ds-icon-stroke': spec.stroke } as CSSProperties

  const key = concept.trim()
  const entry = isDsIconConcept(key) ? DS_ICON_REGISTRY[key] : null

  if (!entry) {
    warnUnknownDsIconConcept(concept)
    if (!isDev) return null
    return (
      <span
        className={['ds-icon', 'ds-icon--unknown', className].filter(Boolean).join(' ')}
        data-ds-icon-size={size}
        style={style}
        title={`Unknown icon concept "${concept}" — see DS_ICON_REGISTRY from @archwayai/docs-ui`}
        aria-hidden="true"
      >
        ?
      </span>
    )
  }

  const Glyph = entry.glyph

  return (
    <span
      className={['ds-icon', className].filter(Boolean).join(' ')}
      data-ds-icon={concept}
      data-ds-icon-size={size}
      data-ds-tone={tone}
      style={style}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <Glyph size={spec.px} aria-hidden="true" focusable="false" />
    </span>
  )
}

export function DsIconTile({
  concept,
  size = 'lg',
  className,
}: {
  concept: DsIconConcept | (string & {})
  size?: 'lg' | 'xl'
  className?: string
}) {
  return (
    <span
      className={['ds-icon-tile', className].filter(Boolean).join(' ')}
      data-ds-icon-size={size}
    >
      <DsIcon concept={concept} size={size} />
    </span>
  )
}

export function DsIconGallery({ group }: { group?: DsIconGroup }) {
  const groups = (Object.keys(DS_ICON_GROUPS) as DsIconGroup[]).filter((g) => !group || g === group)
  return (
    <div className="ds-icon-gallery">
      {groups.map((g) => (
        <section key={g} className="ds-icon-gallery__group" aria-labelledby={`ds-icon-group-${g}`}>
          <h4 id={`ds-icon-group-${g}`} className="ds-icon-gallery__title">
            {DS_ICON_GROUPS[g]}
          </h4>
          <ul className="ds-icon-gallery__list">
            {(
              Object.entries(DS_ICON_REGISTRY) as [
                DsIconConcept,
                (typeof DS_ICON_REGISTRY)[DsIconConcept],
              ][]
            )
              .filter(([, entry]) => entry.group === g)
              .map(([concept, entry]) => (
                <li key={concept} className="ds-icon-gallery__item">
                  <DsIcon concept={concept} size="lg" />
                  <span className="ds-icon-gallery__name">
                    <code>{concept}</code>
                  </span>
                  <span className="ds-icon-gallery__note">{entry.note}</span>
                </li>
              ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

export function DsIconScale({ concept = 'help' }: { concept?: DsIconConcept }) {
  return (
    <ul className="ds-icon-scale">
      {(Object.keys(DS_ICON_SIZES) as DsIconSize[]).map((size) => {
        const spec = DS_ICON_SIZES[size]
        return (
          <li key={size} className="ds-icon-scale__row" data-ds-icon-size={size}>
            <span className="ds-icon-scale__sample">
              <DsIcon concept={concept} size={size} />
              <span className="ds-icon-scale__text">{spec.pairsWith.split(' — ')[0]}</span>
            </span>
            <span className="ds-icon-scale__spec ds-meta">
              {size} · {spec.px}px · {spec.stroke}px stroke
            </span>
          </li>
        )
      })}
    </ul>
  )
}
