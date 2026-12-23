import { s } from 'velite'
import { ASSET_PROVIDERS } from './asset-provider.ts'
import { extractGeoSchema } from './geo/extract.ts'
import { normalizeFaqEntries } from './geo/faq.ts'
import { dateModifiedOf } from './dates.ts'
import {
  CONTENT_ID_GUIDANCE,
  CONTENT_ID_MAX,
  CONTENT_ID_RE,
  contentIdProblem,
} from './content-id.ts'
import { lastModifiedOf } from './last-modified.ts'
import categoryData from './taxonomy.data.json' with { type: 'json' }
import {
  BUILTIN_CONTENT_TYPES,
  DEFAULT_TITLE_MAX,
  DESCRIPTION_MAX_BY_BASE,
  RAW_BASE_REFUSAL,
  isRawFieldMapBase,
  FAQ_BOUNDS,
  POSTS_TYPE,
  PAGES_TYPE,
  patternFor,
  slugProblem,
  validateContentTypes,
  isParseableDate,
  withSlugGuidance,
} from './content-types.ts'

// Content schema builder — the parameterized Velite collection definitions
// (Phase-0 package-readiness seam, see the shared-package sync model spec).
//
// `velite.config.mjs` is now a thin shell that calls `buildContentCollections()`.
// A consumer can extend post/page
// frontmatter via `extraPostFields` / `extraPageFields` and retune the category
// vocabulary via `categorySlugs` WITHOUT forking this schema — the same
// "customize by composition, not source edit" rule as the data registries.
//
// `contentTypes` extends the registry with additional types (e.g. comparisons).
// Each type drives one Velite collection keyed by descriptor.name.

function isRemoteAsset(src) {
  return /^https?:\/\//i.test(src)
}

function detectProvider(src) {
  if (!isRemoteAsset(src)) return 'static'
  if (src.includes('res.cloudinary.com')) return 'cloudinary'
  if (src.includes('amazonaws.com') || src.includes('.s3.')) return 's3'
  if (src.includes('storage.googleapis.com') || src.includes('googleapis.com/storage')) return 'gcs'
  if (src.includes('blob.vercel-storage.com')) return 'vercel-blob'
  return 'remote'
}

function normalizeAsset(asset, legacySrc, legacyAlt) {
  const src = asset?.src?.trim() || legacySrc?.trim()
  const key = asset?.key?.trim()
  if (!src && !key) return undefined
  return {
    src,
    key,
    alt: asset?.alt?.trim() || legacyAlt?.trim() || '',
    width: asset?.width,
    height: asset?.height,
    provider: asset?.provider || (src ? detectProvider(src) : 'remote'),
    kind: src ? (isRemoteAsset(src) ? 'remote' : 'local') : 'remote',
  }
}

function cleanSlug(rawSlug) {
  const slugParts = rawSlug.split('/')
  return slugParts[slugParts.length - 1] || rawSlug
}

/**
 * The slug this document publishes under, held to the rule the writer and the
 * readers use. Checked HERE because this is the slug Velite actually derives
 * (`foo bar/index.mdx` -> "foo bar") for exactly the files it globs — nothing
 * outside the build can mirror either without drifting (#173).
 *
 * An issue, not a throw: a throw from a transform aborts the whole build
 * without naming the file (#156). Velite reports the issue against the file,
 * and `--strict` makes it fail the build.
 */
function publishedSlug(data, ctx) {
  const slug = cleanSlug(data.slug)
  const problem = slugProblem(slug)
  if (problem) ctx.addIssue({ code: 'custom', message: withSlugGuidance(problem) })
  return slug
}

function getWordStats(content) {
  const words = content.trim().split(/\s+/).filter(Boolean).length
  const wordsPerMinute = 200
  return { wordCount: words, readingTime: Math.max(1, Math.ceil(words / wordsPerMinute)) }
}

