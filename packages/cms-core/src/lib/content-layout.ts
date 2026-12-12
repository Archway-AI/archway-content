import { join, posix as posixPath, win32 as win32Path } from 'node:path'
import {
  type ContentTypeDescriptor,
  POSTS_TYPE,
  PAGES_TYPE,
  isValidSlug,
  slugProblem,
  withSlugGuidance,
} from './content-types.ts'

/**
 * On-disk placement strategy for content MDX files.
 *
 * IMPORTANT: layout is a STORAGE detail only. Public URLs are always derived
 * from the basename slug (`/blog/<slug>` for posts, `/<slug>` for pages) — see
 * `cleanSlug` in `velite.config.mjs`. Two files with the same basename in
 * different directories resolve to the SAME URL, so the slug must be unique
 * across the whole tree regardless of layout. The reader/router resolve a
 * document by slug wherever it lives; only the WRITER needs to know where a
 * NEW file should go, and that is what `CONTENT_LAYOUT` selects.
 */
export type ContentLayout = 'flat' | 'year' | 'year-month'

export const CONTENT_LAYOUTS: readonly ContentLayout[] = ['flat', 'year', 'year-month']

export const DEFAULT_CONTENT_LAYOUT: ContentLayout = 'flat'

/**
 * Resolve the configured layout from `CONTENT_LAYOUT`. Unset or unrecognized
 * values fall back to the flat default (filename = slug = URL). This is a
 * SETUP-TIME decision read once per write — not an admin runtime toggle —
 * because changing it does not move existing files and a mixed tree is exactly
 * the inconsistency this module guards against.
 */
export function getContentLayout(
  env: Record<string, string | undefined> = process.env
): ContentLayout {
  const raw = (env.CONTENT_LAYOUT ?? '').trim().toLowerCase()
  return (CONTENT_LAYOUTS as readonly string[]).includes(raw)
    ? (raw as ContentLayout)
    : DEFAULT_CONTENT_LAYOUT
}

function yearOf(date?: string): string {
  return new Date(date || new Date().toISOString()).getFullYear().toString()
}

function monthOf(date?: string): string {
  const month = new Date(date || new Date().toISOString()).getMonth() + 1
  return month.toString().padStart(2, '0')
}

// -------------------------------------------------------------------------
// Descriptor-driven generics
// -------------------------------------------------------------------------

/**
 * Whether this descriptor's content should use the CONTENT_LAYOUT placement
 * strategy. `article`-based types (posts and article-like custom types) honor
 * flat/year/year-month. `page`-based and raw-object-based types are always
 * flat under their dir.
 *
 * NOTE: a raw-object `base` (a custom Velite field-set, not the string
 * `'article'` or `'page'`) is treated as NON-article and placed FLAT under
 * `t.dir` regardless of CONTENT_LAYOUT. Only `base: 'article'` opts in to
 * the year/year-month layout strategy.
 */
function isArticleBase(t: ContentTypeDescriptor): boolean {
  return t.base === 'article'
}

/**
 * Directory (relative to the content root) a NEW document of this type is
 * written to. Article-based types honor CONTENT_LAYOUT; page-based and
 * raw-object-based types are always flat under their `dir`.
 *
 * NOTE: a raw-object `base` (custom Velite field-set) is treated as
 * NON-article and placed FLAT under `t.dir` — only `base: 'article'` honors
 * the CONTENT_LAYOUT year/year-month strategy.
 */
export function relativeDirFor(
  t: ContentTypeDescriptor,
  layout: ContentLayout,
  date?: string
): string {
  if (!isArticleBase(t)) return t.dir
  switch (layout) {
    case 'year':
      return join(t.dir, yearOf(date))
    case 'year-month':
      return join(t.dir, yearOf(date), monthOf(date))
    case 'flat':
    default:
      return t.dir
  }
}

/**
 * Path (relative to the content root) a NEW document of this type is written
 * to.
 */
export function relativePathFor(
  t: ContentTypeDescriptor,
  layout: ContentLayout,
  slug: string,
  date?: string
): string {
  // THE BACKSTOP. This is the one function where a slug becomes a path, for
  // every content type, both writers, and every candidate builder above — so
  // it is where an unusable slug has to stop.
  //
  // `join` NORMALISES `..`, so without this a slug of `../../x` resolves
  // outside the collection directory entirely, and the write lands wherever
  // that points. A slug is not a name; it selects a location.
  //
  // The writer checks too, and that is not duplication: it raises a
  // `ContentWriterError` its callers already handle, while this one is the
  // guarantee that holds for a caller that never goes through the writer. Both
  // ask `isValidSlug`, so there is ONE rule and two enforcement points — the
  // distinction that matters is owner-of-the-rule, not number-of-checks.
  const problem = slugProblem(slug)
  if (problem) {
    // The SHARED wording, not a fourth copy. The writer, the content API and
    // ingest all report this rejection through `slugProblem`/`slugInputProblem`;
    // composing it again here meant the same failure read differently depending
    // on which layer caught it — and the text is what a human reads first.
    throw new Error(`Unsafe content slug: ${withSlugGuidance(problem)}`)
  }
  const dir = relativeDirFor(t, layout, date)
  const path = join(dir, `${slug}.mdx`)
  // SECOND GUARD, independent of the rule above. The rule blocks separators and
  // `..` today, so this cannot fire — which is exactly why it is here: it is
  // what still holds if that rule is ever loosened, and it checks the RESULT
  // rather than the input. A containment check that only runs when you already
  // trust the input is not a containment check.
  assertContained(dir, path, slug)
  return path
}

