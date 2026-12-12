/**
 * On-demand draft preview: resolve a content-branch draft by slug at request
 * time and shape it into a renderable `Post`, so `app/blog/[slug]` can preview
 * an unbuilt draft on the existing deploy (no per-push build, no preview env).
 *
 * Flow: github reader (`createContentApiService`, App/PAT token + tree-as-truth)
 * → raw MDX body → `compileMdxToCode` (with the shared Velite rehype plugins for
 * highlighting parity) → the same `code` shape the published `MDXContent` runs.
 *
 * GitHub-mode only: when the app is not configured for the github content
 * provider, `getDraftPreviewPost` returns `null` and the caller falls through to
 * the normal `notFound()` (local dev keeps the existing `.velite`-index Draft
 * Mode flow).
 */
import { createContentReader, type ContentDocumentDetail } from './content-api.ts'
import { compileMdxToCode } from './mdx-runtime-render.ts'
import { veliteRehypePlugins } from './mdx-pretty-code.ts'
import { extractGeoSchema } from './geo/extract.ts'
import { normalizeAsset } from './assets.ts'
import type { Post } from '../types/content.ts'
import { dateModifiedOf } from './dates.ts'
import { isParseableDate } from './content-types.ts'

/** The minimal reader surface this module needs (satisfied by the content API service). */
export interface DraftPreviewService {
  getPostBySlug(slug: string): Promise<ContentDocumentDetail | null>
}

/** Mirrors Velite's `getWordStats` so preview reading-time matches the build. */
function getWordStats(content: string): { wordCount: number; readingTime: number } {
  const words = content.trim().split(/\s+/).filter(Boolean).length
  const wordsPerMinute = 200
  return {
    wordCount: words,
    readingTime: Math.max(1, Math.ceil(words / wordsPerMinute)),
  }
}

/**
 * Map a content-branch document into the `Post` shape the blog page renders.
 *
 * `code` is compiled at request time (highlighting parity via the shared Velite
 * rehype plugins); `geo` is extracted from the body with the same headless
 * extractor Velite uses at build. `toc` is intentionally empty — `ArticleTOC`
 * renders nothing for an empty TOC, avoiding half-correct heading anchors in a
 * preview (full TOC parity is a follow-up).
 */
export async function buildPreviewPost(detail: ContentDocumentDetail): Promise<Post> {
  const body = detail.body ?? ''
  const code = await compileMdxToCode(body, { rehypePlugins: veliteRehypePlugins })
  // A bad stored date must not 500 the preview (#156): blank it, so every
  // consumer sees "no date" rather than throwing, and carry the raw value so
  // the page can say what is wrong. The publish gate still blocks it.
  //
  // The RAW stored value when the reader carried it (#178): YAML `date: 2026`
  // is a number the build and publish gate reject, but its coerced display
  // string "2026" would parse, so the notice must judge the raw value.
  const raw: unknown =
    detail.storedDates && 'date' in detail.storedDates ? detail.storedDates.date : detail.date
  const storedDate = raw === undefined || raw === null ? '' : String(raw)
  const valid = isParseableDate(raw)
  const date = valid ? storedDate : ''
  const stats = getWordStats(body)

  return {
    // See buildPreviewPage: the type's extraFields first, base keys after, so
    // an article type's own frontmatter (changelog `version`/`changes`,
    // comparisons `subjects`/`verdict`) survives publish and reproject.
    ...detail.fields,
    title: detail.title,
    description: detail.description,
    draft: detail.draft,
    slug: detail.slug,
    metadata: { content: body },
    excerpt: detail.description,
    toc: [],
    code,
    permalink: detail.permalink || `/blog/${detail.slug}`,
    hero: normalizeAsset(detail.hero),
    workflow: detail.workflow,
    date,
    // '' here means the draft has no date at all, which the build rejects too.
    ...(valid ? {} : { invalidDate: storedDate }),
    updatedAt: detail.updatedAt,
    dateModified: dateModifiedOf(date, detail.updatedAt),
    geo: extractGeoSchema(body),
    faq: detail.faq,
    body,
    author: detail.author ?? '',
    category: detail.category,
    tags: detail.tags ?? [],
    featured: detail.featured ?? false,
    readingTime: stats.readingTime,
    wordCount: stats.wordCount,
  }
}