const assetSchema = s
  .object({
    src: s.string().optional(),
    key: s.string().optional(),
    alt: s.string().optional(),
    width: s.number().optional(),
    height: s.number().optional(),
    provider: s.enum(ASSET_PROVIDERS).optional(),
  })
  .optional()

const workflowSchema = s
  .object({
    tool: s.string(),
    workflowId: s.string(),
    runId: s.string(),
    contentKey: s.string().optional(),
    agent: s.string().optional(),
    ingestKey: s.string(),
    receivedAt: s.string(),
  })
  .optional()

const faqSchema = s
  .array(
    s.object({
      q: s.string().min(1).max(FAQ_BOUNDS.questionMax),
      a: s.string().min(1).max(FAQ_BOUNDS.answerMax),
    })
  )
  .max(FAQ_BOUNDS.entriesMax)
  .optional()

// Velite's `s.isodate()` with one difference. Velite runs its ISO transform even
// after its own refinement fails, so an unparseable value threw
// `RangeError: Invalid time value` out of the schema and aborted the WHOLE build
// naming no file (#156). Same check, message and output for a valid date; a bad
// value is left as-is for the issue to report against its file.
export const isodate = () =>
  s
    .string()
    .refine(isParseableDate, 'Invalid date string')
    .transform((value) => (isParseableDate(value) ? new Date(value).toISOString() : value))

// The pinned stable id (content-id.ts): required by default, never derived.
// Consumers migrating legacy corpora that predate pinned ids can pass
// `requireContentId: false` to accept omitted `contentId` while still enforcing
// format and `<type>:` prefix whenever one IS present. The format is checked
// here; the `<type>:` prefix needs the descriptor, so the transforms (and
// validateBaseFrontmatter, given `typeName`) check it via `contentIdProblem`.
// Uniqueness is a corpus-wide check in `prepare`.
const contentIdSchema = s
  .string({
    required_error: 'contentId is required: pin one in frontmatter (pnpm content:pin-ids adds it)',
  })
  .max(CONTENT_ID_MAX)
  .regex(CONTENT_ID_RE, CONTENT_ID_GUIDANCE)

const optionalContentIdSchema = contentIdSchema.optional()

/** The `<type>:` prefix rule, reported as an issue against the file. */
function checkContentIdPrefix(data, ctx, typeName) {
  if (typeof data.contentId !== 'string') return
  const problem = contentIdProblem(data.contentId, typeName)
  if (problem) ctx.addIssue({ code: 'custom', path: ['contentId'], message: problem })
}

/**
 * `seo.canonical`'s documented contract (docs/knowledge-content-model.md:21)
 * is "canonical must be absolute http(s)" — nothing about requiring a dot in
 * the host. The previous regex (`/^https?:\/\/[^\s/]+\.[^\s]+$/i`) enforced
 * an undocumented dot requirement that rejected `http://localhost/path` and
 * `http://[::1]/x` (both valid absolute http(s) URLs, and both accepted by
 * `sources[].url`'s looser rule in velite.config.mjs — an inconsistency
 * between the two url-shaped fields), while still accepting an
 * out-of-range port (`https://a.b:99999/`) that isn't a valid URL at all.
 *
 * `new URL()` is the actual absolute-http(s)-URL contract: parseable, with
 * `protocol` exactly `http:` or `https:` and a non-empty `hostname`. This
 * intentionally keeps accepting `localhost`/intranet hosts (canonical only —
 * `sources[].url` is untouched here) rather than second-guessing which hosts
 * are "real" production hosts; that's a product call, not a parser's to make.
 * One-directional widening worth noting: the
 * old regex's `[^\s]+` rejected any whitespace anywhere in the value, while
 * `new URL()` percent-encodes an embedded space rather than rejecting it
 * (e.g. `https://example.com/a b` now passes). Fine for canonical's purpose,
 * but a real, intentional behavior change from the old regex.
 */
export const isAbsoluteHttpUrl = (value) => {
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname !== ''
}

