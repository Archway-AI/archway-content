/**
 * Runtime content manifest + per-document render blobs.
 *
 * Storage split (git-as-truth + Blob projection):
 *   - ONE manifest blob (`content/manifest.json`) holds every document EXCEPT
 *     the heavy compiled `code` and `toc`. It keeps the raw `body` (needed by
 *     `/llms-full.txt`) and all metadata, so listings, sitemap, RSS, archives,
 *     and `/llms*.txt` resolve from a single fetch.
 *   - ONE render blob per committed document version
 *     (`content/<collectionName>/<slug>/<rev>.json`, named by the entry's
 *     `render`) holds just the compiled `{ code, toc }` — the render-only output,
 *     read only on that document's own detail render. A render is never
 *     overwritten; a manifest entry without `render` (written before #681) uses the
 *     legacy key `content/<collectionName>/<slug>.json`.
 *
 * Exposure bound: a render is deleted right after the commit that unreferences
 * it (unpublish, republish, rebuild), but a copy the Blob CDN already cached stays
 * fetchable by its exact URL for up to its `cacheControlMaxAge` (60s, set by the
 * `@vercel/blob` adapter). Nothing in the manifest points at it after the commit.
 *
 * v2 change: the manifest uses a generic `collections` map keyed by collection
 * name (e.g. "posts", "pages", "comparisons"). This allows any content type to
 * project to Blob without changing the manifest format. Stateful readers use
 * `parseManifestState` so invalid storage cannot masquerade as empty content;
 * `parseManifest` remains as a null-returning compatibility helper.
 *
 * The compiled `code` is the largest field (often many× the raw MDX); keeping it
 * out of the manifest is what keeps listings cheap at scale.
 */
import type { Page, Post, TableOfContentsItem } from '../../types/content.ts'
import type { BlobStore } from './blob-store.ts'

export const CONTENT_MANIFEST_VERSION = 2

export const MANIFEST_KEY = 'content/manifest.json'

/**
 * The LEGACY render key, `content/<name>/<slug>.json`: one mutable blob per slug.
 * Read only for a manifest entry without `render` (written before #681); new
 * writes never use it.
 */
export function renderKey(name: string, slug: string): string {
  return `content/${name}/${slug}.json`
}

// ---------------------------------------------------------------------------
// Versioned render keys (#681)
//
// Every render write goes to a fresh, never-overwritten key, and the manifest
// entry names it (`entry.render`). Render writes then cannot collide: the
// manifest's conditional write is the only linearisation point, and an entry
// always names the render its own operation wrote. The write time is encoded
// in the key so a sweep can age a render without extra metadata.
// ---------------------------------------------------------------------------

const REV = /^([0-9a-z]+)-([0-9a-f]{32})$/

