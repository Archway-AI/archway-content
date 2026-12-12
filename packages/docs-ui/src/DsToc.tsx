'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { cn } from './utils.js'

export interface DsTocItem {
  title: string
  url: string
  items?: DsTocItem[]
}

function flatten(items: DsTocItem[], depth = 0): Array<DsTocItem & { depth: number }> {
  return items.flatMap((item) => [
    { ...item, depth },
    ...(depth < 1 && item.items?.length ? flatten(item.items, depth + 1) : []),
  ])
}

function findIn(root: ParentNode | null, id: string): HTMLElement | null {
  return root?.querySelector<HTMLElement>(`#${CSS.escape(id)}`) ?? null
}

export function DsToc({
  items,
  label = 'On this page',
  contentRoot,
  onNavigateHash,
}: {
  onNavigateHash?: (url: string) => void
  items: DsTocItem[]
  label?: string

  contentRoot?: HTMLElement | null
}) {
  const flat = useMemo(() => flatten(items), [items])
  const [activeId, setActiveId] = useState<string | null>(null)
  const headingsRef = useRef<HTMLElement[]>([])
  const navRef = useRef<HTMLElement>(null)

  const resolveRoot = useCallback((): ParentNode | null => {
    if (contentRoot !== undefined) return contentRoot
    const scope = navRef.current?.closest<HTMLElement>('[data-ds-root]')
    if (!scope) return document
    return scope.querySelector<HTMLElement>('main') ?? scope
  }, [contentRoot])

  useEffect(() => {
    const root = resolveRoot()
    const ids = flat.map((i) => i.url.replace(/^#/, '')).filter(Boolean)
    headingsRef.current = ids
      .map((id) => findIn(root, id))
      .filter((el): el is HTMLElement => el !== null)

    if (headingsRef.current.length === 0) return

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
        if (visible[0]) setActiveId(visible[0].target.id)
      },
      { rootMargin: '-96px 0px -70% 0px', threshold: 0 }
    )

    for (const el of headingsRef.current) observer.observe(el)
    return () => {
      observer.disconnect()

      setActiveId(null)
    }
  }, [flat, resolveRoot])

  function onEntryClick(event: MouseEvent<HTMLAnchorElement>, url: string) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return
    const id = url.replace(/^#/, '')
    const target = findIn(resolveRoot(), id)
    if (!target || document.getElementById(id) === target) return
    event.preventDefault()
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1')
    target.scrollIntoView({ block: 'start' })
    target.focus({ preventScroll: true })
    onNavigateHash?.(url)
  }

  if (flat.length === 0) return null

  return (
    <nav ref={navRef} className="ds-toc" aria-label={label}>
      <p className="ds-toc__label">{label}</p>
      <ul className="ds-toc__list">
        {flat.map((item) => {
          const id = item.url.replace(/^#/, '')
          const isActive = id === activeId
          return (
            <li key={item.url} data-depth={item.depth}>
              <a
                href={item.url}
                className={cn('ds-toc__link', isActive && 'is-active')}
                aria-current={isActive ? 'location' : undefined}
                onClick={(event) => onEntryClick(event, item.url)}
              >
                {item.title}
              </a>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
