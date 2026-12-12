import type { ReactNode } from 'react'

export type DsBrandSize = 'sm' | 'md' | 'lg'

export interface DsBrandMarkProps {
  name: string

  mark?: ReactNode

  monogram?: string
  size?: DsBrandSize

  colour?: 'mono' | 'brand'

  showName?: boolean
  className?: string
}

export function DsBrandMark({
  name,
  mark,
  monogram,
  size = 'md',
  colour = 'mono',
  showName = true,
  className,
}: DsBrandMarkProps) {
  const placeholder = !mark
  const effectiveColour = placeholder ? 'mono' : colour
  return (
    <span
      className={['ds-brand', className].filter(Boolean).join(' ')}
      data-ds-brand-size={size}
      data-ds-brand-colour={effectiveColour}
      data-ds-brand-placeholder={placeholder || undefined}
      role={showName ? undefined : 'img'}
      aria-label={showName ? undefined : name}
      title={
        placeholder
          ? `${name} — placeholder; drop the vendor's real mark into DsBrandMark`
          : undefined
      }
    >
      <span className="ds-brand__tile" aria-hidden="true">
        {mark ?? (
          <span className="ds-brand__monogram">{(monogram ?? name.slice(0, 1)).toUpperCase()}</span>
        )}
      </span>
      {showName ? <span className="ds-brand__name">{name}</span> : null}
    </span>
  )
}
