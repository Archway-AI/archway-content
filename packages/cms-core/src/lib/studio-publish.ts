/**
 * Instant-publish helpers: the in-process quality gate + the Blob projection that
 * make a human Publish go live in seconds with no build.
 *
 *   - `runPublishGate` runs the SAME blocking bar as the `content-gate` CI job
 *     (`runContentGate`) in-process, so the instant-publish path (which skips the
 *     PR) can never bypass the non-bypassable quality gate (broken internal links,
 *     heroImage missing alt). A non-ok result MUST block the publish.
 *   - `projectPublishedDocument` compiles the doc (reusing the runtime-render path
 *     via `buildPreviewPost`) and projects it to the Blob runtime store so
 *     `CONTENT_READ_SOURCE=runtime` serves it immediately. Always forces
 *     `draft: false` — only a published doc is ever projected.
 *
 * Git remains the source of truth (the action commits via the content writer);
 * Blob is the rebuildable projection. Repair = `pnpm project:content`.
 */
import { lastModifiedOf } from './last-modified.ts'
import { contentIdProblem } from './content-id.ts'
import { compileMdxToCode } from './mdx-runtime-render.ts'
import { veliteRehypePlugins } from './mdx-pretty-code.ts'
import { normalizeAsset } from './assets.ts'
import { runContentGate } from './content-gate.ts'
import { buildPreviewPost } from './content-draft-preview.ts'
import { projectDocument } from './content-source/projector.ts'
import {
  BUILTIN_CONTENT_TYPES,
  RAW_BASE_REFUSAL,
  baseDeclaresFaq,
  storedBaseFieldProblems,
  descriptionMaxForBase,
  isRawFieldMapBase,
  resolveContentType,
  type ContentTypeDescriptor,
} from './content-types.ts'
import type { BlobStore } from './content-source/blob-store.ts'
import type { ContentDocumentDetail } from './content-api.ts'
import type { Page } from '../types/content.ts'

export interface PublishGateDoc {
  path: string
  slug: string
  body: string
  /** The document's permalink and date, for the scheduled-link warning's own-day filter. */
  permalink?: string
  revealDate?: string
  frontmatter: {
    title?: string
    description?: string
    tags?: string[]
    heroImage?: string
    heroImageAlt?: string
    faq?: { q?: string; a?: string }[]
  }
  /**
   * Resolved hard schema bounds and discriminators — see `resolveGateBounds`.
   *
   * `faqDeclared` was returned by `resolveGateBounds` and spread onto the doc
   * at runtime but NOT declared here, so a caller hand-constructing a
   * `PublishGateDoc` for `runPublishGate` compiled cleanly with `faq` present
   * and silently skipped the question/answer/count checks. A discriminator that
   * turns a check off has to be part of the contract, or the type lets you
   * forget it.
   *
   * Each is omittable and each omission DISABLES its check rather than guessing
   * a value — the rule the rest of this gate follows, because a wrong guess
   * blocks content the build accepts.
   */
  descriptionMaxLength?: number
  titleMaxLength?: number
  /** Whether this document's base declares `faq` (article-base only). */
  faqDeclared?: boolean
  /**
   * Schema-level refusals, forwarded to the lint as error-level
   * `schema-invalid` findings (`runContentGate` passes them straight through).
   */
  schemaIssues?: readonly { path: string; message: string }[]
}

export interface PublishGateResult {
  /** False when any error-level finding was raised — error-level BLOCKS the publish. */
  ok: boolean
  /** The error-level findings that block (empty when `ok`). */
  blocking: Array<{ code: string; message: string }>
  /**
   * EVERY finding, warnings and info included, in the gate's order: what the
   * Studio editor's Checks tab shows before a publish (S4a). `blocking` is the
   * error-level subset.
   */
  findings: Array<{ level: 'error' | 'warn' | 'info'; code: string; message: string }>
}

