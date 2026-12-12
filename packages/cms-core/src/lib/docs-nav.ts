/**
 * Docs navigation: a sidebar tree built from a content collection.
 *
 * Grouping is by one field (`section` for docs, `category` for a knowledgebase).
 * Ordering inside a group uses the `order` field the 'page' base provides, then
 * title as a stable tiebreak. The tree is deliberately FLAT and two levels deep:
 * 5-7 top-level groups, nothing critical below depth 2.
 *
 * Every consumer-specific assumption is a parameter (docs packaging plan, T1):
 * the route base the hrefs hang off, and how a `related` reference resolves to a
 * nav slug. One site may serve docs at `/docs`; another may serve them at
 * `/knowledge/docs`. Neither route is known here.
 *
 * UI-free on purpose: no React, no icons. A consumer that shows an icon per
 * group maps the group label (data) to its own icon component.
 */

export interface DocsNavItem {
  title: string
  href: string
  slug: string
}

export interface DocsNavGroup {
  label: string
  items: DocsNavItem[]
}

export interface DocsNavSource {
  slug: string
  title: string
  navLabel?: string
  order?: number
  draft?: boolean
  showInNavigation?: boolean
  section?: string
  category?: string
}

/** The keys of `S` whose value is a string (optional or not): the fields an entry can be grouped by. */
export type DocsNavGroupField<S> = {
  [K in keyof S]-?: Exclude<S[K], undefined> extends string ? K : never
}[keyof S] &
  string

export interface BuildNavOptions<S extends DocsNavSource = DocsNavSource> {
  /** Path the hrefs hang off, without a trailing slash (e.g. `/docs`, `/knowledge/docs`). */
  routeBase: string
  /**
   * Which string field groups the entries: `section` for docs, `category` for a
   * knowledgebase, or any string field of the consumer's own source type.
   */
  groupBy: DocsNavGroupField<S>
  /**
   * How the groups are ordered. `'first-seen'` (the default) keeps them in the
   * order their first entry arrives, which is the content source's order.
   * `'min-order'` sorts them by their lowest item `order`, then by label, so a
   * page's `order` also places its section. A missing or non-finite `order`
   * places its group last: an order-less page must never hoist a section.
   * (Within a group, items keep `order ?? 100`; a non-finite item `order`
   * falls through to the title tie-break.)
   */
  groupOrder?: 'first-seen' | 'min-order'
}

type NavItemWithOrder = DocsNavItem & { order: number; groupRank: number }

export function buildNav<S extends DocsNavSource>(
  entries: readonly S[],
  { routeBase, groupBy, groupOrder = 'first-seen' }: BuildNavOptions<S>
): DocsNavGroup[] {
  const groups = new Map<string, NavItemWithOrder[]>()

  for (const entry of entries) {
    if (entry.draft) continue
    // The 'page' base supplies showInNavigation; an author can hide an entry.
    if (entry.showInNavigation === false) continue
    // Ungrouped content has nowhere to render, which is why the grouping field
    // is required in the schemas. Skip defensively rather than inventing an
    // "Other" bucket that hides the authoring error. The type admits only string
    // fields; the runtime check holds that for an untyped caller too.
    const label: unknown = entry[groupBy]
    if (typeof label !== 'string' || !label) continue

    // A non-finite `order` (NaN, +/-Infinity) is a number, so `entry.order ?? 100`
    // would preserve it and let the item comparator below sort it numerically —
    // hoisting a `-Infinity` item ahead of every valid order, or sinking a
    // `+Infinity` one behind all of them — instead of falling through to the
    // title tie-break as documented. Normalise it to the same 100 default an
    // omitted order gets, so it lands in that tie-break bucket.
    const itemOrder =
      typeof entry.order === 'number' && Number.isFinite(entry.order) ? entry.order : 100
    const list = groups.get(label) ?? []
    list.push({
      title: entry.navLabel ?? entry.title,
      href: `${routeBase}/${entry.slug}`,
      slug: entry.slug,
      order: itemOrder,
      groupRank:
        typeof entry.order === 'number' && Number.isFinite(entry.order)
          ? entry.order
          : Number.POSITIVE_INFINITY,
    })
    groups.set(label, list)
  }

  // Order is captured when the item is built, not looked up per comparison: a
  // lookup inside the comparator was O(n^2 log n) and could borrow the order of
  // a different entry that happened to share a slug.
  let ordered = [...groups.entries()]
  if (groupOrder === 'min-order') {
    // Rank each group once, not per comparison (same reason as the item order).
    ordered = ordered
      .map((group) => ({ group, rank: Math.min(...group[1].map((i) => i.groupRank)) }))
      .sort((a, b) => a.rank - b.rank || a.group[0].localeCompare(b.group[0]))
      .map(({ group }) => group)
  }
  return ordered.map(([label, items]) => ({
    label,
    items: items
      .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title))
      .map(({ order: _order, groupRank: _groupRank, ...item }) => item),
  }))
}