/** 128 random bits as hex (a UUID would fix 6 of them). */
function randomHex32(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * `content/<name>/<slug>/<rev>.json`, rev = base36 write time + 128 random bits.
 * A slug never contains `/`, so the extra path segment tells a versioned key
 * from a legacy one for every slug, including one that ends like a rev.
 */
export function versionedRenderKey(name: string, slug: string, writtenAt: number): string {
  return `${versionedRenderDir(name, slug)}${writtenAt.toString(36)}-${randomHex32()}.json`
}

/** The prefix every versioned render of one document lives under. */
export function versionedRenderDir(name: string, slug: string): string {
  return `content/${name}/${slug}/`
}

export type ParsedRenderKey =
  | { kind: 'versioned'; name: string; slug: string; writtenAt: number; rev: string }
  | { kind: 'legacy'; name: string; slug: string }

/** Parse a render key; `null` for anything that is not one (e.g. the manifest). */
export function parseRenderKey(key: string): ParsedRenderKey | null {
  const parts = key.split('/')
  if (parts[0] !== 'content' || !parts[1] || !parts[parts.length - 1].endsWith('.json')) {
    return null
  }
  if (parts.length === 3) {
    const slug = parts[2].slice(0, -'.json'.length)
    return slug ? { kind: 'legacy', name: parts[1], slug } : null
  }
  if (parts.length !== 4 || !parts[2]) return null
  const stem = parts[3].slice(0, -'.json'.length)
  const rev = REV.exec(stem)
  if (!rev) return null
  // A long enough base-36 run parses past 2^53, or to Infinity.
  const writtenAt = parseInt(rev[1], 36)
  if (!Number.isSafeInteger(writtenAt)) return null
  return { kind: 'versioned', name: parts[1], slug: parts[2], writtenAt, rev: stem }
}

/** The render an entry names; the legacy key only for an entry written before #681. */
export function renderKeyFor(name: string, entry: { slug: string; render?: string }): string {
  return entry.render ?? renderKey(name, entry.slug)
}

export function postRenderKey(slug: string): string {
  return renderKey('posts', slug)
}

export function pageRenderKey(slug: string): string {
  return renderKey('pages', slug)
}

/** Where an entry's render lives; absent on entries written before #681. */
interface RenderPointer {
  render?: string
}
/** A post in the manifest: everything but the render-only `code` + `toc`. */
export type PostManifestEntry = Omit<Post, 'code' | 'toc'> & RenderPointer
/** A page in the manifest: everything but the render-only `code` + `toc`. */
export type PageManifestEntry = Omit<Page, 'code' | 'toc'> & RenderPointer

/** A generic manifest entry: a document stripped of its render-only fields. */
export type ManifestEntry = PostManifestEntry | PageManifestEntry

/** The render-only output stored in a per-document blob. */
export interface RenderBlob {
  code: string
  toc: TableOfContentsItem[]
}

export interface ContentManifest {
  version: 2
  collections: Record<string, ManifestEntry[]>
  /**
   * Epoch ms since which every entry has named a versioned render. Legacy keys
   * are swept only once this is older than the grace window, so a reader still
   * holding a pre-#681 manifest keeps its renders. Absent while any entry lacks
   * `render`.
   */
  legacyFreeSince?: number
  /**
   * The sweep fence (epoch ms). A sweep commits it before deleting any render
   * written before it, and no commit may name a render written before the
   * fence of the manifest it replaces, so a sweep and a pending commit can never
   * both act on one render. Raised by sweeps; a rebuild floors it at its own
   * write time minus the grace window (so it can dip by at most the clock skew).
   */
  sweptBefore?: number
  /**
   * Unpublish tombstones (#755): collection → slug → epoch ms of the unpublish.
   * A rebuild from a build snapshot skips a document the snapshot still has
   * published while it has a tombstone, so the snapshot cannot publish it again.
   * A publish of the slug clears its tombstone. A snapshot rebuild drops one
   * once the snapshot shows the document as a draft or absent; a git rebuild
   * drops one only when git publishes the document (a deployed snapshot may lag
   * git). Both keep the tombstones of types they do not rebuild.
   */
  unpublished?: Record<string, Record<string, number>>
}

export type PersistedContentState<T> =
  | { state: 'ready'; value: T }
  | { state: 'missing' }
  | { state: 'invalid'; reason: string }
  | { state: 'unavailable'; cause: unknown }

export class PersistedContentError extends Error {
  readonly subject: 'manifest' | 'render'
  readonly state: 'missing' | 'invalid' | 'unavailable'

  constructor(
    subject: 'manifest' | 'render',
    state: 'missing' | 'invalid' | 'unavailable',
    options?: ErrorOptions
  ) {
    super(`${subject} storage is ${state}`, options)
    this.name = 'PersistedContentError'
    this.subject = subject
    this.state = state
  }
}

// ---------------------------------------------------------------------------
// Generic converters
// ---------------------------------------------------------------------------

/** Strip `code` and `toc` from any document type. */
/**
 * The entry's `render` is the store's pointer to the body: a document field of
 * that name would be overwritten on projection and stripped on read (#759).
 * A full projection checks every document before it writes any render.
 */
export function assertNoReservedFields(doc: object): void {
  if (Object.hasOwn(doc, 'render')) {
    throw new Error(
      'A document field named "render" is reserved by the runtime content store; rename the field.'
    )
  }
}

export function toEntry<T extends { code: string; toc: TableOfContentsItem[] }>(
  doc: T
): Omit<T, 'code' | 'toc'> {
  assertNoReservedFields(doc)
  const { code: _code, toc: _toc, ...entry } = doc
  return withoutReviewNote(entry)
}

/**
 * The manifest is PUBLIC (a deterministic Blob URL in runtime mode): a Studio review note, which
 * holds the reviewer's words and a salted actor id, never goes into it. The rest of the workflow
 * (the provenance) is kept, as before. The build path drops the undeclared key on its own
 * (Velite); this is the runtime projection's boundary.
 */
function withoutReviewNote<E>(entry: E): E {
  const workflow = (entry as { workflow?: unknown }).workflow
  if (!workflow || typeof workflow !== 'object' || !('reviewNote' in workflow)) return entry
  const { reviewNote: _note, ...kept } = workflow as Record<string, unknown>
  return { ...entry, workflow: kept }
}

/** Extract the render-only fields from any document type. */
export function toRender<T extends { code: string; toc: TableOfContentsItem[] }>(
  doc: T
): RenderBlob {
  return { code: doc.code, toc: doc.toc }
}

/** Reattach render fields to a manifest entry (or fill with empty when listing-only). */
export function fromEntry<T extends ManifestEntry>(
  entry: T,
  render?: RenderBlob
): T & { code: string; toc: TableOfContentsItem[] } {
  const { render: _pointer, ...doc } = entry as T & RenderPointer
  return { ...(doc as T), code: render?.code ?? '', toc: render?.toc ?? [] }
}

// ---------------------------------------------------------------------------
// Typed wrappers kept for backward-compat with projector / runtime-source
// ---------------------------------------------------------------------------

export function toPostEntry(post: Post): PostManifestEntry {
  return toEntry(post)
}

export function toPageEntry(page: Page): PageManifestEntry {
  return toEntry(page)
}

export function toPostRender(post: Post): RenderBlob {
  return toRender(post)
}

export function toPageRender(page: Page): RenderBlob {
  return toRender(page)
}

/** Reconstruct a full `Post`; without `render` the render fields are empty (listing shape). */
export function fromPostEntry(entry: PostManifestEntry, render?: RenderBlob): Post {
  return fromEntry(entry, render) as Post
}

export function fromPageEntry(entry: PageManifestEntry, render?: RenderBlob): Page {
  return fromEntry(entry, render) as Page
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

export function serializeManifest(manifest: ContentManifest): string {
  // Every entry, not only the one being written: a manifest written before the review-note
  // boundary (toEntry) must not carry an older entry's note forward.
  const collections = Object.fromEntries(
    Object.entries(manifest.collections).map(([name, entries]) => [
      name,
      entries.map((entry) => withoutReviewNote(entry)),
    ])
  )
  return JSON.stringify({ ...manifest, collections })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasString(value: Record<string, unknown>, key: string): boolean {
  return typeof value[key] === 'string'
}

function hasFiniteNumber(value: Record<string, unknown>, key: string): boolean {
  return typeof value[key] === 'number' && Number.isFinite(value[key])
}

function isStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isCommonManifestEntry(value: unknown): value is ManifestEntry {
  if (!isRecord(value)) return false
  return (
    hasString(value, 'title') &&
    hasString(value, 'description') &&
    typeof value.draft === 'boolean' &&
    hasString(value, 'slug') &&
    hasString(value, 'permalink') &&
    hasCompiledDocumentMetadata(value) &&
    hasString(value, 'excerpt') &&
    (value.render === undefined || typeof value.render === 'string')
  )
}

function hasCompiledDocumentMetadata(value: Record<string, unknown>): boolean {
  if (!isRecord(value.metadata)) return false
  return value.metadata.content === undefined || typeof value.metadata.content === 'string'
}

function isGeoDescriptors(value: unknown): boolean {
  if (!isRecord(value)) return false
  return (
    Array.isArray(value.howTos) &&
    value.howTos.every(
      (howTo) =>
        isRecord(howTo) &&
        (howTo.name === undefined || typeof howTo.name === 'string') &&
        Array.isArray(howTo.steps) &&
        howTo.steps.every((step) => isRecord(step) && typeof step.text === 'string')
    ) &&
    Array.isArray(value.faqs) &&
    value.faqs.every(
      (faq) => isRecord(faq) && typeof faq.question === 'string' && typeof faq.answer === 'string'
    ) &&
    typeof value.hasTldr === 'boolean'
  )
}

function isPostManifestEntry(value: unknown): value is PostManifestEntry {
  if (!isCommonManifestEntry(value)) return false
  const entry = value as unknown as Record<string, unknown>
  return (
    hasString(entry, 'date') &&
    hasString(entry, 'dateModified') &&
    isGeoDescriptors(entry.geo) &&
    hasString(entry, 'body') &&
    hasString(entry, 'author') &&
    isStringArray(entry.tags) &&
    typeof entry.featured === 'boolean' &&
    hasFiniteNumber(entry, 'readingTime') &&
    hasFiniteNumber(entry, 'wordCount')
  )
}

function isPageManifestEntry(value: unknown): value is PageManifestEntry {
  if (!isCommonManifestEntry(value)) return false
  const entry = value as unknown as Record<string, unknown>
  return typeof entry.showInNavigation === 'boolean' && hasFiniteNumber(entry, 'order')
}

function isCollectionEntry(collectionName: string, value: unknown): value is ManifestEntry {
  if (collectionName === 'posts') return isPostManifestEntry(value)
  if (collectionName === 'pages') return isPageManifestEntry(value)
  return isCommonManifestEntry(value)
}

function isManifest(value: unknown): value is ContentManifest {
  if (!value || typeof value !== 'object') return false
  const candidate = value as {
    version?: unknown
    collections?: unknown
    legacyFreeSince?: unknown
    sweptBefore?: unknown
    unpublished?: unknown
  }
  if (
    candidate.version !== CONTENT_MANIFEST_VERSION ||
    (candidate.unpublished !== undefined && !isTombstones(candidate.unpublished)) ||
    // Epoch milliseconds: JSON parses `1e400` as Infinity, and `1e300` is no time either.
    (candidate.legacyFreeSince !== undefined && !isEpochMs(candidate.legacyFreeSince)) ||
    (candidate.sweptBefore !== undefined && !isEpochMs(candidate.sweptBefore)) ||
    !candidate.collections ||
    typeof candidate.collections !== 'object' ||
    Array.isArray(candidate.collections)
  ) {
    return false
  }

  return Object.entries(candidate.collections).every(
    ([collectionName, collection]) =>
      Array.isArray(collection) &&
      collection.every(
        (entry) => isCollectionEntry(collectionName, entry) && namesOwnRender(collectionName, entry)
      )
  )
}

/** Epoch milliseconds: a safe integer, and not before 1970 (#759). */
function isEpochMs(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 0
}

function isPlainTable(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isTombstones(value: unknown): boolean {
  return (
    isPlainTable(value) &&
    Object.values(value).every(
      (slugs) => isPlainTable(slugs) && Object.values(slugs).every(isEpochMs)
    )
  )
}

/**
 * A render pointer must name a versioned render of its own collection and slug:
 * readers serve it as the entry's body and an unpublish deletes it. The legacy
 * key is chosen by the pointer's absence, never by naming it.
 */
function namesOwnRender(collectionName: string, entry: ManifestEntry): boolean {
  if (entry.render === undefined) return true
  const parsed = parseRenderKey(entry.render)
  return (
    parsed?.kind === 'versioned' && parsed.name === collectionName && parsed.slug === entry.slug
  )
}

export function parseManifestState(text: string): PersistedContentState<ContentManifest> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { state: 'invalid', reason: 'manifest is not valid JSON' }
  }
  return isManifest(parsed)
    ? { state: 'ready', value: parsed }
    : { state: 'invalid', reason: 'manifest does not match version 2 schema' }
}

/**
 * Parse a manifest blob. Returns `null` (fail-safe) instead of throwing when
 * the blob is unparseable or carries a version other than
 * `CONTENT_MANIFEST_VERSION`. Callers should fall back to the build source on
 * null. Storage-aware readers should use `parseManifestState` instead so they
 * can distinguish invalid content from a missing blob.
 */
export function parseManifest(text: string): ContentManifest | null {
  const result = parseManifestState(text)
  return result.state === 'ready' ? result.value : null
}

export async function readManifestState(
  store: BlobStore
): Promise<PersistedContentState<ContentManifest>> {
  let raw: string | null
  try {
    raw = await store.getText(MANIFEST_KEY)
  } catch (cause) {
    return { state: 'unavailable', cause }
  }
  return raw === null ? { state: 'missing' } : parseManifestState(raw)
}

export function parseRenderState(text: string): PersistedContentState<RenderBlob> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { state: 'invalid', reason: 'render is not valid JSON' }
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    typeof (parsed as { code?: unknown }).code !== 'string' ||
    !isTableOfContents((parsed as { toc?: unknown }).toc)
  ) {
    return { state: 'invalid', reason: 'render does not match the render schema' }
  }
  return { state: 'ready', value: parsed as RenderBlob }
}

function isTableOfContents(value: unknown): value is TableOfContentsItem[] {
  return Array.isArray(value) && value.every(isTableOfContentsItem)
}

function isTableOfContentsItem(value: unknown): value is TableOfContentsItem {
  return (
    isRecord(value) &&
    typeof value.title === 'string' &&
    typeof value.url === 'string' &&
    isTableOfContents(value.items)
  )
}

export async function readRenderState(
  store: BlobStore,
  key: string
): Promise<PersistedContentState<RenderBlob>> {
  let raw: string | null
  try {
    raw = await store.getText(key)
  } catch (cause) {
    return { state: 'unavailable', cause }
  }
  return raw === null ? { state: 'missing' } : parseRenderState(raw)
}
