/**
 * Content quality analyzer (instrument-first measurement; reusable as Phase 2's
 * `lint_draft` core).
 *
 * Pure + deterministic. Internal-link extraction uses the repo's existing
 * remark-mdx mdast parse (mirrors `lib/geo/extract.ts`) so it correctly ignores
 * images, code fences, JSX `src` attributes, and external/anchor links — a naive
 * regex misfires on all of those.
 */
import { unified } from 'unified'
import { FAQ_BOUNDS } from './content-types.ts'
import { revealDay } from './search.ts'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkMdx from 'remark-mdx'
import type { Root } from 'mdast'

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkMdx)

function parse(mdx: string): Root {
  try {
    return processor.parse(mdx) as Root
  } catch {
    return { type: 'root', children: [] }
  }
}

/** mdast `link` node shape we read (url + children + position). */
interface LinkLike {
  type?: string
  url?: unknown
  children?: unknown
  position?: { start?: { line?: number } }
}

/** A resolved internal `/blog/<slug>` link edge with its anchor text + source line. */
export interface InternalLink {
  slug: string
  url: string
  anchorText: string
  line: number
}

/** Concatenate the visible text of an mdast node's descendants. */
function nodeText(node: LinkLike): string {
  const out: string[] = []
  const walk = (n: { value?: unknown; children?: unknown }): void => {
    if (typeof n.value === 'string') out.push(n.value)
    if (Array.isArray(n.children)) for (const c of n.children as LinkLike[]) walk(c)
  }
  walk(node as { value?: unknown; children?: unknown })
  return out.join('').replace(/\s+/g, ' ').trim()
}

