/**
 * Pure formatters for `/llms.txt` and `/llms-full.txt` answer-engine indexes.
 *
 * They do NOT filter: the caller owns published-only filtering and passes the
 * explicit list. Structural `LlmsDoc`/`LlmsSite` shapes keep them pure.
 *
 * Every consumer-specific choice is a parameter (docs packaging plan, T1, decision
 * D3): which surfaces come first, what each is called, where a document's
 * machine-readable twin lives, and which surfaces read newest-first. The template
 * serves Markdown twins at `/md/...`; another host may serve them at `/knowledge/docs/raw/...`.
 */
import { isParseableDate } from './content-types.ts'

export interface LlmsDoc {
  title: string
  description: string
  category?: string
  permalink: string
  /** Absent on page-base documents, which have no publish date. */
  date?: string
  /** Only the article base computes one; `Updated: undefined` is not emitted. */
  dateModified?: string
  /** The raw authored MDX. A document without it is skipped by `buildLlmsFull`. */
  body?: string
  /** Which content type (surface) produced this document. */
  collection?: string
}

export interface LlmsSite {
  name: string
  description: string
  url: string
}

export type LlmsSortPolicy = 'newest-first' | 'authored'

export interface LlmsIndexOptions {
  /** Surfaces listed first, in this order. Any other surface follows, alphabetically. */
  order?: readonly string[]
  /** Section heading per surface. A surface without one is headed by its own name. */
  headings?: Readonly<Record<string, string>>
  /** The URL path of a document's machine-readable twin, or null when it has none. */
  twinHref?: (permalink: string) => string | null
  /** Dated streams read newest-first; reference material keeps its authored order. */
  sortPolicy?: (surface: string) => LlmsSortPolicy
}

/**
 * Grouped by SURFACE (the content type), not by blog category: docs carry
 * `section`, help carries its own `category`, and a changelog release carries
 * neither, so grouping on `category` sent them all to one "Other" bucket.
 *
 * Links point at the machine-readable twin where one exists, so an agent does not
 * need a second request to find the form it already knew existed.
 */
export function buildLlmsIndex(
  docs: LlmsDoc[],
  site: LlmsSite,
  options: LlmsIndexOptions = {}
): string {
  const {
    order = [],
    headings = {},
    twinHref = () => null,
    sortPolicy = () => 'authored',
  } = options
  const bySurface = new Map<string, LlmsDoc[]>()
  for (const d of docs) {
    const key = d.collection ?? 'pages'
    const list = bySurface.get(key) ?? []
    list.push(d)
    bySurface.set(key, list)
  }

  const ordered = [
    ...order.filter((k) => bySurface.has(k)),
    ...[...bySurface.keys()].filter((k) => !order.includes(k)).sort(),
  ]

  const lines = [`# ${site.name}`, '', `> ${site.description}`, '']
  for (const key of ordered) {
    const list = bySurface.get(key)
    if (!list?.length) continue
    lines.push(`## ${Object.hasOwn(headings, key) ? headings[key] : key}`, '')

    // An undated OR unparseable date sorts last, after every real date (pre-1970
    // included), keeping its authored order. A NaN or a 0 sentinel in the
    // comparator would scramble the group or rank a real old date below garbage.
    const entries = sortPolicy(key) === 'newest-first' ? [...list].sort(newestFirst) : list

    for (const d of entries) {
      const twin = twinHref(d.permalink)
      const href = `${site.url}${twin ?? d.permalink}`
      const alt = twin ? ` (HTML: ${site.url}${d.permalink})` : ''
      lines.push(`- [${d.title}](${href}): ${d.description}${alt}`)
    }
    lines.push('')
  }
  return lines.join('\n').trimEnd() + '\n'
}

function newestFirst(a: LlmsDoc, b: LlmsDoc): number {
  const x = isParseableDate(a.date) ? Date.parse(a.date) : null
  const y = isParseableDate(b.date) ? Date.parse(b.date) : null
  if (x === null) return y === null ? 0 : 1
  if (y === null) return -1
  return y - x
}

/**
 * Each document's RAW MDX, separated by `---`. A document with no raw body is
 * SKIPPED rather than failing the whole output, and `Updated:` is emitted only for
 * a document that knows when it changed.
 */
export function buildLlmsFull(docs: LlmsDoc[], site: LlmsSite): string {
  const blocks = docs
    .filter((d): d is LlmsDoc & { body: string } => typeof d.body === 'string')
    .map((d) => {
      const head = [`# ${d.title}`, `URL: ${site.url}${d.permalink}`]
      if (d.dateModified) head.push(`Updated: ${d.dateModified}`)
      return `${head.join('\n')}\n\n${d.body.trim()}`
    })

  if (!blocks.length) return ''
  return blocks.join('\n\n---\n\n') + '\n'
}