/**
 * The hard schema bounds for a document of this collection, resolved from the
 * content-type registry.
 *
 * `detail.collection` names the type, so the publish path CAN know its base —
 * it simply never asked. Without this, `buildGateDoc` called `lintDraft` with
 * no bound and a legal 176-char page-base description was blocked from
 * publishing even though `velite --strict` accepts it.
 *
 * `titleMaxLength` is NOT DEFAULTED, and that is deliberate. It is a global
 * option to `buildContentCollections`, not a field on `ContentTypeDescriptor`,
 * so this function cannot know it — an earlier version defaulted it to 100 and
 * would have blocked titles from any consumer who set
 * `buildContentCollections({ titleMaxLength: 200 })`, reintroducing the exact
 * false-block the description fix had just removed. A caller that knows the
 * resolved value passes it; otherwise the hard title check does not run. It is
 * also skipped for `raw`-base descriptors, whose schema may define no `title`
 * at all.
 *
 * An unknown collection yields `{}`, which means the hard checks do not run —
 * never "guess the strictest" (see `lintDraft`).
 */
export function resolveGateBounds(
  collection: string,
  contentTypes: readonly ContentTypeDescriptor[] = BUILTIN_CONTENT_TYPES,
  /** The consumer's resolved `titleMaxLength`, when the caller knows it. */
  titleMaxLength?: number
): {
  descriptionMaxLength?: number
  titleMaxLength?: number
  faqDeclared?: boolean
  schemaIssues?: readonly { path: string; message: string }[]
} {
  const descriptor = contentTypes.find((t) => t.name === collection)
  if (!descriptor) return {}
  // A raw field-map base cannot be bound-checked OR schema-checked here, and
  // silence is the leak direction, so refuse -- with the same shared refusal
  // the CI path raises, so the two gates agree.
  if (isRawFieldMapBase(descriptor.base)) return { schemaIssues: [RAW_BASE_REFUSAL] }
  const usesBaseTitle = descriptor.base === 'article' || descriptor.base === 'page'
  return {
    descriptionMaxLength: descriptionMaxForBase(descriptor.base),
    ...(usesBaseTitle && titleMaxLength !== undefined ? { titleMaxLength } : {}),
    faqDeclared: baseDeclaresFaq(descriptor.base),
  }
}

/**
 * The stored `sample` value judged by the build's rule: absent or a boolean.
 * Exported for the gate/build agreement tests.
 */
export function sampleFieldProblem(value: unknown): string | null {
  if (value === undefined || typeof value === 'boolean') return null
  return `Expected boolean, received ${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}`
}

export interface GateDocOptions {
  /**
   * Require a pinned `contentId` on stored documents (default `true`, matching
   * `buildContentCollections`). Set to `false` when the consumer also configures
   * `buildContentCollections({ requireContentId: false })` so legacy documents
   * without `contentId` are not rejected; any present `contentId` is still
   * validated for format and `<type>:` prefix.
   */
  requireContentId?: boolean
}

/**
 * Map a content-api document detail to the gate's input shape.
 *
 * `contentTypes` is how the resolved schema bounds reach the lint. Omitting it
 * still resolves posts/pages from the built-ins; a custom type is then unknown
 * and its hard bounds are skipped rather than guessed.
 */