// Per-document overrides of the derived SEO metadata. Each key is optional;
// an absent key keeps the derived value.
function seoSchema(titleMaxLength) {
  return s
    .object({
      title: s.string().min(1).max(titleMaxLength).optional(),
      canonical: s
        .string()
        .refine(isAbsoluteHttpUrl, 'seo.canonical must be an absolute http(s) URL')
        .optional(),
      noindex: s.boolean().optional(),
      ogImage: s.string().min(1).optional(),
    })
    .optional()
}

// `authors[]` holds author-registry slugs. The registry is app data the core
// cannot see, so the consumer passes its slugs in (`authorSlugs`); without them
// any non-empty string is accepted. The free-text `author` string stays.
function authorsSchema(authorSlugs) {
  const item = authorSlugs?.length
    ? s.enum(authorSlugs, {
        errorMap: () => ({
          message: `authors[] must name a registered author slug (${authorSlugs.join(', ')})`,
        }),
      })
    : s.string().min(1)
  return s.array(item).min(1).optional()
}

/**
 * The per-document "this is fictional" flag (S2c). Declared ONCE, here, and
 * spread into BOTH base field sets below, so every article- and page-base type
 * carries it. Optional: absent means not sample. Only the template's own demo
 * documents set it; Studio shows its "Sample data · fictional" chip for them.
 * It is not a base-owned writer key: a Studio edit preserves it as an extra
 * frontmatter key (BASE_OWNED_FRONTMATTER_KEYS omits it on purpose).
 */
const sharedBaseFields = {
  sample: s.boolean().optional(),
}

// A kebab-case id naming something the host renders (a CTA block).
const idSchema = s.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'must be a kebab-case id')

/**
 * Article-base rules that span fields. ONE owner, used by the collection
 * schema AND `validateBaseFrontmatter`, so the publish gate cannot accept what
 * the strict build rejects.
 */
function refineArticleBase(data, ctx) {
  if (data.seriesOrder !== undefined && !data.series) {
    ctx.addIssue({
      code: 'custom',
      path: ['seriesOrder'],
      message: 'seriesOrder is set but series is not: name the series it orders within',
    })
  }
}

// Article base fields (posts and any article-base custom type).
// Returns the EXACT same field declarations as the original inline schema.
function articleBaseFields(options) {
  const {
    categorySchema,
    titleMaxLength,
    extraPostFields,
    authorSlugs,
    requireContentId = true,
  } = options
  return {
    contentId: requireContentId ? contentIdSchema : optionalContentIdSchema,
    title: s.string().max(titleMaxLength),
    description: s.string().max(DESCRIPTION_MAX_BY_BASE.article),
    date: isodate(),
    updatedAt: isodate().optional(),
    author: s.string(),
    // Structured byline: author-registry slugs. `author` above stays the
    // readable fallback for documents (and readers) that predate it.
    authors: authorsSchema(authorSlugs),
    category: categorySchema,
    tags: s.array(s.string()).default([]),
    // Editor-curated related posts (display order); the tag/category ranker
    // fills any remaining slots. Optional → back-compat for posts without it.
    relatedSlugs: s.array(s.string()).optional(),
    featured: s.boolean().default(false),
    draft: s.boolean().default(false),
    workflow: workflowSchema,
    hero: assetSchema,
    heroImage: s.string().optional(),
    heroImageAlt: s.string().optional(),
    faq: faqSchema,
    // A named, ordered run of articles ("Launch week", part 2).
    series: s.string().min(1).optional(),
    seriesOrder: s.number().int().positive().optional(),
    seo: seoSchema(titleMaxLength),
    // The call-to-action block this article ends with, by id.
    cta: idSchema.optional(),
    // The newsletter send this article went out as, so email reach and web
    // reach can be joined per document.
    newsletter: s.object({ sendId: s.string().min(1) }).optional(),
    ...sharedBaseFields,
    slug: s.path(),
    body: s.raw(),
    metadata: s.metadata(),
    excerpt: s.excerpt(),
    toc: s.toc(),
    code: s.mdx({ copyLinkedFiles: false }),
    ...extraPostFields,
  }
}

