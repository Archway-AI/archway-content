'use client'

import { useState } from 'react'
import { DsCardGrid, type DsCardItem, type DsCardVariant } from './DsCardGrid.js'

export type HelpCategoryLayout = 'grid' | 'rows'

export interface HelpCategoryGridLabels {
  /** Accessible name of the toggle group. */
  group?: string
  grid?: string
  rows?: string
}

export interface HelpCategoryGridProps {
  items: DsCardItem[]
  columns?: 2 | 3
  variant?: DsCardVariant
  defaultLayout?: HelpCategoryLayout
  /** Show the grid/list toggle. */
  toggle?: boolean
  labels?: HelpCategoryGridLabels
  onLayoutChange?: (layout: HelpCategoryLayout) => void
  className?: string
}

const LAYOUTS = ['grid', 'rows'] as const

/** Category cards with an optional grid/list toggle (aria-pressed buttons). */
export function HelpCategoryGrid({
  items,
  columns = 2,
  variant,
  defaultLayout = 'grid',
  toggle = true,
  labels,
  onLayoutChange,
  className,
}: HelpCategoryGridProps) {
  const [layout, setLayout] = useState<HelpCategoryLayout>(defaultLayout)
  const text = { group: 'View', grid: 'Grid', rows: 'List', ...labels }
  return (
    <>
      {toggle ? (
        <div className="ds-help-toggle-row">
          <div className="ds-help-toggle" role="group" aria-label={text.group}>
            {LAYOUTS.map((l) => (
              <button
                key={l}
                type="button"
                className="ds-help-toggle__btn"
                aria-pressed={layout === l}
                onClick={() => {
                  setLayout(l)
                  onLayoutChange?.(l)
                }}
              >
                {text[l]}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <DsCardGrid
        items={items}
        layout={layout}
        columns={columns}
        variant={variant}
        className={className ? `ds-help-categories ${className}` : 'ds-help-categories'}
      />
    </>
  )
}
