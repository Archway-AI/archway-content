import { posix as posixPath } from 'node:path'

import { ContentApiError } from './content-api-error.ts'
import { githubFetch } from './github-fetch.ts'
import { addressableSlugFromPath, normalizeBasePath } from './content-layout.ts'
import { getStudioStatus } from './studio-status.ts'
import { extractFrontmatter } from './frontmatter.ts'
import {
  type ContentTypeDescriptor,
  BUILTIN_CONTENT_TYPES,
  resolveContentType,
} from './content-types.ts'

export interface TreeConfig {
  repo: string
  token: string
  branch: string
  basePath: string
  apiBaseUrl: string
  /**
   * Read-only fallback when `branch` doesn't exist yet (e.g. a brand-new repo
   * where no draft has created the content branch). When a tree/content read on
   * `branch` 404s and this is set, the read retries against `fallbackBranch`
   * (the deploy head) so listing/reading still returns existing published
   * content instead of erroring. Writes never use this — they target `branch`.
   */
  fallbackBranch?: string
  /**
   * Content-type registry for resolving collection dirs. Defaults to
   * BUILTIN_CONTENT_TYPES (posts → blog, pages → pages). Extend to support
   * custom types (e.g. comparisons → comparisons).
   */
  contentTypes?: readonly ContentTypeDescriptor[]
}

/**
 * Per-session read cache. Each repository revision's recursive tree and file
 * sources are read once and shared across every grounding/list/get call for the
 * cache's lifetime (one MCP session, or one app request). Memoizes the in-flight
 * *promise* so concurrent callers at the same revision share one network
 * round-trip without crossing revision boundaries. Invalidate by creating a
 * fresh cache (the service does this after any write that mutates the branch).
 */
export interface TreeReadCache {
  treePaths: Map<string, Promise<string[]>>
  sources: Map<string, Promise<string>>
}

export function createTreeReadCache(): TreeReadCache {
  return { treePaths: new Map(), sources: new Map() }
}

function repositoryRevisionKey(config: TreeConfig): string {
  return `${config.repo}\u0000${config.branch}`
}

/**
 * Soft-warn band before GitHub's hard recursive-tree truncation. Whole-tree
 * reads are a cliff: they work until the tree truncates, then throw with no
 * prior signal. Emitting a warning as the tree grows large gives an operator a
 * heads-up to move grounding off whole-tree reads onto an external search or
 * index provider before it breaks.
 */
export const TREE_SOFT_WARN_ENTRIES = 50_000

export function treeSizeWarning(entryCount: number): string | null {
  if (entryCount < TREE_SOFT_WARN_ENTRIES) return null
  return `Content tree has ${entryCount} entries, approaching GitHub's recursive-tree limit — plan to move grounding off whole-tree reads to an external search or index provider before it truncates.`
}

/**
 * Resolve the on-disk directory for a collection within a given base path.
 * The `dir` is read from the matching ContentTypeDescriptor so posts→blog and
 * pages→pages are preserved exactly, and custom types resolve via their own dir.
 */
function collectionDir(basePath: string, dir: string): string {
  const base = normalizeBasePath(basePath)
  return base ? `${base}/${dir}` : dir
}

/**
 * A base path with no files in a non-empty tree is a misconfiguration, not an
 * empty site: say so instead of listing nothing. A type with no files under an
 * existing base path, or an empty repository, is legitimately empty. Listings
 * only: a slug lookup returns null, so creating a site's first document works.
 */
function assertBasePathInTree(config: TreeConfig, paths: readonly string[]): void {
  const base = normalizeBasePath(config.basePath)
  if (!base || paths.length === 0 || paths.some((p) => p.startsWith(`${base}/`))) return
  // The tree may come from the fallback branch when the content branch is absent.
  const fallback = config.fallbackBranch
  const branch =
    fallback && fallback !== config.branch
      ? `"${config.branch}" (or its fallback "${fallback}")`
      : `"${config.branch}"`
  throw new ContentApiError(
    'UNSUPPORTED_CONFIGURATION',
    `GITHUB_CONTENT_BASE_PATH "${base}" has no files on branch ${branch} of ${config.repo}. ` +
      'Check the base path: content is read from that directory.'
  )
}

function resolveCollectionDir(config: TreeConfig, collection: string): string {
  const types = config.contentTypes ?? BUILTIN_CONTENT_TYPES
  const descriptor = resolveContentType(types, collection)
  return collectionDir(config.basePath, descriptor.dir)
}
function ghHeaders(config: TreeConfig, raw = false) {
  return {
    Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json',
    Authorization: `Bearer ${config.token}`,
  }
}