// Page base fields (pages and any page-base custom type).
//
// Mirrors the original inline schema, plus `body` (see below) — page-base
// types are no longer only "pages": the content-type registry puts docs and
// knowledgebase articles on this base and exposes them on agent surfaces.
function pageBaseFields(options) {
  const { titleMaxLength, extraPageFields, requireContentId = true } = options
  return {
    contentId: requireContentId ? contentIdSchema : optionalContentIdSchema,
    title: s.string().max(titleMaxLength),
    description: s.string().max(DESCRIPTION_MAX_BY_BASE.page),
    // Page-base types carry no publish date; this is the editor's "last
    // meaningful change". Falls back to git (see `lastModified`).
    updatedAt: isodate().optional(),
    draft: s.boolean().default(false),
    workflow: workflowSchema,
    navLabel: s.string().optional(),
    showInNavigation: s.boolean().default(true),
    order: s.number().default(100),
    hero: assetSchema,
    heroImage: s.string().optional(),
    heroImageAlt: s.string().optional(),
    ...sharedBaseFields,
    slug: s.path(),
    // The raw authored MDX, exactly as the article base carries it.
    // `/llms-full.txt` is driven by the registry and emits every type with
    // `surfaces.llms` — which includes the page-base docs and knowledgebase
    // types. Without this field those documents arrived with
    // `body: undefined` and the route 500'd for every type, not just theirs.
    body: s.raw(),
    metadata: s.metadata(),
    excerpt: s.excerpt(),
    toc: s.toc(),
    code: s.mdx({ copyLinkedFiles: false }),
    ...extraPageFields,
  }
}

/**
 * Fields whose schema needs Velite's per-file `meta` and therefore cannot be
 * parsed standalone: `s.path()`, `s.raw()`, `s.metadata()`, `s.excerpt()`,
 * `s.toc()`, `s.mdx()` all read the file being compiled. Verified by probe —
 * they throw "Asynchronous transform encountered during synchronous parse".
 * Everything else (string/number/boolean/enum/array/object, including the
 * bounds and `s.isodate()`) parses fine on its own.
 */
const META_DEPENDENT_FIELDS = new Set(['slug', 'body', 'metadata', 'excerpt', 'toc', 'code'])

/**
 * Validate raw frontmatter against THE REAL base schema.
 *
 * This exists because every hand-maintained mirror of the schema drifted. The
 * publish gate checked a partial list of fields, so `navLabel: 123` passed the
 * gate and failed `velite --strict`; required fields were never checked at all;
 * enums, numbers, booleans and nested shapes were not checked. Each round of
 * review extended the list and the list was wrong again — because a list IS a
 * second owner of the constraint, which is the defect this whole area exists to
 * remove.
 *
 * So the gate now asks the schema itself. One owner: `articleBaseFields` /
 * `pageBaseFields` right above.
 *
 * @param {'article'|'page'|object} base  descriptor.base
 * @param {Record<string, unknown>} raw   parsed frontmatter, BEFORE coercion
 * @param {{ categorySlugs?: string[], authorSlugs?: string[], typeName?: string, titleMaxLength?: number, requireContentId?: boolean }} [options]
 * @returns {{ path: string, message: string }[]} empty when the schema accepts, or
 *   when no registered type owns the path; a `(base)` refusal for a raw
 *   field-map base, which this function cannot validate and must not wave through
 */
