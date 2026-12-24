import { lstatSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import {
  ContentApiError,
  createContentApiService,
  createContentReader,
  generateSlug,
  type ContentCreateDocumentInput,
  type ContentDocumentDetail,
} from '@archwayai/cms-core/content-api'
import {
  DEFAULT_TITLE_MAX,
  baseDeclaresFaq,
  descriptionMaxForBase,
  isParseableDate,
  resolveContentType,
  slugInputProblem,
  type ResolvedContentType,
} from '@archwayai/cms-core/content-types'
import {
  dedupeSignal,
  lintDraft,
  type CorpusDoc,
  type LintFinding,
} from '@archwayai/cms-core/content-lint'
import { buildNav, findCategorySlugClash } from '@archwayai/cms-core/docs-nav'
import { buildLlmsFull, buildLlmsIndex, type LlmsDoc } from '@archwayai/cms-core/llms'
import {
  buildIndex,
  groupMatches,
  isSameOrBeforeToday,
  revealDay,
  searchDocs,
  type SearchRawItem,
} from '@archwayai/cms-core/search'
import { getStudioStatus } from '@archwayai/cms-core/studio-status'
import {
  GitHubAppTokenError,
  resolveInstallationToken,
  type GitHubAppConfig,
} from '@archwayai/cms-core/github-app-token'
import type { GitHubContentWriterConfig } from '@archwayai/cms-core/content-writer'
import {
  applyLocksToPageAst,
  blocksToMdx,
  pageAstToVBlocks,
  parseMdxToBlocks,
  projectPageAstToVBlocks,
  vBlocksToPageAst,
  validateMdx,
  type ArchwayPageDocumentV1,
  type NodeLockPolicy,
  type PageAstProjectionIssue,
  type PageAstProjectionWarningCode,
  type VBlock,
} from '@archwayai/mdx-blocks'
import {
  DEFAULT_COPY_EDITABLE_PROPS,
  applyEditorialAstPatch,
  buildEditorialComponentManifest,
  getCmsSkills,
  lintEditorialPageDocument,
  normalizeEditorialPageKey,
  normalizeEditorialPageSlug,
  validateAstPatchRequest,
  validateBrandKit,
  validateEditorialPageDocument,
  validateNodeLockPolicy,
  type ArchwayBrandKitV1,
  type AstPatchRequest,
  type EditorialLintIssue,
} from './block-ast.ts'
import { buildDecisionCard, gateWrite } from './decision.ts'
import {
  HERO_PROVIDERS,
  POST_CATEGORIES,
  isPlainObject,
  optBoolean,
  optCategory,
  optEnum,
  optFaqArray,
  optHeroInput,
  optNumber,
  optString,
  optStringArray,
  rejectUnknownKeys,
  reqString,
  validateVBlocks,
  type ValidationResult,
} from './schema.ts'
import {
  CONTENT_CONFIG_CAPABILITIES,
  ContentConfigError,
  FORBIDDEN_OBJECT_KEYS,
  applyRepoConfigV1,
  canonicalJsonStringify,
  diffContentConfigV1,
  exportRepoConfigV1,
  hasControlChar,
  hasLoneSurrogate,
  mergeContentConfigOverlay,
  sha256Hex,
  validateContentConfigV1,
  type ContentConfigApplyReceipt,
} from './config-v1.ts'

export interface CmsToolContext {
  contentRoot: string
  repoRoot?: string
  provider: 'local' | 'github'
  contentTypes: readonly ResolvedContentType[]
  allowWrites: boolean
  env: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  github?: Required<GitHubContentWriterConfig>
  now?: () => Date
}

export interface ToolAnnotations {
  readOnlyHint: boolean
  destructiveHint: boolean
  idempotentHint: boolean
  openWorldHint: boolean
}

export interface CmsToolDefinition<T = unknown> {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations: ToolAnnotations
  validate: (raw: unknown) => ValidationResult<T>
  execute: (args: T, ctx: CmsToolContext) => Promise<unknown>
}

export function isToolResultFailure(res: unknown): boolean {
  if (!res || typeof res !== 'object' || Array.isArray(res)) return false
  const rec = res as Record<string, unknown>
  if (rec.ok === false || rec.valid === false) return true
  if (
    rec.status === 'writes_disabled' ||
    rec.status === 'invalid_mdx' ||
    rec.status === 'not_found' ||
    rec.status === 'published_conflict' ||
    rec.status === 'validation_error' ||
    rec.status === 'conflict' ||
    rec.status === 'precondition_failed' ||
    rec.status === 'error'
  ) {
    return true
  }
  if (typeof rec.error === 'string' && rec.error.length > 0) return true
  return false
}

const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}

const DRAFT_WRITE: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
}

const CONFIG_WRITE: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
}

const CONFIG_HOW_TO_APPROVE =
  'Review the decision_card summary, risk, and plan_hash. Re-invoke with dry_run=false, confirm=true, matching expected_revision and plan_hash, and CMS_MCP_ALLOW_WRITES=1 enabled in the MCP server/CLI environment to apply this repository config.'

const CONFIG_WRITES_DISABLED_MESSAGE =
  'Config writes are disabled. Set CMS_MCP_ALLOW_WRITES=1 after human approval to execute this Decision Card.'

function resolveTargetRepoRoot(ctx: CmsToolContext, explicitRoot?: string): string {
  const defaultRoot = resolve(
    ctx.repoRoot ??
      (basename(ctx.contentRoot) === 'content' ? dirname(ctx.contentRoot) : ctx.contentRoot)
  )
  if (!explicitRoot || explicitRoot === '.') return defaultRoot
  if (
    explicitRoot.startsWith('/') ||
    explicitRoot.includes('\\') ||
    explicitRoot.includes('\0') ||
    /^[A-Za-z]:/.test(explicitRoot) ||
    hasControlChar(explicitRoot) ||
    hasLoneSurrogate(explicitRoot)
  ) {
    throw new ContentConfigError(
      'PATH_TRAVERSAL_FORBIDDEN',
      `Tool argument root "${explicitRoot}" must be a clean relative subdirectory inside the configured repository root.`,
      'root'
    )
  }
  const segments = explicitRoot.split('/')
  if (segments.some((s) => s === '' || s === '.' || s === '..' || FORBIDDEN_OBJECT_KEYS.has(s))) {
    throw new ContentConfigError(
      'PATH_TRAVERSAL_FORBIDDEN',
      `Tool argument root "${explicitRoot}" must not contain ".", "..", empty, or forbidden segments.`,
      'root'
    )
  }

  // Verify defaultRoot itself is a real directory, then walk each segment via lstatSync.
  let baseStat: ReturnType<typeof lstatSync>
  try {
    baseStat = lstatSync(defaultRoot)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    throw new ContentConfigError(
      code === 'ENOENT' ? 'FILE_NOT_FOUND' : 'PATH_TRAVERSAL_FORBIDDEN',
      `Configured repository root is not accessible (${code ?? 'IO_ERROR'}).`,
      'root'
    )
  }
  if (baseStat.isSymbolicLink()) {
    throw new ContentConfigError(
      'SYMLINK_FORBIDDEN',
      'Configured repository root must not be a symbolic link.',
      'root'
    )
  }
  if (!baseStat.isDirectory()) {
    throw new ContentConfigError(
      'UNSUPPORTED_FILE_TYPE',
      'Configured repository root must be a directory.',
      'root'
    )
  }

  let cursor = defaultRoot
  for (const seg of segments) {
    cursor = join(cursor, seg)
    let st: ReturnType<typeof lstatSync>
    try {
      st = lstatSync(cursor)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      throw new ContentConfigError(
        code === 'ENOENT' ? 'FILE_NOT_FOUND' : 'PATH_TRAVERSAL_FORBIDDEN',
        `Target subdirectory "${explicitRoot}" is not accessible (${code ?? 'IO_ERROR'}).`,
        'root'
      )
    }
    if (st.isSymbolicLink()) {
      throw new ContentConfigError(
        'SYMLINK_FORBIDDEN',
        `Symbolic link detected along root "${explicitRoot}" (symlinks are forbidden).`,
        'root'
      )
    }
    if (!st.isDirectory()) {
      throw new ContentConfigError(
        'UNSUPPORTED_FILE_TYPE',
        `Target root "${explicitRoot}" must be a directory.`,
        'root'
      )
    }
  }

  const resolvedTarget = resolve(defaultRoot, explicitRoot)
  if (resolvedTarget !== defaultRoot && !resolvedTarget.startsWith(`${defaultRoot}${sep}`)) {
    throw new ContentConfigError(
      'PATH_TRAVERSAL_FORBIDDEN',
      `Target root "${explicitRoot}" escapes the configured repository root.`,
      'root'
    )
  }
  return resolvedTarget
}

function buildConfigApplyDecisionCard(
  receipt: ContentConfigApplyReceipt,
  ctx: CmsToolContext,
  targetRoot: string,
  prune: boolean
) {
  const cardRisk =
    receipt.risk.level === 'high'
      ? 'high'
      : receipt.risk.level === 'medium'
        ? 'medium'
        : 'low'
  return buildDecisionCard({
    action: 'cms_config_apply',
    title: `Apply Archway Content Config v1 (${receipt.plan_hash.slice(0, 19)}…)`,
    summary:
      `Apply archway.content.config.v1 (create=${receipt.summary.create}, update=${receipt.summary.update}, delete=${receipt.summary.delete}, unchanged=${receipt.summary.unchanged}, risk=${receipt.risk.level}). ` +
      'Updates local repository JSON files only; external host sync is never triggered implicitly.',
    risk: cardRisk,
    provider: ctx.provider,
    content_root: targetRoot,
    impact: {
      plan_hash: receipt.plan_hash,
      before_revision: receipt.before_revision,
      after_revision: receipt.after_revision,
      prune,
      summary: receipt.summary,
      risk: receipt.risk,
      unmanaged: receipt.unmanaged,
      external_host_sync: 'none',
    },
    preview: {
      operations: receipt.operations,
    },
    payload: {
      expected_revision: receipt.before_revision,
      plan_hash: receipt.plan_hash,
      prune,
      dry_run: false,
    },
    how_to_approve: CONFIG_HOW_TO_APPROVE,
  })
}

function readGitHubAppConfigFromSuppliedEnv(
  env: Record<string, string | undefined>,
  apiBaseUrl: string
): GitHubAppConfig | null {
  const appId = env.GITHUB_APP_ID?.trim()
  const rawKey = env.GITHUB_APP_PRIVATE_KEY?.trim()
  const installationId = env.GITHUB_APP_INSTALLATION_ID?.trim()
  if (!appId || !rawKey || !installationId) return null
  return {
    appId,
    privateKey: rawKey.includes('\\n') ? rawKey.replace(/\\n/g, '\n') : rawKey,
    installationId,
    apiBaseUrl,
  }
}

export function resolveGitHubConfigFromEnv(
  env: Record<string, string | undefined>
): Required<GitHubContentWriterConfig> {
  const repo = env.GITHUB_CONTENT_REPO?.trim() ?? ''
  const token = env.GITHUB_CONTENT_TOKEN?.trim() ?? ''
  const apiBaseUrl = env.GITHUB_CONTENT_API_BASE_URL?.trim() || 'https://api.github.com'
  const appConfig = readGitHubAppConfigFromSuppliedEnv(env, apiBaseUrl)

  if (!repo) {
    throw new ContentApiError(
      'UNSUPPORTED_CONFIGURATION',
      'GitHub content API requires GITHUB_CONTENT_REPO.'
    )
  }
  if (!token && !appConfig) {
    throw new ContentApiError(
      'UNSUPPORTED_CONFIGURATION',
      'GitHub content API requires GITHUB_CONTENT_TOKEN or a configured GitHub App (GITHUB_APP_*).'
    )
  }

  const rawMode = env.GITHUB_CONTENT_MODE?.trim() || 'direct'
  if (rawMode !== 'direct' && rawMode !== 'pull-request') {
    throw new ContentApiError(
      'UNSUPPORTED_CONFIGURATION',
      `Invalid GITHUB_CONTENT_MODE "${rawMode}": expected "direct" or "pull-request".`
    )
  }

  return {
    repo,
    token,
    branch: env.GITHUB_CONTENT_BRANCH?.trim() || 'content',
    // Preserve explicit empty string `""` (repository root), matching cms-core's `?? 'content'`.
    basePath:
      env.GITHUB_CONTENT_BASE_PATH !== undefined ? env.GITHUB_CONTENT_BASE_PATH.trim() : 'content',
    apiBaseUrl,
    mode: rawMode,
    branchPrefix: env.GITHUB_CONTENT_BRANCH_PREFIX?.trim() || 'content',
    deployBranch: env.GITHUB_DEPLOY_BRANCH?.trim() || '',
  }
}