/**
 * Category label -> URL slug. One definition, so the hub, a category route and
 * its static params derive it the same way.
 */
export function categorySlug(label: string): string {
  return label
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * Two labels can normalise to the same slug ("Billing Support" and
 * "billing-support"). A route that resolves by slug would open the wrong group.
 * Reports rather than throws: this runs inside route components, where a throw
 * turns one authoring mistake into a 500 on every category page.
 */
export function findCategorySlugClash(groups: DocsNavGroup[]): string | null {
  const seen = new Map<string, string>()
  for (const group of groups) {
    const slug = categorySlug(group.label)
    const clash = seen.get(slug)
    if (clash && clash !== group.label) {
      return `Category labels "${clash}" and "${group.label}" both slugify to "${slug}" — rename one.`
    }
    seen.set(slug, group.label)
  }
  return null
}

/** Groups with a unique slug, reporting any collision once through `warn`. */
export function uniqueCategoryGroups(
  groups: DocsNavGroup[],
  warn: (message: string) => void = (message) => console.warn(`[docs-nav] ${message}`)
): DocsNavGroup[] {
  const clash = findCategorySlugClash(groups)
  if (clash) warn(clash)
  const seen = new Set<string>()
  return groups.filter((g) => {
    const slug = categorySlug(g.label)
    if (seen.has(slug)) return false
    seen.add(slug)
    return true
  })
}

/** The grouped tree in reading order, so prev/next follow the sidebar. */
export function flattenNav(groups: DocsNavGroup[]): DocsNavItem[] {
  return groups.flatMap((g) => g.items)
}

export interface DocsNavSiblings {
  prev?: DocsNavItem
  next?: DocsNavItem
}

/** The items before and after `slug` in reading order. The first has no prev, the last no next. */
export function siblingsOf(groups: DocsNavGroup[], slug: string): DocsNavSiblings {
  const flat = flattenNav(groups)
  const i = flat.findIndex((item) => item.slug === slug)
  if (i === -1) return {}
  return { prev: flat[i - 1], next: flat[i + 1] }
}

export interface RelatedItemsOptions {
  /**
   * Maps a `related` reference to a nav slug. Defaults to identity. The template
   * strips its `docs/`/`help/` prefix; another consumer strips its own.
   */
  resolveRelated?: (reference: string) => string
}

/**
 * Resolves `related` references to nav items: each reference goes through
 * `resolveRelated` and only the resolved slug is matched, so the resolver alone
 * decides the target. References that no longer exist are dropped, and an item
 * reached by more than one reference appears once.
 */
export function relatedItems(
  groups: DocsNavGroup[],
  related: string[] | undefined,
  { resolveRelated = (reference) => reference }: RelatedItemsOptions = {}
): DocsNavItem[] {
  if (!related?.length) return []
  const bySlug = new Map<string, DocsNavItem>()
  // First in reading order wins a shared slug, as a linear find would.
  for (const item of flattenNav(groups)) if (!bySlug.has(item.slug)) bySlug.set(item.slug, item)
  const out = new Map<string, DocsNavItem>()
  for (const reference of related) {
    const item = bySlug.get(resolveRelated(reference))
    if (item && !out.has(item.slug)) out.set(item.slug, item)
  }
  return [...out.values()]
}
