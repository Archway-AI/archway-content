import type { Page, Post } from '../../types/content.ts'

/** Which backing store the published-content reads resolve from. */
export type ContentReadSource = 'build' | 'runtime'

/**
 * Union of all supported document types. Used by the generic
 * `getCollection` / `getDocumentDetail` members below.
 */
export type ContentDoc = Post | Page

/**
 * The single seam consumers depend on. Returns RAW collections (unfiltered,
 * unsorted) — all derivation (publish gate, sort, categories, related) stays in
 * `lib/content.ts` so it is shared across every source. Async because a runtime
 * (Blob) source is a network read; the `build` source resolves instantly.
 *
 * Phase 1 ships the `build` source only (today's `.velite` data, unchanged
 * behavior). Phase 2 adds the Blob `runtime` source behind the same interface.
 *
 * ## Generic vs back-compat members
 *
 * `getCollection(name)` and the optional `getDocumentDetail(name, slug)` are
 * the canonical, collection-agnostic entry points added in Phase 2. They let
 * new Velite collections (e.g. `comparisons`) be read with no additional method.
 *
 * `getAllPosts()`, `getAllPages()`, `getPostDetail()`, and `getPageDetail()` are
 * back-compat shims preserved for the existing call-sites in `lib/content.ts`.
 * Implementations SHOULD delegate them to `getCollection` / `getDocumentDetail`
 * so they stay byte-identical. The `build` source does NOT implement
 * `getDocumentDetail` or `getPostDetail`/`getPageDetail` — `lib/content.ts`
 * relies on their absence to use the in-memory scan path (which carries the
 * date gate).
 */
export interface ContentSource {
  /** Generic collection fetch. `name` must match a Velite collection name. */
  getCollection(name: string): Promise<readonly ContentDoc[]>
  /**
   * Optional generic single-document fetch. Returns a FULL renderable doc
   * (with compiled `code`/`toc`). The runtime/Blob source implements this to
   * read a per-document render blob. The `build` source omits it, so
   * `lib/content.ts` falls back to scanning the in-memory collection.
   */
  getDocumentDetail?(name: string, slug: string): Promise<ContentDoc | null>

  // --- back-compat shims (delegate to getCollection / getDocumentDetail) ---

  /** @deprecated Use `getCollection('posts')` instead. */
  getAllPosts(): Promise<readonly Post[]>
  /** @deprecated Use `getCollection('pages')` instead. */
  getAllPages(): Promise<readonly Page[]>
  /**
   * Optional single-document fetch for posts. The runtime/Blob source
   * implements this; the `build` source omits it. Back-compat over
   * `getDocumentDetail('posts', slug)`.
   */
  getPostDetail?(slug: string): Promise<Post | null>
  /**
   * Optional single-document fetch for pages. The runtime/Blob source
   * implements this; the `build` source omits it. Back-compat over
   * `getDocumentDetail('pages', slug)`.
   */
  getPageDetail?(slug: string): Promise<Page | null>
}
