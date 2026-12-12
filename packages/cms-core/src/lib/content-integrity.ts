/**
 * Cross-document checks a single document's schema cannot make, run once over
 * the whole compiled corpus (Velite's `prepare` hook in velite.config.mjs).
 *
 * - Every `contentId` is unique across ALL collections. The id is what reader
 *   feedback, search clicks and contact events are keyed by; two documents
 *   sharing one would silently merge their signals.
 * - A changelog entry's `docs[]` names docs that exist, by slug or contentId —
 *   otherwise "docs updated by this release" links to nothing.
 *
 * Returns problems rather than throwing, so the caller decides how loud to be.
 */
export interface IntegrityDocument {
  slug?: unknown
  contentId?: unknown
  docs?: unknown
}

export function findContentModelProblems(
  collections: Record<string, readonly IntegrityDocument[] | undefined>
): string[] {
  const problems: string[] = []

  const owners = new Map<string, string[]>()
  for (const [type, docs] of Object.entries(collections)) {
    for (const doc of docs ?? []) {
      if (typeof doc.contentId !== 'string') continue
      const list = owners.get(doc.contentId) ?? []
      list.push(`${type}/${String(doc.slug)}`)
      owners.set(doc.contentId, list)
    }
  }
  for (const [id, list] of owners) {
    if (list.length > 1) {
      problems.push(`contentId "${id}" is claimed by ${list.length} documents: ${list.join(', ')}`)
    }
  }

  const docRefs = new Set<string>()
  for (const doc of collections.docs ?? []) {
    if (typeof doc.slug === 'string') docRefs.add(doc.slug)
    if (typeof doc.contentId === 'string') docRefs.add(doc.contentId)
  }
  for (const release of collections.changelog ?? []) {
    if (!Array.isArray(release.docs)) continue
    for (const ref of release.docs) {
      if (!docRefs.has(String(ref))) {
        problems.push(
          `changelog/${String(release.slug)}: docs[] entry "${String(ref)}" names no doc (use a docs slug or contentId)`
        )
      }
    }
  }

  return problems
}