async function resolveEffectiveGitHubConfig(
  ctx: CmsToolContext
): Promise<Required<GitHubContentWriterConfig> | undefined> {
  if (ctx.provider !== 'github') return undefined
  const base: Required<GitHubContentWriterConfig> = ctx.github
    ? { ...ctx.github }
    : resolveGitHubConfigFromEnv(ctx.env)

  const appConfig = readGitHubAppConfigFromSuppliedEnv(ctx.env, base.apiBaseUrl)
  if (appConfig) {
    try {
      const minted = await resolveInstallationToken(appConfig, {
        fetchImpl: ctx.fetchImpl,
        now: ctx.now ? () => ctx.now!().getTime() : undefined,
      })
      base.token = minted
    } catch (error) {
      if (error instanceof GitHubAppTokenError) {
        const suffix = error.status !== undefined ? ` (${error.status})` : ''
        throw new ContentApiError(
          error.status !== undefined && error.status >= 500
            ? 'GITHUB_UNAVAILABLE'
            : 'GITHUB_AUTH_FAILED',
          `Could not mint a GitHub App installation token${suffix}; check GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, and GITHUB_APP_PRIVATE_KEY.`
        )
      }
      throw error
    }
  }

  return base
}

async function makeReader(ctx: CmsToolContext) {
  const github = await resolveEffectiveGitHubConfig(ctx)
  return createContentReader({
    contentRoot: ctx.contentRoot,
    provider: ctx.provider,
    fetchImpl: ctx.fetchImpl,
    github,
    contentTypes: ctx.contentTypes,
  })
}

async function makeService(ctx: CmsToolContext) {
  const github = await resolveEffectiveGitHubConfig(ctx)
  return createContentApiService({
    contentRoot: ctx.contentRoot,
    provider: ctx.provider,
    fetchImpl: ctx.fetchImpl,
    github,
    contentTypes: ctx.contentTypes,
  })
}

function nowOf(ctx: CmsToolContext): Date {
  return ctx.now ? ctx.now() : new Date()
}

