/**
 * A minimal text key/value store abstraction for the runtime content source.
 *
 * The runtime ContentSource reads a manifest blob + per-post render blobs; the
 * projector writes them. Both depend only on this interface, so:
 *   - unit tests run against the in-memory fake (no network, no creds),
 *   - production injects the `@vercel/blob` adapter (added in Phase 2b),
 *   - a consumer could supply any object store (S3, R2) by implementing it.
 *
 * Keys are blob pathnames (e.g. `content/manifest.json`). Values are UTF-8 text
 * (we store JSON), keeping the interface storage-agnostic.
 */
export interface BlobStore {
  /** Write (overwrite) the text value at `key`. */
  putText(key: string, value: string): Promise<void>
  /** Read the text value at `key`, or `null` when the key does not exist. */
  getText(key: string): Promise<string | null>
  /** List keys beginning with `prefix`. */
  list(prefix: string): Promise<string[]>
  /** Delete `key` (no-op if absent). */
  del(key: string): Promise<void>
  /** Delete many keys in one call, where the backend supports it. */
  delMany?(keys: string[]): Promise<void>
  /**
   * Read `key` with an opaque version token, or `null` when absent. The text and
   * the version come from ONE read, so a write conditioned on that version can
   * never be based on a different body than the one returned.
   */
  getTextVersioned?(key: string): Promise<VersionedText | null>
  /**
   * The current version of `key` without its body, or `null` when absent. A
   * write that replaces the whole value needs only this, and must not depend on
   * the body read (a CDN-backed read can lag or fail on its own).
   */
  getVersion?(key: string): Promise<string | null>
  /**
   * Write `key` only when its current version is `expected`; `null` means the
   * key must not exist yet. Throws `BlobVersionConflict` otherwise and writes
   * nothing it has confirmed. Optional: a store without it keeps last-writer-wins semantics.
   */
  putTextIf?(key: string, value: string, expected: string | null): Promise<void>
}

export interface VersionedText {
  text: string
  version: string
}

/**
 * A conditional write did not take effect as the next version of `key`: another
 * writer moved it first, or the outcome could not be confirmed. Re-read and
 * re-apply; a conditional write is safe to repeat.
 */
export class BlobVersionConflict extends Error {
  readonly key: string
  constructor(
    key: string,
    message = `${key} changed concurrently; re-read and try again`,
    options?: { cause?: unknown }
  ) {
    super(message, options)
    this.name = 'BlobVersionConflict'
    this.key = key
  }
}

/**
 * In-memory `BlobStore` — used by tests and as a zero-infra local default.
 * Optionally seed it with an initial `{ key: value }` map.
 */
export function createMemoryBlobStore(initial?: Record<string, string>): BlobStore {
  const map = new Map<string, string>(initial ? Object.entries(initial) : [])
  // Every write bumps a store-wide counter, so a version is never reused for a
  // key — even after a delete and re-create.
  const versions = new Map<string, number>()
  let clock = 0
  const write = (key: string, value: string) => {
    map.set(key, value)
    versions.set(key, ++clock)
  }
  for (const key of map.keys()) versions.set(key, ++clock)
  return {
    async putText(key, value) {
      write(key, value)
    },
    async getText(key) {
      return map.has(key) ? (map.get(key) as string) : null
    },
    async list(prefix) {
      return Array.from(map.keys()).filter((k) => k.startsWith(prefix))
    },
    async del(key) {
      map.delete(key)
      versions.delete(key)
    },
    async getTextVersioned(key) {
      if (!map.has(key)) return null
      return { text: map.get(key) as string, version: String(versions.get(key)) }
    },
    async getVersion(key) {
      return map.has(key) ? String(versions.get(key)) : null
    },
    async putTextIf(key, value, expected) {
      const current = map.has(key) ? String(versions.get(key)) : null
      if (current !== expected) throw new BlobVersionConflict(key)
      write(key, value)
    },
  }
}