export function validateBaseFrontmatter(base, raw, options = {}) {
  const categorySlugs = options.categorySlugs ?? categoryData.map((c) => c.slug)
  const categorySchema = (categorySlugs.length ? s.enum(categorySlugs) : s.string()).optional()
  const titleMaxLength = options.titleMaxLength ?? DEFAULT_TITLE_MAX
  const authorSlugs = options.authorSlugs
  const typeName = options.typeName
  const requireContentId = options.requireContentId ?? true

  let fields
  if (base === 'article')
    fields = articleBaseFields({ categorySchema, titleMaxLength, authorSlugs, requireContentId })
  else if (base === 'page') fields = pageBaseFields({ titleMaxLength, requireContentId })
  else if (isRawFieldMapBase(base)) {
    // The builder below DOES validate a raw base with `s.object(fields)`, so
    // `velite --strict` enforces it while this returned [] -- the leak
    // direction: a publish succeeds, commits the MDX, serves it instantly
    // under CONTENT_READ_SOURCE=runtime, and then kills every later
    // production deploy. The refusal is shared with the studio path
    // (`buildGateDoc`) so the two gates cannot drift apart.
    return [RAW_BASE_REFUSAL]
  }
  // Anything else -- including `undefined`, which is what `baseForPath` returns
  // when NO registered type owns the directory. The gate lints everything under
  // `content/`, so refusing here would block every unregistered document rather
  // than the one unvalidatable case above.
  else return []

  const checkable = Object.fromEntries(
    Object.entries(fields).filter(([key]) => !META_DEPENDENT_FIELDS.has(key))
  )

  try {
    const result = s
      .object(checkable)
      .superRefine((data, ctx) => {
        if (base === 'article') refineArticleBase(data, ctx)
        if (typeName) checkContentIdPrefix(data, ctx, typeName)
      })
      .safeParse(raw)
    if (result.success) return []
    return result.error.issues.map((issue) => ({
      path: issue.path.join('.') || '(root)',
      message: issue.message,
    }))
  } catch (err) {
    // A field schema that throws instead of returning a failed result is still
    // a rejection, not a harness bug. (`s.isodate()` did this for a bad date
    // until #156; the base fields now use a non-throwing `isodate`.)
    return [{ path: '(schema)', message: err?.message ?? String(err) }]
  }
}

// Build one Velite collection from a ContentTypeDescriptor.
// For posts (base='article', name='posts') and pages (base='page', name='pages'),
// the output is byte-identical to the original inline schemas.
function buildOneCollection(descriptor, options) {
  const { extraPostFields, extraPageFields } = options
  const pattern = patternFor(descriptor)

  // Resolve field set for this descriptor's base.
  // For 'article': use articleBaseFields (merges extraPostFields when descriptor is 'posts').
  // For 'page': use pageBaseFields (merges extraPageFields when descriptor is 'pages').
  // For object base: use directly, then spread descriptor.extraFields on top.
  let fields
  if (descriptor.base === 'article') {
    // For the built-in posts type, the extraPostFields option applies.
    // For other article-base types, descriptor.extraFields applies instead.
    const isBuiltinPosts = descriptor.name === POSTS_TYPE.name
    const articleExtra = isBuiltinPosts ? (extraPostFields ?? {}) : (descriptor.extraFields ?? {})
    fields = articleBaseFields({ ...options, extraPostFields: articleExtra })
  } else if (descriptor.base === 'page') {
    // For the built-in pages type, the extraPageFields option applies.
    // For other page-base types, descriptor.extraFields applies instead.
    const isBuiltinPages = descriptor.name === PAGES_TYPE.name
    const pageExtra = isBuiltinPages ? (extraPageFields ?? {}) : (descriptor.extraFields ?? {})
    fields = pageBaseFields({ ...options, extraPageFields: pageExtra })
  } else {
    // Raw field-set object: use as-is and merge descriptor.extraFields on top.
    fields = { ...descriptor.base, ...(descriptor.extraFields ?? {}) }
  }

  // Build the schema with the appropriate transform for this base type.
  let schema
  if (descriptor.base === 'article') {
    const routeBase = descriptor.routeBase
    schema = s.object(fields).transform((data, ctx) => {
      const slug = publishedSlug(data, ctx)
      refineArticleBase(data, ctx)
      checkContentIdPrefix(data, ctx, descriptor.name)
      // Read the raw MDX body, not metadata.content (empty at transform time) —
      // otherwise readingTime/wordCount always collapse to the floor of 1.
      // Preserve backward-compatible frontmatter date handling.
      const stats = getWordStats(data.body || '')
      const dateModified = dateModifiedOf(data.date, data.updatedAt)
      const result = {
        ...data,
        slug,
        permalink: `${routeBase}/${slug}`,
        hero: normalizeAsset(data.hero, data.heroImage, data.heroImageAlt),
        dateModified,
        geo: extractGeoSchema(data.body),
        faq: normalizeFaqEntries(data.faq),
        ...stats,
      }
      descriptor.refine?.(result)
      return result
    })
  } else if (descriptor.base === 'page') {
    // Pages use routeBase === '' so permalink is just `/${slug}`.
    const routeBase = descriptor.routeBase
    schema = s.object(fields).transform((data, ctx) => {
      const slug = publishedSlug(data, ctx)
      checkContentIdPrefix(data, ctx, descriptor.name)
      const result = {
        ...data,
        slug,
        permalink: routeBase ? `${routeBase}/${slug}` : `/${slug}`,
        hero: normalizeAsset(data.hero, data.heroImage, data.heroImageAlt),
        ...lastModifiedOf(data.updatedAt, ctx.meta?.path),
      }
      descriptor.refine?.(result)
      return result
    })
  } else {
    // Raw base: minimal transform — just clean the slug and set permalink.
    const routeBase = descriptor.routeBase
    schema = s.object(fields).transform((data, ctx) => {
      const slug = publishedSlug(data, ctx)
      const result = {
        ...data,
        slug,
        permalink: routeBase ? `${routeBase}/${slug}` : `/${slug}`,
      }
      descriptor.refine?.(result)
      return result
    })
  }

  return {
    name: descriptor.label,
    pattern,
    schema,
  }
}

