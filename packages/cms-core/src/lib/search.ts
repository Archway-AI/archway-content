/**
 * Docs search: a static index and query engine over published content.
 *
 * This is the PURE half of the template's ⌘K search (docs packaging plan, T1,
 * seam S-c). Everything here is plain data in, plain data out. Loading the index
 * (the server route that reads the collections, the client `fetch` of it, and
 * any cache) stays in the consumer, because it depends on the consumer's content
 * layer and routes.
 *
 * No search dependency: a case-insensitive AND-of-terms substring match over
 * title/description/headings/body is correct and fast at docs-site corpus sizes.
 *
 * Groups are the consumer's (typically one per content type in its registry):
 * their ids, order and labels are configuration, not a closed union.
 */

/** Group ids in display order, and the label shown for each. A group without a label is shown by its id. */
export type SearchGroupLabels<G extends string = string> = Readonly<Partial<Record<G, string>>>

export interface SearchGroupConfig<G extends string = string> {
  order: readonly G[]
  labels: SearchGroupLabels<G>
}

/** Loose shape covering any content item the index reads. */
export interface SearchRawItem {
  slug: string
  title: string
  description?: string
  draft?: boolean
  permalink: string
  excerpt?: string
  /** Raw MDX body (article-base types); absent on page-base types. */
  body?: string
  toc?: unknown
  /** ISO date (article-base types). Gates not-yet-published items out; see normalizeDoc. */
  date?: string
  [key: string]: unknown
}

export interface SearchDoc<G extends string = string> {
  id: string
  /**
   * The document's stable `<type>:<key>` id when the source carries one.
   * Not the same as `id`: that is group-prefixed (`blog:welcome`), this is
   * type-prefixed (`posts:welcome`) and is what knowledge signals key on.
   */
  contentId?: string
  group: G
  groupLabel: string
  slug: string
  title: string
  description: string
  url: string
  /** Stripped raw body when present, else the excerpt. */
  body: string
  headings: string[]
}

export interface SnippetPart {
  text: string
  highlight: boolean
}

export type SearchField = 'title' | 'description' | 'heading' | 'body'

export interface SearchMatch<G extends string = string> {
  doc: SearchDoc<G>
  field: SearchField
  /** Highlighted excerpt from the field that matched. */
  snippet: SnippetPart[]
  score: number
  terms: string[]
}

export interface SearchGroupResult<G extends string = string> {
  group: G
  groupLabel: string
  matches: SearchMatch<G>[]
}

// ── Dates ───────────────────────────────────────────────────────────────────

/**
 * The calendar day the public gate reveals a dated document (YYYY-MM-DD), by the same rule
 * as `isSameOrBeforeToday`: a plain day, or the content schema's UTC-midnight form of it, is
 * that day; any other timestamp is read in this server's local time.
 */
export function revealDay(date: string): string {
  const plain = /^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.000)?Z)?$/.exec(date)
  if (plain) return plain[1]
  const d = new Date(date)
  if (Number.isNaN(d.getTime())) return date.slice(0, 10)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** True when `date` falls on or before `now`'s calendar day (local time). */
