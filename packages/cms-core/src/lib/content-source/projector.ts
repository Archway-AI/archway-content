/**
 * Projector: write git-canonical content into the Blob runtime store.
 *
 * Ordering invariant (consistency): write every per-document RENDER BLOB FIRST,
 * then the manifest. The manifest is the index readers consult, so a manifest
 * entry must never point at a render blob that does not exist yet. A crash
 * between the two leaves orphan render blobs (harmless — never referenced) but
 * never a dangling manifest pointer.
 *
 * The projector consumes already-built `Post`/`Page` objects:
 *   - bulk populate (Phase 2b script) passes the build source's `.velite` posts
 *     (already compiled), so no MDX compile happens here, and
 *   - instant publish (Phase 3) compiles raw MDX to a `Post` first, then calls
 *     `projectPost`. Compilation is the caller's job; the projector is pure
 *     storage. Repair = re-run `projectContent` from git/.velite.
 *
 * Generic API (Task 6):
 *   - `projectCollection(store, name, docs)` — write render blobs for one
 *     arbitrary collection (e.g. "comparisons").
 *   - `projectAll(store, byType)` — write ALL render blobs first (every
 *     collection), then the single v2 manifest last (ordering invariant).
 *
 * Back-compat wrappers are preserved for existing callers:
 *   - `projectContent` → `projectAll({ posts, pages })`
 *   - `projectPost` / `projectPage` delegate to `projectDocument` with the
 *     `posts`/`pages` collection name.
 */
import type { Page, Post, TableOfContentsItem } from '../../types/content.ts'
import { BlobVersionConflict, type BlobStore } from './blob-store.ts'
import {
  CONTENT_MANIFEST_VERSION,
  MANIFEST_KEY,
  parseRenderKey,
  renderKey,
  renderKeyFor,
  versionedRenderDir,
  versionedRenderKey,
  PersistedContentError,
  parseManifestState,
  readManifestState,
  serializeManifest,
  toEntry,
  toRender,
  type ContentManifest,
  type ManifestEntry,
  assertNoReservedFields,
} from './manifest.ts'

/** Manifest read-modify-write attempts before a conflict surfaces to the caller. */
export const MANIFEST_WRITE_ATTEMPTS = 5

/** Read the current manifest, or an empty one when the store has none yet. */
export async function readManifestOrEmpty(store: BlobStore): Promise<ContentManifest> {
  const result = await readManifestState(store)
  if (result.state === 'ready') return result.value
  if (result.state === 'missing') {
    return { version: CONTENT_MANIFEST_VERSION, collections: {} }
  }
  if (result.state === 'invalid') {
    throw new PersistedContentError('manifest', 'invalid', { cause: result.reason })
  }
  throw new PersistedContentError('manifest', 'unavailable', { cause: result.cause })
}

// ---------------------------------------------------------------------------
// Conditional manifest writes (#681)
//
// The manifest is one blob that every publish, unpublish and rebuild rewrites.
// A blind read-modify-write lets two overlapping writers silently drop one
// entry. On a store with `getTextVersioned` + `putTextIf` every manifest write
// is conditioned on the version that was read, and a lost race re-reads and
// re-applies its edit. A store without them keeps last-writer-wins.
// ---------------------------------------------------------------------------

/** The manifest version a write is conditioned on; `null` = no manifest yet. */
export interface ManifestBase {
  version: string | null
}

interface ManifestSnapshot {
  manifest: ContentManifest
  /** Absent on a store that cannot write conditionally. */
  base?: ManifestBase
}

function supportsConditionalWrites(
  store: BlobStore
): store is BlobStore & Required<Pick<BlobStore, 'getTextVersioned' | 'putTextIf'>> {
  return typeof store.getTextVersioned === 'function' && typeof store.putTextIf === 'function'
}

/**
 * The current manifest's version WITHOUT validating its body — a rebuild must
 * still be able to replace a corrupt manifest. `undefined` on a store that
 * cannot write conditionally.
 */