export function buildGateDoc(
  detail: ContentDocumentDetail,
  contentTypes: readonly ContentTypeDescriptor[] = BUILTIN_CONTENT_TYPES,
  titleMaxLength?: number,
  options?: GateDocOptions
): PublishGateDoc {
  const bounds = resolveGateBounds(detail.collection, contentTypes, titleMaxLength)
  // The stored dates, checked with the writer's own rule (#156). A draft that
  // carries a date the strict build rejects (hand-committed, or written before
  // the writer refused one) must not be published: under runtime reads it
  // would be served first and break every later build.
  const base = contentTypes.find((t) => t.name === detail.collection)?.base
  // The RAW stored values, not the coerced display strings: YAML `date: 2026`
  // is a number the build rejects, and "2026" would pass Date.parse.
  //
  // Only for a document READ FROM STORAGE (it carries `storedDates`). A
  // synthesized detail — a save built from form input — is skipped on
  // purpose: its new date is the caller's, already refused by the writer's
  // `inputDateProblem` before any IO. Do not "fix" this by synthesizing
  // `storedDates` from form input; that would treat absent-and-defaulted as
  // missing.
  const dateIssues = detail.storedDates
    ? storedBaseFieldProblems(detail.storedDates, base).map(({ field, message }) => ({
        path: field,
        message,
      }))
    : []
  // The pinned contentId, judged the same way and for the same reason: a stored
  // draft without one (written before ids were pinned, or hand-committed) must
  // not reach runtime reads, because the strict build refuses it. Same
  // stored-only rule as the dates: a synthesized save's id rides through the
  // writer untouched, and the writer pins one on a legacy file it updates.
  // The reader sets `storedDates` for page-base documents too (possibly `{}`),
  // so this covers stored pages/docs/kb, not only article types.
  const requireContentId = options?.requireContentId ?? true
  const rawContentId = detail.fields?.contentId
  const idProblem =
    rawContentId !== undefined || (requireContentId && Boolean(detail.storedDates))
      ? contentIdProblem(rawContentId, detail.collection)
      : null
  // S2c: the shared-base `sample` flag (content-schema.mjs `sharedBaseFields`)
  // is `s.boolean().optional()`. It reaches this path only through `fields`
  // (it is a preserved key, not one the editor authors), so a hand-committed
  // `sample: 'yes'` would otherwise publish and then fail every strict build.
  const sampleIssue = sampleFieldProblem(detail.fields?.sample)
  const schemaIssues = [
    ...(bounds.schemaIssues ?? []),
    ...dateIssues,
    ...(detail.storedHeroProblems ?? []).map(({ field, message }) => ({ path: field, message })),
    ...(idProblem ? [{ path: 'contentId', message: idProblem }] : []),
    ...(sampleIssue ? [{ path: 'sample', message: sampleIssue }] : []),
  ]
  return {
    path: detail.permalink || detail.slug,
    slug: detail.slug,
    body: detail.body ?? '',
    permalink: detail.permalink || undefined,
    revealDate: detail.date || undefined,
    frontmatter: {
      title: detail.title,
      description: detail.description,
      tags: detail.tags,
      heroImage: detail.hero?.src ?? undefined,
      heroImageAlt: detail.hero?.alt ?? undefined,
      faq: detail.faq,
    },
    ...bounds,
    ...(schemaIssues.length > 0 ? { schemaIssues } : {}),
  }
}

/**
 * Run the publish gate in-process. `publishedSlugs` must include the doc's own
 * slug plus every other published slug, so an internal link to a sibling that
 * will be live is not a false-positive broken link.
 *
 * When `publishedPaths` is provided (full permalink set covering all content types),
 * it takes precedence over `publishedSlugs` for the broken-link check.
 *
 * When `documentRoutePrefixes` is also provided, the path-mode broken-link check
 * is scoped to true document permalinks under those prefixes (non-document links
 * never block).
 */
export function runPublishGate(
  doc: PublishGateDoc,
  publishedSlugs: Set<string>,
  publishedPaths?: Set<string>,
  documentRoutePrefixes?: readonly string[],
  scheduled?: ReadonlyMap<string, string>
): PublishGateResult {
  const { ok, findings } = runContentGate(
    [doc],
    publishedSlugs,
    publishedPaths,
    documentRoutePrefixes,
    scheduled
  )
  return {
    ok,
    blocking: findings
      .filter((f) => f.level === 'error')
      .map((f) => ({ code: f.code, message: f.message })),
    findings: findings.map((f) => ({ level: f.level, code: f.code, message: f.message })),
  }
}

/**
 * Convenience orchestrator for the publish actions: build the gate doc + the
 * published-slug set and run the gate.
 *
 * When `publishedPermalinks` is provided, the broken-link check uses the full
 * cross-type permalink corpus (e.g. `/blog/slug`, `/comparisons/slug`, `/page`),
 * and the doc's own permalink is automatically included. This covers any
 * content type whose links target pages outside `/blog/`.
 *
 * When `documentRoutePrefixes` is provided (the registered NON-EMPTY document
 * routeBases, e.g. `['/blog', '/comparisons']`), the cross-type broken-link check
 * is scoped to true document permalinks under those prefixes — so a draft linking
 * to a static route, a tag/author archive, a listing, or `/` is never falsely
 * blocked. (The permalink corpus only ever contains document permalinks, so
 * without this scoping every such link looked "broken".) Only meaningful in
 * cross-type mode (`publishedPermalinks` set).
 *
 * When `publishedPermalinks` is absent (backward compat), the gate falls back
 * to the legacy posts-only slug check: `publishedPostSlugs` is used and the
 * doc's own slug is added for posts — identical behavior to the original.
 */