/**
 * Assert a built path stays inside the directory it was built for.
 *
 * Exported so it can be proven on its own, with inputs the slug rule would
 * never let through — a guard that can only be tested via the thing it backs up
 * is a guard nobody has tested.
 */
/**
 * The `node:path` surface this module injects, so either platform can be
 * exercised from either host.
 *
 * ONE type and ONE `hostPath` for both concerns — containment (`relative`,
 * `isAbsolute`, `sep`) and slug derivation (`basename`) — because both are
 * satisfied by the same two objects, `path.posix` and `path.win32`. Two
 * near-identical platform types in one file would be two things to keep in
 * agreement for no gain.
 */
type PlatformPath = {
  relative: (from: string, to: string) => string
  isAbsolute: (p: string) => boolean
  sep: string
  basename: (p: string, ext?: string) => string
}

/** The running platform's rules — what production uses. */
const hostPath: PlatformPath = process.platform === 'win32' ? win32Path : posixPath

export function assertContained(
  dir: string,
  path: string,
  slug: string,
  /** Platform rules; defaults to the host's. Injectable so BOTH can be tested. */
  platform: Pick<PlatformPath, 'relative' | 'isAbsolute' | 'sep'> = hostPath
): void {
  // `relative` + `isAbsolute`, not string surgery. My first version tested
  // `rel.includes('/../')` and `rel.startsWith('/')`, which are POSIX-only: on
  // Windows `relative` returns backslashes, so the first never matched, and an
  // absolute path there starts `C:\`, so the second missed it entirely — the
  // guard was weaker on exactly the platform it would be relied on.
  const rel = platform.relative(dir, path)
  const escapes =
    rel === '' || rel === '..' || rel.startsWith(`..${platform.sep}`) || platform.isAbsolute(rel)
  if (escapes) {
    throw new Error(
      `Content path escaped its collection: slug ${JSON.stringify(slug)} resolved to ${JSON.stringify(path)}, which is outside ${JSON.stringify(dir)}.`
    )
  }
}

/**
 * Every path a known-layout document of this type COULD live at, for finding
 * an EXISTING document to update/publish. Article-based types produce one
 * candidate per layout (exhaustive for writer-created files); page-based types
 * produce a single flat candidate.
 */
export function pathCandidatesFor(t: ContentTypeDescriptor, slug: string, date?: string): string[] {
  if (!isArticleBase(t)) {
    return [relativePathFor(t, 'flat', slug, date)]
  }
  const seen = new Set<string>()
  const candidates: string[] = []
  for (const layout of CONTENT_LAYOUTS) {
    const path = relativePathFor(t, layout, slug, date)
    if (!seen.has(path)) {
      seen.add(path)
      candidates.push(path)
    }
  }
  return candidates
}

// -------------------------------------------------------------------------
// Permalink
// -------------------------------------------------------------------------

/**
 * Public permalink for a resolved document — always basename-slug derived.
 *
 * Accepts either a `ContentTypeDescriptor` (preferred) or the legacy string
 * literals `'posts'` / `'pages'` (back-compat for existing callers).
 */
export function permalinkFor(
  collectionOrDescriptor: 'posts' | 'pages' | ContentTypeDescriptor,
  slug: string
): string {
  if (typeof collectionOrDescriptor === 'string') {
    // Legacy string overload: map to the built-in descriptors.
    const t = collectionOrDescriptor === 'posts' ? POSTS_TYPE : PAGES_TYPE
    return `${t.routeBase}/${slug}`
  }
  const t = collectionOrDescriptor
  // pages type has routeBase '' so permalink is '/<slug>'
  return t.routeBase ? `${t.routeBase}/${slug}` : `/${slug}`
}

// -------------------------------------------------------------------------
// Back-compat wrappers (delegate to descriptor-driven generics)
// -------------------------------------------------------------------------

/** Directory (relative to the content root) a NEW post is written to. */
export function postRelativeDir(layout: ContentLayout, date?: string): string {
  return relativeDirFor(POSTS_TYPE, layout, date)
}

/** Path (relative to the content root) a NEW post is written to. */
export function postRelativePath(layout: ContentLayout, slug: string, date?: string): string {
  return relativePathFor(POSTS_TYPE, layout, slug, date)
}