function todayIsoDay(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`
}

function summarizeFindings(findings: readonly LintFinding[]) {
  let errors = 0
  let warnings = 0
  let infos = 0
  for (const f of findings) {
    if (f.level === 'error') errors += 1
    else if (f.level === 'warn') warnings += 1
    else infos += 1
  }
  return { errors, warnings, infos }
}

async function runDraftLint(
  ctx: CmsToolContext,
  input: {
    collection: string
    title: string
    description: string
    body: string
    date?: string
    permalink?: string
    tags?: string[]
    heroImage?: string
    heroImageAlt?: string
    faq?: { q?: string; a?: string }[]
    checkCorpus: boolean
    dedupeThreshold: number
    excludeSlug?: string
  }
) {
  const descriptor = resolveContentType(ctx.contentTypes, input.collection)
  const mdx = validateMdx(input.body)
  const now = nowOf(ctx)

  const publishedSlugs = new Set<string>()
  const publishedPaths = new Set<string>()
  const scheduled = new Map<string, string>()
  const corpus: CorpusDoc[] = []
  const documentRoutePrefixes = [
    ...new Set(ctx.contentTypes.map((t) => t.routeBase).filter((r) => r.length > 0)),
  ]

  if (input.checkCorpus) {
    const reader = await makeReader(ctx)
    const lists = await Promise.all(
      ctx.contentTypes.map(async (t) => ({
        type: t,
        docs: await reader.listDocuments(t.name),
      }))
    )
    for (const { type, docs } of lists) {
      for (const d of docs) {
        if (d.draft) continue
        publishedPaths.add(d.permalink)
        if (type.name === 'posts') publishedSlugs.add(d.slug)
        if (d.date && !isSameOrBeforeToday(d.date, now)) {
          scheduled.set(d.permalink, revealDay(d.date))
        }
        if (type.name === input.collection && d.slug !== input.excludeSlug) {
          corpus.push({ slug: d.slug, title: d.title, body: d.body })
        }
      }
    }
  }

  const lint = lintDraft({
    body: input.body,
    frontmatter: {
      title: input.title,
      description: input.description,
      tags: input.tags,
      heroImage: input.heroImage,
      heroImageAlt: input.heroImageAlt,
      faq: input.faq,
    },
    publishedSlugs,
    // Explicitly pass `publishedPaths` + `documentRoutePrefixes: []` when corpus checking
    // is disabled so cms-core does not fall back to its legacy `/blog/<slug>` check against
    // an empty `publishedSlugs` set.
    publishedPaths: input.checkCorpus ? publishedPaths : new Set<string>(),
    documentRoutePrefixes: input.checkCorpus ? documentRoutePrefixes : [],
    ...(input.checkCorpus ? { scheduled } : {}),
    scheduledSource: { permalink: input.permalink, date: input.date },
    descriptionMaxLength: descriptionMaxForBase(descriptor.base),
    titleMaxLength: DEFAULT_TITLE_MAX,
    faqDeclared: baseDeclaresFaq(descriptor.base),
  })

  const findings: LintFinding[] = [...lint.findings]
  if (!mdx.ok) {
    for (const err of mdx.errors ?? ['Invalid MDX syntax']) {
      findings.unshift({
        level: 'error',
        code: 'invalid-mdx',
        message: `MDX syntax error: ${err}`,
      })
    }
  }

  const dedupe = input.checkCorpus
    ? dedupeSignal({ title: input.title, body: input.body }, corpus)
    : { topSlug: null, score: 0 }

  if (dedupe.topSlug && dedupe.score >= input.dedupeThreshold) {
    findings.push({
      level: 'warn',
      code: 'lexical-duplicate',
      message: `High lexical overlap with ${input.collection}/${dedupe.topSlug} (${dedupe.score.toFixed(2)}) — confirm this is not a duplicate`,
    })
  }

  const summary = summarizeFindings(findings)
  return {
    ok: mdx.ok && lint.ok,
    collection: input.collection,
    mdx,
    findings,
    summary,
    dedupe: {
      topSlug: dedupe.topSlug,
      score: Number(dedupe.score.toFixed(4)),
      threshold: input.dedupeThreshold,
    },
  }
}

function readGroupField(doc: ContentDocumentDetail, groupBy: string): string | undefined {
  const fromFields = Object.hasOwn(doc.fields, groupBy) ? doc.fields[groupBy] : undefined
  if (typeof fromFields === 'string' && fromFields.trim()) return fromFields
  if (groupBy === 'category' && typeof doc.category === 'string' && doc.category.trim()) {
    return doc.category
  }
  return undefined
}

const FORBIDDEN_DRAFT_MSG =
  'agents cannot set draft — all MCP/CLI writes force draft: true; publishing is human-gated'

const HERO_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    src: { type: 'string', description: 'Image URL or path.' },
    key: { type: 'string', description: 'Provider-specific asset key.' },
    alt: { type: 'string', description: 'Required non-empty alt text.' },
    width: { type: 'integer', minimum: 1 },
    height: { type: 'integer', minimum: 1 },
    provider: { type: 'string', enum: [...HERO_PROVIDERS] },
  },
}

const FAQ_JSON_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['q', 'a'],
    properties: {
      q: { type: 'string' },
      a: { type: 'string' },
    },
  },
}

export function createCmsTools(): Map<string, CmsToolDefinition<any>> {
  const list: CmsToolDefinition<any>[] = [
    // 1. cms_list_types
    {
      name: 'cms_list_types',
      description:
        'List active validated content types (built-in posts/pages plus any configured custom types) with dirs, routeBases, bases, and surfaces.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments: expected object'] }
        const issues: string[] = []
        rejectUnknownKeys(raw, new Set(), issues)
        return issues.length ? { ok: false, issues } : { ok: true, data: {} }
      },
      async execute(_args, ctx) {
        return {
          provider: ctx.provider,
          contentTypes: ctx.contentTypes.map((t) => ({
            name: t.name,
            label: t.label,
            dir: t.dir,
            routeBase: t.routeBase,
            base: typeof t.base === 'string' ? t.base : 'raw',
            surfaces: t.surfaces,
            ...(t.studio ? { studio: t.studio } : {}),
          })),
        }
      },
    },

    // 2. cms_list_documents
    {
      name: 'cms_list_documents',
      description:
        'List documents in a registered content collection with optional status (draft|scheduled|published), substring query, and limit filters.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['collection'],
        properties: {
          collection: { type: 'string', description: 'Content type name, e.g. "posts" or "pages".' },
          status: { type: 'string', enum: ['draft', 'scheduled', 'published'] },
          query: { type: 'string', description: 'Case-insensitive substring filter over title, description, slug, and contentKey.' },
          limit: { type: 'integer', minimum: 1, maximum: 500 },
        },
      },
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments: expected object'] }
        const issues: string[] = []
        rejectUnknownKeys(raw, new Set(['collection', 'status', 'query', 'limit']), issues)
        const collection = reqString(raw, 'collection', issues)
        const status = optEnum(raw, 'status', ['draft', 'scheduled', 'published'] as const, issues)
        const query = optString(raw, 'query', issues, { allowEmpty: true })
        const limit = optNumber(raw, 'limit', issues, { integer: true, min: 1, max: 500 })
        return issues.length
          ? { ok: false, issues }
          : { ok: true, data: { collection, status, query, limit } }
      },
      async execute(
        args: { collection: string; status?: 'draft' | 'scheduled' | 'published'; query?: string; limit?: number },
        ctx
      ) {
        resolveContentType(ctx.contentTypes, args.collection)
        const reader = await makeReader(ctx)
        const now = nowOf(ctx)
        const docs = await reader.listDocuments(args.collection)
        let rows = docs.map((d) => ({
          slug: d.slug,
          title: d.title,
          description: d.description,
          status: getStudioStatus({ draft: d.draft, date: d.date }, now),
          draft: d.draft,
          permalink: d.permalink,
          ...(d.date ? { date: d.date } : {}),
          ...(d.contentKey ? { contentKey: d.contentKey } : {}),
          ...(d.workflow?.agent ? { agent: d.workflow.agent } : {}),
        }))
        if (args.status) rows = rows.filter((r) => r.status === args.status)
        if (args.query && args.query.trim()) {
          const needle = args.query.trim().toLowerCase()
          rows = rows.filter((r) =>
            [r.title, r.description, r.slug, r.contentKey ?? ''].join(' ').toLowerCase().includes(needle)
          )
        }
        const total = rows.length
        const sliced = args.limit ? rows.slice(0, args.limit) : rows
        return {
          collection: args.collection,
          total,
          returned: sliced.length,
          documents: sliced,
        }
      },
    },

    // 3. cms_get_document
    {
      name: 'cms_get_document',
      description:
        'Fetch full document frontmatter, MDX body, studio status, and workflow metadata by slug or contentKey.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['collection'],
        properties: {
          collection: { type: 'string', description: 'Content type name.' },
          slug: { type: 'string', description: 'Document slug (provide slug or contentKey).' },
          contentKey: { type: 'string', description: 'Workflow contentKey (provide slug or contentKey).' },
        },
      },
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments: expected object'] }
        const issues: string[] = []
        rejectUnknownKeys(raw, new Set(['collection', 'slug', 'contentKey']), issues)
        const collection = reqString(raw, 'collection', issues)
        const slug = optString(raw, 'slug', issues)
        const contentKey = optString(raw, 'contentKey', issues)
        if (!slug && !contentKey) {
          issues.push('slug/contentKey: provide at least one of slug or contentKey')
        }
        return issues.length
          ? { ok: false, issues }
          : { ok: true, data: { collection, slug, contentKey } }
      },
      async execute(args: { collection: string; slug?: string; contentKey?: string }, ctx) {
        resolveContentType(ctx.contentTypes, args.collection)
        const reader = await makeReader(ctx)
        const doc = args.slug
          ? await reader.getDocumentBySlug(args.collection, args.slug)
          : await reader.getDocumentByContentKey(args.collection, args.contentKey!)
        if (!doc) {
          return {
            status: 'not_found',
            message: `Document not found in "${args.collection}" for ${args.slug ? `slug "${args.slug}"` : `contentKey "${args.contentKey}"`}.`,
          }
        }
        const status = getStudioStatus({ draft: doc.draft, date: doc.date }, nowOf(ctx))
        return {
          collection: args.collection,
          status,
          document: {
            slug: doc.slug,
            title: doc.title,
            description: doc.description,
            draft: doc.draft,
            permalink: doc.permalink,
            ...(doc.date ? { date: doc.date } : {}),
            ...(doc.updatedAt ? { updatedAt: doc.updatedAt } : {}),
            ...(doc.contentKey ? { contentKey: doc.contentKey } : {}),
            ...(doc.author ? { author: doc.author } : {}),
            ...(doc.category ? { category: doc.category } : {}),
            ...(doc.tags ? { tags: doc.tags } : {}),
            ...(doc.featured !== undefined ? { featured: doc.featured } : {}),
            ...(doc.navLabel ? { navLabel: doc.navLabel } : {}),
            ...(doc.showInNavigation !== undefined ? { showInNavigation: doc.showInNavigation } : {}),
            ...(doc.order !== undefined ? { order: doc.order } : {}),
            ...(doc.hero ? { hero: doc.hero } : {}),
            ...(doc.faq ? { faq: doc.faq } : {}),
            fields: doc.fields,
            ...(doc.workflow ? { workflow: doc.workflow } : {}),
            ...(doc.storedPath ? { storedPath: doc.storedPath } : {}),
            ...(doc.storedVersion ? { storedVersion: doc.storedVersion } : {}),
            body: doc.body,
          },
        }
      },
    },

    // 4. cms_search
    {
      name: 'cms_search',
      description:
        'Run pure static search across one or more collections. Respects draft & future-date publish gates by default; set includeDrafts=true for editorial grounding.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['query'],
        properties: {
          query: { type: 'string', description: 'Search query (AND-of-terms substring match).' },
          collections: { type: 'array', items: { type: 'string' }, description: 'Optional subset of content type names.' },
          includeDrafts: { type: 'boolean', description: 'Include drafts and scheduled documents (default false).' },
          maxPerGroup: { type: 'integer', minimum: 1, maximum: 50, description: 'Max matches returned per collection (default 6).' },
        },
      },
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments: expected object'] }
        const issues: string[] = []
        rejectUnknownKeys(raw, new Set(['query', 'collections', 'includeDrafts', 'maxPerGroup']), issues)
        const query = reqString(raw, 'query', issues)
        const collections = optStringArray(raw, 'collections', issues)
        const includeDrafts = optBoolean(raw, 'includeDrafts', issues) ?? false
        const maxPerGroup = optNumber(raw, 'maxPerGroup', issues, { integer: true, min: 1, max: 50 }) ?? 6
        return issues.length
          ? { ok: false, issues }
          : { ok: true, data: { query, collections, includeDrafts, maxPerGroup } }
      },
      async execute(
        args: { query: string; collections?: string[]; includeDrafts: boolean; maxPerGroup: number },
        ctx
      ) {
        const selected = args.collections?.length
          ? args.collections.map((c) => resolveContentType(ctx.contentTypes, c))
          : [...ctx.contentTypes]
        const reader = await makeReader(ctx)
        const now = nowOf(ctx)
        const sources: Record<string, SearchRawItem[]> = {}
        const labels: Record<string, string> = {}
        const statusById = new Map<string, { draft: boolean; status: string }>()
        const order = selected.map((t) => t.name)

        await Promise.all(
          selected.map(async (t) => {
            labels[t.name] = t.label
            const docs = await reader.listDocuments(t.name)
            sources[t.name] = docs.map((d) => {
              const id = `${t.name}:${d.slug}`
              statusById.set(id, {
                draft: d.draft,
                status: getStudioStatus({ draft: d.draft, date: d.date }, now),
              })
              return {
                slug: d.slug,
                title: d.title,
                description: d.description,
                draft: args.includeDrafts ? false : d.draft,
                permalink: d.permalink,
                body: d.body,
                date: args.includeDrafts ? undefined : d.date,
              }
            })
          })
        )

        const index = buildIndex(sources, { order, labels, now })
        const matches = searchDocs(index, args.query)
        const grouped = groupMatches(matches, { order, labels, maxPerGroup: args.maxPerGroup })

        return {
          query: args.query,
          includeDrafts: args.includeDrafts,
          indexedCount: index.length,
          totalMatches: matches.length,
          groups: grouped.map((g) => ({
            group: g.group,
            groupLabel: g.groupLabel,
            matches: g.matches.map((m) => {
              const meta = statusById.get(m.doc.id)
              return {
                slug: m.doc.slug,
                title: m.doc.title,
                url: m.doc.url,
                field: m.field,
                score: m.score,
                snippet: m.snippet.map((p) => p.text).join(''),
                ...(meta ? { draft: meta.draft, status: meta.status } : {}),
              }
            }),
          })),
        }
      },
    },

    // 5. cms_build_docs_nav
    {
      name: 'cms_build_docs_nav',
      description:
        'Build a flat two-level documentation/help sidebar navigation tree and report any category slug collisions.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['collection'],
        properties: {
          collection: { type: 'string', description: 'Collection name (e.g. "docs", "kb", "pages").' },
          groupBy: { type: 'string', description: 'Frontmatter field to group by (default: type studio.groupBy or "section").' },
          routeBase: { type: 'string', description: 'URL prefix without trailing slash (default: type routeBase).' },
          groupOrder: { type: 'string', enum: ['first-seen', 'min-order'] },
        },
      },
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments: expected object'] }
        const issues: string[] = []
        rejectUnknownKeys(raw, new Set(['collection', 'groupBy', 'routeBase', 'groupOrder']), issues)
        const collection = reqString(raw, 'collection', issues)
        const groupBy = optString(raw, 'groupBy', issues)
        const routeBase = optString(raw, 'routeBase', issues, { allowEmpty: true })
        const groupOrder = optEnum(raw, 'groupOrder', ['first-seen', 'min-order'] as const, issues) ?? 'first-seen'
        return issues.length
          ? { ok: false, issues }
          : { ok: true, data: { collection, groupBy, routeBase, groupOrder } }
      },
      async execute(
        args: { collection: string; groupBy?: string; routeBase?: string; groupOrder: 'first-seen' | 'min-order' },
        ctx
      ) {
        const descriptor = resolveContentType(ctx.contentTypes, args.collection)
        const groupBy = args.groupBy ?? descriptor.studio?.groupBy ?? 'section'
        const routeBase = (args.routeBase ?? descriptor.routeBase).replace(/\/+$/, '')
        const reader = await makeReader(ctx)
        const docs = await reader.listDocuments(args.collection)
        const entries = docs.map((d) => ({
          slug: d.slug,
          title: d.title,
          navLabel: d.navLabel,
          order: d.order,
          draft: d.draft,
          showInNavigation: d.showInNavigation,
          section: readGroupField(d, groupBy),
        }))
        const groups = buildNav(entries, {
          routeBase,
          groupBy: 'section',
          groupOrder: args.groupOrder,
        })
        const clash = findCategorySlugClash(groups)
        const totalItems = groups.reduce((acc, g) => acc + g.items.length, 0)
        return {
          collection: args.collection,
          groupBy,
          routeBase,
          groupOrder: args.groupOrder,
          clash,
          totalItems,
          groups,
        }
      },
    },

    // 6. cms_build_llms_txt
    {
      name: 'cms_build_llms_txt',
      description:
        'Generate deterministic /llms.txt (and optional /llms-full.txt) answer-engine indexes from published collections.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['site'],
        properties: {
          site: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'description', 'url'],
            properties: {
              name: { type: 'string' },
              description: { type: 'string' },
              url: { type: 'string' },
            },
          },
          collections: { type: 'array', items: { type: 'string' } },
          twinPrefix: { type: 'string', description: 'Optional markdown-twin prefix (e.g. "/md").' },
          includeFull: { type: 'boolean', description: 'Also return llmsFullTxt with raw MDX bodies (default false).' },
          includeDrafts: { type: 'boolean', description: 'Include drafts and scheduled docs (default false).' },
        },
      },
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments: expected object'] }
        const issues: string[] = []
        rejectUnknownKeys(
          raw,
          new Set(['site', 'collections', 'twinPrefix', 'includeFull', 'includeDrafts']),
          issues
        )
        let site = { name: '', description: '', url: '' }
        if (!isPlainObject(raw.site)) {
          issues.push('site: expected { name, description, url } object')
        } else {
          const sub: string[] = []
          rejectUnknownKeys(raw.site, new Set(['name', 'description', 'url']), sub)
          const name = reqString(raw.site, 'name', sub)
          const description = reqString(raw.site, 'description', sub)
          const url = reqString(raw.site, 'url', sub)
          for (const s of sub) issues.push(`site.${s}`)
          site = { name, description, url: url.replace(/\/+$/, '') }
        }
        const collections = optStringArray(raw, 'collections', issues)
        const twinPrefix = optString(raw, 'twinPrefix', issues)
        const includeFull = optBoolean(raw, 'includeFull', issues) ?? false
        const includeDrafts = optBoolean(raw, 'includeDrafts', issues) ?? false
        return issues.length
          ? { ok: false, issues }
          : { ok: true, data: { site, collections, twinPrefix, includeFull, includeDrafts } }
      },
      async execute(
        args: {
          site: { name: string; description: string; url: string }
          collections?: string[]
          twinPrefix?: string
          includeFull: boolean
          includeDrafts: boolean
        },
        ctx
      ) {
        const selected = args.collections?.length
          ? args.collections.map((c) => resolveContentType(ctx.contentTypes, c))
          : ctx.contentTypes.some((t) => t.surfaces.llms)
            ? ctx.contentTypes.filter((t) => t.surfaces.llms)
            : [...ctx.contentTypes]

        const reader = await makeReader(ctx)
        const now = nowOf(ctx)
        const llmsDocs: LlmsDoc[] = []
        const headings: Record<string, string> = {}
        const baseByName = new Map<string, unknown>()
        const order = selected.map((t) => t.name)

        for (const t of selected) {
          headings[t.name] = t.label
          baseByName.set(t.name, t.base)
          const docs = await reader.listDocuments(t.name)
          for (const d of docs) {
            if (!args.includeDrafts) {
              if (d.draft) continue
              if (d.date && !isSameOrBeforeToday(d.date, now)) continue
            }
            llmsDocs.push({
              collection: t.name,
              title: d.title,
              description: d.description,
              category: d.category,
              permalink: d.permalink,
              date: d.date,
              dateModified: d.updatedAt,
              body: d.body,
            })
          }
        }

        const cleanTwin = args.twinPrefix ? args.twinPrefix.replace(/\/+$/, '') : undefined
        const llmsTxt = buildLlmsIndex(llmsDocs, args.site, {
          order,
          headings,
          ...(cleanTwin ? { twinHref: (p) => `${cleanTwin}${p}` } : {}),
          sortPolicy: (surface) => (baseByName.get(surface) === 'article' ? 'newest-first' : 'authored'),
        })

        return {
          site: args.site,
          collections: order,
          documentCount: llmsDocs.length,
          llmsTxt,
          ...(args.includeFull ? { llmsFullTxt: buildLlmsFull(llmsDocs, args.site) } : {}),
        }
      },
    },

    // 7. cms_lint_draft
    {
      name: 'cms_lint_draft',
      description:
        'Run deterministic quality & publish-gate checks on candidate MDX content: MDX syntax, broken internal links, scheduled-link warnings, schema bounds, FAQ rules, hero alt text, anti-slop copy checks, and lexical dedup.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'description', 'body'],
        properties: {
          collection: { type: 'string', description: 'Content type name (default "posts").' },
          title: { type: 'string' },
          description: { type: 'string' },
          body: { type: 'string' },
          date: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          heroImage: { type: 'string' },
          heroImageAlt: { type: 'string' },
          faq: FAQ_JSON_SCHEMA,
          checkCorpus: { type: 'boolean', description: 'Check links and lexical dedup against corpus (default true).' },
          dedupeThreshold: { type: 'number', minimum: 0, maximum: 1, description: 'Cosine threshold for duplicate warning (default 0.55).' },
        },
      },
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments: expected object'] }
        const issues: string[] = []
        rejectUnknownKeys(
          raw,
          new Set([
            'collection',
            'title',
            'description',
            'body',
            'date',
            'tags',
            'heroImage',
            'heroImageAlt',
            'faq',
            'checkCorpus',
            'dedupeThreshold',
          ]),
          issues
        )
        const collection = optString(raw, 'collection', issues) ?? 'posts'
        const title = reqString(raw, 'title', issues, { allowEmpty: true })
        const description = reqString(raw, 'description', issues, { allowEmpty: true })
        const body = reqString(raw, 'body', issues, { allowEmpty: true })
        const date = optString(raw, 'date', issues)
        const tags = optStringArray(raw, 'tags', issues)
        const heroImage = optString(raw, 'heroImage', issues)
        const heroImageAlt = optString(raw, 'heroImageAlt', issues, { allowEmpty: true })
        const faq = optFaqArray(raw, 'faq', issues)
        const checkCorpus = optBoolean(raw, 'checkCorpus', issues) ?? true
        const dedupeThreshold = optNumber(raw, 'dedupeThreshold', issues, { min: 0, max: 1 }) ?? 0.55
        return issues.length
          ? { ok: false, issues }
          : {
              ok: true,
              data: {
                collection,
                title,
                description,
                body,
                date,
                tags,
                heroImage,
                heroImageAlt,
                faq,
                checkCorpus,
                dedupeThreshold,
              },
            }
      },
      async execute(args, ctx) {
        return runDraftLint(ctx, args)
      },
    },

    // 8. cms_parse_mdx_blocks
    {
      name: 'cms_parse_mdx_blocks',
      description:
        'Validate and parse MDX source into lossless VBlock[] using @archwayai/mdx-blocks (preserving custom JSX, GFM tables, and expressions byte-exact as rawMdx).',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['mdx'],
        properties: {
          mdx: { type: 'string', description: 'MDX body text (without frontmatter).' },
        },
      },
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments: expected object'] }
        const issues: string[] = []
        rejectUnknownKeys(raw, new Set(['mdx']), issues)
        const mdx = reqString(raw, 'mdx', issues, { allowEmpty: true })
        return issues.length ? { ok: false, issues } : { ok: true, data: { mdx } }
      },
      async execute(args: { mdx: string }) {
        const valid = validateMdx(args.mdx)
        if (!valid.ok) {
          return { ok: false, errors: valid.errors ?? ['Invalid MDX syntax'] }
        }
        const blocks = parseMdxToBlocks(args.mdx)
        const rawMdxCount = blocks.filter((b) => b.kind === 'rawMdx').length
        return {
          ok: true,
          blockCount: blocks.length,
          rawMdxCount,
          blocks,
        }
      },
    },

    // 9. cms_serialize_mdx_blocks
    {
      name: 'cms_serialize_mdx_blocks',
      description:
        'Validate and serialize structured VBlock[] back to canonical MDX source via @archwayai/mdx-blocks.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['blocks'],
        properties: {
          blocks: {
            type: 'array',
            description: 'Ordered list of VBlock objects.',
            items: { type: 'object' },
          },
        },
      },
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments: expected object'] }
        const issues: string[] = []
        rejectUnknownKeys(raw, new Set(['blocks']), issues)
        const blocks = validateVBlocks(raw.blocks, issues)
        return issues.length ? { ok: false, issues } : { ok: true, data: { blocks } }
      },
      async execute(args: { blocks: VBlock[] }) {
        const mdx = blocksToMdx(args.blocks)
        return {
          ok: true,
          blockCount: args.blocks.length,
          mdx,
        }
      },
    },

    // 10. cms_create_draft (Draft-only, two-key Decision Card gated)
    {
      name: 'cms_create_draft',
      description:
        'Propose or create a NEW draft document (draft: true is ALWAYS forced; agents never publish). Returns a Decision Card with lint & dedup preview unless BOTH confirm=true and CMS_MCP_ALLOW_WRITES=1 are set.',
      annotations: DRAFT_WRITE,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['contentKey', 'title', 'description', 'body'],
        properties: {
          collection: { type: 'string', description: 'Registered content type (default "posts").' },
          contentKey: { type: 'string', description: 'Stable idempotency key for this draft.' },
          title: { type: 'string' },
          description: { type: 'string' },
          body: { type: 'string', description: 'MDX document body.' },
          slug: { type: 'string', description: 'Optional URL slug (derived from title if omitted).' },
          author: { type: 'string', description: 'Required for article-based content types (e.g. posts).' },
          date: { type: 'string', description: 'ISO date (YYYY-MM-DD); defaults to today for article types.' },
          category: { type: 'string', enum: [...POST_CATEGORIES] },
          tags: { type: 'array', items: { type: 'string' } },
          featured: { type: 'boolean' },
          hero: HERO_JSON_SCHEMA,
          faq: FAQ_JSON_SCHEMA,
          navLabel: { type: 'string' },
          showInNavigation: { type: 'boolean' },
          order: { type: 'number' },
          tool: { type: 'string', description: 'Workflow provenance tool name (default "archway-cms-mcp").' },
          workflowId: { type: 'string', description: 'Workflow identifier (default "mcp-draft").' },
          runId: { type: 'string', description: 'Run identifier (auto-generated if omitted).' },
          agent: { type: 'string', description: 'Optional agent identifier.' },
          confirm: { type: 'boolean', description: 'Set true ONLY after human approval of the Decision Card (also requires CMS_MCP_ALLOW_WRITES=1).' },
        },
      },
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments: expected object'] }
        const issues: string[] = []
        rejectUnknownKeys(
          raw,
          new Set([
            'collection',
            'contentKey',
            'title',
            'description',
            'body',
            'slug',
            'author',
            'date',
            'category',
            'tags',
            'featured',
            'hero',
            'faq',
            'navLabel',
            'showInNavigation',
            'order',
            'tool',
            'workflowId',
            'runId',
            'agent',
            'confirm',
          ]),
          issues,
          { draft: FORBIDDEN_DRAFT_MSG }
        )
        const collection = optString(raw, 'collection', issues) ?? 'posts'
        const contentKey = reqString(raw, 'contentKey', issues)
        const title = reqString(raw, 'title', issues)
        const description = reqString(raw, 'description', issues)
        const body = reqString(raw, 'body', issues)
        const slug = optString(raw, 'slug', issues)
        const author = optString(raw, 'author', issues)
        const date = optString(raw, 'date', issues)
        if (date !== undefined && !isParseableDate(date)) {
          issues.push(`date: invalid ISO date string ${JSON.stringify(date)}`)
        }
        const category = optCategory(raw, 'category', issues)
        const tags = optStringArray(raw, 'tags', issues)
        const featured = optBoolean(raw, 'featured', issues)
        const hero = optHeroInput(raw, 'hero', issues)
        const faq = optFaqArray(raw, 'faq', issues)
        const navLabel = optString(raw, 'navLabel', issues)
        const showInNavigation = optBoolean(raw, 'showInNavigation', issues)
        const order = optNumber(raw, 'order', issues)
        const tool = optString(raw, 'tool', issues)
        const workflowId = optString(raw, 'workflowId', issues)
        const runId = optString(raw, 'runId', issues)
        const agent = optString(raw, 'agent', issues)
        const confirm = optBoolean(raw, 'confirm', issues)
        return issues.length
          ? { ok: false, issues }
          : {
              ok: true,
              data: {
                collection,
                contentKey,
                title,
                description,
                body,
                slug,
                author,
                date,
                category,
                tags,
                featured,
                hero,
                faq,
                navLabel,
                showInNavigation,
                order,
                tool,
                workflowId,
                runId,
                agent,
                confirm,
              },
            }
      },
      async execute(args, ctx) {
        const descriptor = resolveContentType(ctx.contentTypes, args.collection)
        if (descriptor.studio?.createBlocked) {
          return {
            status: 'validation_error',
            message: `Cannot create "${args.collection}": ${descriptor.studio.createBlocked}`,
          }
        }
        const isArticle = descriptor.base === 'article'
        if (isArticle && !args.author) {
          return {
            status: 'validation_error',
            message: `author is required for article-based collection "${args.collection}".`,
          }
        }
        const slugErr = slugInputProblem(args.slug)
        if (slugErr) {
          return { status: 'validation_error', message: slugErr }
        }
        const mdx = validateMdx(args.body)
        if (!mdx.ok) {
          return { status: 'invalid_mdx', errors: mdx.errors ?? ['Invalid MDX syntax'] }
        }

        const effectiveDate = isArticle ? (args.date ?? todayIsoDay(nowOf(ctx))) : args.date
        const targetSlug = args.slug ? args.slug.trim() : generateSlug(args.title)
        const permalink = descriptor.routeBase ? `${descriptor.routeBase}/${targetSlug}` : `/${targetSlug}`

        const lint = await runDraftLint(ctx, {
          collection: args.collection,
          title: args.title,
          description: args.description,
          body: args.body,
          date: effectiveDate,
          permalink,
          tags: args.tags,
          heroImage: args.hero?.src ?? args.hero?.key,
          heroImageAlt: args.hero?.alt,
          faq: args.faq,
          checkCorpus: true,
          dedupeThreshold: 0.55,
        })

        const payload: ContentCreateDocumentInput = {
          contentKey: args.contentKey,
          tool: args.tool ?? 'archway-cms-mcp',
          workflowId: args.workflowId ?? 'mcp-draft',
          runId: args.runId ?? `run_${nowOf(ctx).getTime()}`,
          ...(args.agent ? { agent: args.agent } : {}),
          title: args.title,
          slug: targetSlug,
          description: args.description,
          body: args.body,
          ...(args.author ? { author: args.author } : {}),
          ...(args.category ? { category: args.category } : {}),
          ...(args.tags ? { tags: args.tags } : {}),
          ...(effectiveDate ? { date: effectiveDate } : {}),
          ...(args.featured !== undefined ? { featured: args.featured } : {}),
          ...(args.hero ? { hero: args.hero } : {}),
          ...(args.faq ? { faq: args.faq } : {}),
          ...(args.navLabel ? { navLabel: args.navLabel } : {}),
          ...(args.showInNavigation !== undefined ? { showInNavigation: args.showInNavigation } : {}),
          ...(args.order !== undefined ? { order: args.order } : {}),
        }

        const card = buildDecisionCard({
          action: 'cms_create_draft',
          title: `Create draft: ${args.title}`,
          summary: `Create a new DRAFT (${args.collection}/${targetSlug}) with draft: true forced. Publishing remains human-gated.`,
          risk: 'medium',
          provider: ctx.provider,
          content_root: ctx.contentRoot,
          impact: {
            collection: args.collection,
            slug: targetSlug,
            permalink,
            contentKey: args.contentKey,
            draft: true,
            publish: false,
          },
          preview: {
            mdx_valid: true,
            body_chars: args.body.length,
            lint_ok: lint.ok,
            lint_summary: lint.summary,
            findings: lint.findings,
            dedupe: lint.dedupe,
          },
          payload: { collection: args.collection, ...payload },
        })

        const gated = gateWrite(args.confirm, ctx.allowWrites, card)
        if (gated) return gated

        const service = await makeService(ctx)
        const result = await service.createDraft(args.collection, payload)
        return {
          status: 'written',
          action: result.action,
          collection: args.collection,
          slug: result.slug,
          permalink: result.permalink,
          contentKey: result.contentKey ?? args.contentKey,
          draft: true,
          lint: {
            ok: lint.ok,
            summary: lint.summary,
            findings: lint.findings,
          },
        }
      },
    },

    // 11. cms_update_draft (Draft-only, refuses published docs, two-key Decision Card gated)
    {
      name: 'cms_update_draft',
      description:
        'Propose or update an EXISTING draft document by contentKey (draft: true is ALWAYS forced; already-published documents are refused). Returns a Decision Card unless BOTH confirm=true and CMS_MCP_ALLOW_WRITES=1 are set.',
      annotations: DRAFT_WRITE,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['contentKey'],
        properties: {
          collection: { type: 'string', description: 'Registered content type (default "posts").' },
          contentKey: { type: 'string', description: 'Existing draft contentKey.' },
          title: { type: 'string' },
          description: { type: 'string' },
          body: { type: 'string' },
          author: { type: 'string' },
          date: { type: 'string' },
          category: { type: 'string', enum: [...POST_CATEGORIES] },
          tags: { type: 'array', items: { type: 'string' } },
          featured: { type: 'boolean' },
          hero: HERO_JSON_SCHEMA,
          faq: FAQ_JSON_SCHEMA,
          navLabel: { type: 'string' },
          showInNavigation: { type: 'boolean' },
          order: { type: 'number' },
          tool: { type: 'string' },
          workflowId: { type: 'string' },
          runId: { type: 'string' },
          agent: { type: 'string' },
          confirm: { type: 'boolean', description: 'Set true ONLY after human approval of the Decision Card (also requires CMS_MCP_ALLOW_WRITES=1).' },
        },
      },
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments: expected object'] }
        const issues: string[] = []
        rejectUnknownKeys(
          raw,
          new Set([
            'collection',
            'contentKey',
            'title',
            'description',
            'body',
            'author',
            'date',
            'category',
            'tags',
            'featured',
            'hero',
            'faq',
            'navLabel',
            'showInNavigation',
            'order',
            'tool',
            'workflowId',
            'runId',
            'agent',
            'confirm',
          ]),
          issues,
          { draft: FORBIDDEN_DRAFT_MSG }
        )
        const collection = optString(raw, 'collection', issues) ?? 'posts'
        const contentKey = reqString(raw, 'contentKey', issues)
        const title = optString(raw, 'title', issues)
        const description = optString(raw, 'description', issues)
        const body = optString(raw, 'body', issues)
        const author = optString(raw, 'author', issues)
        const date = optString(raw, 'date', issues)
        if (date !== undefined && !isParseableDate(date)) {
          issues.push(`date: invalid ISO date string ${JSON.stringify(date)}`)
        }
        const category = optCategory(raw, 'category', issues)
        const tags = optStringArray(raw, 'tags', issues)
        const featured = optBoolean(raw, 'featured', issues)
        const hero = optHeroInput(raw, 'hero', issues)
        const faq = optFaqArray(raw, 'faq', issues)
        const navLabel = optString(raw, 'navLabel', issues)
        const showInNavigation = optBoolean(raw, 'showInNavigation', issues)
        const order = optNumber(raw, 'order', issues)
        const tool = optString(raw, 'tool', issues)
        const workflowId = optString(raw, 'workflowId', issues)
        const runId = optString(raw, 'runId', issues)
        const agent = optString(raw, 'agent', issues)
        const confirm = optBoolean(raw, 'confirm', issues)
        return issues.length
          ? { ok: false, issues }
          : {
              ok: true,
              data: {
                collection,
                contentKey,
                title,
                description,
                body,
                author,
                date,
                category,
                tags,
                featured,
                hero,
                faq,
                navLabel,
                showInNavigation,
                order,
                tool,
                workflowId,
                runId,
                agent,
                confirm,
              },
            }
      },
      async execute(args, ctx) {
        const descriptor = resolveContentType(ctx.contentTypes, args.collection)
        const reader = await makeReader(ctx)
        const existing = await reader.getDocumentByContentKey(args.collection, args.contentKey)
        if (!existing) {
          return {
            status: 'not_found',
            message: `No document in "${args.collection}" found for contentKey "${args.contentKey}".`,
          }
        }
        if (!existing.draft) {
          return {
            status: 'published_conflict',
            message: `Document "${args.collection}/${existing.slug}" (contentKey "${args.contentKey}") is already published; agents can only update drafts.`,
          }
        }

        const isArticle = descriptor.base === 'article'
        const mergedTitle = args.title ?? existing.title
        const mergedDescription = args.description ?? existing.description
        const mergedBody = args.body ?? existing.body
        const mergedAuthor = args.author ?? existing.author
        const mergedDate = args.date ?? existing.date ?? (isArticle ? todayIsoDay(nowOf(ctx)) : undefined)
        const mergedCategory = args.category ?? existing.category
        const mergedTags = args.tags ?? existing.tags
        const mergedFeatured = args.featured ?? existing.featured
        const mergedHero = args.hero ?? existing.hero
        const mergedFaq = args.faq ?? existing.faq
        const mergedNavLabel = args.navLabel ?? existing.navLabel
        const mergedShowInNav = args.showInNavigation ?? existing.showInNavigation
        const mergedOrder = args.order ?? existing.order

        if (isArticle && !mergedAuthor) {
          return {
            status: 'validation_error',
            message: `author is required for article-based collection "${args.collection}".`,
          }
        }

        if (
          mergedHero &&
          (mergedHero.src?.trim() || mergedHero.key?.trim()) &&
          (!mergedHero.alt || !mergedHero.alt.trim())
        ) {
          return {
            status: 'validation_error',
            message:
              'hero.alt is required when hero.src or hero.key is set (supply hero with non-empty alt text to update this draft).',
          }
        }

        const mdx = validateMdx(mergedBody)
        if (!mdx.ok) {
          return { status: 'invalid_mdx', errors: mdx.errors ?? ['Invalid MDX syntax'] }
        }

        const lint = await runDraftLint(ctx, {
          collection: args.collection,
          title: mergedTitle,
          description: mergedDescription,
          body: mergedBody,
          date: mergedDate,
          permalink: existing.permalink,
          tags: mergedTags,
          heroImage: mergedHero?.src ?? mergedHero?.key,
          heroImageAlt: mergedHero?.alt,
          faq: mergedFaq,
          checkCorpus: true,
          dedupeThreshold: 0.55,
          excludeSlug: existing.slug,
        })

        const changedFields = (
          [
            'title',
            'description',
            'body',
            'author',
            'date',
            'category',
            'tags',
            'featured',
            'hero',
            'faq',
            'navLabel',
            'showInNavigation',
            'order',
          ] as const
        ).filter((k) => args[k] !== undefined)

        const payload: ContentCreateDocumentInput = {
          contentKey: args.contentKey,
          tool: args.tool ?? existing.workflow?.tool ?? 'archway-cms-mcp',
          workflowId: args.workflowId ?? existing.workflow?.workflowId ?? 'mcp-draft',
          runId: args.runId ?? `run_${nowOf(ctx).getTime()}`,
          ...(args.agent ?? existing.workflow?.agent ? { agent: args.agent ?? existing.workflow?.agent } : {}),
          title: mergedTitle,
          description: mergedDescription,
          body: mergedBody,
          ...(mergedAuthor ? { author: mergedAuthor } : {}),
          ...(mergedCategory ? { category: mergedCategory } : {}),
          ...(mergedTags ? { tags: mergedTags } : {}),
          ...(mergedDate ? { date: mergedDate } : {}),
          ...(mergedFeatured !== undefined ? { featured: mergedFeatured } : {}),
          ...(mergedHero ? { hero: mergedHero } : {}),
          ...(mergedFaq ? { faq: mergedFaq } : {}),
          ...(mergedNavLabel ? { navLabel: mergedNavLabel } : {}),
          ...(mergedShowInNav !== undefined ? { showInNavigation: mergedShowInNav } : {}),
          ...(mergedOrder !== undefined ? { order: mergedOrder } : {}),
        }

        const card = buildDecisionCard({
          action: 'cms_update_draft',
          title: `Update draft: ${mergedTitle}`,
          summary: `Update existing DRAFT (${args.collection}/${existing.slug}) with draft: true forced. Publishing remains human-gated.`,
          risk: 'medium',
          provider: ctx.provider,
          content_root: ctx.contentRoot,
          impact: {
            collection: args.collection,
            slug: existing.slug,
            permalink: existing.permalink,
            contentKey: args.contentKey,
            changedFields,
            draft: true,
            publish: false,
          },
          preview: {
            mdx_valid: true,
            body_chars: mergedBody.length,
            lint_ok: lint.ok,
            lint_summary: lint.summary,
            findings: lint.findings,
            dedupe: lint.dedupe,
          },
          payload: { collection: args.collection, ...payload },
        })

        const gated = gateWrite(args.confirm, ctx.allowWrites, card)
        if (gated) return gated

        const service = await makeService(ctx)
        const result = await service.updateDocument(args.collection, args.contentKey, payload)
        return {
          status: 'written',
          action: result.action,
          collection: args.collection,
          slug: result.slug,
          permalink: result.permalink,
          contentKey: result.contentKey,
          draft: true,
          lint: {
            ok: lint.ok,
            summary: lint.summary,
            findings: lint.findings,
          },
        }
      },
    },

    // 12. cms_config_export
    {
      name: 'cms_config_export',
      description:
        'Export effective repository-backed Archway Content configuration as canonical archway.content.config.v1 JSON with deterministic revision and content_sha256. Read-only. HTTP API and DB multi-tenant surfaces are N/A for this stateless Git-native toolkit.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          root: {
            type: 'string',
            description:
              'Optional relative subdirectory path strictly contained within the configured repository root.',
          },
        },
      },
      annotations: READ_ONLY,
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments must be an object'] }
        const issues: string[] = []
        rejectUnknownKeys(raw, new Set(['root']), issues)
        const root = optString(raw, 'root', issues)
        return issues.length ? { ok: false, issues } : { ok: true, data: { root } }
      },
      async execute(args: { root?: string }, ctx) {
        const targetRoot = resolveTargetRepoRoot(ctx, args.root)
        const exported = exportRepoConfigV1(targetRoot)
        return {
          ok: true,
          schema: exported.schema,
          schema_version: exported.schema_version,
          revision: exported.revision,
          content_sha256: exported.content_sha256,
          config: exported.envelope,
          sources: exported.sources,
          capabilities: exported.capabilities,
        }
      },
    },

    // 13. cms_config_validate
    {
      name: 'cms_config_validate',
      description:
        'Validate an archway.content.config.v1 JSON document (and optional environment overlay) offline with zero side effects: checks strict schema, unknown keys, raw secret rejection, SSRF-safe public HTTPS URLs, and portable keys.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['config'],
        properties: {
          config: {
            type: 'object',
            description: 'Base archway.content.config.v1 JSON document.',
          },
          overlay: {
            type: 'object',
            description: 'Optional environment overlay object merged onto config.resources.',
          },
        },
      },
      annotations: READ_ONLY,
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments must be an object'] }
        const issues: string[] = []
        rejectUnknownKeys(raw, new Set(['config', 'overlay']), issues)
        if (!Object.hasOwn(raw, 'config') || !isPlainObject(raw.config)) {
          issues.push('config: expected plain JSON object')
        }
        if (
          Object.hasOwn(raw, 'overlay') &&
          raw.overlay !== undefined &&
          !isPlainObject(raw.overlay)
        ) {
          issues.push('overlay: expected plain JSON object when provided')
        }
        return issues.length
          ? { ok: false, issues }
          : {
              ok: true,
              data: {
                config: raw.config,
                overlay: Object.hasOwn(raw, 'overlay') ? raw.overlay : undefined,
              },
            }
      },
      async execute(args: { config: unknown; overlay?: unknown }) {
        let candidate: unknown = args.config
        if (args.overlay !== undefined) {
          const baseCheck = validateContentConfigV1(args.config)
          if (!baseCheck.ok) {
            return {
              ok: false,
              valid: false,
              issues: baseCheck.issues,
              warnings: baseCheck.warnings,
              capabilities: CONTENT_CONFIG_CAPABILITIES,
            }
          }
          try {
            candidate = mergeContentConfigOverlay(args.config, args.overlay)
          } catch (err) {
            const code = err instanceof ContentConfigError ? err.code : 'INVALID_CONFIG'
            const path = err instanceof ContentConfigError ? (err.path ?? '$') : '$'
            const message = err instanceof Error ? err.message : 'Overlay merge failed.'
            return {
              ok: false,
              valid: false,
              issues: [{ code, path, message }],
              warnings: [],
              capabilities: CONTENT_CONFIG_CAPABILITIES,
            }
          }
        }
        const checked = validateContentConfigV1(candidate, {
          verifyDeclaredHash: args.overlay === undefined,
        })
        if (!checked.ok || !checked.envelope) {
          return {
            ok: false,
            valid: false,
            issues: checked.issues,
            warnings: checked.warnings,
            capabilities: CONTENT_CONFIG_CAPABILITIES,
          }
        }
        return {
          ok: true,
          valid: true,
          schema: checked.envelope.schema,
          schema_version: checked.envelope.schema_version,
          revision: checked.revision,
          content_sha256: checked.content_sha256,
          normalized_config: checked.envelope,
          issues: [],
          warnings: checked.warnings,
          capabilities: CONTENT_CONFIG_CAPABILITIES,
        }
      },
    },

    // 14. cms_config_diff
    {
      name: 'cms_config_diff',
      description:
        'Compute a deterministic diff plan, risk assessment, unmanaged list, and plan_hash comparing current repository config against a desired archway.content.config.v1 document (with optional overlay and prune flag). Read-only.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['config'],
        properties: {
          config: { type: 'object', description: 'Desired archway.content.config.v1 document.' },
          overlay: { type: 'object', description: 'Optional environment overlay object.' },
          prune: {
            type: 'boolean',
            default: false,
            description: 'Include delete operations for unmanaged items (default: false).',
          },
          root: {
            type: 'string',
            description:
              'Optional relative subdirectory path strictly contained within the configured repository root.',
          },
        },
      },
      annotations: READ_ONLY,
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments must be an object'] }
        const issues: string[] = []
        rejectUnknownKeys(raw, new Set(['config', 'overlay', 'prune', 'root']), issues)
        if (!Object.hasOwn(raw, 'config') || !isPlainObject(raw.config)) {
          issues.push('config: expected plain JSON object')
        }
        if (
          Object.hasOwn(raw, 'overlay') &&
          raw.overlay !== undefined &&
          !isPlainObject(raw.overlay)
        ) {
          issues.push('overlay: expected plain JSON object when provided')
        }
        const prune = optBoolean(raw, 'prune', issues)
        const root = optString(raw, 'root', issues)
        return issues.length
          ? { ok: false, issues }
          : {
              ok: true,
              data: {
                config: raw.config,
                overlay: Object.hasOwn(raw, 'overlay') ? raw.overlay : undefined,
                prune: prune ?? false,
                root,
              },
            }
      },
      async execute(
        args: { config: unknown; overlay?: unknown; prune: boolean; root?: string },
        ctx
      ) {
        const targetRoot = resolveTargetRepoRoot(ctx, args.root)
        let candidate: unknown = args.config
        if (args.overlay !== undefined) {
          const baseCheck = validateContentConfigV1(args.config)
          if (!baseCheck.ok) {
            return {
              ok: false,
              valid: false,
              issues: baseCheck.issues,
              capabilities: CONTENT_CONFIG_CAPABILITIES,
            }
          }
          try {
            candidate = mergeContentConfigOverlay(args.config, args.overlay)
          } catch (err) {
            const code = err instanceof ContentConfigError ? err.code : 'INVALID_CONFIG'
            const path = err instanceof ContentConfigError ? (err.path ?? '$') : '$'
            const message = err instanceof Error ? err.message : 'Overlay merge failed.'
            return {
              ok: false,
              valid: false,
              issues: [{ code, path, message }],
              capabilities: CONTENT_CONFIG_CAPABILITIES,
            }
          }
        }
        const desiredCheck = validateContentConfigV1(candidate, {
          verifyDeclaredHash: args.overlay === undefined,
        })
        if (!desiredCheck.ok || !desiredCheck.envelope) {
          return {
            ok: false,
            valid: false,
            issues: desiredCheck.issues,
            capabilities: CONTENT_CONFIG_CAPABILITIES,
          }
        }
        const current = exportRepoConfigV1(targetRoot)
        const plan = diffContentConfigV1(current.envelope, desiredCheck.envelope, {
          prune: args.prune,
        })
        return {
          ok: true,
          ...plan,
          capabilities: CONTENT_CONFIG_CAPABILITIES,
        }
      },
    },

    // 15. cms_config_apply
    {
      name: 'cms_config_apply',
      description:
        'Apply declarative archway.content.config.v1 changes to repository config files atomically. Defaults to dry_run: true and prune: false with a structured Decision Card. Live apply requires dry_run: false, confirm: true, CMS_MCP_ALLOW_WRITES=1, expected_revision, and matching plan_hash. Never mutates external hosts.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['config'],
        properties: {
          config: { type: 'object', description: 'Desired archway.content.config.v1 document.' },
          overlay: { type: 'object', description: 'Optional environment overlay object.' },
          dry_run: {
            type: 'boolean',
            default: true,
            description: 'Preview only without modifying repository files (default: true).',
          },
          prune: {
            type: 'boolean',
            default: false,
            description: 'Delete unmanaged items in managed lists (default: false).',
          },
          confirm: {
            type: 'boolean',
            default: false,
            description: 'Human approval confirmation for live apply (also requires CMS_MCP_ALLOW_WRITES=1).',
          },
          expected_revision: {
            type: 'string',
            description: 'Expected current repository revision token (cfg_<16-hex>). Required on live apply.',
          },
          plan_hash: {
            type: 'string',
            description: 'Reviewed diff plan_hash (sha256:<64-hex>). Required on live apply.',
          },
          idempotency_key: {
            type: 'string',
            description: 'Optional client idempotency key for durable replay vs conflict checks.',
          },
          root: {
            type: 'string',
            description:
              'Optional relative subdirectory path strictly contained within the configured repository root.',
          },
        },
      },
      annotations: CONFIG_WRITE,
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments must be an object'] }
        const issues: string[] = []
        rejectUnknownKeys(
          raw,
          new Set([
            'config',
            'overlay',
            'dry_run',
            'prune',
            'confirm',
            'expected_revision',
            'plan_hash',
            'idempotency_key',
            'root',
          ]),
          issues
        )
        if (!Object.hasOwn(raw, 'config') || !isPlainObject(raw.config)) {
          issues.push('config: expected plain JSON object')
        }
        if (
          Object.hasOwn(raw, 'overlay') &&
          raw.overlay !== undefined &&
          !isPlainObject(raw.overlay)
        ) {
          issues.push('overlay: expected plain JSON object when provided')
        }
        const dry_run = optBoolean(raw, 'dry_run', issues)
        const prune = optBoolean(raw, 'prune', issues)
        const confirm = optBoolean(raw, 'confirm', issues)
        // Allow empty strings here so applyRepoConfigV1 raises typed INVALID_PRECONDITION fail-closed.
        const expected_revision = optString(raw, 'expected_revision', issues, { allowEmpty: true })
        const plan_hash = optString(raw, 'plan_hash', issues, { allowEmpty: true })
        const idempotency_key = optString(raw, 'idempotency_key', issues, { allowEmpty: true })
        const root = optString(raw, 'root', issues)
        return issues.length
          ? { ok: false, issues }
          : {
              ok: true,
              data: {
                config: raw.config,
                overlay: Object.hasOwn(raw, 'overlay') ? raw.overlay : undefined,
                dry_run: dry_run ?? true,
                prune: prune ?? false,
                confirm: confirm ?? false,
                expected_revision,
                plan_hash,
                idempotency_key,
                root,
              },
            }
      },
      async execute(
        args: {
          config: unknown
          overlay?: unknown
          dry_run: boolean
          prune: boolean
          confirm: boolean
          expected_revision?: string
          plan_hash?: string
          idempotency_key?: string
          root?: string
        },
        ctx
      ) {
        const targetRoot = resolveTargetRepoRoot(ctx, args.root)

        // When live apply is authorized (dry_run=false, confirm=true, CMS_MCP_ALLOW_WRITES=1),
        // run live apply directly so live preconditions (expected_revision + plan_hash) are
        // strictly enforced BEFORE consulting the durable idempotency ledger.
        if (args.dry_run === false && args.confirm === true && ctx.allowWrites) {
          const receipt = applyRepoConfigV1(targetRoot, args.config, {
            overlay: args.overlay,
            dryRun: false,
            prune: args.prune,
            expectedRevision: args.expected_revision,
            planHash: args.plan_hash,
            idempotencyKey: args.idempotency_key,
            actorId: 'archway-cms-mcp',
            now: ctx.now,
          })
          const card = buildConfigApplyDecisionCard(receipt, ctx, targetRoot, args.prune)
          return {
            status: receipt.idempotent_replay ? 'idempotent_replay' : 'applied',
            ...receipt,
            decision_card: card,
          }
        }

        // Dry-run or gated proposal preview (zero disk writes).
        const preview = applyRepoConfigV1(targetRoot, args.config, {
          overlay: args.overlay,
          dryRun: true,
          prune: args.prune,
          expectedRevision: args.expected_revision,
          planHash: args.plan_hash,
          idempotencyKey: args.idempotency_key,
          actorId: 'archway-cms-mcp',
          now: ctx.now,
        })

        // Exact durable replay on dry_run: true returns immediately with zero mutation.
        if (args.dry_run !== false && preview.idempotent_replay) {
          return {
            status: 'idempotent_replay',
            ...preview,
          }
        }

        const card = buildConfigApplyDecisionCard(preview, ctx, targetRoot, args.prune)

        if (args.dry_run !== false) {
          return {
            status: 'dry_run',
            ...preview,
            decision_card: card,
          }
        }

        const gated = gateWrite(args.confirm, ctx.allowWrites, card, CONFIG_WRITES_DISABLED_MESSAGE)
        return gated ?? { status: 'proposal_required', decision_card: card }
      },
    },

    // 16. cms_manifest_get (Read-only editorial Block AST component manifest + Brand Kit)
    {
      name: 'cms_manifest_get',
      description:
        'Return the editorial archway-component-manifest/1 catalog of versioned MDX/Block AST components, variants, slots, props schemas, and default archway-brand-kit/1 tokens. Strictly read-only.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          siteId: {
            type: 'string',
            description: 'Optional site or repository identifier (default "archway-content").',
          },
          themeId: {
            type: 'string',
            description: 'Optional theme identifier.',
          },
          brandKit: {
            type: 'object',
            description: 'Optional archway-brand-kit/1 override.',
          },
        },
      },
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments: expected object'] }
        const issues: string[] = []
        rejectUnknownKeys(raw, new Set(['siteId', 'themeId', 'brandKit']), issues)
        const siteId = optString(raw, 'siteId', issues)
        const themeId = optString(raw, 'themeId', issues)
        let brandKit: ArchwayBrandKitV1 | undefined
        if (Object.hasOwn(raw, 'brandKit') && raw.brandKit !== undefined) {
          const bk = validateBrandKit(raw.brandKit, 'brandKit')
          if (!bk.ok) {
            for (const err of bk.errors) issues.push(`${err.path}: ${err.message}`)
          } else {
            brandKit = bk.value
          }
        }
        return issues.length ? { ok: false, issues } : { ok: true, data: { siteId, themeId, brandKit } }
      },
      async execute(args: { siteId?: string; themeId?: string; brandKit?: ArchwayBrandKitV1 }) {
        const manifest = buildEditorialComponentManifest({
          ...(args.siteId !== undefined ? { siteId: args.siteId } : {}),
          ...(args.themeId !== undefined ? { themeId: args.themeId } : {}),
          ...(args.brandKit !== undefined ? { brandKit: args.brandKit } : {}),
        })
        return {
          ok: true,
          manifest,
        }
      },
    },

    // 17. cms_skills_get (Read-only progressive-disclosure live SKILL.md registry)
    {
      name: 'cms_skills_get',
      description:
        'List available Archway Content authoring & Block AST skills when name is omitted, or return the full embedded SKILL.md guide for the named skill. Strictly read-only.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: {
            type: 'string',
            description: 'Optional skill name slug. Omit to list all available skills.',
          },
        },
      },
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments: expected object'] }
        const issues: string[] = []
        rejectUnknownKeys(raw, new Set(['name']), issues)
        const name = optString(raw, 'name', issues)
        if (name !== undefined && !/^[a-z][a-z0-9_-]{0,63}$/.test(name)) {
          issues.push('name: must be a lowercase skill slug matching ^[a-z][a-z0-9_-]{0,63}$')
        }
        return issues.length ? { ok: false, issues } : { ok: true, data: { name } }
      },
      async execute(args: { name?: string }) {
        return getCmsSkills(args.name)
      },
    },

    // 18. cms_document_patch_dry_run (Read-only in-memory surgical AST patch + preflight lint)
    {
      name: 'cms_document_patch_dry_run',
      description:
        'Dry-run surgical archway-ast-patch/1 operations in memory against an existing document (type + slug) or inline mdx / pageAst, enforce fail-closed locks and optional source SHA-256 CAS, validate lossless MDX projection and validateMdx, and run WCAG/accessibility/URL/secret editorial preflight lint separating preexistingIssues vs newIssues with ZERO disk writes.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['patch'],
        properties: {
          type: {
            type: 'string',
            description: 'Content type name when loading an existing document (alias: collection).',
          },
          collection: {
            type: 'string',
            description: 'Alias for type when loading an existing document.',
          },
          slug: {
            type: 'string',
            description: 'Document slug when loading an existing document by type + slug.',
          },
          mdx: {
            type: 'string',
            description: 'Inline MDX body to project to archway-page-block/1 and patch in memory.',
          },
          pageAst: {
            type: 'object',
            description: 'Inline archway-page-block/1 editorial document to patch in memory.',
          },
          pageKey: {
            type: 'string',
            description: 'Optional pageKey override when projecting inline mdx.',
          },
          title: {
            type: 'string',
            description: 'Optional title metadata when projecting inline mdx.',
          },
          description: {
            type: 'string',
            description: 'Optional description metadata when projecting inline mdx.',
          },
          sectionLocks: {
            type: 'object',
            description:
              'Optional map of sectionId -> NodeLockPolicy. Merged monotonically onto existing locks (strictest mode wins, intersecting editableProps on copy_only) and fails closed with unknown_lock_target on unmatched keys.',
          },
          blockLocks: {
            type: 'object',
            description:
              'Optional map of blockId -> NodeLockPolicy. Merged monotonically onto existing locks (strictest mode wins, intersecting editableProps on copy_only) and fails closed with unknown_lock_target on unmatched keys.',
          },
          currentRevision: {
            type: 'integer',
            minimum: 0,
            description: 'Current document revision for optimistic CAS check against patch.expectedRevision (default 0).',
          },
          expectedSourceSha256: {
            type: 'string',
            description:
              'Optional expected 64-hex SHA-256 of the source MDX body or canonical pageAst. Fails closed with source_sha256_mismatch if mismatched.',
          },
          brandKit: {
            type: 'object',
            description: 'Optional archway-brand-kit/1 override for contrast lint.',
          },
          patch: {
            type: 'object',
            description: 'Surgical archway-ast-patch/1 request with ops[] and optional expectedRevision.',
          },
        },
      },
      validate(raw) {
        if (!isPlainObject(raw)) return { ok: false, issues: ['arguments: expected object'] }
        const issues: string[] = []
        rejectUnknownKeys(
          raw,
          new Set([
            'type',
            'collection',
            'slug',
            'mdx',
            'pageAst',
            'pageKey',
            'title',
            'description',
            'sectionLocks',
            'blockLocks',
            'currentRevision',
            'expectedSourceSha256',
            'brandKit',
            'patch',
          ]),
          issues
        )
        const typeArg = optString(raw, 'type', issues)
        const collectionArg = optString(raw, 'collection', issues)
        if (typeArg !== undefined && collectionArg !== undefined && typeArg !== collectionArg) {
          issues.push('type/collection: conflicting values provided')
        }
        const docType = typeArg ?? collectionArg
        const slug = optString(raw, 'slug', issues)
        const mdx = optString(raw, 'mdx', issues, { allowEmpty: true })
        const hasPageAst = Object.hasOwn(raw, 'pageAst') && raw.pageAst !== undefined
        const hasLoadedRef = docType !== undefined || slug !== undefined

        const sourceCount =
          (hasLoadedRef ? 1 : 0) + (mdx !== undefined ? 1 : 0) + (hasPageAst ? 1 : 0)
        if (sourceCount === 0) {
          issues.push('source: provide exactly one of (type + slug), mdx, or pageAst')
        } else if (sourceCount > 1) {
          issues.push('source: provide only one of (type + slug), mdx, or pageAst')
        }
        if (hasLoadedRef && (!docType || !slug)) {
          issues.push('type/slug: both type and slug are required when loading an existing document')
        }

        let pageAst: ArchwayPageDocumentV1 | undefined
        if (hasPageAst) {
          const checkedDoc = validateEditorialPageDocument(raw.pageAst, 'pageAst')
          if (!checkedDoc.ok) {
            for (const err of checkedDoc.errors) issues.push(`${err.path}: ${err.message}`)
          } else {
            pageAst = checkedDoc.value
          }
        }

        const pageKey = optString(raw, 'pageKey', issues)
        const title = optString(raw, 'title', issues)
        const description = optString(raw, 'description', issues, { allowEmpty: true })
        const currentRevision = optNumber(raw, 'currentRevision', issues, { integer: true, min: 0 })
        const expectedSourceSha256 = optString(raw, 'expectedSourceSha256', issues)

        const parseLockMap = (
          key: 'sectionLocks' | 'blockLocks'
        ): Record<string, NodeLockPolicy> | undefined => {
          if (!Object.hasOwn(raw, key) || raw[key] === undefined) return undefined
          const val = raw[key]
          if (!isPlainObject(val)) {
            issues.push(`${key}: expected plain object map of nodeId -> NodeLockPolicy`)
            return undefined
          }
          const out: Record<string, NodeLockPolicy> = {}
          for (const [nodeId, policy] of Object.entries(val)) {
            const checked = validateNodeLockPolicy(policy, `${key}.${nodeId}`)
            if (!checked.ok) {
              for (const err of checked.errors) issues.push(`${err.path}: ${err.message}`)
            } else {
              out[nodeId] = checked.value
            }
          }
          return out
        }

        const sectionLocks = parseLockMap('sectionLocks')
        const blockLocks = parseLockMap('blockLocks')

        let brandKit: ArchwayBrandKitV1 | undefined
        if (Object.hasOwn(raw, 'brandKit') && raw.brandKit !== undefined) {
          const bk = validateBrandKit(raw.brandKit, 'brandKit')
          if (!bk.ok) {
            for (const err of bk.errors) issues.push(`${err.path}: ${err.message}`)
          } else {
            brandKit = bk.value
          }
        }

        let patch: AstPatchRequest | undefined
        if (!Object.hasOwn(raw, 'patch') || raw.patch === undefined) {
          issues.push('patch: expected archway-ast-patch/1 object')
        } else {
          const checkedPatch = validateAstPatchRequest(raw.patch, 'patch')
          if (!checkedPatch.ok) {
            for (const err of checkedPatch.errors) issues.push(`${err.path}: ${err.message}`)
          } else {
            patch = checkedPatch.value
          }
        }

        return issues.length || !patch
          ? { ok: false, issues }
          : {
              ok: true,
              data: {
                type: docType,
                slug,
                mdx,
                pageAst,
                pageKey,
                title,
                description,
                sectionLocks,
                blockLocks,
                currentRevision,
                expectedSourceSha256,
                brandKit,
                patch,
              },
            }
      },
      async execute(
        args: {
          type?: string
          slug?: string
          mdx?: string
          pageAst?: ArchwayPageDocumentV1
          pageKey?: string
          title?: string
          description?: string
          sectionLocks?: Record<string, NodeLockPolicy>
          blockLocks?: Record<string, NodeLockPolicy>
          currentRevision?: number
          expectedSourceSha256?: string
          brandKit?: ArchwayBrandKitV1
          patch: AstPatchRequest
        },
        ctx
      ) {
        const issueFingerprint = (issue: EditorialLintIssue): string => {
          if (issue.nodeIds.length > 0) {
            const normPath = (issue.path ?? '').replace(/\[\d+\]/g, '[]')
            return `${issue.severity}\0${issue.code}\0${issue.nodeIds.join(',')}\0${normPath}\0${issue.message}`
          }
          return `${issue.severity}\0${issue.code}\0${issue.path ?? ''}\0${issue.message}`
        }

        const dedupeIssues = (list: readonly EditorialLintIssue[]): EditorialLintIssue[] => {
          const seen = new Set<string>()
          const out: EditorialLintIssue[] = []
          for (const item of list) {
            const key = `${item.severity}\0${item.code}\0${item.nodeIds.join(',')}\0${item.path ?? ''}\0${item.message}`
            if (!seen.has(key)) {
              seen.add(key)
              out.push(item)
            }
          }
          return out
        }

        const evaluateDocument = (
          doc: ArchwayPageDocumentV1,
          manifest: ReturnType<typeof buildEditorialComponentManifest>,
          extraWarnings: readonly PageAstProjectionIssue<PageAstProjectionWarningCode>[] = []
        ) => {
          const projection = projectPageAstToVBlocks(doc)
          const mdxPreview = blocksToMdx(projection.blocks)
          const mdxValidation = validateMdx(mdxPreview)
          const lint = lintEditorialPageDocument(doc, {
            manifest,
            ...(args.brandKit !== undefined ? { brandKit: args.brandKit } : {}),
            mdxPreview,
            mdxValidation,
          })
          const projectionIssues: EditorialLintIssue[] = [
            ...projection.errors.map((err) => ({
              severity: 'error' as const,
              code: err.code,
              nodeIds: err.nodeIds,
              path: err.path,
              message: err.message,
            })),
            ...projection.warnings.map((warn) => ({
              severity: 'warning' as const,
              code: warn.code,
              nodeIds: warn.nodeIds,
              path: warn.path,
              message: warn.message,
            })),
            ...extraWarnings.map((warn) => ({
              severity: 'warning' as const,
              code: warn.code,
              nodeIds: warn.nodeIds,
              path: warn.path,
              message: warn.message,
            })),
          ]
          const allIssues = dedupeIssues([...lint.issues, ...projectionIssues])
          const valid =
            mdxValidation.ok &&
            lint.ok &&
            projection.errors.length === 0 &&
            allIssues.every((i) => i.severity !== 'error')
          return {
            valid,
            issues: allIssues,
            stats: lint.stats,
            mdxValidation,
            mdxPreview,
          }
        }

        let baseAst: ArchwayPageDocumentV1
        let sourceSha256: string
        let rawSourceMdxPreview: string | undefined

        if (args.pageAst !== undefined) {
          sourceSha256 = sha256Hex(canonicalJsonStringify(args.pageAst))
          baseAst = args.pageAst
        } else if (args.mdx !== undefined) {
          sourceSha256 = sha256Hex(args.mdx)
          rawSourceMdxPreview = args.mdx
          if (args.expectedSourceSha256 !== undefined && args.expectedSourceSha256 !== sourceSha256) {
            const mismatchIssue: EditorialLintIssue = {
              severity: 'error',
              code: 'source_sha256_mismatch',
              nodeIds: [],
              path: 'expectedSourceSha256',
              message: `Source SHA-256 mismatch: expected ${args.expectedSourceSha256}, actual source SHA-256 is ${sourceSha256}.`,
            }
            return {
              ok: false,
              valid: false,
              error: 'source_sha256_mismatch',
              sourceSha256,
              expectedSourceSha256: args.expectedSourceSha256,
              nextRevision: null,
              diff: [],
              issues: [mismatchIssue],
              preexistingIssues: [],
              newIssues: [mismatchIssue],
              mdxValidation: validateMdx(args.mdx),
              mdxPreview: args.mdx,
            }
          }
          const srcCheck = validateMdx(args.mdx)
          if (!srcCheck.ok) {
            const srcIssues: EditorialLintIssue[] = (srcCheck.errors ?? ['Invalid MDX syntax']).map(
              (msg) => ({
                severity: 'error' as const,
                code: 'invalid_mdx',
                nodeIds: [] as string[],
                path: 'mdx',
                message: msg,
              })
            )
            return {
              ok: false,
              valid: false,
              status: 'invalid_mdx',
              sourceSha256,
              nextRevision: null,
              diff: [],
              issues: srcIssues,
              preexistingIssues: srcIssues,
              newIssues: [],
              mdxValidation: srcCheck,
              mdxPreview: args.mdx,
            }
          }
          const blocks = parseMdxToBlocks(args.mdx)
          const resolvedSlug = normalizeEditorialPageSlug(args.slug, '/inline-editorial')
          const resolvedKey = args.pageKey ?? normalizeEditorialPageKey('inline', resolvedSlug)
          baseAst = vBlocksToPageAst(blocks, {
            pageKey: resolvedKey,
            slug: resolvedSlug,
            title: args.title ?? 'Untitled Document',
            ...(args.description !== undefined ? { description: args.description } : {}),
          })
        } else {
          const docType = args.type!
          const docSlug = args.slug!
          resolveContentType(ctx.contentTypes, docType)
          const reader = await makeReader(ctx)
          const doc = await reader.getDocumentBySlug(docType, docSlug)
          if (!doc) {
            return {
              ok: false,
              valid: false,
              status: 'not_found',
              message: `Document not found in "${docType}" for slug "${docSlug}".`,
              nextRevision: null,
              diff: [],
              issues: [],
              preexistingIssues: [],
              newIssues: [],
              mdxValidation: { ok: false, errors: ['Document not found'] },
              mdxPreview: '',
            }
          }
          sourceSha256 = sha256Hex(doc.body)
          rawSourceMdxPreview = doc.body
          if (args.expectedSourceSha256 !== undefined && args.expectedSourceSha256 !== sourceSha256) {
            const mismatchIssue: EditorialLintIssue = {
              severity: 'error',
              code: 'source_sha256_mismatch',
              nodeIds: [],
              path: 'expectedSourceSha256',
              message: `Source SHA-256 mismatch: expected ${args.expectedSourceSha256}, actual source SHA-256 is ${sourceSha256}.`,
            }
            return {
              ok: false,
              valid: false,
              error: 'source_sha256_mismatch',
              sourceSha256,
              expectedSourceSha256: args.expectedSourceSha256,
              nextRevision: null,
              diff: [],
              issues: [mismatchIssue],
              preexistingIssues: [],
              newIssues: [mismatchIssue],
              mdxValidation: validateMdx(doc.body),
              mdxPreview: doc.body,
            }
          }
          const srcCheck = validateMdx(doc.body)
          if (!srcCheck.ok) {
            const srcIssues: EditorialLintIssue[] = (srcCheck.errors ?? ['Invalid MDX syntax']).map(
              (msg) => ({
                severity: 'error' as const,
                code: 'invalid_mdx',
                nodeIds: [] as string[],
                path: 'mdx',
                message: msg,
              })
            )
            return {
              ok: false,
              valid: false,
              status: 'invalid_mdx',
              sourceSha256,
              nextRevision: null,
              diff: [],
              issues: srcIssues,
              preexistingIssues: srcIssues,
              newIssues: [],
              mdxValidation: srcCheck,
              mdxPreview: doc.body,
            }
          }
          const blocks = parseMdxToBlocks(doc.body)
          const resolvedSlug = normalizeEditorialPageSlug(doc.permalink, doc.slug)
          baseAst = vBlocksToPageAst(blocks, {
            pageKey: args.pageKey ?? normalizeEditorialPageKey(docType, doc.slug),
            slug: resolvedSlug,
            title: doc.title,
            ...(doc.description ? { description: doc.description } : {}),
          })
        }

        // Enforce expectedSourceSha256 for pageAst path too (before merging locks or patching).
        if (args.expectedSourceSha256 !== undefined && args.expectedSourceSha256 !== sourceSha256) {
          const previewMdx = rawSourceMdxPreview ?? blocksToMdx(pageAstToVBlocks(baseAst))
          const mismatchIssue: EditorialLintIssue = {
            severity: 'error',
            code: 'source_sha256_mismatch',
            nodeIds: [],
            path: 'expectedSourceSha256',
            message: `Source SHA-256 mismatch: expected ${args.expectedSourceSha256}, actual source SHA-256 is ${sourceSha256}.`,
          }
          return {
            ok: false,
            valid: false,
            error: 'source_sha256_mismatch',
            sourceSha256,
            expectedSourceSha256: args.expectedSourceSha256,
            nextRevision: null,
            diff: [],
            issues: [mismatchIssue],
            preexistingIssues: [],
            newIssues: [mismatchIssue],
            mdxValidation: validateMdx(previewMdx),
            mdxPreview: previewMdx,
          }
        }

        // Merge sectionLocks / blockLocks monotonically onto baseAst (including pageAst!)
        // and fail closed if any key matches no section or block in the document.
        const lockedResult = applyLocksToPageAst(baseAst, {
          ...(args.sectionLocks !== undefined ? { sectionLocks: args.sectionLocks } : {}),
          ...(args.blockLocks !== undefined ? { blockLocks: args.blockLocks } : {}),
          defaultCopyEditableProps: DEFAULT_COPY_EDITABLE_PROPS,
        })
        if (!lockedResult.ok) {
          const previewMdx = rawSourceMdxPreview ?? blocksToMdx(pageAstToVBlocks(baseAst))
          const lockIssues: EditorialLintIssue[] = [
            ...lockedResult.unknownSectionIds.map((id) => ({
              severity: 'error' as const,
              code: 'unknown_lock_target',
              nodeIds: [id],
              path: `sectionLocks.${id}`,
              message: `Unknown section lock target "${id}" does not match any section in document.`,
            })),
            ...lockedResult.unknownBlockIds.map((id) => ({
              severity: 'error' as const,
              code: 'unknown_lock_target',
              nodeIds: [id],
              path: `blockLocks.${id}`,
              message: `Unknown block lock target "${id}" does not match any block in document.`,
            })),
          ]
          return {
            ok: false,
            valid: false,
            error: 'unknown_lock_target',
            sourceSha256,
            unknownSectionIds: lockedResult.unknownSectionIds,
            unknownBlockIds: lockedResult.unknownBlockIds,
            nextRevision: null,
            diff: [],
            issues: lockIssues,
            preexistingIssues: [],
            newIssues: lockIssues,
            mdxValidation: validateMdx(previewMdx),
            mdxPreview: previewMdx,
          }
        }

        const effectiveBaseAst = lockedResult.document
        const currentRev = args.currentRevision ?? 0
        const patchResult = applyEditorialAstPatch(effectiveBaseAst, args.patch, {
          currentRevision: currentRev,
        })
        if (!patchResult.ok) {
          const previewMdx = blocksToMdx(pageAstToVBlocks(effectiveBaseAst))
          const patchIssues: EditorialLintIssue[] = patchResult.errors.map((err) => ({
            severity: 'error' as const,
            code: err.code,
            nodeIds: err.nodeId ? [err.nodeId] : [],
            ...(err.path !== undefined ? { path: err.path } : {}),
            message: err.message,
          }))
          return {
            ok: false,
            valid: false,
            sourceSha256,
            errors: patchResult.errors,
            nextRevision: null,
            diff: [],
            issues: patchIssues,
            preexistingIssues: [],
            newIssues: patchIssues,
            mdxValidation: validateMdx(previewMdx),
            mdxPreview: previewMdx,
          }
        }

        const manifest = buildEditorialComponentManifest({
          ...(args.brandKit !== undefined ? { brandKit: args.brandKit } : {}),
        })
        const baseEval = evaluateDocument(effectiveBaseAst, manifest)
        const nextEval = evaluateDocument(patchResult.document, manifest, patchResult.warnings)

        // Guarantee a non-empty AST diff that leaves mdxPreview byte-identical never reports valid: true.
        const effectiveNextIssues = [...nextEval.issues]
        let effectiveValid = nextEval.valid
        if (
          patchResult.diff.length > 0 &&
          nextEval.mdxPreview === baseEval.mdxPreview &&
          !effectiveNextIssues.some((i) => i.severity === 'error' && i.code === 'unrepresentable_in_mdx')
        ) {
          effectiveNextIssues.push({
            severity: 'error',
            code: 'unrepresentable_in_mdx',
            nodeIds: [...new Set(patchResult.diff.map((d) => d.targetId))],
            path: patchResult.diff[0]?.path ?? 'page',
            message: `Patch produced ${patchResult.diff.length} AST diff entry/entries but left mdxPreview unchanged; plain MDX cannot represent this edit.`,
          })
          effectiveValid = false
        }

        const baseCounts = new Map<string, number>()
        for (const issue of baseEval.issues) {
          const fp = issueFingerprint(issue)
          baseCounts.set(fp, (baseCounts.get(fp) ?? 0) + 1)
        }
        const preexistingIssues: EditorialLintIssue[] = []
        const newIssues: EditorialLintIssue[] = []
        for (const issue of effectiveNextIssues) {
          const fp = issueFingerprint(issue)
          const remaining = baseCounts.get(fp) ?? 0
          if (remaining > 0) {
            baseCounts.set(fp, remaining - 1)
            preexistingIssues.push(issue)
          } else {
            newIssues.push(issue)
          }
        }

        return {
          ok: effectiveValid,
          valid: effectiveValid,
          sourceSha256,
          nextRevision: patchResult.nextRevision,
          contentSha256: patchResult.contentSha256,
          diff: patchResult.diff,
          issues: effectiveNextIssues,
          preexistingIssues,
          newIssues,
          stats: nextEval.stats,
          mdxValidation: nextEval.mdxValidation,
          mdxPreview: nextEval.mdxPreview,
          document: patchResult.document,
        }
      },
    },
  ]

  return new Map(list.map((t) => [t.name, t]))
}