/** Slug from an internal `/blog/<slug>` url, else null (external/anchor/relative-other). */
function internalSlug(url: string): string | null {
  const match = url.match(/^\/blog\/([^/#?]+)/)
  return match ? match[1] : null
}

/**
 * The path component of an internal absolute URL (starts with `/`, not `//` or external).
 * Strips fragment and query so `/comparisons/foo#section` → `/comparisons/foo`.
 * Returns null for external URLs, anchor-only links, and relative paths.
 */
function internalPath(url: string): string | null {
  // Must start with `/` but not `//` (protocol-relative = external)
  if (!url.startsWith('/') || url.startsWith('//')) return null
  // Anchor-only (#section) — no path component
  if (url.startsWith('#')) return null
  // Strip fragment and query, keep the path
  const withoutFragment = url.split('#')[0].split('?')[0]
  // A trailing slash is the same document (`/blog/x/` is `/blog/x`): without this, a draft
  // link with one read as an extra segment and escaped the broken-link check.
  const path = withoutFragment.length > 1 ? withoutFragment.replace(/\/+$/, '') : withoutFragment
  return path || null
}

function collectLinks(node: LinkLike, out: InternalLink[]): void {
  // Only mdast `link` nodes carry a navigable url; `image` nodes are a distinct
  // type (so excluded), and code/inlineCode have no children we recurse into.
  if (node.type === 'link' && typeof node.url === 'string') {
    const slug = internalSlug(node.url)
    if (slug) {
      out.push({
        slug,
        url: node.url,
        anchorText: nodeText(node),
        line: node.position?.start?.line ?? 0,
      })
    }
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children as LinkLike[]) collectLinks(child, out)
  }
}

function collectPaths(node: LinkLike, out: string[]): void {
  if (node.type === 'link' && typeof node.url === 'string') {
    const path = internalPath(node.url)
    if (path) out.push(path)
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children as LinkLike[]) collectPaths(child, out)
  }
}

/** All internal `/blog/<slug>` link edges (duplicates preserved) with anchor text + line. */
export function extractInternalLinks(mdx: string): InternalLink[] {
  const out: InternalLink[] = []
  collectLinks(parse(mdx) as unknown as LinkLike, out)
  return out
}

/** Internal post slugs referenced by real markdown links in the MDX body (unique). */
export function extractInternalSlugs(mdx: string): string[] {
  // Reference links (`[text][ref]`) count too, through the definition they use:
  // a reference to a draft is as broken as an inline link to it.
  const referenced = referencedPaths(mdx)
    .map((path) => internalSlug(path))
    .filter((slug): slug is string => slug !== null)
  return [...new Set([...extractInternalLinks(mdx).map((l) => l.slug), ...referenced])]
}

/** Internal paths that USED reference definitions resolve to (first definition wins). */
function referencedPaths(mdx: string): string[] {
  const out: string[] = []
  collectDefinitionPaths(parse(mdx) as unknown as LinkLike, out)
  return out
}

/**
 * All unique internal absolute paths referenced in the MDX body (any content type).
 * Strips fragment/query: `/comparisons/foo#section` → `/comparisons/foo`.
 * Excludes external, protocol-relative, and anchor-only links.
 */
export function extractInternalPaths(mdx: string): string[] {
  const raw: string[] = []
  const tree = parse(mdx) as unknown as LinkLike
  collectPaths(tree, raw)
  // Reference links resolve through their (used, first) definition, as inline links do.
  collectDefinitionPaths(tree, raw)
  return [...new Set(raw)]
}

/** Referenced internal slugs that are not in the published set (broken links). */
export function brokenInternalLinks(mdx: string, publishedSlugs: Set<string>): string[] {
  return extractInternalSlugs(mdx).filter((slug) => !publishedSlugs.has(slug))
}

/**
 * Referenced internal paths that are not in the published-permalink set.
 * Use when the corpus spans multiple content types (paths like `/comparisons/foo`).
 */
export function brokenInternalPaths(mdx: string, publishedPaths: Set<string>): string[] {
  return extractInternalPaths(mdx).filter((path) => !publishedPaths.has(path))
}

/**
 * Whether a path is a CONTENT-DOCUMENT permalink under one of the registered
 * document route prefixes — i.e. exactly `<prefix>/<single-segment>` (e.g.
 * `/blog/my-post`, `/comparisons/a-vs-b`). This is the ONLY shape we treat as a
 * checkable document link in path mode.
 *
 * Deliberately excludes:
 *  - the bare listing (`/blog`, `/comparisons`) — a route, not a document;
 *  - deeper archive routes (`/blog/author/jane`, `/blog/tag/x`) — extra segments
 *    under a document prefix are archives, not documents;
 *  - any path NOT under a non-empty document prefix (`/tags/x`, `/contact`, `/`,
 *    and bare top-level `/<slug>` page links — pages use routeBase `''`, which is
 *    not a checkable prefix, matching legacy slug-mode which never checked them).
 */
function isCheckableDocumentPath(path: string, documentRoutePrefixes: readonly string[]): boolean {
  for (const prefix of documentRoutePrefixes) {
    if (!prefix) continue // skip the empty (pages) routeBase — not a checkable namespace
    if (!path.startsWith(prefix + '/')) continue
    const rest = path.slice(prefix.length + 1)
    // Exactly one segment after the prefix → a document permalink (no further `/`).
    if (rest.length > 0 && !rest.includes('/')) return true
  }
  return false
}

/**
 * Broken document-link check scoped to the registered document route prefixes.
 * Only paths shaped like `<prefix>/<slug>` are candidates; everything else
 * (static routes, tag/author archives, listings, root, top-level page links) is
 * out of scope and never reported. A candidate is broken iff it is absent from
 * the published-permalink corpus.
 */
export function brokenDocumentPaths(
  mdx: string,
  publishedPaths: Set<string>,
  documentRoutePrefixes: readonly string[]
): string[] {
  return extractInternalPaths(mdx).filter(
    (path) => isCheckableDocumentPath(path, documentRoutePrefixes) && !publishedPaths.has(path)
  )
}

/** A link target's path with any trailing slash removed (`/blog/x/` is `/blog/x`). */
function canonicalPath(path: string): string {
  return path.length > 1 && path.endsWith('/') ? path.replace(/\/+$/, '') : path
}

/** A reference label, normalized as CommonMark matches it (case-folded, whitespace collapsed). */
function referenceKey(identifier: unknown): string {
  return String(identifier ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

/**
 * Internal paths that reference LINKS (`[text][ref]`, `[ref][]`, `[ref]`) actually resolve
 * to: only definitions some link uses, and the FIRST definition of a label wins, as in
 * CommonMark. Unused or shadowed definitions are not links.
 */
function collectDefinitionPaths(node: LinkLike, out: string[]): void {
  const definitions = new Map<string, string>()
  const used = new Set<string>()
  const walk = (n: LinkLike & { identifier?: unknown }): void => {
    if (n.type === 'definition' && typeof n.url === 'string') {
      const key = referenceKey(n.identifier)
      if (!definitions.has(key)) definitions.set(key, n.url)
    }
    if (n.type === 'linkReference') used.add(referenceKey(n.identifier))
    if (Array.isArray(n.children)) for (const c of n.children as LinkLike[]) walk(c)
  }
  walk(node)
  for (const key of used) {
    const url = definitions.get(key)
    const path = url === undefined ? null : internalPath(url)
    if (path) out.push(path)
  }
}

/**
 * Links to SCHEDULED content: a non-draft, future-dated document is in the
 * published-permalink corpus (it resolves on its date), so the link is not broken, but the
 * reader would hit a 404 until then. One WARNING per scheduled target, naming its date; never
 * an error, so publishing is unchanged. `scheduled` maps a permalink to its day (YYYY-MM-DD).
 * Inline links and reference definitions both count; a trailing slash is the same path.
 */
export function scheduledLinkFindings(
  mdx: string,
  scheduled: ReadonlyMap<string, string>,
  /**
   * The linking document itself: no warning for a link to itself, nor to a target live by
   * its own reveal day (no reader can reach the link before the target goes live).
   */
  source: { permalink?: string; date?: string } = {}
): LintFinding[] {
  if (scheduled.size === 0) return []
  const ownDay = source.date ? revealDay(source.date) : undefined
  const relevant = new Map(
    [...scheduled].filter(
      ([path, day]) => path !== source.permalink && !(ownDay !== undefined && day <= ownDay)
    )
  )
  if (relevant.size === 0) return []
  return scheduledLinkTargets(mdx, relevant).map((path) => ({
    level: 'warn' as const,
    code: 'links-scheduled',
    message: `Links to scheduled content: ${path} goes live on ${relevant.get(path)}.`,
  }))
}

/** The scheduled permalinks a body links to (canonical, unique, in order). */
export function scheduledLinkTargets(
  mdx: string,
  scheduled: ReadonlyMap<string, string>
): string[] {
  const raw: string[] = []
  const tree = parse(mdx) as unknown as LinkLike
  collectPaths(tree, raw)
  collectDefinitionPaths(tree, raw)
  return [...new Set(raw.map(canonicalPath))].filter((path) => scheduled.has(path))
}

/** Whether a body has any internal link at all (a cheap guard before reading a corpus). */
export function hasInternalLinks(mdx: string): boolean {
  const raw: string[] = []
  const tree = parse(mdx) as unknown as LinkLike
  collectPaths(tree, raw)
  collectDefinitionPaths(tree, raw)
  return raw.length > 0
}

export function internalLinkCount(mdx: string): number {
  return extractInternalSlugs(mdx).length
}

/** A draft with no outbound internal links (links to nothing in the corpus). */
export function isOrphan(mdx: string): boolean {
  return internalLinkCount(mdx) === 0
}

// ---------------------------------------------------------------------------
// Dedup similarity — token-set cosine over MDX-stripped title + body.
// ---------------------------------------------------------------------------

const STOP = new Set(
  'the a an and or of to in is for on with your you this that it as at be by from are our'.split(
    ' '
  )
)

/** Strip MDX/JSX/code/markdown punctuation to plain comparable words. */
function tokens(text: string): Map<string, number> {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, ' ') // fenced code
    .replace(/`[^`]*`/g, ' ') // inline code
    .replace(/<[^>]+>/g, ' ') // JSX / HTML tags
    .replace(/!?\[[^\]]*\]\([^)]*\)/g, ' ') // links + images
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .toLowerCase()
  const counts = new Map<string, number>()
  for (const w of cleaned.split(/\s+/)) {
    if (w.length < 3 || STOP.has(w)) continue
    counts.set(w, (counts.get(w) ?? 0) + 1)
  }
  return counts
}

function cosine(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0
  for (const [w, av] of a) {
    const bv = b.get(w)
    if (bv) dot += av * bv
  }
  const mag = (m: Map<string, number>) => Math.sqrt([...m.values()].reduce((s, v) => s + v * v, 0))
  const denom = mag(a) * mag(b)
  return denom === 0 ? 0 : dot / denom
}

export interface CorpusDoc {
  slug: string
  title: string
  body: string
}

/** Max similarity of a draft to any corpus doc → the dedup signal. */
export function dedupeSignal(
  draft: { title: string; body: string },
  corpus: CorpusDoc[]
): { topSlug: string | null; score: number } {
  const draftTokens = tokens(`${draft.title} ${draft.title} ${draft.body}`)
  let topSlug: string | null = null
  let score = 0
  for (const doc of corpus) {
    const s = cosine(draftTokens, tokens(`${doc.title} ${doc.title} ${doc.body}`))
    if (s > score) {
      score = s
      topSlug = doc.slug
    }
  }
  return { topSlug, score }
}

// ---------------------------------------------------------------------------
// lint_draft — the deterministic quality gate surfaced in propose_review.
// Composes broken-link integrity, semantic dedup (precomputed; the embed call
// lives at the wiring boundary), and frontmatter quality. Pure.
// ---------------------------------------------------------------------------

export interface LintFinding {
  level: 'error' | 'warn' | 'info'
  code: string
  message: string
}

// ---------------------------------------------------------------------------
// Anti-slop copy checks (borrowed from the taste-skill deny-list, 2026-06-15).
// Deterministic "AI tell" flags for marketing/blog prose. All non-blocking
// (warn/info) — they nudge an editor, they never gate publish. The qualitative
// complement (unsupported claims, fabricated stats, weak thesis) lives in the
// LLM editorial pass, not here, because those need context a regex can't see.
// ---------------------------------------------------------------------------

/** Strip fenced + inline code so prose checks don't fire on code samples. */
function stripCode(body: string): string {
  return body.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ')
}

/** Hype/filler verbs — the most reliable AI-marketing-copy tell. */
const SLOP_FILLER =
  /\b(elevate|seamless(?:ly)?|unleash|supercharge|turbocharge|revolutioniz(?:e|ing)|revolutionary|game[- ]chang(?:er|ing)|cutting[- ]edge|next[- ]gen(?:eration)?|effortless(?:ly)?|unparalleled|best[- ]in[- ]class|world[- ]class)\b/gi

/** Cliché filler phrases / hollow openers. */
const SLOP_CLICHE =
  /(in today'?s (?:fast[- ]paced|digital) world|ever[- ]evolving|it'?s (?:important|worth) (?:to note|noting)|when it comes to|at the end of the day|needless to say|in conclusion|look no further|d[ei]lve into|in the world of|harness the power)/gi

/** Leftover placeholder / dummy content that should never reach publish. */
const SLOP_PLACEHOLDER =
  /(lorem ipsum|lipsum|\bacme\b|john doe|jane doe|your company name|\[insert\b|\btktk\b|\bxxxx+\b)/gi

function uniqueMatches(re: RegExp, text: string, cap = 6): string[] {
  const seen = new Set<string>()
  for (const m of text.matchAll(re)) {
    seen.add(m[0].toLowerCase().trim())
    if (seen.size >= cap) break
  }
  return [...seen]
}

/** The anti-slop copy pass — returns non-blocking findings for an editor. */
export function antiSlopFindings(body: string): LintFinding[] {
  const out: LintFinding[] = []
  const prose = stripCode(body)

  const filler = uniqueMatches(SLOP_FILLER, prose)
  if (filler.length > 0) {
    out.push({
      level: 'warn',
      code: 'slop-filler-verb',
      message: `Filler/hype words (an AI-copy tell): ${filler.join(', ')} — prefer concrete, specific verbs`,
    })
  }

  const cliche = uniqueMatches(SLOP_CLICHE, prose)
  if (cliche.length > 0) {
    out.push({
      level: 'warn',
      code: 'slop-cliche-phrase',
      message: `Cliché filler phrases: ${cliche.join('; ')} — cut or rewrite`,
    })
  }

  const placeholder = uniqueMatches(SLOP_PLACEHOLDER, prose)
  if (placeholder.length > 0) {
    out.push({
      level: 'warn',
      code: 'slop-placeholder',
      message: `Leftover placeholder/dummy content: ${placeholder.join(', ')} — replace before publish`,
    })
  }

  // Em-dash DENSITY (taste-skill's #1 tell is overuse, not any single use).
  const words = prose.split(/\s+/).filter(Boolean).length
  const emdashes = (prose.match(/—/g) || []).length
  if (words >= 200 && emdashes / words > 0.015) {
    out.push({
      level: 'info',
      code: 'slop-emdash-density',
      message: `High em-dash density (${emdashes} in ~${words} words) — a common AI-copy tell; vary the punctuation`,
    })
  }

  return out
}

export interface LintDraftInput {
  body: string
  frontmatter: {
    title?: string
    description?: string
    tags?: string[]
    heroImage?: string
    heroImageAlt?: string
    faq?: { q?: string; a?: string }[]
  }
  publishedSlugs: Set<string>
  /**
   * The HARD schema maximum for `description` on this document's base type —
   * 160 for article-base, 180 for page-base. See `articleBaseFields` /
   * `pageBaseFields`. Resolve it with `descriptionMaxForBase(descriptor.base)`.
   *
   * NOT the SEO recommendation (120–160), which stays a separate `warn`. This
   * is the length past which Velite refuses the document, so under
   * `velite --strict` exceeding it is a build failure and the gate must reject
   * it too — otherwise a publish succeeds, commits, serves instantly under
   * `CONTENT_READ_SOURCE=runtime`, and kills every later production deploy.
   *
   * WHEN OMITTED THE HARD CHECK DOES NOT RUN. It previously defaulted to the
   * article maximum, which blocked legal 161–180-char page-base descriptions
   * from every caller that did not know the base (`buildGateDoc`, the MCP
   * proposal path) — the gate rejecting what the build accepts, i.e. the same
   * disagreement pointing the other way. The costs are asymmetric: a missed
   * check is caught by the strict build minutes later, a false block stops a
   * human publishing correct content with no recourse. So an unknown bound
   * means "do not guess", never "assume the strictest".
   */
  descriptionMaxLength?: number
  /**
   * The HARD schema maximum for `title` (`titleMaxLength`, default
   * `DEFAULT_TITLE_MAX` = 100). Consumer-configurable via
   * `buildContentCollections({ titleMaxLength })`, so — same reasoning as
   * `descriptionMaxLength` — the hard check only runs when a caller passes the
   * resolved value.
   */
  titleMaxLength?: number
  /**
   * Whether this document's base declares `faq` (article-base only — see
   * `baseDeclaresFaq`). OMITTED MEANS THE FAQ CHECKS DO NOT RUN, same
   * do-not-guess rule as the other bounds: `pageBaseFields` has no `faq`, so
   * Velite strips the key and accepts the document, and blocking it here would
   * reject what the build allows.
   */
  faqDeclared?: boolean
  /**
   * Issues from validating the raw frontmatter against THE REAL base schema,
   * computed by the caller via `validateBaseFrontmatter` in
   * `content-schema.mjs`.
   *
   * PASSED IN rather than imported here, and that is load-bearing: the schema
   * module imports `velite`, which pulls esbuild's native binary into whatever
   * bundles it. Importing it from this file dragged the entire build toolchain
   * into the Next SERVER bundle through `app/studio/actions.ts` and broke
   * `next build`. A gate that runs in a server action cannot depend on the
   * build tool, so the build-time caller does the parse and hands over the
   * result.
   *
   * Callers that CAN supply this: `scripts/content-gate.mjs` (a Node script
   * that reads the files). Callers that cannot: the studio publish path, which
   * receives an already-coerced `ContentDocumentDetail` and has no raw
   * frontmatter to validate — see the note in `studio-publish.ts`.
   */
  schemaIssues?: readonly { path: string; message: string }[]
  /**
   * When present, use full-path broken-link checking (cross-type corpus: paths like
   * `/blog/slug`, `/comparisons/slug`, `/page-slug`). Takes precedence over
   * `publishedSlugs` for the broken-link rule; `publishedSlugs` is still used
   * by callers that only have post slugs (backward compat).
   */
  publishedPaths?: Set<string>
  /**
   * In path mode (`publishedPaths` set), the registered NON-EMPTY document route
   * prefixes (e.g. `['/blog', '/comparisons']`). When provided, only links shaped
   * like `<prefix>/<slug>` are checkable broken-document candidates; links outside
   * any document namespace (static routes, tag/author archives, listings, root,
   * bare top-level page links) are out of scope and never block. When omitted,
   * path mode falls back to checking EVERY internal absolute path (legacy
   * cross-type behavior).
   */
  documentRoutePrefixes?: readonly string[]
  /** Optional precomputed semantic dedup (nearest published post by embedding cosine). */
  semantic?: { nearest: { slug: string; score: number } | null; threshold: number }
  /**
   * Scheduled documents (permalink → reveal day), for the WARNING-level "Links to scheduled
   * content" finding. A scheduled document is LINKABLE
   * (it is in the corpus); the warning names when it goes live. Never an error.
   */
  scheduled?: ReadonlyMap<string, string>
  /** The linking document (its permalink and date), for the scheduled warning's filter. */
  scheduledSource?: { permalink?: string; date?: string }
}

export function lintDraft(input: LintDraftInput): { ok: boolean; findings: LintFinding[] } {
  const findings: LintFinding[] = []

  if (input.publishedPaths) {
    // Cross-type corpus. When the registered document route prefixes are supplied,
    // scope the check to true document permalinks (`<prefix>/<slug>`) so legitimate
    // non-document links (tag/author archives, listings, static routes, root,
    // top-level page links) never block. Without prefixes, fall back to checking
    // every internal absolute path (legacy cross-type behavior).
    const broken = input.documentRoutePrefixes
      ? brokenDocumentPaths(input.body, input.publishedPaths, input.documentRoutePrefixes)
      : brokenInternalPaths(input.body, input.publishedPaths)
    for (const path of broken) {
      findings.push({
        level: 'error',
        code: 'broken-link',
        message: `Broken internal link: ${path} (no matching published document)`,
      })
    }
  } else {
    for (const slug of brokenInternalLinks(input.body, input.publishedSlugs)) {
      findings.push({
        level: 'error',
        code: 'broken-link',
        message: `Broken internal link: /blog/${slug} (no such published post)`,
      })
    }
  }

  const sem = input.semantic
  if (sem?.nearest && sem.nearest.score >= sem.threshold) {
    findings.push({
      level: 'warn',
      code: 'semantic-duplicate',
      message: `Semantically similar to /blog/${sem.nearest.slug} (${sem.nearest.score.toFixed(2)}) — confirm this is not a duplicate`,
    })
  }

  const fm = input.frontmatter
  if (fm.heroImage && !fm.heroImageAlt?.trim()) {
    findings.push({
      level: 'error',
      code: 'hero-alt-missing',
      message: 'heroImage is set without heroImageAlt (alt text is required)',
    })
  }
  // ASK THE SCHEMA. Required fields, types, enums, numbers, booleans and nested
  // shapes all come from the real `articleBaseFields`/`pageBaseFields`, so the
  // gate cannot drift from the build the way a hand-maintained list did.
  // Paths already reported by a specific finding below are skipped, so a
  // too-long title reads as one actionable message rather than two.
  const schemaIssues = input.schemaIssues ?? []
  const coveredPaths = new Set<string>()

  // RAW, not trimmed: `s.string().max()` measures the value Velite receives, so
  // a title that is within the bound only after trimming would pass here and be
  // rejected by the build — the two gates disagreeing again, over whitespace.
  // The SEO-style recommendations below keep using the trimmed value, because
  // those are about the prose, not about what the schema accepts.
  const rawTitle = fm.title ?? ''
  if (input.titleMaxLength !== undefined && rawTitle.length > input.titleMaxLength) {
    coveredPaths.add('title')
    findings.push({
      level: 'error',
      code: 'title-too-long-for-schema',
      message: `title is ${rawTitle.length} chars, over the ${input.titleMaxLength}-char schema maximum — Velite would reject this document and \`velite --strict\` would fail the build`,
    })
  }

  const desc = fm.description?.trim() ?? ''
  const rawDesc = fm.description ?? ''
  const descMax = input.descriptionMaxLength
  // RAW for the schema bound — see the title note above.
  if (descMax !== undefined && rawDesc.length > descMax) {
    coveredPaths.add('description')
    // ERROR, not warn: past this length Velite refuses the document and
    // `velite --strict` fails the build. Blocking here can never block a
    // publish that would otherwise have built — it only moves the failure
    // from "every future production deploy" to "this publish attempt".
    findings.push({
      level: 'error',
      code: 'description-too-long-for-schema',
      message: `description is ${rawDesc.length} chars, over the ${descMax}-char schema maximum — Velite would reject this document and \`velite --strict\` would fail the build`,
    })
  } else if (desc.length > 0 && (desc.length < 120 || desc.length > 160)) {
    findings.push({
      level: 'warn',
      code: 'description-length',
      message: `description is ${desc.length} chars (recommended 120–160 for SEO)`,
    })
  }
  for (const issue of schemaIssues) {
    if (coveredPaths.has(issue.path)) continue
    findings.push({
      level: 'error',
      code: 'schema-invalid',
      message: `${issue.path}: ${issue.message} — \`velite --strict\` would reject this document`,
    })
  }

  const tagCount = fm.tags?.length ?? 0
  if (tagCount > 0 && (tagCount < 3 || tagCount > 5)) {
    findings.push({
      level: 'warn',
      code: 'tag-count',
      message: `${tagCount} tags (recommended 3–5)`,
    })
  }

  const faq = fm.faq
  if (input.faqDeclared && faq && faq.length > 0) {
    // TWO different facts, and they used to share ONE code.
    //
    // `faqSchema` is `q: s.string().min(1)` / `a: s.string().min(1)`, and it
    // does NOT trim. So:
    //   - a MISSING key, or `''`, has raw length 0 — the build REJECTS it.
    //   - a whitespace-only value has raw length >= 1 — the build ACCEPTS it
    //     (probed: exit 0), and blocking it is our own editorial strictness.
    //
    // Reporting both as `faq-empty-entry` made the publish gate treat the
    // first as editorial and let it through, because the harness classifies by
    // CODE: the build rejected the document and the gate published it anyway —
    // a leak, in the contract built to rule leaks out. One diagnostic code
    // standing in for two facts is why the gate could not tell them apart.
    let hasWhitespaceOnly = false
    let hasSchemaEmpty = false
    for (const entry of faq) {
      const q = entry.q?.trim() ?? ''
      const a = entry.a?.trim() ?? ''
      // RAW for the hard caps and for emptiness — both are what the schema
      // measures. Only THINNESS stays trimmed: that one is about content.
      const rawQ = entry.q ?? ''
      const rawA = entry.a ?? ''
      // EVERY SCHEMA CHECK RUNS BEFORE ANY `continue`.
      //
      // `q: ' '.repeat(301)` is BOTH whitespace-only and over `max(300)`. An
      // earlier version skipped to the editorial branch and emitted only
      // `faq-empty-entry`, which is deliberately not a SCHEMA code — so the
      // build rejected the document and the publish gate allowed it.
      //
      // An entry can violate SEVERAL rules at once, so nothing that classifies
      // may `continue` before every schema rule has been evaluated. That is
      // why emptiness is recorded below rather than above: `q: ''` with a
      // 3000-char `a` used to report only the emptiness and lose the cap.
      // (That pair did not break parity — the emptiness code is schema-class
      // and blocks on both arms — but it is the same shape, so it is gone
      // rather than argued about.)
      //
      // ERROR, not warn: these are the HARD caps in `faqSchema`
      // (`q.max(300)` / `a.max(1200)`), so under `velite --strict` exceeding
      // one fails the build. They are base-INDEPENDENT constants, so unlike
      // the description bound there is no caller that legitimately does not
      // know them and nothing to thread — the gate can always enforce them.
      if (rawQ.length > FAQ_BOUNDS.questionMax) {
        findings.push({
          level: 'error',
          code: 'faq-q-too-long',
          message: `FAQ question is ${rawQ.length} chars, over the ${FAQ_BOUNDS.questionMax}-char schema maximum — \`velite --strict\` would fail the build`,
        })
      }
      if (rawA.length > FAQ_BOUNDS.answerMax) {
        findings.push({
          level: 'error',
          code: 'faq-a-too-long',
          message: `FAQ answer is ${rawA.length} chars, over the ${FAQ_BOUNDS.answerMax}-char schema maximum — \`velite --strict\` would fail the build`,
        })
      }
      // Emptiness is a schema fact too, so it is recorded here — AFTER the
      // caps, so an entry that is both empty in one field and over the cap in
      // the other reports both rather than only the first one found.
      if (rawQ.length === 0 || rawA.length === 0) {
        hasSchemaEmpty = true
        continue
      }
      // Editorial and thinness LAST: both are judgements about content, and a
      // value that already broke a schema rule has been reported above.
      if (!q || !a) {
        hasWhitespaceOnly = true
        continue
      }
      if (q.length < 8 || a.length < 20) {
        findings.push({
          level: 'warn',
          code: 'faq-too-short',
          message: `Thin FAQ entry (q ${q.length}/min 8, a ${a.length}/min 20 chars): "${q.slice(0, 40)}"`,
        })
      }
    }
    if (faq.length > FAQ_BOUNDS.entriesMax) {
      // `faqSchema` caps the ARRAY at 20. There was no lint rule for this at
      // all, so a 21-entry faq passed the gate and failed the strict build.
      findings.push({
        level: 'error',
        code: 'faq-too-many-entries',
        message: `${faq.length} FAQ entries, over the ${FAQ_BOUNDS.entriesMax}-entry schema maximum — \`velite --strict\` would fail the build`,
      })
    }
    if (hasSchemaEmpty) {
      findings.push({
        level: 'error',
        code: 'faq-entry-empty-for-schema',
        message:
          'A faq entry is missing q or a, or has it as an empty string — `s.string().min(1)` rejects it and `velite --strict` would fail the build',
      })
    }
    if (hasWhitespaceOnly) {
      findings.push({
        level: 'error',
        code: 'faq-empty-entry',
        message:
          'A faq entry has a whitespace-only q or a — the build accepts it (min(1) does not trim); blocked here as useless content',
      })
    }
    if (faq.length < 2) {
      findings.push({
        level: 'info',
        code: 'faq-min-count',
        message:
          'Only one FAQ entry — a single canonical Q&A is valid, but most FAQ sections have 2+',
      })
    }
    if (/<FAQ[\s/>]/.test(input.body)) {
      findings.push({
        level: 'warn',
        code: 'faq-duplicated-in-body',
        message:
          'faq frontmatter set AND a <FAQ> block in the body — frontmatter wins; remove the redundant in-body <FAQ>',
      })
    }
  }

  findings.push(...antiSlopFindings(input.body))

  if (input.scheduled) {
    findings.push(...scheduledLinkFindings(input.body, input.scheduled, input.scheduledSource))
  }

  return { ok: !findings.some((f) => f.level === 'error'), findings }
}