export function isSameOrBeforeToday(date: string, now: Date = new Date()): boolean {
  // A plain day is a CALENDAR day: compare it with `now`'s local day as a string. That is
  // `YYYY-MM-DD` as authored, and its build form, the UTC midnight the content schema's
  // `isodate` transform emits (`YYYY-MM-DDT00:00:00.000Z`). Parsed as an instant and
  // truncated in local time, either is the PREVIOUS day west of UTC, so such a server
  // revealed a scheduled post a day early west of UTC. Unchanged on a UTC server.
  const day = /^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.000)?Z)?$/.exec(date)
  if (day) {
    const pad = (n: number) => String(n).padStart(2, '0')
    return day[1] <= `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  }
  const candidate = new Date(date)
  const today = new Date(now)

  candidate.setHours(0, 0, 0, 0)
  today.setHours(0, 0, 0, 0)

  return candidate <= today
}

// ── Text utilities ──────────────────────────────────────────────────────────

/** Strips MDX/JSX tags, code, links/images and heading/emphasis punctuation, collapsing whitespace. Output is plain text, never HTML. */
export function stripMarkup(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[ \t]*\n[ \t]*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function flattenToc(toc: unknown): string[] {
  const out: string[] = []
  function walk(items: unknown): void {
    if (!Array.isArray(items)) return
    for (const raw of items) {
      const item = raw as { title?: unknown; items?: unknown }
      if (typeof item?.title === 'string' && item.title.trim()) out.push(item.title)
      walk(item?.items)
    }
  }
  walk(toc)
  return out
}

/** A group's configured label, else its id. Own keys only: a group named `constructor` is not a prototype lookup. */
function labelOf<G extends string>(labels: SearchGroupLabels<G>, group: G): string {
  return (Object.hasOwn(labels, group) ? labels[group] : undefined) ?? group
}

/** A group's raw items, or none. Own keys only, like `labelOf`: an absent `constructor` group is empty, not a function. */
function sourceOf<G extends string>(
  sources: Partial<Record<G, SearchRawItem[]>>,
  group: G
): SearchRawItem[] {
  return (Object.hasOwn(sources, group) ? sources[group] : undefined) ?? []
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ── Index building ──────────────────────────────────────────────────────────

/**
 * The publish gate, shared by `normalizeDoc` and `countEligible`, so a count and
 * the index it counts can never drift apart:
 * - `draft: true` is always excluded.
 * - A `date` after `now` is excluded. Page-base items carry no date, so this is
 *   a no-op for them.
 */
function passesPublishGate(raw: SearchRawItem, now: Date): boolean {
  if (raw.draft) return false
  if (typeof raw.date === 'string' && raw.date && !isSameOrBeforeToday(raw.date, now)) return false
  return true
}

/** One raw item as a SearchDoc, or null when it is not eligible for the index. */
export function normalizeDoc<G extends string>(
  group: G,
  raw: SearchRawItem,
  { labels, now = new Date() }: { labels: SearchGroupLabels<G>; now?: Date }
): SearchDoc<G> | null {
  if (!passesPublishGate(raw, now)) return null
  const rawBody = typeof raw.body === 'string' && raw.body.trim() ? raw.body : (raw.excerpt ?? '')
  return {
    id: `${group}:${raw.slug}`,
    ...(typeof raw.contentId === 'string' && raw.contentId ? { contentId: raw.contentId } : {}),
    group,
    groupLabel: labelOf(labels, group),
    slug: raw.slug,
    title: raw.title,
    description: raw.description ?? '',
    url: raw.permalink,
    body: stripMarkup(rawBody),
    headings: flattenToc(raw.toc),
  }
}

/** The full index, one array of raw items per group, in the configured group order. Missing groups are empty. */
export function buildIndex<G extends string>(
  sources: Partial<Record<G, SearchRawItem[]>>,
  { order, labels, now = new Date() }: SearchGroupConfig<G> & { now?: Date }
): SearchDoc<G>[] {
  const out: SearchDoc<G>[] = []
  for (const group of order) {
    for (const raw of sourceOf(sources, group)) {
      const doc = normalizeDoc(group, raw, { labels, now })
      if (doc) out.push(doc)
    }
  }
  return out
}

/** How many items `buildIndex` would keep, without its text work. Same gate, so it always equals `buildIndex(...).length`. */
export function countEligible<G extends string>(
  sources: Partial<Record<G, SearchRawItem[]>>,
  { order, now = new Date() }: { order: readonly G[]; now?: Date }
): number {
  let count = 0
  for (const group of order) {
    for (const raw of sourceOf(sources, group)) {
      if (passesPublishGate(raw, now)) count += 1
    }
  }
  return count
}

// ── Highlighting ────────────────────────────────────────────────────────────

/** Splits `text` into highlighted/plain parts wherever any term occurs (case-insensitive). */
export function highlightTerms(text: string, terms: string[]): SnippetPart[] {
  const unique = [...new Set(terms.filter(Boolean))].sort((a, b) => b.length - a.length)
  if (unique.length === 0 || !text) return [{ text, highlight: false }]

  const re = new RegExp(`(${unique.map(escapeRegExp).join('|')})`, 'gi')
  const parts: SnippetPart[] = []
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    if (match.index > cursor)
      parts.push({ text: text.slice(cursor, match.index), highlight: false })
    parts.push({ text: match[0], highlight: true })
    cursor = match.index + match[0].length
    if (match[0].length === 0) re.lastIndex += 1
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), highlight: false })
  return parts.length ? parts : [{ text, highlight: false }]
}

/** A ~radius-char window around the first term occurrence in `source`, highlighted. */
function buildSnippet(source: string, terms: string[], radius = 70): SnippetPart[] {
  const lower = source.toLowerCase()
  let bestIndex = -1
  let bestLength = 0
  for (const term of terms) {
    const i = lower.indexOf(term.toLowerCase())
    if (i !== -1 && (bestIndex === -1 || i < bestIndex)) {
      bestIndex = i
      bestLength = term.length
    }
  }
  if (bestIndex === -1) {
    const clipped = source.length > radius * 2 ? `${source.slice(0, radius * 2)}…` : source
    return [{ text: clipped, highlight: false }]
  }
  const start = Math.max(0, bestIndex - radius)
  const end = Math.min(source.length, bestIndex + bestLength + radius)
  let windowText = source.slice(start, end)
  if (start > 0) windowText = `…${windowText}`
  if (end < source.length) windowText = `${windowText}…`
  return highlightTerms(windowText, terms)
}

// ── Search ──────────────────────────────────────────────────────────────────

/** Case-insensitive AND-of-terms search. Ranks title > description > heading > body, with a bonus when the title starts with the query. */
export function searchDocs<G extends string>(
  index: SearchDoc<G>[],
  rawQuery: string
): SearchMatch<G>[] {
  const query = rawQuery.trim().toLowerCase()
  if (!query) return []
  const terms = query.split(/\s+/).filter(Boolean)

  const results: SearchMatch<G>[] = []

  for (const doc of index) {
    const titleL = doc.title.toLowerCase()
    const descL = doc.description.toLowerCase()
    const bodyL = doc.body.toLowerCase()
    const headingsText = doc.headings.join(' • ')
    const headingsL = headingsText.toLowerCase()

    const matchesAll = terms.every(
      (t) => titleL.includes(t) || descL.includes(t) || headingsL.includes(t) || bodyL.includes(t)
    )
    if (!matchesAll) continue

    const firstTerm = terms[0]
    let field: SearchField
    let score: number
    if (titleL.includes(firstTerm)) {
      field = 'title'
      score = 100
      if (titleL.startsWith(firstTerm)) score += 20
    } else if (descL.includes(firstTerm)) {
      field = 'description'
      score = 70
    } else if (headingsL.includes(firstTerm)) {
      field = 'heading'
      score = 50
    } else {
      field = 'body'
      score = 30
    }

    const sourceText =
      field === 'title'
        ? doc.title
        : field === 'description'
          ? doc.description
          : field === 'heading'
            ? headingsText
            : doc.body

    results.push({ doc, field, snippet: buildSnippet(sourceText, terms), score, terms })
  }

  results.sort((a, b) => b.score - a.score || a.doc.title.localeCompare(b.doc.title))
  return results
}

/** Groups matches in the configured group order, capping each group so one prolific type cannot crowd out the rest. */
export function groupMatches<G extends string>(
  matches: SearchMatch<G>[],
  { order, labels, maxPerGroup = 6 }: SearchGroupConfig<G> & { maxPerGroup?: number }
): SearchGroupResult<G>[] {
  const byGroup = new Map<G, SearchMatch<G>[]>()
  for (const match of matches) {
    const arr = byGroup.get(match.doc.group) ?? []
    arr.push(match)
    byGroup.set(match.doc.group, arr)
  }
  const out: SearchGroupResult<G>[] = []
  for (const group of order) {
    const arr = byGroup.get(group)
    if (!arr?.length) continue
    out.push({ group, groupLabel: labelOf(labels, group), matches: arr.slice(0, maxPerGroup) })
  }
  return out
}
