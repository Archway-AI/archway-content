'use client'

import { useState } from 'react'
import Link from 'next/link.js'
import { ChevronRightIcon } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './DsCollapsible.js'
import type { DocsNavGroup as DsNavGroup } from '@archwayai/cms-core/docs-nav'

function computeOpenGroups(groups: DsNavGroup[], currentSlug: string | undefined) {
  const initial: Record<string, boolean> = {}
  for (const group of groups) {
    initial[group.label] = group.items.some((item) => item.slug === currentSlug)
  }
  return initial
}

export function DsSidebarNav({
  groups,
  currentSlug,
  showCounts = false,
}: {
  groups: DsNavGroup[]
  currentSlug?: string
  showCounts?: boolean
}) {
  const [openGroups, setOpenGroups] = useState(() => computeOpenGroups(groups, currentSlug))

  const [reconciledSlug, setReconciledSlug] = useState(currentSlug)

  if (currentSlug !== reconciledSlug) {
    setReconciledSlug(currentSlug)
    const activeGroup = groups.find((group) =>
      group.items.some((item) => item.slug === currentSlug)
    )
    if (activeGroup && !openGroups[activeGroup.label]) {
      setOpenGroups({ ...openGroups, [activeGroup.label]: true })
    }
  }

  return (
    <div className="ds-nav">
      {groups.map((group) => {
        const containsCurrent = group.items.some((i) => i.slug === currentSlug)
        return (
          <Collapsible
            key={group.label}
            open={openGroups[group.label] ?? containsCurrent}
            onOpenChange={(next) => setOpenGroups((prev) => ({ ...prev, [group.label]: next }))}
            className="ds-nav__group"
          >
            <CollapsibleTrigger className="ds-nav__trigger">
              <ChevronRightIcon className="ds-nav__chevron ds-u-94" aria-hidden="true" />
              <span>{group.label}</span>
              {showCounts ? <span className="ds-nav__count">{group.items.length}</span> : null}
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul className="ds-nav__list">
                {group.items.map((item) => {
                  const isCurrent = item.slug === currentSlug
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        className={
                          isCurrent
                            ? 'ds-nav__link ds-unstyled is-current'
                            : 'ds-nav__link ds-unstyled'
                        }
                        aria-current={isCurrent ? 'page' : undefined}
                      >
                        {item.title}
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        )
      })}
    </div>
  )
}