export async function readManifestBase(store: BlobStore): Promise<ManifestBase | undefined> {
  // `putTextIf` plus EITHER version read is enough to fence a full rewrite.
  if (!store.putTextIf) return undefined
  if (store.getVersion) return { version: await store.getVersion(MANIFEST_KEY) }
  if (!store.getTextVersioned) return undefined
  const current = await store.getTextVersioned(MANIFEST_KEY)
  return { version: current?.version ?? null }
}

async function readManifestSnapshot(store: BlobStore): Promise<ManifestSnapshot> {
  if (!supportsConditionalWrites(store)) return { manifest: await readManifestOrEmpty(store) }
  let current: Awaited<ReturnType<typeof store.getTextVersioned>>
  try {
    current = await store.getTextVersioned(MANIFEST_KEY)
  } catch (cause) {
    // A read that raced a write is retried by the caller, not reported as an outage.
    if (cause instanceof BlobVersionConflict) throw cause
    throw new PersistedContentError('manifest', 'unavailable', { cause })
  }
  if (current === null) {
    return {
      manifest: { version: CONTENT_MANIFEST_VERSION, collections: {} },
      base: { version: null },
    }
  }
  const result = parseManifestState(current.text)
  if (result.state !== 'ready') {
    throw new PersistedContentError('manifest', 'invalid', {
      cause: result.state === 'invalid' ? result.reason : undefined,
    })
  }
  return { manifest: result.value, base: { version: current.version } }
}

async function writeManifest(
  store: BlobStore,
  manifest: ContentManifest,
  base: ManifestBase | undefined
): Promise<void> {
  const text = serializeManifest(manifest)
  if (base && store.putTextIf) await store.putTextIf(MANIFEST_KEY, text, base.version)
  else await store.putText(MANIFEST_KEY, text)
}

function backoff(attempt: number): Promise<void> {
  // Jittered so two writers that collided do not collide again in lockstep.
  return new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 20 * attempt)))
}

/**
 * Run `attempt` until it stops losing manifest races, at most
 * `MANIFEST_WRITE_ATTEMPTS` times. Exhaustion throws: a caller must never be
 * told a write landed when a concurrent writer kept winning.
 */
export async function retryManifestConflicts<T>(attempt: () => Promise<T>): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await attempt()
    } catch (error) {
      if (!(error instanceof BlobVersionConflict)) throw error
      if (n >= MANIFEST_WRITE_ATTEMPTS) {
        throw new BlobVersionConflict(
          MANIFEST_KEY,
          `The runtime content index kept changing under other writers (${n} attempts), so this change could not be confirmed in it.`,
          { cause: error }
        )
      }
      await backoff(n)
    }
  }
}

// ---------------------------------------------------------------------------
// Versioned renders: lifecycle (#681)
//
// A render is written once, at a fresh key, and committed by the manifest write
// that names it. After a commit, the render the replaced entry named is deleted
// at once: its key is unique, so no other entry can name it, and a reader still
// holding the previous manifest re-resolves through a fresh manifest read
// (runtime-source). Renders that were never committed (a lost race, a crash) are
// swept once they are older than RENDER_GRACE_MS.
//
// The sweep is fenced through the manifest, not the clock: it first
// commits `sweptBefore`, then deletes only renders written before it that the
// manifest it committed does not name. A writer refuses a render written before
// the `sweptBefore` of the manifest it commits over, and a writer that read the
// manifest before the sweep's commit loses its compare-and-swap. So no commit can
// name a render the sweep deletes, however long either one stalls.
// ---------------------------------------------------------------------------

/** An uncommitted render older than this is swept. */
export const RENDER_GRACE_MS = 60 * 60_000

export interface ProjectorOptions {
  /** Clock (epoch ms); injectable for tests. */
  now?: () => number
}

/** A sweep fenced the render before its commit; the attempt re-writes it. */
class FencedRenderConflict extends BlobVersionConflict {
  constructor() {
    super(MANIFEST_KEY, 'a sweep fenced the render before its manifest commit; re-writing it')
  }
}

