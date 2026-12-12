import type { AssetProvider } from '../lib/asset-provider.ts'
import type { GeoDescriptors } from '../lib/geo/types.ts'

// Category vocabulary is config-driven (see lib/taxonomy.data.json), so the
// type is an open string rather than a fixed union. The build-time guard lives
// in velite.config.mjs (the enum derived from the registry).
export type PostCategory = string
export type { AssetProvider } from '../lib/asset-provider.ts'
export type AssetKind = 'local' | 'remote'

export interface AssetRef {
  src?: string
  key?: string
  alt: string
  width?: number
  height?: number
  provider: AssetProvider
  kind: AssetKind
  /** Who made the image ("Photo: …", "AI-generated sample image"), shown where a layout shows credits. */
  credit?: string
}

/**
 * A person's request to the agent to revise a draft (Studio Review queue "Send back", S5b).
 * `by` is the salted Studio actor id, never a name or email: drafts live in git, forever.
 */
export interface ReviewNote {
  note: string
  by: string
  /** ISO UTC, when the reviewer sent it back. */
  at: string
  /**
   * The `workflow.receivedAt` this note answered. The draft waits on the agent while the stored
   * receivedAt still equals it; any re-ingest changes it (a return), whatever either clock says.
   */
  receivedAt?: string
  /**
   * documentVersion of the stored BODY this note answered: a body that differs
   * reads "Changed since sent back", so a replayed receivedAt cannot hide a revision.
   */
  bodyVersion?: string
}

export interface WorkflowRef {
  tool: string
  workflowId: string
  runId: string
  contentKey?: string
  agent?: string
  ingestKey: string
  receivedAt: string
  reviewNote?: ReviewNote
}

export interface FaqEntry {
  q: string
  a: string
}

/** Per-document overrides of the derived SEO metadata (article base). */
export interface SeoOverrides {
  title?: string
  /** Absolute http(s) URL. */
  canonical?: string
  noindex?: boolean
  ogImage?: string
}

/** Where a page-base document's `lastModified` came from. */
export type LastModifiedSource = 'frontmatter' | 'git' | 'none'

export interface CompiledDocumentMetadata {
  content?: string
}

export interface TableOfContentsItem {
  title: string
  url: string
  items: TableOfContentsItem[]
}

interface BaseDocument {
  /**
   * Stable id, `<type>:<key>` (content-id.ts), pinned in frontmatter and never
   * derived from the slug. Unique across every collection. Reader feedback,
   * views, search clicks and mailto clicks are keyed by it.
   *
   * Optional in the TYPE only because a runtime Blob manifest projected before
   * the field existed carries none (the build requires it). Consumers skip
   * signals for a document without one; `pnpm project:content` fills it.
   */
  contentId?: string
  title: string
  description: string
  draft: boolean
  slug: string
  metadata: CompiledDocumentMetadata
  excerpt: string
  toc: TableOfContentsItem[]
  code: string
  permalink: string
  hero?: AssetRef
  workflow?: WorkflowRef
  /**
   * The template's own demo documents set `sample: true` (S2c): Studio shows
   * its "Sample data · fictional" chip for them. Declared on the shared base
   * (content-schema.mjs `sharedBaseFields`), optional; absent means false.
   */
  sample?: boolean
  /**
   * The raw authored MDX. Guaranteed by BOTH `articleBaseFields` and
   * `pageBaseFields` in content-schema.mjs (`body: s.raw()`) — every
   * article-base type (posts, and any custom article-base type) AND every
   * page-base type (pages, docs, kb, changelog's page-shaped siblings) always
   * compiles one. Declared here, on the shared base, rather than only on
   * `Post`, so `Page` (and anything extending it, e.g. `Doc`/`HelpArticle` in
   * types/ds-content.ts) carries it too and `tsc` checks the contract instead
   * of a call site casting past a missing field. This is what the
   * `/llms-full.txt` 500 was: a page-base document served `body: undefined`
   * at runtime while its TYPE claimed nothing about `body` at all, so nothing
   * caught the mismatch until the route crashed.
   */
  body: string
}

export interface Post extends BaseDocument {
  date: string
  /**
   * Draft preview only: the stored date when it does not parse (or is
   * missing). `date` is then blank, so no consumer can throw on it, and the
   * page shows this value in a notice so the author can fix it (#156).
   */
  invalidDate?: string
  updatedAt?: string
  dateModified: string
  geo: GeoDescriptors
  faq?: FaqEntry[]
  author: string
  category?: PostCategory
  tags: string[]
  /**
   * Editor-curated related-post slugs, in display order. Optional — when set,
   * these win over the tag/category-overlap ranker, which fills remaining slots.
   */
  relatedSlugs?: string[]
  featured: boolean
  /** Author-registry slugs; `author` stays the readable fallback. */
  authors?: string[]
  /** A named, ordered run of articles. */
  series?: string
  seriesOrder?: number
  seo?: SeoOverrides
  /** The call-to-action block this article ends with, by id. */
  cta?: string
  /** The newsletter send this article went out as. */
  newsletter?: { sendId: string }
  readingTime: number
  wordCount: number
}

export interface Page extends BaseDocument {
  updatedAt?: string
  /** `updatedAt`, else git last-modified (full clones only), as `YYYY-MM-DD`. */
  lastModified?: string
  lastModifiedSource?: LastModifiedSource
  navLabel?: string
  showInNavigation: boolean
  order: number
}
