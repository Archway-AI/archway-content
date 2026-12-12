/**
 * `reproject-from-git`: rebuild the Blob runtime store from a content source
 * (normally the `build` source = git/`.velite`). This is the repair path that
 * makes git-as-truth + Blob-projection safe — any corrupt or stale Blob state is
 * fixed by re-projecting from the canonical source, with zero data loss possible
 * (nothing canonical lives only in Blob).
 *
 * Projects only NON-DRAFT documents (published + scheduled) — drafts are never
 * written to the public Blob (mirrors `scripts/project-content.mjs`). The store
 * and source are injected, so this is unit-tested with the in-memory fake.
 *
 * When `typeNames` is provided, the function iterates every named collection via
 * `source.getCollection(name)` — this is the registry-driven path that handles
 * arbitrary content types (e.g. "comparisons") without touching this file.
 * When omitted, it falls back to the legacy `getAllPosts`/`getAllPages` path for
 * backward-compat with callers that haven't been updated yet.
 */
import { projectAll, readReplacedManifest, retryManifestConflicts } from './projector.ts'
import type { BlobStore } from './blob-store.ts'
import type { ContentManifest } from './manifest.ts'
import type { ContentDoc, ContentSource } from './types.ts'

/**
 * The manifest version is read BEFORE the source, and the rebuilt manifest
 * replaces only that version. A publish that projects while the rebuild is
 * reading would otherwise be overwritten by a snapshot taken before its commit;
 * instead the rebuild re-reads the source and tries again (#681).
 *
 * A source that is a fixed snapshot (the build source's `.velite`) returns the
 * same documents on that retry, so the rebuild still replaces a runtime-only
 * publish — exactly as it does when run after that publish. That is the repair
 * contract: the store becomes the source. It is not a lost race: with a source
 * that reads git (`github` mode), the retry sees the publish's commit.
 *
 * An unpublish is different (#755): it leaves a tombstone in the manifest, and a
 * snapshot rebuild skips a tombstoned document the snapshot still has published.
 */
export interface ReprojectOptions {
  /**
   * The source is a fixed build snapshot (`.velite`), not git. The default, and
   * the safe choice: a snapshot rebuild skips every document an unpublish has
   * tombstoned since, where a git rebuild trusts its source for what it publishes.
   */
  snapshot?: boolean
}

/**
 * Whether `source` publishes `slug` in collection `name`: the condition under
 * which a rebuild from it would publish the document again (#773). A read
 * failure propagates: guessing either way could drop a needed tombstone or
 * publish a draft's slug, and the caller's retry can ask again.
 */
export async function publishedInSource(
  source: ContentSource,
  name: string,
  slug: string
): Promise<boolean> {
  return (await source.getCollection(name)).some((d) => d.slug === slug && !d.draft)
}

export async function reprojectFromBuild(
  store: BlobStore,
  source: ContentSource,
  typeNames?: readonly string[],
  options: ReprojectOptions = {}
): Promise<Record<string, number>> {
  const snapshot = options.snapshot ?? true
  // Shared across attempts: see `projectAll`'s `superseded`.
  const superseded = new Set<string>()
  return retryManifestConflicts(async () => {
    const replaced = await readReplacedManifest(store)
    // A body read apart from its version, or unreadable, may hide a tombstone.
    if (snapshot && !replaced.consistent) {
      throw new Error(
        'Cannot read the runtime manifest consistently, so its unpublish tombstones are unknown: ' +
          'refusing to rebuild from the build snapshot, which could publish unpublished documents again.'
      )
    }
    const all = await readSource(source, typeNames)
    const { byType, unpublished } = applyTombstones(all, replaced.previous?.unpublished, snapshot)
    await projectAll(store, byType as never, {
      replacing: replaced.base,
      previous: replaced.previous,
      superseded,
      unpublished,
    })
    return Object.fromEntries(Object.entries(byType).map(([name, docs]) => [name, docs.length]))
  })
}

/** Every document of each type, drafts included: a draft shows the source has caught up. */
async function readSource(
  source: ContentSource,
  typeNames: readonly string[] | undefined
): Promise<Record<string, readonly ContentDoc[]>> {
  if (!typeNames) {
    // Legacy path (no typeNames supplied): posts and pages only.
    return { posts: await source.getAllPosts(), pages: await source.getAllPages() }
  }
  const all: Record<string, readonly ContentDoc[]> = {}
  for (const name of typeNames) all[name] = await source.getCollection(name)
  return all
}

/**
 * The published documents to project, and the tombstones the rebuilt manifest
 * carries. A tombstone survives until its source settles it:
 * - a snapshot still publishing the document is stale, so the document is
 *   skipped and the tombstone kept; a snapshot showing it as a draft or absent
 *   has caught up, so the tombstone goes;
 * - git publishing the document is a re-publish, so it is projected and the
 *   tombstone goes; git showing it as a draft or absent keeps the tombstone,
 *   since a deployed snapshot may not have caught up yet.
 * Tombstones of types not rebuilt are kept.
 */
function applyTombstones(
  all: Record<string, readonly ContentDoc[]>,
  tombstones: ContentManifest['unpublished'],
  snapshot: boolean
): {
  byType: Record<string, ContentDoc[]>
  unpublished: ContentManifest['unpublished']
} {
  const byType: Record<string, ContentDoc[]> = {}
  const unpublished: Record<string, Record<string, number>> = Object.create(null)
  for (const [name, slugs] of Object.entries(tombstones ?? {})) {
    if (!Object.hasOwn(all, name)) unpublished[name] = slugs
  }
  for (const [name, docs] of Object.entries(all)) {
    const dead = tombstones && Object.hasOwn(tombstones, name) ? tombstones[name] : {}
    const published = docs.filter((d) => !d.draft)
    const publishes = new Set(published.map((d) => d.slug))
    byType[name] = snapshot ? published.filter((d) => !Object.hasOwn(dead, d.slug)) : published
    const kept: Record<string, number> = Object.create(null)
    for (const [slug, at] of Object.entries(dead)) {
      if (publishes.has(slug) === snapshot) kept[slug] = at
    }
    if (Object.keys(kept).length > 0) unpublished[name] = kept
  }
  return { byType, unpublished }
}
