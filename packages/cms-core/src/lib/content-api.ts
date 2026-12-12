import {
  BASE_OWNED_FRONTMATTER_KEYS,
  PAGE_OWNED_FRONTMATTER_KEYS,
  extraFrontmatter,
} from './frontmatter-keys.ts'
import { readdir, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

import {
  assertContentBranchSafe,
  createContentWriter,
  createGitHubTokenGuard,
  ensureContentBranch,
  generateSlug,
  openPullRequest,
  openRunReviewPullRequest,
  readDefaultBranch,
  type ContentWriterProvider,
  type GitHubContentWriterConfig,
  type WorkflowProvenance,
  ContentWriterError,
} from './content-writer.ts'
export { assertContentBranchSafe }
import {
  ContentApiError,
  mapContentApiErrorStatus,
  type ContentApiErrorCode,
} from './content-api-error.ts'
export { ContentApiError, mapContentApiErrorStatus, type ContentApiErrorCode }
import { classifyGithubReadFailure } from './content-api-github-failure.ts'
import {
  getPathBySlug,
  readDocSource,
  readCollectionSources,
  createTreeReadCache,
  type TreeConfig,
} from './content-tree.ts'
// `slugFromPath` moved to content-layout.ts, which owns the OTHER direction
// (slug -> path). Re-exported here because callers and tests already import it
// from this module, and a move should not be a breaking rename as well.
import { addressableSlugFromPath, normalizeBasePath, slugFromPath } from './content-layout.ts'
export { slugFromPath }
import { getGitHubAppConfigFromEnv } from './github-app-token.ts'
import { runBranchFor } from './run-branch.ts'

export { generateSlug }
import { isAssetProvider, type AssetInput } from './assets.ts'
import { extractDocumentBody } from './studio-documents.ts'
import {
  parseFrontmatterData,
  readFrontmatterArray,
  readFrontmatterBoolean,
  readFrontmatterNumber,
  readFrontmatterObject,
  readFrontmatterObjectArray,
  readFrontmatterString,
  type FrontmatterData,
} from './frontmatter.ts'
import type { FaqEntry, PostCategory, ReviewNote, WorkflowRef } from '../types/content.ts'
import { documentVersion, sourceBodyVersion } from './document-version.ts'
import {
  BUILTIN_CONTENT_TYPES,
  resolveContentType,
  slugInputProblem,
  type ContentTypeDescriptor,
  baseFieldProblems,
  storedDateFields,
  heroMetadataProblems,
  type FieldProblem,
  isBlankInput,
  isRecord,
  pickWritten,
  requiredStringProblem,
} from './content-types.ts'

export interface ContentCreatePostInput {
  contentKey: string
  tool: string
  workflowId: string
  runId: string
  agent?: string
  title: string
  slug?: string
  description: string
  body: string
  author: string
  category?: PostCategory
  tags?: string[]
  date: string
  featured?: boolean
  hero?: AssetInput
  faq?: FaqEntry[]
}

export interface ContentCreatePageInput {
  contentKey: string
  tool: string
  workflowId: string
  runId: string
  agent?: string
  title: string
  slug?: string
  description: string
  body: string
  navLabel?: string
  showInNavigation?: boolean
  order?: number
  hero?: AssetInput
}

export type ContentUpdatePostInput = ContentCreatePostInput
export type ContentUpdatePageInput = ContentCreatePageInput

/**
 * Generic create-draft input: the superset of all per-type fields.
 * There is NO `draft` field — `draft: true` is always hardcoded inside
 * `createDraft` and `updateDocument`, so passing it would be a footgun
 * (silent override). Callers attempting to set `draft` get a TypeScript error.
 */
export interface ContentCreateDocumentInput {
  contentKey: string
  tool: string
  workflowId: string
  runId: string
  agent?: string
  title: string
  slug?: string
  description: string
  body: string
  author?: string
  category?: PostCategory
  tags?: string[]
  date?: string
  featured?: boolean
  hero?: AssetInput
  faq?: FaqEntry[]
  navLabel?: string
  showInNavigation?: boolean
  order?: number
}

export type ContentUpdateDocumentInput = ContentCreateDocumentInput

export interface ContentDocumentSummary {
  /** The content-type name ('posts', 'pages', or a custom type like 'comparisons'). */
  collection: string
  slug: string
  contentKey?: string
  title: string
  description: string
  draft: boolean
  permalink: string
  date?: string
  updatedAt?: string
  workflow?: WorkflowRef
}

export interface ContentDocumentDetail extends ContentDocumentSummary {
  /**
   * The stored `date`/`updatedAt` exactly as YAML parsed them, UNCOERCED
   * (`date: 2026` is the number 2026). The publish gate validates these, not
   * the display strings above, so it cannot pass what the build rejects.
   * Present on EVERY document read from storage (article and page base) and
   * absent on synthesized ones: the publish gate uses its presence as the
   * "read from storage" signal for the stored-contentId check as well.
   */
  storedDates?: { date?: unknown; updatedAt?: unknown }
  storedHeroProblems?: FieldProblem[]
  /**
   * documentVersion of the stored text (Studio Review "Discard", S5b): the version a reviewer
   * saw, which the writer re-checks before deleting. Absent on synthesized documents.
   */
  storedVersion?: string
  /** sourceBodyVersion of the stored text: its body's version (a review note records it). */
  storedBodyVersion?: string
  /**
   * The file it was read from, relative to the content root ("blog/2026/x.mdx"): a review write
   * is bound to it, so a duplicate slug elsewhere is never the file changed.
   */
  storedPath?: string
  body: string
  author?: string
  category?: PostCategory
  tags?: string[]
  navLabel?: string
  showInNavigation?: boolean
  order?: number
  featured?: boolean
  hero?: AssetInput
  faq?: FaqEntry[]
  /**
   * Every top-level frontmatter key the base does not own — a content type's
   * own `extraFields`. docs `section`/`related`, kb `category`/`jobToBeDone`,
   * changelog `version`/`changes`, comparisons `subjects`/`verdict`.
   *
   * Without this the studio seam silently dropped all of them, which is why
   * the studio could not create a valid doc, an instant-publish landed
   * ungrouped, and a github reproject stripped `section` from every page.
   * See frontmatter-keys.ts.
   */
  fields: Record<string, unknown>
}

export interface ContentApiWriter {
  writePost: ReturnType<typeof createContentWriter>['writePost']
  writePage: ReturnType<typeof createContentWriter>['writePage']
  writeDocument: ReturnType<typeof createContentWriter>['writeDocument']
  updateDocument: ReturnType<typeof createContentWriter>['updateDocument']
}

/**
 * The collection name passed to service methods. Builtin: 'posts' | 'pages'.
 * Custom types registered in `contentTypes` are accepted as plain strings.
 */
type CollectionName = string

/**
 * Run a GitHub reader read, reclassifying a transport/credential failure into
 * the typed codes above. Everything else (including a 404) rethrows
 * unchanged.
 */
async function withGithubReadNormalization<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (error) {
    const classified = classifyGithubReadFailure(error)
    if (classified) throw classified
    throw error
  }
}

function buildWorkflowMetadata(input: {
  contentKey: string
  tool: string
  workflowId: string
  runId: string
  agent?: string
  receivedAt?: string
}): WorkflowProvenance {
  const tool = input.tool.trim()
  const workflowId = input.workflowId.trim()
  const runId = input.runId.trim()
  return {
    tool,
    workflowId,
    runId,
    contentKey: input.contentKey.trim(),
    ...(typeof input.agent === 'string' && input.agent.trim() ? { agent: input.agent.trim() } : {}),
    // Legacy keys use `:` separators. Keep that stable for values that can
    // never collide, but use a structured v2 key for MCP-style identifiers
    // such as `mcp:my-draft` so distinct triples stay distinct.
    ingestKey: [tool, workflowId, runId].some((value) => value.includes(':'))
      ? `workflow-v2:${JSON.stringify([tool, workflowId, runId])}`
      : `${tool}:${workflowId}:${runId}`,
    receivedAt: input.receivedAt ?? new Date().toISOString(),
  }
}