/** Refuse a commit naming a render written before the manifest's sweep fence. */
function assertUnfenced(writtenAt: number, manifest: ContentManifest): void {
  if (manifest.sweptBefore !== undefined && writtenAt < manifest.sweptBefore) {
    throw new FencedRenderConflict()
  }
}

/** Keep `legacyFreeSince` true to its definition before every commit. */
/** The tombstones of `previous` whose documents `byType` does not project. */
function unsettledTombstones(
  previous: ContentManifest['unpublished'],
  byType: Record<string, ReadonlyArray<{ slug: string }>>
): ContentManifest['unpublished'] {
  const kept: Record<string, Record<string, number>> = Object.create(null)
  for (const [name, slugs] of Object.entries(previous ?? {})) {
    const projected = new Set((Object.hasOwn(byType, name) ? byType[name] : []).map((d) => d.slug))
    const left: Record<string, number> = Object.create(null)
    for (const [slug, at] of Object.entries(slugs)) if (!projected.has(slug)) left[slug] = at
    if (Object.keys(left).length > 0) kept[name] = left
  }
  return kept
}

/** Set (`at`) or clear (`undefined`) one tombstone, dropping emptied tables. */
function setTombstone(
  manifest: ContentManifest,
  name: string,
  slug: string,
  at: number | undefined
): void {
  // Slug-keyed: null prototypes, so a slug such as `__proto__` is an own key.
  const all = Object.assign(Object.create(null), manifest.unpublished)
  const slugs = Object.assign(Object.create(null), all[name])
  if (at === undefined) delete slugs[slug]
  else slugs[slug] = at
  if (Object.keys(slugs).length > 0) all[name] = slugs
  else delete all[name]
  if (Object.keys(all).length > 0) manifest.unpublished = all
  else delete manifest.unpublished
}

function stampLegacy(manifest: ContentManifest, now: number): void {
  const versioned = Object.values(manifest.collections).every((entries) =>
    entries.every((e) => typeof e.render === 'string')
  )
  if (!versioned) delete manifest.legacyFreeSince
  else if (manifest.legacyFreeSince === undefined) manifest.legacyFreeSince = now
}

function referencedRenders(manifest: ContentManifest): Set<string> {
  const keys = new Set<string>()
  for (const [name, entries] of Object.entries(manifest.collections)) {
    for (const entry of entries) keys.add(renderKeyFor(name, entry))
  }
  return keys
}

/**
 * A slug is one path segment of its render keys. A `/` would address another
 * document's render (`<slug>/<rev>.json`), so such a slug is refused before any
 * write or delete.
 */
function assertRenderSlug(slug: string): void {
  if (!slug || slug.includes('/')) {
    throw new Error(
      `Refusing to project the slug "${slug}": a slug must be non-empty and contain no "/".`
    )
  }
}

/** Delete a render after the commit that unreferenced it; failures leave an orphan. */
async function dropRender(store: BlobStore, key: string | undefined): Promise<void> {
  if (!key) return
  try {
    await store.del(key)
  } catch {
    // An orphan is unreferenced and will age into the sweep.
  }
}

/**
 * Delete renders under `prefixes` that the manifest does not name and that are
 * older than the fence (`now - RENDER_GRACE_MS`): a versioned render by the write
 * time in its key, a legacy key once the manifest has been legacy-free since
 * before the fence. The fence is committed to the manifest BEFORE any delete, on
 * the version whose references were read; a concurrent commit fails that write
 * and the sweep stops. Best effort: it never fails a committed write.
 */