export function gatePublish(
  detail: ContentDocumentDetail,
  collection: string,
  publishedPostSlugs: readonly string[],
  publishedPermalinks?: ReadonlySet<string>,
  documentRoutePrefixes?: readonly string[],
  /**
   * The app's content-type registry, so the doc's hard schema bounds resolve.
   * Defaults to the built-ins: posts/pages are correct without it, a custom
   * type is unknown and its hard bounds are skipped rather than guessed.
   */
  contentTypes: readonly ContentTypeDescriptor[] = BUILTIN_CONTENT_TYPES,
  /**
   * The consumer's resolved `titleMaxLength`. Omitted means the hard title
   * check does not run — `resolveGateBounds` will not guess it.
   */
  titleMaxLength?: number,
  /**
   * Scheduled documents (permalink → day), for the WARNING-level "Links to scheduled
   * content" finding. Omitted means no such check. Never blocks.
   */
  scheduled?: ReadonlyMap<string, string>,
  /** Optional gate flags (e.g. `{ requireContentId: false }` for legacy corpora). */
  options?: GateDocOptions
): PublishGateResult {
  const slugs = new Set(publishedPostSlugs)
  if (publishedPermalinks !== undefined) {
    // Cross-type mode: build a mutable copy with the doc's own permalink included.
    const paths = new Set(publishedPermalinks)
    if (detail.permalink) {
      paths.add(detail.permalink)
    }
    return runPublishGate(
      buildGateDoc(detail, contentTypes, titleMaxLength, options),
      slugs,
      paths,
      documentRoutePrefixes,
      scheduled
    )
  }
  // Legacy mode: posts-only slug check (unchanged behavior).
  if (collection === 'posts') {
    slugs.add(detail.slug)
  }
  return runPublishGate(
    buildGateDoc(detail, contentTypes, titleMaxLength, options),
    slugs,
    undefined,
    undefined,
    scheduled
  )
}

/** Compile a page document detail to a renderable `Page` (mirrors `buildPreviewPost`). */
export async function buildPreviewPage(detail: ContentDocumentDetail): Promise<Page> {
  const body = detail.body ?? ''
  const code = await compileMdxToCode(body, { rehypePlugins: veliteRehypePlugins })
  return {
    // The type's own extraFields (docs `section`/`related`, kb
    // `category`/`jobToBeDone`) spread FIRST, so a base key can never be
    // shadowed by frontmatter of the same name. Without this an
    // instant-published doc reached the Blob manifest with no `section`,
    // ds-nav skipped it, and it was reachable at its URL but invisible in
    // the hub and sidebar. Same drop stripped `section` from every doc on a
    // github-mode reproject.
    ...detail.fields,
    title: detail.title,
    description: detail.description,
    draft: false,
    slug: detail.slug,
    metadata: { content: body },
    excerpt: detail.description,
    toc: [],
    code,
    body,
    permalink: detail.permalink || `/${detail.slug}`,
    // Parity with the Velite page transform (content-schema.mjs). No git at
    // runtime, so an absent `updatedAt` is `lastModifiedSource: 'none'`.
    // `contentId` arrives pinned in `detail.fields` (spread above) and is
    // never derived here: a slug-derived id would change on rename.
    ...lastModifiedOf(detail.fields?.updatedAt, undefined),
    hero: normalizeAsset(detail.hero),
    navLabel: detail.navLabel,
    showInNavigation: detail.showInNavigation ?? false,
    order: detail.order ?? 0,
  }
}

/**
 * Compile the (published) document and project it to the Blob runtime store.
 * Dispatches on the content type's base (article → buildPreviewPost, page →
 * buildPreviewPage) resolved from the registry, then projects under the type's
 * own render key with the generic `projectDocument`. Forces `draft: false` —
 * only a published document is ever written to the public Blob.
 */
export async function projectPublishedDocument(
  store: BlobStore,
  detail: ContentDocumentDetail,
  collection: string,
  contentTypes: readonly ContentTypeDescriptor[] = BUILTIN_CONTENT_TYPES
): Promise<void> {
  const descriptor = resolveContentType(contentTypes, collection)
  const published = { ...detail, draft: false }
  if (descriptor.base === 'article') {
    const post = await buildPreviewPost(published)
    await projectDocument(store, descriptor.name, post)
  } else {
    const page = await buildPreviewPage(published)
    await projectDocument(store, descriptor.name, page)
  }
}