// Build the Velite collections object from the registry.
// Options:
//   contentTypes     - full registry; defaults to BUILTIN_CONTENT_TYPES (posts + pages).
//   categorySlugs    - category vocabulary (default: taxonomy.data.json).
//   extraPostFields  - extra post frontmatter fields (built-in posts only).
//   extraPageFields  - extra page frontmatter fields (built-in pages only).
//   authorSlugs      - author-registry slugs `authors[]` must name (default: any string).
//   titleMaxLength   - max title length for posts and pages (default 100).
//     Consumers migrating existing corpora (e.g. Ghost imports) may carry titles
//     longer than the default; raise this to validate them without forking the schema.
//   requireContentId - require a pinned `contentId` in article/page frontmatter (default true).
//     Set to `false` for legacy corpora migrating onto cms-core without pinning ids yet;
//     a present `contentId` is still validated for format and `<type>:` prefix.
export function buildContentCollections(options = {}) {
  const contentTypes = validateContentTypes(options.contentTypes ?? BUILTIN_CONTENT_TYPES)
  const categorySlugs = options.categorySlugs ?? categoryData.map((category) => category.slug)
  // Config-driven category enum; free-form fallback if the registry is emptied
  // (zod enums reject []).
  const categorySchema = (categorySlugs.length ? s.enum(categorySlugs) : s.string()).optional()
  const extraPostFields = options.extraPostFields ?? {}
  const extraPageFields = options.extraPageFields ?? {}
  const titleMaxLength = options.titleMaxLength ?? DEFAULT_TITLE_MAX
  const requireContentId = options.requireContentId ?? true

  const authorSlugs = options.authorSlugs

  const resolvedOptions = {
    categorySchema,
    extraPostFields,
    extraPageFields,
    titleMaxLength,
    authorSlugs,
    requireContentId,
  }

  /** @type {Record<string, { name: string; pattern: string; schema: unknown }>} */
  const out = {}
  for (const descriptor of contentTypes) {
    out[descriptor.name] = buildOneCollection(descriptor, resolvedOptions)
  }
  return out
}