async function sweepRenders(
  store: BlobStore,
  now: number,
  prefixes: readonly string[]
): Promise<void> {
  try {
    const snapshot = await readManifestSnapshot(store)
    const current = snapshot.manifest
    const referenced = referencedRenders(current)
    const fence = now - RENDER_GRACE_MS
    const legacyExpired = current.legacyFreeSince !== undefined && current.legacyFreeSince < fence
    const listed = (await Promise.all(prefixes.map((prefix) => store.list(prefix)))).flat()
    const doomed = listed.filter((key) => {
      if (referenced.has(key)) return false
      const parsed = parseRenderKey(key)
      if (!parsed) return false
      return parsed.kind === 'versioned' ? parsed.writtenAt < fence : legacyExpired
    })
    if (doomed.length === 0) return
    // A store without conditional writes has no fence to commit (last writer wins).
    if (snapshot.base) {
      current.sweptBefore = Math.max(current.sweptBefore ?? fence, fence)
      await writeManifest(store, current, snapshot.base)
    }
    for (const key of doomed) await store.del(key)
  } catch {
    // A lost fence commit or a failed delete: the next write or rebuild sweeps again.
  }
}

// ---------------------------------------------------------------------------
// Generic API
// ---------------------------------------------------------------------------

/**
 * Write a fresh versioned render for every document in one named collection and
 * return slug → key. Does NOT touch the manifest: a render is reachable only
 * once a manifest write names it (`projectAll`).
 */
export async function projectCollection(
  store: BlobStore,
  name: string,
  docs: ReadonlyArray<{ slug: string; code: string; toc: TableOfContentsItem[] }>,
  options: ProjectorOptions = {}
): Promise<Record<string, string>> {
  const now = options.now ?? Date.now
  // Slug-keyed: a null prototype, so a slug such as `__proto__` is an own key.
  for (const doc of docs) assertRenderSlug(doc.slug)
  const keys: Record<string, string> = Object.create(null)
  for (const doc of docs) {
    const key = versionedRenderKey(name, doc.slug, now())
    await store.putText(key, JSON.stringify(toRender(doc)))
    keys[doc.slug] = key
  }
  return keys
}

/**
 * Full generic projection: write ALL render blobs first (every collection in
 * `byType`), then write a single v2 manifest that names them (ordering
 * invariant — a manifest entry never precedes its render blob). After the
 * commit, the renders the replaced manifest named are deleted and old
 * uncommitted renders are swept.
 */
export async function projectAll(
  store: BlobStore,
  byType: Record<string, ReadonlyArray<Post | Page>>,
  options: ProjectorOptions & {
    /**
     * Replace only the manifest version read before `byType` was gathered;
     * a concurrent manifest write then throws `BlobVersionConflict`.
     */
    replacing?: ManifestBase
    /** The manifest that `replacing` names, when the caller read it. */
    previous?: ContentManifest
    /**
     * Renders the bases of earlier attempts named. This attempt adds its own, so a
     * caller that retries after a commit that landed but reported a conflict still
     * drops the renders that commit replaced.
     */
    superseded?: Set<string>
    /**
     * The unpublish tombstones the rebuilt manifest carries (#755). Omitted, the
     * previous manifest's are kept, except those of documents this projects.
     */
    unpublished?: ContentManifest['unpublished']
  } = {}
): Promise<void> {
  const now = options.now ?? Date.now
  // A caller that gathered `byType` itself passes the base it read first; else
  // the base is taken here, so a publish during the render writes still wins.
  let replacing = options.replacing
  let previous = options.previous
  if (!replacing) ({ base: replacing, previous } = await readReplacedManifest(store))
  // Every render key below carries this time.
  const writtenFrom = now()
  for (const docs of Object.values(byType)) {
    for (const doc of docs) {
      assertRenderSlug(doc.slug)
      assertNoReservedFields(doc)
    }
  }
  // 1. render blobs first — every collection
  const keys: Record<string, Record<string, string>> = {}
  for (const [name, docs] of Object.entries(byType)) {
    // One time for every key: the fence check below must hold for each of them.
    keys[name] = await projectCollection(store, name, docs, { now: () => writtenFrom })
  }
  // 2. then the manifest (index) — a single atomic write after all blobs exist
  const collections: Record<string, ManifestEntry[]> = {}
  for (const [name, docs] of Object.entries(byType)) {
    collections[name] = docs.map(
      (d) => ({ ...(toEntry(d) as ManifestEntry), render: keys[name][d.slug] }) as ManifestEntry
    )
  }
  const manifest: ContentManifest = { version: CONTENT_MANIFEST_VERSION, collections }
  const unpublished = options.unpublished ?? unsettledTombstones(previous?.unpublished, byType)
  if (unpublished && Object.keys(unpublished).length > 0) manifest.unpublished = unpublished
  if (previous?.legacyFreeSince !== undefined) manifest.legacyFreeSince = previous.legacyFreeSince
  // Carry the fence, floored at `writtenFrom - grace`: with synchronised clocks,
  // every fence committed before this rebuild's base read is at or below that,
  // so a `previous` from a stale fallback read cannot lower it.
  // A fence more than the grace ahead of `writtenFrom` no sweep can have set
  // (skew < grace): it is corrupt, and carrying it would block this repair too.
  const carried = previous?.sweptBefore ?? -Infinity
  manifest.sweptBefore = Math.max(
    carried > writtenFrom + RENDER_GRACE_MS ? -Infinity : carried,
    // Not before 1970: the manifest validator refuses a negative stamp (#759).
    Math.max(0, writtenFrom - RENDER_GRACE_MS)
  )
  // Never before the write time: a clock stepping back must not age the window.
  stampLegacy(manifest, Math.max(now(), writtenFrom))
  assertUnfenced(writtenFrom, manifest)
  const superseded = options.superseded ?? new Set<string>()
  if (previous) for (const key of referencedRenders(previous)) superseded.add(key)
  await writeManifest(store, manifest, replacing)
  const kept = referencedRenders(manifest)
  for (const key of superseded) {
    if (!kept.has(key) && parseRenderKey(key)?.kind === 'versioned') await dropRender(store, key)
  }
  await sweepRenders(store, now(), ['content/'])
}

