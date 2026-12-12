/**
 * The `runtime` ContentSource: reads published content from the Blob store the
 * projector writes (manifest + per-document render blobs).
 *
 *   - `getAllPosts` / `getAllPages` read the MANIFEST only → listing-shape docs
 *     (full metadata + raw body; `code`/`toc` empty). Listings, sitemap, RSS,
 *     archives, and `/llms*.txt` need nothing more, so they cost one fetch.
 *   - `getPostDetail` / `getPageDetail` read the per-document render blob and
 *     merge `{ code, toc }` onto the manifest entry → a full renderable doc.
 *     `lib/content.ts` (Phase 2b) routes single-doc-by-slug reads here.
 *
 * By default the manifest is read fresh on each call. Applications may inject
 * a manifest loader to share reads within their own request lifetime; core
 * retains no cached state and has no React dependency. Render payload sharing
 * is likewise an application concern.
 */
import type { Page, Post } from '../../types/content.ts'
import type { ContentDoc, ContentSource } from './types.ts'
import type { BlobStore } from './blob-store.ts'
import {
  fromEntry,
  MANIFEST_KEY,
  parseManifestState,
  PersistedContentError,
  readManifestState,
  readRenderState,
  renderKeyFor,
  type ManifestEntry,
} from './manifest.ts'

function storageError(
  subject: 'manifest' | 'render',
  state: 'missing' | 'invalid' | 'unavailable',
  cause?: unknown
): PersistedContentError {
  return new PersistedContentError(subject, state, cause === undefined ? undefined : { cause })
}

export function createRuntimeContentSource(
  store: BlobStore,
  options: { readManifest?: () => ReturnType<typeof readManifestState> } = {}
): ContentSource {
  const readManifest = options.readManifest ?? (() => readManifestState(store))
  /** Generic: fetch listing-shape docs for any named collection. */
  async function getCollection(name: string): Promise<readonly ContentDoc[]> {
    const manifest = await readManifest()
    if (manifest.state === 'missing') return []
    if (manifest.state === 'invalid') throw storageError('manifest', 'invalid', manifest.reason)
    if (manifest.state === 'unavailable') {
      throw storageError('manifest', 'unavailable', manifest.cause)
    }
    return (manifest.value.collections[name] ?? []).map((e) => fromEntry(e as ManifestEntry))
  }

  /**
   * The entry as the store holds it NOW, bypassing any cached manifest: `null`
   * when it is gone, 'unknown' when the store cannot read consistently.
   */
  async function readFreshEntry(
    name: string,
    slug: string
  ): Promise<ManifestEntry | null | 'unknown'> {
    try {
      // A store without a versioned read is re-read plainly (#759).
      let parsed: Awaited<ReturnType<typeof readManifestState>>
      if (store.getTextVersioned) {
        const current = await store.getTextVersioned(MANIFEST_KEY)
        if (current === null) return null
        parsed = parseManifestState(current.text)
      } else {
        parsed = await readManifestState(store)
        if (parsed.state === 'missing') return null
      }
      if (parsed.state !== 'ready') return 'unknown'
      return (parsed.value.collections[name] ?? []).find((e) => e.slug === slug) ?? null
    } catch {
      return 'unknown'
    }
  }

  /** Generic: fetch a full renderable doc (with compiled code/toc) for any collection. */
  async function getDocumentDetail(name: string, slug: string): Promise<ContentDoc | null> {
    const manifest = await readManifest()
    if (manifest.state === 'missing') return null
    if (manifest.state === 'invalid') throw storageError('manifest', 'invalid', manifest.reason)
    if (manifest.state === 'unavailable') {
      throw storageError('manifest', 'unavailable', manifest.cause)
    }
    let entry = (manifest.value.collections[name] ?? []).find((e) => e.slug === slug)
    if (!entry) return null
    // ONLY the render the entry names: falling back to the legacy key for a
    // versioned entry could serve a different operation's body (#681).
    let render = await readRenderState(store, renderKeyFor(name, entry))
    if (render.state === 'missing') {
      // A render is deleted right after the commit that unreferences it, so a
      // manifest held from before that commit (request cache, CDN) can name a
      // render that is gone. Re-resolve once through a fresh manifest read.
      const fresh = await readFreshEntry(name, slug)
      if (fresh === 'unknown') throw storageError('render', 'missing')
      if (fresh === null) return null
      if (renderKeyFor(name, fresh) === renderKeyFor(name, entry)) {
        throw storageError('render', 'missing')
      }
      entry = fresh
      render = await readRenderState(store, renderKeyFor(name, entry))
    }
    if (render.state === 'missing') throw storageError('render', 'missing')
    if (render.state === 'invalid') throw storageError('render', 'invalid', render.reason)
    if (render.state === 'unavailable') {
      throw storageError('render', 'unavailable', render.cause)
    }
    return fromEntry(entry as ManifestEntry, render.value) as ContentDoc
  }

  return {
    getCollection,
    getDocumentDetail,
    /** @deprecated shim over getCollection('posts') */
    async getAllPosts(): Promise<readonly Post[]> {
      return getCollection('posts') as Promise<readonly Post[]>
    },
    /** @deprecated shim over getCollection('pages') */
    async getAllPages(): Promise<readonly Page[]> {
      return getCollection('pages') as Promise<readonly Page[]>
    },
    /** @deprecated shim over getDocumentDetail('posts', slug) */
    async getPostDetail(slug: string): Promise<Post | null> {
      return getDocumentDetail('posts', slug) as Promise<Post | null>
    },
    /** @deprecated shim over getDocumentDetail('pages', slug) */
    async getPageDetail(slug: string): Promise<Page | null> {
      return getDocumentDetail('pages', slug) as Promise<Page | null>
    },
  }
}