/**
 * Resolve the github content service for runtime draft reads, or `null` when the
 * app is not in github mode (mirrors `createContentApiService`'s provider
 * resolution). Returns `null` rather than throwing on misconfiguration so the
 * page falls through to `notFound()`.
 */
/**
 * Whether the content store is a GitHub repo in `pull-request` mode.
 *
 * Preview is REFUSED there, and the refusal is the honest answer rather than a
 * limitation to work around. In PR mode the writer puts each save on its own
 * `${branchPrefix}/${collection}/${slug}-${Date.now()}` branch and opens a pull
 * request back to the content branch (`finalizePullRequest` ->
 * `createGitHubPullRequest` -> `POST /pulls`); this module reads the CONTENT
 * branch. So the
 * document a reader would find here is not the draft that was just saved — it
 * is whatever was on the base branch before it.
 *
 * Rendering that as "draft preview" is worse than returning nothing: it shows
 * stale content labelled as the change under review, which is the one thing a
 * preview must never do. Returning null 404s instead, and the studio stops
 * handing out a preview link it cannot honour (`app/studio/actions.ts`).
 *
 * Real PR-mode preview needs a document -> open-PR mapping, because the
 * timestamp in the branch name means the branch cannot be derived from the
 * slug. Tracked in #171.
 */
function pullRequestMode(): boolean {
  return (
    (process.env.CONTENT_WRITER_PROVIDER ?? 'local') === 'github' &&
    process.env.GITHUB_CONTENT_MODE === 'pull-request'
  )
}

function resolveGithubService(): DraftPreviewService | null {
  const provider = process.env.CONTENT_WRITER_PROVIDER ?? 'local'
  if (provider !== 'github') {
    return null
  }
  if (pullRequestMode()) {
    return null
  }
  try {
    // READ-ONLY, so it uses the reader (#154). Through the write-capable
    // service this threw at construction even in direct mode when the config
    // was incomplete, and the catch turned that into `null`.
    //
    // Adapted here rather than adding `getPostBySlug` to the reader:
    // `DraftPreviewService` is this module's own one-method interface, and the
    // service's version is the same one-line wrapper over `getDocumentBySlug`.
    // Putting it in the reader too would be a second owner of the wrapper.
    const reader = createContentReader({ provider: 'github' })
    return { getPostBySlug: (slug: string) => reader.getDocumentBySlug('posts', slug) }
  } catch {
    return null
  }
}

/**
 * Resolve a content-branch draft as a renderable `Post`, or `null` if not in
 * github mode / not found / unreadable. `service` is injectable for tests; in
 * production it is resolved from env.
 */
export async function getDraftPreviewPost(
  slug: string,
  service?: DraftPreviewService
): Promise<Post | null> {
  const svc = service ?? resolveGithubService()
  if (!svc) {
    return null
  }

  let detail: ContentDocumentDetail | null
  try {
    detail = await svc.getPostBySlug(slug)
  } catch {
    return null
  }

  if (!detail) {
    return null
  }

  return buildPreviewPost(detail)
}

export interface ResolveBlogPostDeps {
  /**
   * The published lookup (`getPostBySlug` from `lib/content`). Now async (reads
   * through the ContentSource seam); the union keeps sync test stubs working.
   */
  getPublishedPost: (
    slug: string,
    options?: { includeDrafts?: boolean }
  ) => Promise<Post | undefined> | Post | undefined
  /** The on-demand content-branch preview lookup (defaults to `getDraftPreviewPost`). */
  getDraftPreview?: (slug: string) => Promise<Post | null>
}

/**
 * Single decision point for `app/blog/[slug]`: prefer the published `.velite`
 * index; only when Draft Mode is enabled AND the slug is absent from the index
 * do we fall back to the on-demand content-branch preview. Outside Draft Mode
 * the github reader is never touched (no runtime cost / network on public hits).
 */
export async function resolveBlogPost(
  slug: string,
  draftEnabled: boolean,
  deps: ResolveBlogPostDeps
): Promise<Post | null> {
  const published = await deps.getPublishedPost(slug, { includeDrafts: draftEnabled })
  if (published) {
    return published
  }

  if (!draftEnabled) {
    return null
  }

  const lookup = deps.getDraftPreview ?? getDraftPreviewPost
  const preview = await lookup(slug)
  return preview ?? null
}