/**
 * The manifest version a full rewrite replaces, with its body when it can be
 * read consistently (to delete the renders it named after the commit). A body
 * that cannot be read or parsed still yields the version: a rebuild must be able
 * to replace a corrupt manifest.
 */
export async function readReplacedManifest(store: BlobStore): Promise<{
  base: ManifestBase | undefined
  previous?: ContentManifest
  stale?: boolean
  /**
   * `previous` is the whole manifest this write replaces: read with the version
   * `base` names (or, on a store without conditional writes, read at all) and
   * parsed. Without it, its tombstones are unknown.
   */
  consistent?: boolean
}> {
  let stale = false
  if (store.getTextVersioned && store.putTextIf) {
    try {
      const current = await store.getTextVersioned(MANIFEST_KEY)
      if (current === null) return { base: { version: null }, consistent: true }
      const parsed = parseManifestState(current.text)
      return {
        base: { version: current.version },
        previous: parsed.state === 'ready' ? parsed.value : undefined,
        // A corrupt body hides its tombstones, so it is not a usable read of them.
        consistent: parsed.state === 'ready',
      }
    } catch {
      // Fall through: the version alone still fences the write.
      stale = true
    }
  }
  // The manifest body, for dropping the renders a rewrite unreferences; never fatal.
  let previous: ContentManifest | undefined
  let read: 'ready' | 'missing' | 'failed' = 'failed'
  try {
    const result = await readManifestState(store)
    if (result.state === 'ready') previous = result.value
    if (result.state === 'ready' || result.state === 'missing') read = result.state
  } catch {
    // Unreadable: `read` stays 'failed'.
  }
  // After a failed consistent read the body may be stale: its legacy-free stamp
  // could cut the legacy grace window short, so the rebuild restarts that window.
  if (previous && stale) delete previous.legacyFreeSince
  return {
    base: await readManifestBase(store),
    previous,
    stale,
    // A conditional-write store pairs this body with no version; a plain store
    // is last-writer-wins, so its plain read is the manifest it replaces.
    consistent: !store.putTextIf && read !== 'failed',
  }
}

// ---------------------------------------------------------------------------
// Back-compat wrappers
// ---------------------------------------------------------------------------

/** Full projection: replace the manifest + every render blob from the given content. */
export async function projectContent(
  store: BlobStore,
  posts: readonly Post[],
  pages: readonly Page[]
): Promise<void> {
  await projectAll(store, { posts, pages })
}