/** Path (relative to the content root) a NEW page is written to. Pages are flat. */
export function pageRelativePath(slug: string): string {
  return relativePathFor(PAGES_TYPE, 'flat', slug)
}

/**
 * Every path a known-layout post COULD live at, for finding an EXISTING post to
 * update/publish without guessing.
 */
export function postPathCandidates(slug: string, date?: string): string[] {
  return pathCandidatesFor(POSTS_TYPE, slug, date)
}

/** Candidate paths for finding an EXISTING page (pages are flat). */
export function pagePathCandidates(slug: string): string[] {
  return pathCandidatesFor(PAGES_TYPE, slug)
}

/**
 * The slug a content file contributes, derived from its path.
 *
 * THE ONE path->slug derivation, for every reader. It lives here, beside
 * `relativePathFor`, because this file already owns the other direction:
 * slug -> path. Splitting the two halves of one mapping across modules is how
 * they drift, and they HAD drifted — `content-tree.ts` carried its own
 * `path.split('/').pop()` copy for GitHub tree paths.
 *
 * Callers on a LOCAL filesystem take the default (host rules — the files are
 * on that host). Callers reading a REMOTE path pass `posixPath` explicitly: a
 * GitHub tree path uses "/" regardless of the client OS, so host rules would
 * make a remote reader's output depend on who is reading it.
 *
 * Uses EXPLICIT platform semantics rather than the host's, and that distinction
 * is the whole design:
 *
 *   - `path.basename` follows the HOST, so on a POSIX CI runner it cannot
 *     exercise Windows behaviour at all — a Windows test would pass without
 *     testing anything.
 *   - A `split(/[/\\]/)` regex is testable, but treats a backslash as a
 *     separator on EVERY platform. A backslash is a legal POSIX filename
 *     character, so that silently changed POSIX behaviour: `foo\bar.mdx`
 *     resolved as `bar` here while the GitHub reader kept `foo\bar` — two
 *     readers disagreeing about one file, and if a real `bar.mdx` also existed
 *     the two collided on one slug.
 *
 *     CORRECTION, carried over unexamined when this comment moved here: the
 *     original also named Velite's `cleanSlug` as keeping `foo\bar`. It does
 *     not. Velite's `s.path()` (velite/dist/index.js:5087) ends with
 *     `.replace(/\\/g, "/")`, which eats a LITERAL backslash in a filename as
 *     well as a separator, so Velite derives `bar` — the same answer the regex
 *     gave, not the opposite one. Verified while investigating #166, which
 *     tracks that Velite therefore can still shadow a real `bar.mdx`. The
 *     argument for explicit platform rules is unaffected; one of the two
 *     readers it cited was simply wrong.
 *   - `path.win32` and `path.posix` are available on every platform, so the
 *     host's rules apply in production while a test can pass the other
 *     platform's rules explicitly. Correct AND testable, which the other two
 *     were not at the same time.
 *
 * Why it matters at all: `walkFiles` builds paths with `path.join`, so on
 * Windows they contain backslashes, and deriving the slug with POSIX rules
 * there leaves the WHOLE path as the "basename" — every listed document
 * carries a path as its slug and every lookup returns null. That is `main`'s
 * behaviour today, in both the listing and the lookup.
 */
export function slugFromPath(
  path: string,
  /** Platform rules; defaults to the host's. Pass `posixPath` for a REMOTE path. */
  platform: Pick<PlatformPath, 'basename'> = hostPath
): string {
  return platform.basename(path, '.mdx')
}

/**
 * The slug a content file contributes, or `null` when its name cannot be one.
 *
 * The writer refuses to CREATE a file whose basename is not a valid slug, and
 * every read surface refuses to OPEN one. What neither can stop is a file
 * hand-committed through git — and such a file was still LISTED, under a name
 * the studio can never open or edit. A listing that offers a document nobody
 * can address is a worse answer than a shorter listing.
 *
 * So readers derive through this rather than `slugFromPath` directly, and a
 * name that fails the rule is skipped at source. It is the same `isValidSlug`
 * the writer and the read path use — the point is one rule with one owner, not
 * a third opinion about filenames.
 *
 * This CANNOT hide an addressable document: anything it returns null for is a
 * name the read path already refuses, so the document was unreachable before
 * this existed. `tests/lib/reader-slug-consistency.test.ts` pins that
 * equivalence rather than leaving it asserted here.
 */
export function addressableSlugFromPath(
  path: string,
  platform: Pick<PlatformPath, 'basename'> = hostPath
): string | null {
  const slug = slugFromPath(path, platform)
  return isValidSlug(slug) ? slug : null
}

/**
 * `GITHUB_CONTENT_BASE_PATH` as a repo path: trimmed, with no leading or
 * trailing slashes. Empty means the repository root. `content/` used to give
 * `content//blog`, and `""` gave `/blog`: every listing came back empty.
 */
export function normalizeBasePath(basePath: string): string {
  return basePath.trim().replace(/^\/+|\/+$/g, '')
}