async function fetchTreeRes(
  config: TreeConfig,
  branch: string,
  fetchImpl: typeof fetch
): Promise<Response> {
  const [owner, repo] = config.repo.split('/')
  const url = `${config.apiBaseUrl}/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`
  return githubFetch(fetchImpl, url, { headers: ghHeaders(config), cache: 'no-store' }, {})
}

async function fetchTreePathsUncached(
  config: TreeConfig,
  fetchImpl: typeof fetch
): Promise<string[]> {
  let res = await fetchTreeRes(config, config.branch, fetchImpl)
  // Fresh-repo fallback: the content branch doesn't exist yet → read deploy head.
  if (res.status === 404 && config.fallbackBranch && config.fallbackBranch !== config.branch) {
    res = await fetchTreeRes(config, config.fallbackBranch, fetchImpl)
  }
  if (!res.ok) throw new Error(`GitHub tree fetch failed (${res.status}).`)
  const data = (await res.json()) as {
    tree?: Array<{ path?: string; type?: string }>
    truncated?: boolean
  }
  if (data.truncated) {
    throw new Error(
      'Content tree too large for tree-listing (GitHub truncated the recursive tree).'
    )
  }
  const sizeWarning = treeSizeWarning((data.tree || []).length)
  if (sizeWarning) console.warn(`[content-tree] ${sizeWarning}`)
  return (data.tree || [])
    .filter((e) => e.type === 'blob' && e.path?.endsWith('.mdx'))
    .map((e) => e.path as string)
}

function fetchTreePaths(
  config: TreeConfig,
  fetchImpl: typeof fetch,
  cache?: TreeReadCache
): Promise<string[]> {
  if (!cache) return fetchTreePathsUncached(config, fetchImpl)
  const key = repositoryRevisionKey(config)
  const hit = cache.treePaths.get(key)
  if (hit) return hit
  const treePaths = fetchTreePathsUncached(config, fetchImpl)
  cache.treePaths.set(key, treePaths)
  return treePaths
}

export function readDocSource(
  config: TreeConfig,
  path: string,
  fetchImpl: typeof fetch,
  cache?: TreeReadCache
): Promise<string> {
  if (!cache) return readDocSourceUncached(config, path, fetchImpl)
  const key = `${repositoryRevisionKey(config)}\u0000${path}`
  const hit = cache.sources.get(key)
  if (hit) return hit
  const p = readDocSourceUncached(config, path, fetchImpl)
  cache.sources.set(key, p)
  return p
}

async function readDocSourceUncached(
  config: TreeConfig,
  path: string,
  fetchImpl: typeof fetch
): Promise<string> {
  const [owner, repo] = config.repo.split('/')
  const readFrom = (branch: string) => {
    const url = `${config.apiBaseUrl}/repos/${owner}/${repo}/contents/${encodeURIComponent(path)}?ref=${encodeURIComponent(branch)}`
    // Raw media type avoids the ~1MB base64 ceiling and returns the file verbatim.
    return githubFetch(fetchImpl, url, { headers: ghHeaders(config, true), cache: 'no-store' }, {})
  }
  let res = await readFrom(config.branch)
  // Fresh-repo fallback: file isn't on the (missing) content branch → read deploy head.
  if (res.status === 404 && config.fallbackBranch && config.fallbackBranch !== config.branch) {
    res = await readFrom(config.fallbackBranch)
  }
  if (!res.ok) throw new Error(`GitHub content read failed for ${path} (${res.status}).`)
  return res.text()
}

/**
 * The slug a GitHub tree path contributes — the SHARED derivation, pinned to
 * POSIX.
 *
 * This file used to carry its own `path.split('/').pop()` copy, a second
 * derivation of one concept. Byte-identical to it for every input, because a
 * GitHub tree path always uses "/" — which is exactly why the rules are passed
 * EXPLICITLY rather than defaulted to the host's. These paths come from a
 * remote API, not from this machine; with host rules, the same repository read
 * from Windows and from Linux would derive different slugs for the same file
 * ("content/blog/foo\\bar.mdx" -> "bar" on Windows, "foo\\bar" on POSIX).
 * Explicit POSIX makes "this is a remote path" visible at the call site instead
 * of implied.
 */