/**
 * Upsert one document into a named collection: write a fresh versioned render,
 * then commit a manifest whose entry names it. A lost race writes a NEW render
 * on its next attempt; the losing one is an orphan the sweep collects.
 */
export async function projectDocument(
  store: BlobStore,
  name: string,
  doc: Post | Page,
  options: ProjectorOptions = {}
): Promise<void> {
  const now = options.now ?? Date.now
  assertRenderSlug(doc.slug)
  const render = JSON.stringify(toRender(doc))
  const entry = toEntry(doc) as ManifestEntry
  // Every render an attempt's base named for this slug: an attempt whose commit
  // landed but reported a conflict leaves its predecessor to the next attempt.
  const superseded = new Set<string>()
  await retryManifestConflicts(async () => {
    // Point writes validate the existing index before render-first publication can begin.
    const snapshot = await readManifestSnapshot(store)
    const writtenAt = now()
    const key = versionedRenderKey(name, doc.slug, writtenAt)
    await store.putText(key, render)
    const entries = snapshot.manifest.collections[name] ?? []
    const previous = entries.find((e) => e.slug === doc.slug)
    if (previous?.render) superseded.add(previous.render)
    snapshot.manifest.collections[name] = [
      ...entries.filter((e) => e.slug !== doc.slug),
      { ...entry, render: key } as ManifestEntry,
    ]
    setTombstone(snapshot.manifest, name, doc.slug, undefined)
    stampLegacy(snapshot.manifest, Math.max(now(), writtenAt))
    assertUnfenced(writtenAt, snapshot.manifest)
    await writeManifest(store, snapshot.manifest, snapshot.base)
  })
  for (const key of superseded) await dropRender(store, key)
  // This document's versioned renders, and its legacy key once the window has passed.
  await sweepRenders(store, now(), [versionedRenderDir(name, doc.slug), renderKey(name, doc.slug)])
}

/**
 * Remove one document from a named collection (Studio S4b: Unpublish, Cancel schedule).
 * The manifest entry goes first, so the index never names a render that is already
 * gone; then the render it named, and the slug's legacy key. Returns whether the
 * store held the document. Removing an entry leaves a tombstone (#755), so a build
 * snapshot cannot publish it again; so does `wasPublished` for a document the
 * store never held. Otherwise a document it never held writes nothing.
 *
 * The render IS deleted at once rather than aged: unpublished content must not stay
 * fetchable. Its key is unique to the removed entry, so no concurrent publish or
 * rebuild can own it (#681), and a reader holding the previous manifest re-resolves
 * to "not found".
 */
export async function unprojectDocument(
  store: BlobStore,
  name: string,
  slug: string,
  options: ProjectorOptions & {
    /**
     * The document was published before this unpublish (#755): tombstone it even
     * when the store holds no entry, since a build snapshot may still publish it.
     * Leave unset for a document that was already a draft, so a never-published
     * draft's slug never reaches the public manifest.
     */
    wasPublished?: boolean
  } = {}
): Promise<boolean> {
  assertRenderSlug(slug)
  const now = options.now ?? Date.now
  // Every render the slug's entry named in ANY attempt: a conflict can be an
  // unconfirmed outcome, so an attempt whose removal landed may report failure
  // and the next attempt then finds no entry.
  const named = new Set<string>()
  let found = false
  let committed = false
  let failure: { error: unknown } | undefined
  try {
    await retryManifestConflicts(async () => {
      const snapshot = await readManifestSnapshot(store)
      const entries = snapshot.manifest.collections[name] ?? []
      const removed = entries.find((e) => e.slug === slug)
      if (removed) {
        found = true
        if (removed.render) named.add(removed.render)
        snapshot.manifest.collections[name] = entries.filter((e) => e.slug !== slug)
      } else {
        // No entry: tombstone only a document that was published (Studio
        // unprojects on every draft save), and only once. Own keys only: a
        // parsed table inherits `__proto__` and friends.
        const tables = snapshot.manifest.unpublished
        const tombstoned =
          !!tables && Object.hasOwn(tables, name) && Object.hasOwn(tables[name], slug)
        if (!options.wasPublished || tombstoned) return
      }
      setTombstone(snapshot.manifest, name, slug, now())
      stampLegacy(snapshot.manifest, now())
      await writeManifest(store, snapshot.manifest, snapshot.base)
    })
    committed = true
  } catch (error) {
    failure = { error }
  }
  // Every exit path: a commit can land and still report an error.
  const cleanup = await dropUnpublished(store, name, slug, named, committed)
  // A render left behind stays publicly reachable: say so, ahead of any other error.
  if (cleanup.failed.length > 0) {
    throw new Error(
      `${committed ? 'Unpublished' : 'The unpublish of'} ${name}/${slug}` +
        `${committed ? ',' : ' failed, and'} could not delete ${cleanup.failed.join(', ')}; ` +
        'it may stay publicly reachable until it is deleted from the Blob store.',
      failure && { cause: failure.error }
    )
  }
  if (failure) throw failure.error
  return found || cleanup.hadLegacy
}

