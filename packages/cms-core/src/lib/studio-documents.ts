import { readFile, readdir, realpath } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, sep } from 'node:path'

import { pagePathCandidates, pathCandidatesFor, postPathCandidates } from './content-layout.ts'
import { isValidSlug, type ContentTypeDescriptor } from './content-types.ts'

// `/*turbopackIgnore: true*/` marks each filesystem path built at runtime from
// a caller-supplied root. Turbopack can't scope such a path, so it traced the
// whole repository into every function importing this module
// (tests/lib/build-trace-hygiene.test.ts).

export type StudioDocumentCollection = 'posts' | 'pages' | string

/** Only allow slugs that cannot escape the content root via path traversal. */
// Re-exported so existing importers keep working; the rule itself lives in
// `content-types.ts`, the leaf both this module and `content-layout.ts` can
// import without a cycle.
export { SAFE_SLUG_RE, isValidSlug } from './content-types.ts'

/** Returns true when `slug` is safe to use in a content file path. */
function isSlugSafe(slug: string): boolean {
  return isValidSlug(slug)
}

/** Resolves `candidate` and verifies it is strictly inside `root`. */
async function isInsideRoot(candidate: string, root: string): Promise<boolean> {
  const resolvedRoot = await realpath(root).catch(() => null)
  const resolvedCandidate = await realpath(candidate).catch(() => null)
  if (!resolvedRoot || !resolvedCandidate) return false
  return resolvedCandidate === resolvedRoot || resolvedCandidate.startsWith(resolvedRoot + sep)
}

export function extractDocumentBody(source: string): string {
  const match = source.match(/^---\n[\s\S]*?\n---\n\n?([\s\S]*)$/)
  return match ? match[1] : source
}

/** Recursively search `dir` for a file named `filename`; returns its absolute path or null. */
async function findFileByName(dir: string, filename: string): Promise<string | null> {
  let entries
  try {
    entries = await readdir(/*turbopackIgnore: true*/ dir, { withFileTypes: true })
  } catch {
    return null
  }

  for (const entry of entries) {
    const full = join(/*turbopackIgnore: true*/ dir, entry.name)
    if (entry.isDirectory()) {
      const nested = await findFileByName(full, filename)
      if (nested) return nested
    } else if (entry.name === filename) {
      return full
    }
  }

  return null
}

/**
 * Resolve an EXISTING document's absolute path by slug, layout-agnostically.
 *
 * Public URLs are derived from the basename slug, so a document resolves to the
 * same URL regardless of which directory holds it (`CONTENT_LAYOUT` only decides
 * where NEW files are written). We check the known-layout candidate paths first,
 * then walk the collection root so a hand-placed file at any depth is found too.
 * This keeps the studio reader in agreement with the content writer — the
 * disagreement that previously surfaced as a missing-document save failure.
 *
 * Accepts an optional `descriptor` for custom (non-builtin) content types.
 * When provided, candidates are resolved via `pathCandidatesFor(descriptor, …)`.
 * For the builtin 'posts' / 'pages' collections the result is byte-identical
 * to the pre-existing behaviour (no descriptor needed for back-compat callers).
 */
export async function resolveExistingDocumentPath(input: {
  contentRoot?: string
  collection: StudioDocumentCollection
  slug: string
  date?: string
  /** Optional descriptor for custom content types (non-builtin). */
  descriptor?: ContentTypeDescriptor
}): Promise<string | undefined> {
  if (!isSlugSafe(input.slug)) return undefined

  const contentRoot = input.contentRoot ?? join(process.cwd(), 'content')

  // Descriptor-driven path: custom types (and explicitly provided descriptors
  // for built-ins) go through pathCandidatesFor so the dir is correct.
  let candidates: string[]
  if (input.descriptor) {
    candidates = pathCandidatesFor(input.descriptor, input.slug, input.date)
  } else if (input.collection === 'posts') {
    candidates = postPathCandidates(input.slug, input.date)
  } else {
    candidates = pagePathCandidates(input.slug)
  }

  for (const relativePath of candidates) {
    const absolutePath = join(/*turbopackIgnore: true*/ contentRoot, relativePath)
    if (existsSync(/*turbopackIgnore: true*/ absolutePath)) return absolutePath
  }

  // Fallback: recursive walk of the collection dir (handles hand-placed files
  // at arbitrary depth and custom types whose dir differs from the collection name).
  const collectionDir = input.descriptor
    ? input.descriptor.dir
    : input.collection === 'posts'
      ? 'blog'
      : 'pages'
  const collectionRoot = join(/*turbopackIgnore: true*/ contentRoot, collectionDir)
  const found = await findFileByName(collectionRoot, `${input.slug}.mdx`)
  return found ?? undefined
}

/**
 * The path a NEW post/page would be written to, for the configured layout.
 * Prefer {@link resolveExistingDocumentPath} when reading existing content.
 *
 * Accepts an optional `descriptor` for custom (non-builtin) content types.
 */
export function getStudioDocumentPath(input: {
  contentRoot?: string
  collection: StudioDocumentCollection
  slug: string
  date?: string
  /** Optional descriptor for custom content types (non-builtin). */
  descriptor?: ContentTypeDescriptor
}): string | undefined {
  if (!isSlugSafe(input.slug)) return undefined

  const contentRoot = input.contentRoot ?? join(process.cwd(), 'content')

  let candidates: string[]
  if (input.descriptor) {
    candidates = pathCandidatesFor(input.descriptor, input.slug, input.date)
  } else if (input.collection === 'posts') {
    candidates = postPathCandidates(input.slug, input.date)
  } else {
    candidates = pagePathCandidates(input.slug)
  }

  // First candidate reflects the configured layout's primary location.
  return join(/*turbopackIgnore: true*/ contentRoot, candidates[0]!)
}

export async function readStudioDocumentBody(input: {
  contentRoot?: string
  collection: StudioDocumentCollection
  slug: string
  date?: string
  /** Optional descriptor for custom content types (non-builtin). */
  descriptor?: ContentTypeDescriptor
}): Promise<string | undefined> {
  // Reject slugs that could be used for path traversal
  if (!isSlugSafe(input.slug)) return undefined

  const contentRoot = input.contentRoot ?? join(process.cwd(), 'content')
  const collectionDir = input.descriptor
    ? input.descriptor.dir
    : input.collection === 'posts'
      ? 'blog'
      : 'pages'
  const collectionRoot = join(/*turbopackIgnore: true*/ contentRoot, collectionDir)

  const absolutePath = await resolveExistingDocumentPath(input)
  if (!absolutePath) return undefined

  // Defense in depth: never read outside the collection root.
  if (!(await isInsideRoot(absolutePath, collectionRoot))) return undefined

  const source = await readFile(/*turbopackIgnore: true*/ absolutePath, 'utf8')
  return extractDocumentBody(source)
}