function workflowMatches(left: WorkflowProvenance | undefined, right: WorkflowProvenance): boolean {
  return (
    left?.tool === right.tool &&
    left.workflowId === right.workflowId &&
    left.runId === right.runId &&
    left.contentKey === right.contentKey
  )
}

/**
 * NO try/catch, deliberately. `resolveContentType` throws for two reasons and
 * BOTH must propagate:
 *
 *   - the visibility refusal (assertVisibilitySupported). Catching it turned
 *     the fail-closed guard into fail-open right where bytes are served: with a
 *     raw registry, listDocuments('runbooks') returned an internal document,
 *     body intact, at a public permalink. It leaked rather than 404d only
 *     because the old fallback happened to match when dir === name.
 *   - an unknown collection. The github provider already throws here
 *     (content-tree.ts resolveCollectionDir has no catch); guessing
 *     join(contentRoot, collection) made the two providers disagree and turned
 *     a misconfigured registry into a silent empty list. It also fed an
 *     unvalidated string straight into a path join.
 *
 * A deleted catch cannot be re-bare-catched. See tests/lib/visibility-fail-closed.ts.
 */
function getCollectionRoot(
  contentRoot: string,
  collection: CollectionName,
  types: readonly ContentTypeDescriptor[] = BUILTIN_CONTENT_TYPES
) {
  return join(contentRoot, resolveContentType(types, collection).dir)
}

async function walkFiles(root: string): Promise<string[]> {
  if (!existsSync(root)) {
    return []
  }

  const entries = await readdir(root, { withFileTypes: true })
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const absolutePath = join(root, entry.name)

      if (entry.isDirectory()) {
        return walkFiles(absolutePath)
      }

      if (entry.isFile() && entry.name.endsWith('.mdx')) {
        return [absolutePath]
      }

      return []
    })
  )

  return nested.flat()
}

/** Throws for an unknown type and for the visibility refusal — see getCollectionRoot. */
function toPermalink(
  collection: string,
  slug: string,
  types: readonly ContentTypeDescriptor[] = BUILTIN_CONTENT_TYPES
) {
  const descriptor = resolveContentType(types, collection)
  return descriptor.routeBase ? `${descriptor.routeBase}/${slug}` : `/${slug}`
}

function toWorkflowRef(data: FrontmatterData): WorkflowRef | undefined {
  const workflow = readFrontmatterObject(data, 'workflow')
  if (!workflow) return undefined

  const ingestKey = readFrontmatterString(workflow, 'ingestKey')

  if (!ingestKey) {
    return undefined
  }

  return {
    tool: readFrontmatterString(workflow, 'tool') || '',
    workflowId: readFrontmatterString(workflow, 'workflowId') || '',
    runId: readFrontmatterString(workflow, 'runId') || '',
    contentKey: readFrontmatterString(workflow, 'contentKey'),
    agent: readFrontmatterString(workflow, 'agent'),
    ingestKey,
    receivedAt: readFrontmatterString(workflow, 'receivedAt') || '',
    ...readReviewNote(workflow),
  }
}

/**
 * `workflow.reviewNote` (S5b Send back), all three fields non-blank or nothing: a malformed
 * note is dropped, never half-read, and never throws (a bare `reviewNote:` key must not make
 * the whole document unreadable).
 */
function readReviewNote(workflow: FrontmatterData): { reviewNote?: ReviewNote } {
  const raw = workflow.reviewNote
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const record = raw as FrontmatterData
  const note = readFrontmatterString(record, 'note')?.trim()
  const by = readFrontmatterString(record, 'by')?.trim()
  const at = readFrontmatterString(record, 'at')?.trim()
  const receivedAt = readFrontmatterString(record, 'receivedAt')?.trim()
  const bodyVersion = readFrontmatterString(record, 'bodyVersion')?.trim()
  // Only strings, and a parseable `at`: never a coerced or half-read note.
  const strings = ['note', 'by', 'at'].every((k) => typeof record[k] === 'string')
  if (!strings || !note || !by || !at || Number.isNaN(Date.parse(at))) return {}
  return {
    reviewNote: {
      note,
      by,
      at,
      ...(receivedAt ? { receivedAt } : {}),
      ...(bodyVersion ? { bodyVersion } : {}),
    },
  }
}