/**
 * Delete an unpublished document's renders: each render its entry named, then
 * its legacy key, but only a key that a FRESH manifest does not name. A key that
 * a committed manifest does not name is never named again: keys are never
 * reused, and a commit carries entries forward only from its base. Without a
 * readable manifest, only the named renders of a committed unpublish go (its
 * entry is gone; a pre-#681 writer during a rollout writes legacy keys only).
 * A failed delete never stops the rest. Never throws. Returns whether the legacy
 * key existed and was deleted, and every key that may still exist: a failed
 * delete, or a key kept because no fresh manifest could confirm it unnamed.
 */
async function dropUnpublished(
  store: BlobStore,
  name: string,
  slug: string,
  named: ReadonlySet<string>,
  committed: boolean
): Promise<{ hadLegacy: boolean; failed: string[] }> {
  const failed: string[] = []
  const drop = async (key: string) => {
    try {
      await store.del(key)
    } catch {
      failed.push(key)
    }
  }
  let referenced: Set<string> | undefined
  try {
    referenced = referencedRenders((await readManifestSnapshot(store)).manifest)
  } catch {
    referenced = undefined
  }
  if (referenced || committed) {
    for (const key of named) if (!referenced?.has(key)) await drop(key)
  } else {
    // An unconfirmed removal with no fresh manifest: unsafe to delete, so report.
    failed.push(...named)
  }
  // Ownership, not existence: only this slug's own legacy key, and only unnamed.
  const legacy = renderKey(name, slug)
  const parsed = parseRenderKey(legacy)
  if (parsed?.kind !== 'legacy' || parsed.slug !== slug || referenced?.has(legacy)) {
    return { hadLegacy: false, failed }
  }
  // `getVersion` reads the origin; a public `getText` can read a 5xx as absent.
  let exists: boolean
  try {
    exists = store.getVersion
      ? (await store.getVersion(legacy)) !== null
      : (await store.getText(legacy)) !== null
  } catch {
    exists = true
  }
  // Unverifiable without a fresh manifest: keep it, and report it.
  if (!referenced) return { hadLegacy: false, failed: exists ? [...failed, legacy] : failed }
  // Owned and unreferenced. Only an origin probe can rule it out: without one,
  // delete whatever `getText` said (deleting a missing key is a no-op).
  if (!exists && store.getVersion) return { hadLegacy: false, failed }
  const before = failed.length
  await drop(legacy)
  return { hadLegacy: exists && failed.length === before, failed }
}

/** Upsert one post: write its render blob, then upsert its manifest entry. */
export async function projectPost(store: BlobStore, post: Post): Promise<void> {
  await projectDocument(store, 'posts', post)
}

/** Upsert one page: write its render blob, then upsert its manifest entry. */
export async function projectPage(store: BlobStore, page: Page): Promise<void> {
  await projectDocument(store, 'pages', page)
}