function treeSlug(path: string): string | null {
  return addressableSlugFromPath(path, posixPath)
}

// Lightweight frontmatter peek for list summaries (avoids a full MDX parse per file).
// Takes the BLOCK string (inside ---…---), not the full source, to prevent body lines from matching.
function frontmatterField(block: string, key: string): string | undefined {
  const m = block.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'))
  return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : undefined
}

async function readAllSources(
  config: TreeConfig,
  paths: string[],
  fetchImpl: typeof fetch,
  cache?: TreeReadCache,
  concurrency = 5
): Promise<Array<{ path: string; source: string }>> {
  const results: Array<{ path: string; source: string }> = new Array(paths.length)
  let nextIndex = 0
  let stopped = false
  const workers = Array.from({ length: Math.min(concurrency, paths.length) }, async () => {
    while (!stopped && nextIndex < paths.length) {
      const index = nextIndex++
      const path = paths[index]
      try {
        // A slot covers the complete read, including response body consumption.
        // Indexing results preserves tree order when reads finish out of order.
        results[index] = { path, source: await readDocSource(config, path, fetchImpl, cache) }
      } catch (error) {
        // Stop before another worker can dequeue. Already-started reads may
        // finish; Promise.all observes every worker and rejects without waiting.
        stopped = true
        throw error
      }
    }
  })
  await Promise.all(workers)
  return results
}

/**
 * Fetch tree paths for a collection and read all their sources in a single
 * concurrency-capped pass. Callers receive path + slug + source without any
 * second read. Both `listFromTree` and `createGitHubReader` consume this so
 * a `listDocuments` over N files makes exactly N Contents-API reads (not 2N).
 */
export async function readCollectionSources(
  config: TreeConfig,
  collection: string,
  fetchImpl: typeof fetch,
  cache?: TreeReadCache
): Promise<Array<{ path: string; slug: string; source: string }>> {
  const dir = resolveCollectionDir(config, collection)
  const tree = await fetchTreePaths(config, fetchImpl, cache)
  assertBasePathInTree(config, tree)
  const paths = tree.filter((p) => p.startsWith(`${dir}/`))
  // Same rule as the local reader: a tree entry whose basename cannot be a
  // valid slug is skipped rather than listed under an unopenable name.
  //
  // Filtered BEFORE `readAllSources`, not after. Each surviving path costs a
  // GitHub request for its content, so filtering afterwards means downloading
  // a file in order to throw it away — the reject-before-request principle
  // this stack has been applying everywhere else. The slug is derived once
  // here and carried through rather than recomputed per entry.
  const bySlug = new Map<string, string>()
  for (const path of paths) {
    const slug = treeSlug(path)
    if (slug !== null) bySlug.set(path, slug)
  }

  const entries = await readAllSources(config, [...bySlug.keys()], fetchImpl, cache)
  return entries.map((e) => ({ path: e.path, slug: bySlug.get(e.path)!, source: e.source }))
}

export interface TreeSummary {
  slug: string
  title: string
  status: string
  date?: string
  path: string
}

export async function listFromTree(
  config: TreeConfig,
  collection: string,
  fetchImpl: typeof fetch,
  cache?: TreeReadCache
): Promise<TreeSummary[]> {
  const entries = await readCollectionSources(config, collection, fetchImpl, cache)
  return entries.map(({ path, slug, source }) => {
    const block = extractFrontmatter(source) ?? ''
    const draft = /^draft:\s*true\s*$/m.test(block)
    const date = frontmatterField(block, 'date')
    return {
      slug,
      title: frontmatterField(block, 'title') || slug,
      status: getStudioStatus({ draft, date }),
      date,
      path,
    }
  })
}

export async function getPathBySlug(
  config: TreeConfig,
  collection: string,
  slug: string,
  fetchImpl: typeof fetch,
  cache?: TreeReadCache
): Promise<string | null> {
  const dir = resolveCollectionDir(config, collection)
  const tree = await fetchTreePaths(config, fetchImpl, cache)
  const paths = tree.filter((p) => p.startsWith(`${dir}/`))
  // `treeSlug` returns null for a basename that cannot be a valid slug, and a
  // null never equals the caller's string — so the lookup refuses exactly what
  // the listing skips. Before this, a file omitted from `readCollectionSources`
  // was still fetchable through `getDocumentBySlug`/`getRawDocument`, and
  // listing and lookup disagreed about the same file.
  return paths.find((p) => treeSlug(p) === slug) || null
}