// Reconstructs an AssetInput from the on-disk frontmatter so hero survives a
// read → write round-trip. The writer serializes hero as a nested `hero:` block
// (src/alt/key/width/height/provider); velite-authored posts may instead use
// flat heroImage/heroImageAlt fields.
//
// Mirrors the build's `normalizeAsset` (content-schema.mjs) field by field, so
// the publish gate sees the hero the build will render: `src` falls back to
// heroImage and `alt` to heroImageAlt independently, and width/height/provider
// come from the nested block (#153). Dropping width/height lost next/image
// sizing, and dropping provider let the writer re-derive it from the src, or
// `remote` for a key-only hero, which moved a Cloudinary asset off its loader.
// A provider outside the build's enum is left out, and the writer derives one.
//
// A `hero:` that is not an object THROWS (readFrontmatterObject), as it always
// did for article base. The strict build rejects that file, and the throw is
// what makes publishDocumentAction refuse it: a lenient read let the publish
// gate pass and commit a file the next build rejects. The cost
// is that one such file fails its collection's listing, as articles already do.
function parseHero(data: FrontmatterData): AssetInput | undefined {
  const hero = readFrontmatterObject(data, 'hero')
  const nested = (field: string) => (hero ? readFrontmatterString(hero, field) : undefined)
  const filled = (value: string | undefined) => (value?.trim() ? value : undefined)

  const src = filled(nested('src')) ?? filled(readFrontmatterString(data, 'heroImage'))
  const key = filled(nested('key'))
  if (!src && !key) return undefined

  const nestedAlt = nested('alt')
  const legacyAlt = readFrontmatterString(data, 'heroImageAlt')
  const alt = filled(nestedAlt) ?? filled(legacyAlt) ?? nestedAlt ?? legacyAlt
  const width = hero ? readFrontmatterNumber(hero, 'width') : undefined
  const height = hero ? readFrontmatterNumber(hero, 'height') : undefined
  const provider = hero?.provider

  return {
    ...(src ? { src } : {}),
    ...(key ? { key } : {}),
    ...(alt !== undefined ? { alt } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(isAssetProvider(provider) ? { provider } : {}),
  }
}

/** A local file's path relative to the content root, with "/" separators (storedPath). */
function contentRelative(contentRoot: string, absolutePath: string): string {
  return relative(contentRoot, absolutePath).split(sep).join('/')
}

/** A tree path ("content/blog/x.mdx") relative to the configured base path ("blog/x.mdx"). */
function basePathRelative(config: { basePath: string }, path: string): string {
  const base = normalizeBasePath(config.basePath)
  return base && path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path
}

function parseDocumentFromSource(
  collection: string,
  source: string,
  slug: string,
  types: readonly ContentTypeDescriptor[] = BUILTIN_CONTENT_TYPES,
  storedPath?: string
): ContentDocumentDetail {
  const frontmatter = parseFrontmatterData(source)
  const workflow = toWorkflowRef(frontmatter)
  const draft = readFrontmatterBoolean(frontmatter, 'draft') ?? false
  const body = extractDocumentBody(source)

  // Resolve the descriptor: article-based types (posts + custom article types)
  // get the full post-like field set; page-based types get the page field set.
  // Reached by BOTH providers, so the same refusal had to stop being swallowed
  // here too — otherwise removing it from getCollectionRoot alone would leave
  // the github read path open. See getCollectionRoot.
  const isArticle = resolveContentType(types, collection).base === 'article'

  const heroProblems = heroMetadataProblems(frontmatter.hero)
  const storedFields = {
    storedDates: storedDateFields(frontmatter as Record<string, unknown>),
    ...(heroProblems.length ? { storedHeroProblems: heroProblems } : {}),
  }
  if (isArticle) {
    return {
      collection,
      slug,
      contentKey: workflow?.contentKey,
      title: readFrontmatterString(frontmatter, 'title') || slug,
      description: readFrontmatterString(frontmatter, 'description') || '',
      draft,
      permalink: toPermalink(collection, slug, types),
      date: readFrontmatterString(frontmatter, 'date'),
      // Raw, as stored: the publish gate checks it, and the draft preview's
      // `dateModified` reads it (it was never populated before #156).
      updatedAt: readFrontmatterString(frontmatter, 'updatedAt'),
      ...storedFields,
      storedVersion: documentVersion(source),
      storedBodyVersion: sourceBodyVersion(source),
      ...(storedPath ? { storedPath } : {}),
      body,
      author: readFrontmatterString(frontmatter, 'author'),
      category: readFrontmatterString(frontmatter, 'category') as PostCategory | undefined,
      tags: readFrontmatterArray(frontmatter, 'tags') || [],
      featured: readFrontmatterBoolean(frontmatter, 'featured'),
      faq: readFrontmatterObjectArray(frontmatter, 'faq') as FaqEntry[] | undefined,
      hero: parseHero(frontmatter),
      workflow,
      fields: extraFrontmatter(frontmatter, BASE_OWNED_FRONTMATTER_KEYS),
    }
  }

  return {
    collection,
    slug,
    contentKey: workflow?.contentKey,
    title: readFrontmatterString(frontmatter, 'title') || slug,
    description: readFrontmatterString(frontmatter, 'description') || '',
    draft,
    permalink: toPermalink(collection, slug, types),
    // Set for page-base documents too: its PRESENCE is the publish gate's
    // "read from storage" signal (`buildGateDoc`), and without it a stored
    // docs/kb/pages file with a missing or foreign contentId passed the Studio
    // gate while the strict build rejected it. Page base has no required
    // dates, so the date checks themselves stay a no-op for it.
    ...storedFields,
    storedVersion: documentVersion(source),
    storedBodyVersion: sourceBodyVersion(source),
    ...(storedPath ? { storedPath } : {}),
    body,
    navLabel: readFrontmatterString(frontmatter, 'navLabel'),
    showInNavigation: readFrontmatterBoolean(frontmatter, 'showInNavigation'),
    order: readFrontmatterNumber(frontmatter, 'order'),
    // `hero` is page-owned, so `fields` below excludes it: without this line a
    // page-base hero was read by neither route and a generic edit dropped it (#153).
    hero: parseHero(frontmatter),
    workflow,
    // PAGE_OWNED, not BASE_OWNED: the page branch never reads `category`, so
    // for a page-base type like kb it is an extra field. That omission is why
    // /studio/kb?category= always returned nothing.
    fields: extraFrontmatter(frontmatter, PAGE_OWNED_FRONTMATTER_KEYS),
  }
}

async function listLocalDocuments(
  collection: CollectionName,
  contentRoot: string,
  types: readonly ContentTypeDescriptor[] = BUILTIN_CONTENT_TYPES
): Promise<ContentDocumentDetail[]> {
  const files = await walkFiles(getCollectionRoot(contentRoot, collection, types))
  // A file whose basename cannot be a valid slug is skipped, not listed under a
  // name nothing can open. See `addressableSlugFromPath`.
  const addressable = files
    .map((absolutePath) => ({ absolutePath, slug: addressableSlugFromPath(absolutePath) }))
    .filter((f): f is { absolutePath: string; slug: string } => f.slug !== null)
  const docs = await Promise.all(
    addressable.map(async ({ absolutePath, slug }) => {
      const source = await readFile(absolutePath, 'utf8')
      return parseDocumentFromSource(
        collection,
        source,
        slug,
        types,
        contentRelative(contentRoot, absolutePath)
      )
    })
  )

  // Hoisted out of the comparator. `parseDocumentFromSource` stamps the passed
  // `collection` onto every doc, so both sides were always the SAME string and
  // this resolved a constant on every comparison — roughly 2n·log2(n) calls and
  // allocations (~20k for a 1000-doc listing) to answer one static question.
  //
  // The earlier `// ignore` catch here silently degraded an unresolvable type
  // to collection === 'posts' and swallowed the visibility refusal a fourth
  // time. Still no catch: this throws exactly as before, just once. It cannot
  // throw for a legitimately listed document anyway, because getCollectionRoot
  // already resolved the same type before the walk.
  const isArticle = resolveContentType(types, collection).base === 'article'

  return sortDocuments(docs, isArticle)
}

/**
 * The listing order, in ONE place.
 *
 * `readLocalDocumentBySlug` has to resolve a duplicate slug the same way the
 * listing would, and a second copy of this comparator is how the two would
 * quietly diverge — the same single-owner rule the schema bounds follow.
 */
function sortDocuments(docs: ContentDocumentDetail[], isArticle: boolean): ContentDocumentDetail[] {
  return docs.sort((a, b) => {
    // ASCENDING by date — OLDEST first. The comment here used to say
    // "descending" while the code did the opposite, and that lie is older than
    // this PR (same comparator, same comment, on `main`). Corrected rather than
    // "fixed": swapping the operands would change the order every
    // `listLocalDocuments` caller sees, which is a behaviour change and not
    // what a perf PR should smuggle in.
    //
    // WHICH ORDER IS INTENDED IS UNDECIDED — see #159. The studio list is
    // insulated either way (`sortStudioRows` re-sorts newest-first), but
    // duplicate-slug resolution is not: oldest-first means the OLDEST duplicate
    // wins `getDocumentBySlug`.
    if (isArticle) {
      return (
        new Date((a as ContentDocumentDetail & { date?: string }).date || 0).getTime() -
        new Date((b as ContentDocumentDetail & { date?: string }).date || 0).getTime()
      )
    }

    return a.title.localeCompare(b.title)
  })
}

async function readLocalDocumentBySlug(
  collection: CollectionName,
  slug: string,
  contentRoot: string,
  types: readonly ContentTypeDescriptor[] = BUILTIN_CONTENT_TYPES
): Promise<ContentDocumentDetail | null> {
  // Read ONE file, not the whole collection.
  //
  // This used to call `listLocalDocuments` and `.find()` the slug, so reading a
  // single document walked, read AND parsed every document in the collection —
  // work that grows with the corpus on a path the studio hits on every save.
  // The walk itself stays: the on-disk layout is flexible (flat, year,
  // year-month), so a slug does not determine its path.
  //
  // Semantics are preserved exactly, including the duplicate-slug corner.
  // Slugs are unique across the tree by construction, so `matches` is normally
  // 0 or 1 — but when it is not, the old code returned the first match in
  // DATE-SORTED order, so the candidates are parsed and sorted the same way
  // rather than trusting walk order. Cheap, because only the collisions are
  // read.
  const files = await walkFiles(getCollectionRoot(contentRoot, collection, types))
  const matches = files.filter((absolutePath) => addressableSlugFromPath(absolutePath) === slug)
  if (matches.length === 0) return null
  if (matches.length === 1) {
    return parseDocumentFromSource(
      collection,
      await readFile(matches[0], 'utf8'),
      slug,
      types,
      contentRelative(contentRoot, matches[0])
    )
  }
  const docs = await Promise.all(
    matches.map(async (absolutePath) =>
      parseDocumentFromSource(
        collection,
        await readFile(absolutePath, 'utf8'),
        slug,
        types,
        contentRelative(contentRoot, absolutePath)
      )
    )
  )
  return sortDocuments(docs, resolveContentType(types, collection).base === 'article')[0] ?? null
}

async function findLocalDocumentByContentKey(
  collection: CollectionName,
  contentKey: string,
  contentRoot: string,
  types: readonly ContentTypeDescriptor[] = BUILTIN_CONTENT_TYPES
): Promise<ContentDocumentDetail | null> {
  const docs = await listLocalDocuments(collection, contentRoot, types)
  return docs.find((doc) => doc.contentKey === contentKey) || null
}

function createLocalReader(
  contentRoot: string,
  types: readonly ContentTypeDescriptor[] = BUILTIN_CONTENT_TYPES
) {
  return {
    // No read cache in local mode (filesystem reads are already cheap) — no-op
    // so the reader interface is uniform with the github reader.
    invalidate(): void {},
    listDocuments(collection: CollectionName) {
      return listLocalDocuments(collection, contentRoot, types)
    },
    getDocumentBySlug(collection: CollectionName, slug: string) {
      return readLocalDocumentBySlug(collection, slug, contentRoot, types)
    },
    getDocumentByContentKey(collection: CollectionName, contentKey: string) {
      return findLocalDocumentByContentKey(collection, contentKey, contentRoot, types)
    },
    async getRawDocument(
      collection: CollectionName,
      slug: string
    ): Promise<{ repoPath: string; source: string } | null> {
      const files = await walkFiles(getCollectionRoot(contentRoot, collection, types))
      const match = files.find((p) => addressableSlugFromPath(p) === slug)
      if (!match) return null
      return { repoPath: match, source: await readFile(match, 'utf8') }
    },
    async getRawDocumentAtReviewBase(): Promise<{ repoPath: string; source: string } | null> {
      return null // deploy-base read is a github-mode concept; local has no review base
    },
  }
}

function resolveGitHubConfig(): Required<GitHubContentWriterConfig> {
  const config = {
    repo: process.env.GITHUB_CONTENT_REPO ?? '',
    token: process.env.GITHUB_CONTENT_TOKEN ?? '',
    branch: process.env.GITHUB_CONTENT_BRANCH ?? 'content',
    basePath: process.env.GITHUB_CONTENT_BASE_PATH ?? 'content',
    apiBaseUrl: process.env.GITHUB_CONTENT_API_BASE_URL ?? 'https://api.github.com',
    mode: (process.env.GITHUB_CONTENT_MODE as 'direct' | 'pull-request' | undefined) ?? 'direct',
    branchPrefix: process.env.GITHUB_CONTENT_BRANCH_PREFIX ?? 'content',
    deployBranch: process.env.GITHUB_DEPLOY_BRANCH ?? '',
  }

  if (!config.repo) {
    throw new ContentApiError(
      'UNSUPPORTED_CONFIGURATION',
      'GitHub content API requires GITHUB_CONTENT_REPO.'
    )
  }

  // A token is required UNLESS a GitHub App is configured — in that case the
  // installation token is minted at runtime (ensureToken) and injected into
  // config.token before the first GitHub op. Mirrors content-writer.ts so the
  // App-over-PAT path (prod runtime preview) works after the PAT is rotated out.
  if (!config.token && !getGitHubAppConfigFromEnv()) {
    throw new ContentApiError(
      'UNSUPPORTED_CONFIGURATION',
      'GitHub content API requires GITHUB_CONTENT_TOKEN or a configured GitHub App (GITHUB_APP_*).'
    )
  }

  return config
}

/**
 * Refuse `pull-request` mode — for the WRITE-capable service only.
 *
 * This used to live in `resolveGitHubConfig`, which made it a property of
 * resolving configuration rather than of the thing that cannot support the
 * mode. Reading is mode-independent: `mode` is consulted in exactly two places
 * in this package, here and in the writer's branch-name choice, and `TreeConfig`
 * carries no mode at all. So the blanket refusal also blocked READS, and #154's
 * data loss followed directly — the studio could not read a stored document in
 * PR mode, carried nothing forward, and deleted base-owned frontmatter.
 *
 * Moved rather than deleted. `createContentReader` skips it; the service still
 * calls it, so lifting the refusal for reads does not quietly lift it for
 * writes.
 */
function assertWritableMode(config: Required<GitHubContentWriterConfig>): void {
  if (config.mode === 'pull-request') {
    throw new ContentApiError(
      'UNSUPPORTED_CONFIGURATION',
      'Content resource API is not supported with GITHUB_CONTENT_MODE=pull-request yet.'
    )
  }
}

function createGitHubReader(
  config: Required<GitHubContentWriterConfig>,
  fetchImpl: typeof fetch,
  ensureSafe: () => Promise<void>,
  /**
   * The SAME registry the local reader gets. Without it every custom type
   * (comparisons, docs, changelog, kb) resolved against BUILTIN_CONTENT_TYPES
   * and threw `Unknown content type "…"` on every github-mode read. The local
   * reader masked the equivalent gap by falling back to the collection name as
   * a directory, which only works while `dir` happens to equal `name`.
   */
  contentTypes: readonly ContentTypeDescriptor[]
) {
  // Resolve the deploy branch once; used as a READ-ONLY fallback so a fresh repo
  // (content branch not yet created) lists existing published content from the
  // deploy head instead of 404ing. Writes still target the content branch only.
  let deployBranchPromise: Promise<string | undefined> | undefined
  const resolveFallbackBranch = (): Promise<string | undefined> =>
    (deployBranchPromise ??= (async () => {
      const explicit = config.deployBranch?.trim()
      if (explicit) return explicit
      const result = await readDefaultBranch(config, fetchImpl)
      if (result.ok) return result.branch ?? undefined
      // Defensive check: this used to
      // silently turn ANY non-ok response into `undefined` — so a rejected
      // credential or an unreachable GitHub during this READ-ONLY fallback
      // lookup looked identical to "no deploy branch, read the content
      // branch only" (a plausible-looking degrade, not a loud failure). A
      // 401/403 or 5xx is now typed; every OTHER status (404, 422, …) keeps
      // the original fallback-to-undefined behaviour.
      if (result.status === 401 || result.status === 403) {
        throw new ContentApiError(
          'GITHUB_AUTH_FAILED',
          `GitHub rejected the content credentials (${result.status}) while resolving the deploy-branch fallback. ` +
            'Check GITHUB_CONTENT_TOKEN, or configure the GitHub App (GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY).'
        )
      }
      if (result.status >= 500) {
        throw new ContentApiError(
          'GITHUB_UNAVAILABLE',
          `GitHub repo lookup failed (${result.status}); the content repository is unreachable right now.`
        )
      }
      return undefined
    })())

  const treeConfig = async (): Promise<TreeConfig> => ({
    repo: config.repo,
    token: config.token,
    branch: config.branch,
    basePath: config.basePath,
    apiBaseUrl: config.apiBaseUrl,
    fallbackBranch: await resolveFallbackBranch(),
    contentTypes,
  })

  // Per-instance (= per MCP session / per app request) read cache: the recursive
  // tree + each file's source are fetched once per repository revision and
  // shared across every grounding/list/get call for this reader's lifetime.
  // Revision-qualified keys keep content-branch reads isolated from deploy-base
  // review reads. The service invalidates all views after any write that mutates
  // the content branch (see `invalidate`).
  // Measured win: a representative session dropped ~58 GitHub round-trips
  // (10 tree walks + 46 reads) toward ~1 tree + the unique reads.
  let cache = createTreeReadCache()

  return {
    /** Drop the cached tree/sources — called after a write mutates the branch. */
    invalidate(): void {
      cache = createTreeReadCache()
    },
    async listDocuments(collection: CollectionName): Promise<ContentDocumentDetail[]> {
      await ensureSafe()
      return withGithubReadNormalization(async () => {
        // Single read pass — readCollectionSources fetches the tree + each file body once.
        const tc0 = await treeConfig()
        const entries = await readCollectionSources(tc0, collection, fetchImpl, cache)
        return entries.map(({ path, source, slug }) =>
          parseDocumentFromSource(
            collection,
            source,
            slug,
            contentTypes,
            basePathRelative(tc0, path)
          )
        )
      })
    },
    async getDocumentBySlug(
      collection: CollectionName,
      slug: string
    ): Promise<ContentDocumentDetail | null> {
      await ensureSafe()
      return withGithubReadNormalization(async () => {
        const tc = await treeConfig()
        const path = await getPathBySlug(tc, collection, slug, fetchImpl, cache)
        if (!path) return null
        const source = await readDocSource(tc, path, fetchImpl, cache)
        return parseDocumentFromSource(
          collection,
          source,
          slug,
          contentTypes,
          basePathRelative(tc, path)
        )
      })
    },
    /** Raw file (repo path + exact source) for a slug — used by per-run isolation. */
    async getRawDocument(
      collection: CollectionName,
      slug: string
    ): Promise<{ repoPath: string; source: string } | null> {
      await ensureSafe()
      return withGithubReadNormalization(async () => {
        const tc = await treeConfig()
        const path = await getPathBySlug(tc, collection, slug, fetchImpl, cache)
        if (!path) return null
        return { repoPath: path, source: await readDocSource(tc, path, fetchImpl, cache) }
      })
    },
    /**
     * Raw file read at the DEPLOY BASE — the exact tree openRunReviewPullRequest
     * cuts the run branch from (R9: deploy-base read is the hard safety floor;
     * the content-branch drift-comparison probe is deferred). Returns null if
     * the slug is absent at the deploy base.
     */
    async getRawDocumentAtReviewBase(
      collection: CollectionName,
      slug: string
    ): Promise<{ repoPath: string; source: string } | null> {
      await ensureSafe()
      return withGithubReadNormalization(async () => {
        const deploy = await resolveFallbackBranch()
        if (!deploy) {
          throw new ContentApiError(
            'UNSUPPORTED_CONFIGURATION',
            'Cannot resolve the deploy branch to read the review base.'
          )
        }
        const baseTc = await treeConfig()
        const deployTc: TreeConfig = { ...baseTc, branch: deploy, fallbackBranch: undefined }
        const path = await getPathBySlug(deployTc, collection, slug, fetchImpl, cache)
        if (!path) return null
        const source = await readDocSource(deployTc, path, fetchImpl, cache)
        return { repoPath: path, source }
      })
    },
    async getDocumentByContentKey(
      collection: CollectionName,
      contentKey: string
    ): Promise<ContentDocumentDetail | null> {
      await ensureSafe()
      return withGithubReadNormalization(async () => {
        // Fast path: mcp:-prefixed keys encode the slug directly
        if (contentKey.startsWith('mcp:')) {
          const slugCandidate = contentKey.replace(/^mcp:/, '')
          const bySlug = await this.getDocumentBySlug(collection, slugCandidate)
          if (bySlug?.contentKey === contentKey) return bySlug
        }
        const tcK = await treeConfig()
        const entries = await readCollectionSources(tcK, collection, fetchImpl, cache)
        for (const { path, source, slug } of entries) {
          const doc = parseDocumentFromSource(
            collection,
            source,
            slug,
            contentTypes,
            basePathRelative(tcK, path)
          )
          if (doc.contentKey === contentKey) return doc
        }
        return null
      })
    },
  }
}

function validateWorkflowKeyInput(input: {
  tool: unknown
  workflowId: unknown
  runId: unknown
  agent?: unknown
}): string[] {
  const errors: string[] = []
  requireString(errors, input.tool, 'tool')
  requireString(errors, input.workflowId, 'workflowId')
  requireString(errors, input.runId, 'runId')
  if (input.agent !== undefined && input.agent !== null && typeof input.agent !== 'string') {
    errors.push('agent must be a string')
  }
  return errors
}

const NOT_AN_OBJECT = ['the request body must be a JSON object']

/**
 * Slug errors, checked at the API entry — BEFORE `guardWrite`.
 *
 * The writer rejects an invalid slug too, and that check stays as the backstop.
 * But in GitHub mode `guardWrite` runs the remote safety checks and can CREATE
 * the content branch first, so leaving it to the writer meant an invalid slug
 * still produced network side effects — against the claim that it is rejected
 * before any request is made. Validating here makes that claim true.
 *
 * An ABSENT or empty slug is not an error: the writer derives one from the
 * title. Only a supplied-and-unusable slug is.
 */
function slugInputErrors(input: { slug?: unknown }): string[] {
  const problem = slugInputProblem(input.slug)
  return problem ? [problem] : []
}

/** Pushes `requiredStringProblem` (content-types.ts), shared with ingest and the writer. */
function requireString(errors: string[], value: unknown, name: string, suffix = ''): void {
  const problem = requiredStringProblem(value, name, suffix)
  if (problem) errors.push(problem)
}

const pick = pickWritten

const messages = (problems: readonly { message: string }[]) => problems.map((p) => p.message)

// The base fields each method writes, beyond the required strings checked
// separately. `createPost` does NOT write `featured`; `updatePostByContentKey`
// does, and checks it itself.
const POST_WRITES = ['date', 'tags', 'faq', 'hero'] as const
const PAGE_WRITES = ['navLabel', 'showInNavigation', 'order', 'hero'] as const
const DOCUMENT_WRITES = [...POST_WRITES, 'featured', ...PAGE_WRITES] as const

function validateCreatePostInput(input: ContentCreatePostInput) {
  if (!isRecord(input)) return NOT_AN_OBJECT
  const errors: string[] = []
  requireString(errors, input.contentKey, 'contentKey')
  errors.push(...validateWorkflowKeyInput(input))
  requireString(errors, input.title, 'title')
  requireString(errors, input.description, 'description')
  requireString(errors, input.body, 'body')
  requireString(errors, input.author, 'author')
  if (isBlankInput(input.date)) errors.push('date is required')
  // Base-field checks at the API entry, before `guardWrite`, for the same
  // reason as slugs. The writer owns the rule; this is its preflight, over
  // only the fields this surface writes (a caller `updatedAt` is dropped).
  errors.push(...messages(baseFieldProblems(pick(input, POST_WRITES), 'article')))
  errors.push(...slugInputErrors(input))
  return errors
}

function validateCreatePageInput(input: ContentCreatePageInput) {
  if (!isRecord(input)) return NOT_AN_OBJECT
  const errors: string[] = []
  requireString(errors, input.contentKey, 'contentKey')
  errors.push(...validateWorkflowKeyInput(input))
  requireString(errors, input.title, 'title')
  requireString(errors, input.description, 'description')
  requireString(errors, input.body, 'body')
  errors.push(...messages(baseFieldProblems(pick(input, PAGE_WRITES), 'page')))
  errors.push(...slugInputErrors(input))
  return errors
}

/**
 * Generic validation for any content type. Validates the shared required fields.
 * Article-based types additionally require `author` and `date`.
 */
function validateCreateDocumentInput(
  input: ContentCreateDocumentInput,
  isArticle: boolean
): string[] {
  if (!isRecord(input)) return NOT_AN_OBJECT
  const errors: string[] = []
  requireString(errors, input.contentKey, 'contentKey')
  errors.push(...validateWorkflowKeyInput(input))
  requireString(errors, input.title, 'title')
  requireString(errors, input.description, 'description')
  requireString(errors, input.body, 'body')
  if (isArticle) {
    requireString(errors, input.author, 'author', ' for article-based types')
    if (isBlankInput(input.date)) errors.push('date is required for article-based types')
  }
  errors.push(
    ...messages(baseFieldProblems(pick(input, DOCUMENT_WRITES), isArticle ? 'article' : 'page'))
  )
  errors.push(...slugInputErrors(input))
  return errors
}

/**
 * The token resolver and safety guard both factories need.
 *
 * Extracted because the read-only factory below would otherwise carry a
 * second, near-identical copy — and a second copy of "which token do we use and
 * is this branch safe to touch" is the kind that drifts silently. One owner:
 * a change to the App-over-PAT precedence, to how long a resolved token is
 * trusted for, or to when the deploy-branch refusal fires, lands in both.
 *
 * The precedence AND the token-freshness rule (PR #350 follow-up) now live in
 * `content-writer.ts`'s `createGitHubTokenGuard` — the SAME helper the raw
 * writer's own `ensureToken` (`createGitHubContentWriter`) uses, so a caller
 * that builds `createContentWriter` directly (the Studio actions) and a
 * caller that goes through this service agree, byte-for-byte, on which token
 * wins, how long it is trusted for, and how a mint failure is reported.
 *
 * `ensureSafe()` is NOT itself memoised as a whole: it re-runs `ensureToken()`
 * before every call (cheap on success — see `createGitHubTokenGuard`'s doc
 * comment — and memoised on rejection there), then the one-time,
 * config-only deploy-branch check (`ensureBranchSafe`, memoised here
 * including a rejection — its outcome never depends on token freshness).
 */
function githubGuards(config: Required<GitHubContentWriterConfig>, fetchImpl: typeof fetch) {
  const { ensureToken } = createGitHubTokenGuard(config, fetchImpl)

  let branchChecked: Promise<void> | undefined
  const ensureBranchSafe = (): Promise<void> =>
    (branchChecked ??= assertContentBranchSafe(config, fetchImpl))

  const ensureSafe = (): Promise<void> => ensureToken().then(ensureBranchSafe)

  return { ensureToken, ensureSafe }
}

/**
 * A READ-ONLY view of the content store, constructible in every mode.
 *
 * The write-capable `createContentApiService` refuses `pull-request` mode. That
 * refusal is correct for writes and wrong for reads, and the studio paid for
 * the difference: it could not read a stored document in PR mode, so an update
 * carried nothing forward and deleted the base-owned frontmatter the editor
 * does not send — `author`, `category`, `tags`, `featured`, `faq`, `hero`
 * (#154). Every other base-owned key is either sent by the editor or preserved
 * by the writer from the on-disk source.
 *
 * SAFETY IS NOT RELAXED. Reads still go through `ensureSafe`, so the
 * deploy-branch refusal — the guardrail that stops a write reaching production —
 * still fires here. That distinction is why the studio used a mode check rather
 * than a try/catch: a catch would have swallowed this too.
 */
export function createContentReader(options?: {
  contentRoot?: string
  provider?: ContentWriterProvider
  fetchImpl?: typeof fetch
  github?: Required<GitHubContentWriterConfig>
  contentTypes?: readonly ContentTypeDescriptor[]
}) {
  const provider =
    options?.provider ??
    ((process.env.CONTENT_WRITER_PROVIDER as ContentWriterProvider | undefined) || 'local')
  const contentRoot = options?.contentRoot ?? join(process.cwd(), 'content')
  const fetchImpl = options?.fetchImpl ?? fetch
  const contentTypes = options?.contentTypes ?? BUILTIN_CONTENT_TYPES

  if (provider !== 'github') {
    return createLocalReader(contentRoot, contentTypes)
  }

  const githubConfig = options?.github ?? resolveGitHubConfig()
  const { ensureSafe } = githubGuards(githubConfig, fetchImpl)

  return createGitHubReader(githubConfig, fetchImpl, ensureSafe, contentTypes)
}

export function createContentApiService(options?: {
  contentRoot?: string
  provider?: ContentWriterProvider
  fetchImpl?: typeof fetch
  writer?: ContentApiWriter
  github?: Required<GitHubContentWriterConfig>
  /**
   * Content-type registry for the generic createDraft / updateDocument /
   * listDocuments path. Defaults to BUILTIN_CONTENT_TYPES (posts + pages).
   * Custom types must be included here for the generic methods to resolve them.
   */
  contentTypes?: readonly ContentTypeDescriptor[]
}) {
  const provider =
    options?.provider ??
    ((process.env.CONTENT_WRITER_PROVIDER as ContentWriterProvider | undefined) || 'local')
  const contentRoot = options?.contentRoot ?? join(process.cwd(), 'content')
  const fetchImpl = options?.fetchImpl ?? fetch
  const contentTypes = options?.contentTypes ?? BUILTIN_CONTENT_TYPES

  // Resolve the GitHub config once — prefer the injected object, fall back to env
  const githubConfig: Required<GitHubContentWriterConfig> | undefined =
    provider === 'github' ? (options?.github ?? resolveGitHubConfig()) : undefined

  // The refusal that used to sit inside resolveGitHubConfig. Asserted here, on
  // the write-capable service, because that is what pull-request mode is
  // unimplemented for. An injected `github` config reaches it too — previously
  // it bypassed the check entirely.
  if (githubConfig) assertWritableMode(githubConfig)

  // Token resolution and the deploy-branch safety guard, from the ONE owner
  // both factories share (`githubGuards`). A configured GitHub App takes
  // precedence over the PAT; the resolved token is written onto the shared
  // githubConfig so the reader, the safety check and the lazily-built writer
  // all see it. In local mode there is no config and neither guard has anything
  // to do — they were already unreachable there, since only the github reader
  // and the write path call them.
  // Only `ensureSafe` is destructured: `ensureToken` was never called directly
  // here — `ensureSafe` awaits it — and keeping the binding would be a name
  // that looks load-bearing and is not.
  const ensureSafe = githubConfig
    ? githubGuards(githubConfig, fetchImpl).ensureSafe
    : async () => {}

  // Memoized branch-ensure: runs once per service instance, creates branch if missing
  let branchEnsured: Promise<void> | undefined
  const ensureBranch = (): Promise<void> =>
    (branchEnsured ??= ensureContentBranch({ config: githubConfig!, fetchImpl }))

  // Build the writer lazily so that in GitHub mode it captures the token
  // resolved by ensureToken() (which runs in guardWrite before any write). In
  // local mode this is a plain lazy init.
  let writerInstance: ContentApiWriter | undefined
  const getRawWriter = (): ContentApiWriter =>
    options?.writer ??
    (writerInstance ??= createContentWriter({
      contentRoot,
      provider,
      fetchImpl,
      contentTypes,
      ...(githubConfig ? { github: githubConfig } : {}),
    }))

  const reader =
    provider === 'github'
      ? createGitHubReader(githubConfig!, fetchImpl, ensureSafe, contentTypes)
      : createLocalReader(contentRoot, contentTypes)

  // Every successful write drops the reader's per-session read cache, so the
  // agent's next read reflects its own write (read-after-write correctness)
  // while still collapsing the redundant reads between writes.
  const getWriter = (): ContentApiWriter => {
    const w = getRawWriter()
    // Translate the WRITER's validation failures into this API's error type.
    //
    // Every route maps `ContentApiError` and nothing else, so a
    // `ContentWriterError` propagating out of here reached the generic handler
    // and became a 500. An invalid slug is a client mistake: it has to be a
    // 400. The rejection itself always worked — a traversal slug never wrote
    // anything — but "rejected" and "the server broke" are different contracts,
    // and the second one tells a caller to retry.
    //
    // Translated HERE rather than in each route: this is the one place every
    // write already passes through (it is where the read cache is dropped), so
    // a new route inherits the mapping instead of having to remember it.
    const run = async <T>(fn: () => Promise<T>): Promise<T> => {
      try {
        const r = await fn()
        reader.invalidate()
        return r
      } catch (error) {
        // ONLY the slug code. `VALIDATION_ERROR` is also raised by the writer
        // for GitHub OPERATIONAL failures — a non-OK API response, a missing
        // deploy-branch head sha — and translating it wholesale turned a GitHub
        // outage into a 400, telling the caller their input was wrong when the
        // remote was down. A bad slug is the caller's fault; an outage is not.
        if (
          error instanceof ContentWriterError &&
          (error.code === 'INVALID_SLUG' || error.code === 'INVALID_FIELD')
        ) {
          throw new ContentApiError('VALIDATION_ERROR', error.message)
        }
        // A caller-supplied contentId another document already pins: a clash
        // with existing content, like a taken slug — a 409, not a 500.
        if (error instanceof ContentWriterError && error.code === 'CONTENT_ID_CONFLICT') {
          throw new ContentApiError('DOCUMENT_ALREADY_EXISTS', error.message)
        }
        throw error
      }
    }
    return {
      writePost: (input: Parameters<ContentApiWriter['writePost']>[0]) =>
        run(() => w.writePost(input)),
      writePage: (input: Parameters<ContentApiWriter['writePage']>[0]) =>
        run(() => w.writePage(input)),
      writeDocument: (input: Parameters<ContentApiWriter['writeDocument']>[0]) =>
        run(() => w.writeDocument(input)),
      updateDocument: (input: Parameters<ContentApiWriter['updateDocument']>[0]) =>
        run(() => w.updateDocument(input)),
    }
  }

  // Helper to run github guards before writes (no-op in local mode)
  const guardWrite =
    provider === 'github'
      ? async () => {
          await ensureSafe()
          await ensureBranch()
        }
      : async () => {
          /* no-op for local */
        }

  return {
    async createPost(input: ContentCreatePostInput) {
      const errors = validateCreatePostInput(input)
      if (errors.length > 0) {
        throw new ContentApiError('VALIDATION_ERROR', errors.join('; '))
      }

      await guardWrite()
      const existing = await reader.getDocumentByContentKey('posts', input.contentKey)
      const workflow = buildWorkflowMetadata(input)

      if (existing) {
        if (workflowMatches(existing.workflow, workflow)) {
          return {
            action: 'created' as const,
            slug: existing.slug,
            permalink: existing.permalink,
            contentKey: existing.contentKey,
          }
        }

        throw new ContentApiError(
          'DOCUMENT_ALREADY_EXISTS',
          `A post already exists for contentKey "${input.contentKey}".`
        )
      }

      const result = await getWriter().writePost({
        title: input.title,
        slug: input.slug || generateSlug(input.title),
        description: input.description,
        content: input.body,
        author: input.author,
        category: input.category,
        tags: input.tags || [],
        date: input.date,
        draft: true,
        hero: input.hero,
        faq: input.faq,
        workflow,
      })

      return {
        action: 'created' as const,
        slug: result.slug,
        permalink: result.permalink,
        contentKey: workflow.contentKey,
      }
    },
    async updatePostByContentKey(contentKey: string, input: ContentUpdatePostInput) {
      const errors = validateCreatePostInput({ ...input, contentKey })
      // Unlike createPost, this method writes `featured`.
      errors.push(...messages(baseFieldProblems(pick(input, ['featured']), 'article')))
      if (errors.length > 0) {
        throw new ContentApiError('VALIDATION_ERROR', errors.join('; '))
      }

      await guardWrite()
      const existing = await reader.getDocumentByContentKey('posts', contentKey)

      if (!existing) {
        throw new ContentApiError(
          'DOCUMENT_NOT_FOUND',
          `Unable to find a post for contentKey "${contentKey}".`
        )
      }

      if (!existing.draft) {
        throw new ContentApiError(
          'DOCUMENT_PUBLISHED_CONFLICT',
          `The post for contentKey "${contentKey}" is already published.`
        )
      }

      const workflow = buildWorkflowMetadata({ ...input, contentKey })
      const result = await getWriter().updateDocument({
        collection: 'posts',
        slug: existing.slug,
        title: input.title,
        description: input.description,
        content: input.body,
        author: input.author,
        category: input.category,
        tags: input.tags || [],
        date: input.date,
        draft: true,
        featured: input.featured,
        hero: input.hero,
        faq: input.faq,
        workflow,
      })

      return {
        action: 'updated' as const,
        slug: result.slug,
        permalink: result.permalink,
        contentKey,
      }
    },
    async createPage(input: ContentCreatePageInput) {
      const errors = validateCreatePageInput(input)
      if (errors.length > 0) {
        throw new ContentApiError('VALIDATION_ERROR', errors.join('; '))
      }

      await guardWrite()
      const existing = await reader.getDocumentByContentKey('pages', input.contentKey)
      const workflow = buildWorkflowMetadata(input)

      if (existing) {
        if (workflowMatches(existing.workflow, workflow)) {
          return {
            action: 'created' as const,
            slug: existing.slug,
            permalink: existing.permalink,
            contentKey: existing.contentKey,
          }
        }

        throw new ContentApiError(
          'DOCUMENT_ALREADY_EXISTS',
          `A page already exists for contentKey "${input.contentKey}".`
        )
      }

      const result = await getWriter().writePage({
        title: input.title,
        slug: input.slug || generateSlug(input.title),
        description: input.description,
        content: input.body,
        draft: true,
        navLabel: input.navLabel,
        showInNavigation: input.showInNavigation,
        order: input.order,
        hero: input.hero,
        workflow,
      })

      return {
        action: 'created' as const,
        slug: result.slug,
        permalink: result.permalink,
        contentKey: workflow.contentKey,
      }
    },
    async updatePageByContentKey(contentKey: string, input: ContentUpdatePageInput) {
      const errors = validateCreatePageInput({ ...input, contentKey })
      if (errors.length > 0) {
        throw new ContentApiError('VALIDATION_ERROR', errors.join('; '))
      }

      await guardWrite()
      const existing = await reader.getDocumentByContentKey('pages', contentKey)

      if (!existing) {
        throw new ContentApiError(
          'DOCUMENT_NOT_FOUND',
          `Unable to find a page for contentKey "${contentKey}".`
        )
      }

      if (!existing.draft) {
        throw new ContentApiError(
          'DOCUMENT_PUBLISHED_CONFLICT',
          `The page for contentKey "${contentKey}" is already published.`
        )
      }

      const workflow = buildWorkflowMetadata({ ...input, contentKey })
      const result = await getWriter().updateDocument({
        collection: 'pages',
        slug: existing.slug,
        title: input.title,
        description: input.description,
        content: input.body,
        draft: true,
        navLabel: input.navLabel,
        showInNavigation: input.showInNavigation,
        order: input.order,
        hero: input.hero,
        workflow,
      })

      return {
        action: 'updated' as const,
        slug: result.slug,
        permalink: result.permalink,
        contentKey,
      }
    },
    async listPosts(filters?: { draft?: boolean; contentKey?: string; query?: string }) {
      const docs = await reader.listDocuments('posts')
      return docs.filter((doc) => {
        if (filters?.draft !== undefined && doc.draft !== filters.draft) return false
        if (filters?.contentKey && doc.contentKey !== filters.contentKey) return false
        if (!filters?.query?.trim()) return true
        const query = filters.query.trim().toLowerCase()
        return [doc.title, doc.description, doc.slug, doc.contentKey || '']
          .join(' ')
          .toLowerCase()
          .includes(query)
      })
    },
    async listPages(filters?: { draft?: boolean; contentKey?: string; query?: string }) {
      const docs = await reader.listDocuments('pages')
      return docs.filter((doc) => {
        if (filters?.draft !== undefined && doc.draft !== filters.draft) return false
        if (filters?.contentKey && doc.contentKey !== filters.contentKey) return false
        if (!filters?.query?.trim()) return true
        const query = filters.query.trim().toLowerCase()
        return [doc.title, doc.description, doc.slug, doc.contentKey || '']
          .join(' ')
          .toLowerCase()
          .includes(query)
      })
    },
    getPostBySlug(slug: string) {
      return reader.getDocumentBySlug('posts', slug)
    },
    getPageBySlug(slug: string) {
      return reader.getDocumentBySlug('pages', slug)
    },
    getPostByContentKey(contentKey: string) {
      return reader.getDocumentByContentKey('posts', contentKey)
    },
    getPageByContentKey(contentKey: string) {
      return reader.getDocumentByContentKey('pages', contentKey)
    },
    /**
     * Open ONE pull request `content branch → deploy branch` for human review +
     * publish. Agents propose; they never publish. This opens a PR (not a write
     * to the deploy branch), so the runtime deploy-branch write refusal is
     * intact; `ensureSafe()` still guarantees content ≠ deploy. Returns the PR
     * URL + number; the GitHub error message is surfaced (e.g. 422 "No commits
     * between …" when there is nothing to propose).
     */
    async openReviewPullRequest(input: {
      title: string
      body: string
    }): Promise<{ url: string; number: number }> {
      if (provider !== 'github' || !githubConfig) {
        throw new ContentApiError(
          'UNSUPPORTED_CONFIGURATION',
          'openReviewPullRequest requires the github content provider.'
        )
      }
      // Resolves the token (App/PAT) and refuses if content branch == deploy.
      await ensureSafe()

      let deploy: string | undefined = githubConfig.deployBranch?.trim() || undefined
      if (!deploy) {
        const result = await readDefaultBranch(githubConfig, fetchImpl)
        deploy = result.ok ? (result.branch ?? undefined) : undefined
      }
      if (!deploy) {
        throw new ContentApiError(
          'UNSUPPORTED_CONFIGURATION',
          'Could not determine the deploy branch to open a review PR against.'
        )
      }

      return openPullRequest({
        config: {
          repo: githubConfig.repo,
          token: githubConfig.token,
          apiBaseUrl: githubConfig.apiBaseUrl,
        },
        fetchImpl,
        head: githubConfig.branch,
        base: deploy,
        title: input.title,
        body: input.body,
      })
    },
    /**
     * Per-run isolation: open a PR scoped to ONE run's files (atomic commit on a
     * `content/run/<runId>` branch off deploy), so the human reviews exactly that
     * run's drafts — not the whole content→deploy delta. github-only; opens a PR,
     * never writes deploy.
     */
    async openRunReviewPullRequest(input: {
      runId: string
      files: Array<{ repoPath: string; content: string }>
      title: string
      body: string
    }): Promise<{ url: string; number: number }> {
      if (provider !== 'github' || !githubConfig) {
        throw new ContentApiError(
          'UNSUPPORTED_CONFIGURATION',
          'openRunReviewPullRequest requires the github content provider.'
        )
      }
      await ensureSafe()
      let deploy: string | undefined = githubConfig.deployBranch?.trim() || undefined
      if (!deploy) {
        const result = await readDefaultBranch(githubConfig, fetchImpl)
        deploy = result.ok ? (result.branch ?? undefined) : undefined
      }
      if (!deploy) {
        throw new ContentApiError(
          'UNSUPPORTED_CONFIGURATION',
          'Could not determine the deploy branch to open a review PR against.'
        )
      }
      const runBranch = runBranchFor(input.runId)
      return openRunReviewPullRequest({
        config: {
          repo: githubConfig.repo,
          token: githubConfig.token,
          apiBaseUrl: githubConfig.apiBaseUrl,
        },
        fetchImpl,
        runBranch,
        deployBranch: deploy,
        files: input.files,
        message: input.title,
        title: input.title,
        body: input.body,
      })
    },
    /**
     * Generic create-draft for any registered content type.
     *
     * SECURITY INVARIANT: `draft` is ALWAYS forced to `true` regardless of the
     * caller-supplied value. Agents can never create published documents through
     * this path. See lines below where `draft: true` is hardcoded.
     */
    async createDraft(type: CollectionName, input: ContentCreateDocumentInput) {
      // Resolve the descriptor — throws with "Unknown content type" if not registered.
      const descriptor = resolveContentType(contentTypes, type)
      const isArticle = descriptor.base === 'article'

      const errors = validateCreateDocumentInput(input, isArticle)
      if (errors.length > 0) {
        throw new ContentApiError('VALIDATION_ERROR', errors.join('; '))
      }

      await guardWrite()
      const existing = await reader.getDocumentByContentKey(type, input.contentKey)
      const workflow = buildWorkflowMetadata(input)

      if (existing) {
        if (workflowMatches(existing.workflow, workflow)) {
          return {
            action: 'created' as const,
            slug: existing.slug,
            permalink: existing.permalink,
            contentKey: existing.contentKey,
          }
        }

        throw new ContentApiError(
          'DOCUMENT_ALREADY_EXISTS',
          `A ${descriptor.label.toLowerCase()} already exists for contentKey "${input.contentKey}".`
        )
      }

      // CRITICAL: draft is forced to true here — the `draft` field on the
      // WriteDocumentInput passed to the writer is hardcoded `true`, overriding
      // any caller-supplied value. This is the load-bearing "agents never publish"
      // guarantee for the generic create path.
      const result = await getWriter().writeDocument({
        type,
        title: input.title,
        slug: input.slug || generateSlug(input.title),
        description: input.description,
        content: input.body,
        author: input.author,
        category: input.category,
        tags: input.tags || [],
        date: input.date,
        draft: true, // FORCED — agents never publish
        featured: input.featured,
        hero: input.hero,
        faq: input.faq,
        navLabel: input.navLabel,
        showInNavigation: input.showInNavigation,
        order: input.order,
        workflow,
      })

      return {
        action: 'created' as const,
        slug: result.slug,
        permalink: result.permalink,
        contentKey: workflow.contentKey,
      }
    },
    /**
     * Generic update for any registered content type, scoped to a `contentKey`.
     *
     * SECURITY INVARIANT: `draft` is ALWAYS forced to `true` — updates can never
     * publish a document through this path.
     */
    async updateDocument(
      type: CollectionName,
      contentKey: string,
      input: ContentUpdateDocumentInput
    ) {
      const descriptor = resolveContentType(contentTypes, type)
      const isArticle = descriptor.base === 'article'

      const errors = validateCreateDocumentInput({ ...input, contentKey }, isArticle)
      if (errors.length > 0) {
        throw new ContentApiError('VALIDATION_ERROR', errors.join('; '))
      }

      await guardWrite()
      const existing = await reader.getDocumentByContentKey(type, contentKey)

      if (!existing) {
        throw new ContentApiError(
          'DOCUMENT_NOT_FOUND',
          `Unable to find a ${descriptor.label.toLowerCase()} for contentKey "${contentKey}".`
        )
      }

      if (!existing.draft) {
        throw new ContentApiError(
          'DOCUMENT_PUBLISHED_CONFLICT',
          `The ${descriptor.label.toLowerCase()} for contentKey "${contentKey}" is already published.`
        )
      }

      const workflow = buildWorkflowMetadata({ ...input, contentKey })
      const result = await getWriter().updateDocument({
        collection: type,
        slug: existing.slug,
        title: input.title,
        description: input.description,
        content: input.body,
        author: input.author,
        category: input.category,
        tags: input.tags || [],
        date: input.date,
        draft: true, // FORCED — agents never publish
        featured: input.featured,
        hero: input.hero,
        faq: input.faq,
        navLabel: input.navLabel,
        showInNavigation: input.showInNavigation,
        order: input.order,
        workflow,
      })

      return {
        action: 'updated' as const,
        slug: result.slug,
        permalink: result.permalink,
        contentKey,
      }
    },
    listDocuments: (collection: CollectionName) => reader.listDocuments(collection),
    getDocumentBySlug: (collection: CollectionName, slug: string) =>
      reader.getDocumentBySlug(collection, slug),
    getRawDocument: (collection: CollectionName, slug: string) =>
      reader.getRawDocument(collection, slug),
    getRawDocumentAtReviewBase: (collection: CollectionName, slug: string) =>
      reader.getRawDocumentAtReviewBase(collection, slug),
    getDocumentByContentKey: (collection: CollectionName, contentKey: string) =>
      reader.getDocumentByContentKey(collection, contentKey),
  }
}

/** @internal — test-only access to the source parser. */
export const __test_parseDocumentFromSource = parseDocumentFromSource
