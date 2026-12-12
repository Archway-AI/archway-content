import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

import { Document, isSeq, visit, type Node } from 'yaml'

import { githubFetch } from './github-fetch.ts'
import { documentVersion } from './document-version.ts'
import {
  getGitHubAppConfigFromEnv,
  resolveGitHubAppToken,
  GitHubAppTokenError,
} from './github-app-token.ts'
import { ContentApiError, type ContentApiErrorCode } from './content-api-error.ts'
import { classifyGithubReadFailure } from './content-api-github-failure.ts'
import { normalizeAsset, type AssetInput } from './assets.ts'
import {
  getContentLayout,
  pageRelativePath,
  pathCandidatesFor,
  permalinkFor,
  postRelativePath,
  relativePathFor,
  normalizeBasePath,
} from './content-layout.ts'
import {
  BUILTIN_CONTENT_TYPES,
  PAGES_TYPE,
  POSTS_TYPE,
  resolveContentType,
  slugInputProblem,
  type ContentTypeDescriptor,
  slugProblem,
  withSlugGuidance,
  baseFieldProblems,
  heroMetadataProblems,
  isParseableDate,
  fieldProblemText,
  isBlankInput,
  isRecord,
  requiredStringProblem,
} from './content-types.ts'
import {
  BASE_OWNED_FRONTMATTER_KEYS,
  PAGE_OWNED_FRONTMATTER_KEYS,
  topLevelFrontmatterKeyOf,
} from './frontmatter-keys.ts'
import {
  contentIdProblem,
  generateContentId,
  pinContentId,
  pinnedContentIdOf,
  uniqueContentId,
} from './content-id.ts'
import {
  extractFrontmatterBoolean,
  extractFrontmatterNumber,
  extractFrontmatterString,
  extractTopLevelFrontmatterBlock,
  insertTopLevelFrontmatterBlock,
  parseFrontmatterData,
  splitFrontmatter,
} from './frontmatter.ts'
import type { PostCategory } from '../types/content.ts'

// `/*turbopackIgnore: true*/` marks each filesystem path built at runtime from
// a caller-supplied root. Turbopack can't scope such a path, so it traced the
// whole repository into every function importing this module
// (tests/lib/build-trace-hygiene.test.ts).

export type WriterEnvironment = 'development' | 'test' | 'production'
export type ContentCollection = 'posts' | 'pages'
export type ContentWriterProvider = 'local' | 'github'

export interface GitHubContentWriterConfig {
  repo: string
  token?: string
  branch?: string
  basePath?: string
  apiBaseUrl?: string
  mode?: 'direct' | 'pull-request'
  branchPrefix?: string
  deployBranch?: string
}

export interface WorkflowProvenance {
  tool: string
  workflowId: string
  runId: string
  contentKey?: string
  agent?: string
  ingestKey: string
  receivedAt: string
  /** Studio "Send back" (S5b): kept across the agent's re-ingest (withCarriedReviewNote). */
  reviewNote?: { note: string; by: string; at: string; receivedAt?: string; bodyVersion?: string }
}

export interface WritePostInput {
  title: string
  description: string
  content: string
  author: string
  category?: PostCategory
  tags: string[]
  date: string
  updatedAt?: string
  featured?: boolean
  draft?: boolean
  slug?: string
  hero?: AssetInput
  faq?: { q: string; a: string }[]
  workflow?: WorkflowProvenance
  fields?: Record<string, unknown>
}

export interface WritePostResult {
  slug: string
  permalink: string
  absolutePath: string
  relativePath: string
}

export interface WritePageInput {
  title: string
  description: string
  content: string
  draft?: boolean
  slug?: string
  navLabel?: string
  showInNavigation?: boolean
  order?: number
  hero?: AssetInput
  workflow?: WorkflowProvenance
  fields?: Record<string, unknown>
}

export interface UpdateDocumentInput {
  /** Built-in: 'posts' | 'pages'. Custom types: pass the type name as a string. */
  collection: string
  slug: string
  title?: string
  description?: string
  content: string
  date?: string
  updatedAt?: string
  author?: string
  category?: PostCategory
  tags?: string[]
  featured?: boolean
  draft?: boolean
  navLabel?: string
  showInNavigation?: boolean
  order?: number
  hero?: AssetInput
  faq?: { q: string; a: string }[]
  workflow?: WorkflowProvenance
  /**
   * The type's own frontmatter to WRITE. Safe to send on update:
   * withPreservedExtraFields skips any key the serializer already emitted
   * (line ~694), so a CHANGED group value wins and an untouched one is
   * preserved byte-for-byte.
   */
  fields?: Record<string, unknown>
  /**
   * An optional change note from the human publishing (Studio S4b). Appended to the
   * GitHub commit message after a blank line, sanitized by `sanitizeChangeNote`
   * (one line, capped, control/format characters stripped) and sent as data in the
   * API body, never through a shell. The local filesystem writer makes no commit, so
   * it drops the note.
   */
  changeNote?: string
}

/** The longest change note kept in a commit message. */
export const CHANGE_NOTE_MAX = 200

/**
 * A human's change note made safe for a commit message: one line (newlines and
 * whitespace runs become one space), C0/C1 control and Unicode format characters
 * (bidi overrides, zero-width, BOM) stripped, trimmed, capped at CHANGE_NOTE_MAX
 * with an ellipsis. Anything empty or not a string is absent.
 */
/**
 * One line, control and format characters gone, capped by code point. `max` defaults to the
 * change note's cap; the Studio Review "Send back" note uses the same rule at 500.
 */
export function sanitizeChangeNote(
  raw: unknown,
  max: number = CHANGE_NOTE_MAX
): string | undefined {
  if (typeof raw !== 'string') return undefined
  const oneLine = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!oneLine) return undefined
  // Counted and cut by code point, so the cap never splits a surrogate pair. Lone
  // surrogates in the input itself are made well-formed.
  const chars = Array.from(oneLine.toWellFormed())
  return chars.length > max
    ? `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`
    : chars.join('')
}

/** The writer's commit subject, then a blank line and the sanitized note, if any. */
export function commitMessageWithNote(subject: string, note: unknown): string {
  const clean = sanitizeChangeNote(note)
  return clean ? `${subject}\n\n${clean}` : subject
}

export { documentVersion }

export interface DeleteDocumentInput {
  /** Built-in: 'posts' | 'pages'. Custom types: pass the type name as a string. */
  collection: string
  slug: string
  date?: string
  /** The version the reviewer saw (documentVersion); a different stored version is refused. */
  version: string
  /** The file the reviewer read (the reader's storedPath); a different resolved file is refused. */
  path?: string
  /** A REVIEW_REJECTION_REASONS value; the action validates it. */
  reason: string
  /** Optional context, sanitized like the change note, appended to the commit message. */
  note?: string
}

/**
 * Refuse when the slug resolved to a different file than the one the reviewer read: a duplicate
 * slug elsewhere is never the file a review write changes.
 */
function assertSameFile(
  resolved: string,
  input: { collection: string; slug: string; path?: string }
) {
  if (input.path === undefined) return
  if (resolved.split('\\').join('/') !== input.path) {
    throw new ContentWriterError(
      'DOCUMENT_MISMATCH',
      `${input.collection}/${input.slug} resolved to ${resolved}, not the file that was read (${input.path}).`
    )
  }
}

/** Refuse unless `existing` is still the version the reviewer saw, and still a draft. */
function assertDeletable(existing: string, input: DeleteDocumentInput) {
  assertSeenDraft(existing, input)
}

export interface SetReviewNoteInput {
  collection: string
  slug: string
  date?: string
  /** The version the reviewer saw (documentVersion); a different stored version is refused. */
  version: string
  /** The file the reviewer read (the reader's storedPath); a different resolved file is refused. */
  path?: string
  /** Already sanitized and stamped by the caller (the Send back action). */
  reviewNote: { note: string; by: string; at: string; receivedAt?: string; bodyVersion?: string }
}

/**
 * Set `workflow.reviewNote` (S5b Send back), changing no other line: the workflow block's own
 * lines stay byte-exact, an earlier note is replaced (never stacked), and the result must parse
 * back to exactly this note. Values are JSON strings, which are valid YAML double-quoted scalars.
 */
/** Whether a later non-blank line (whitespace-only counts as blank) still belongs to the note. */
function noteContinuesAfter(lines: { text: string }[], blank: { text: string }): boolean {
  for (let i = lines.indexOf(blank) + 1; i < lines.length; i += 1) {
    if (lines[i].text.trim() === '') continue
    return lines[i].text.startsWith('    ')
  }
  return false
}

export function withReviewNote(
  source: string,
  reviewNote: SetReviewNoteInput['reviewNote']
): string {
  const block = extractTopLevelFrontmatterBlock(source, 'workflow')
  const frontmatter = source.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/)?.[0]
  if (!block || !frontmatter || !/^workflow:\s*$/.test(block.split(/\r?\n/)[0])) {
    throw new ContentWriterError(
      'NOT_AN_AGENT_DRAFT',
      'Only an agent draft (one with workflow provenance) can be sent back.'
    )
  }
  // Find the block's RAW text: the extractor normalizes line endings, so a block with mixed
  // endings is matched line by line, allowing either. Edits then keep every original
  // line's own separator: only the old note's lines go and the new note's lines come.
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const located = new RegExp(block.split(/\r?\n/).map(escape).join('\\r?\\n')).exec(source)
  if (!located || located.index > frontmatter.length) {
    throw new ContentWriterError('VALIDATION_ERROR', 'The workflow block could not be located.')
  }
  const raw = located[0]
  const end = located.index + raw.length
  const newline = raw.includes('\r\n') ? '\r\n' : '\n'
  // The separator the source puts after the block's last line (it moves with that line).
  const after = /^\r?\n/.exec(source.slice(end))?.[0] ?? newline
  const parts = raw.split(/(\r?\n)/)
  const lines: { text: string; sep: string }[] = []
  for (let k = 0; k < parts.length; k += 2) lines.push({ text: parts[k], sep: parts[k + 1] ?? '' })
  const kept: { text: string; sep: string }[] = []
  let inNote = false
  for (const line of lines) {
    if (/^ {2}reviewNote:/.test(line.text)) {
      inNote = true
      continue
    }
    // Only the old note's own (indented) lines. A blank line INSIDE the note (more note lines
    // follow it) is the note's; one that ends it is the block's, kept.
    if (inNote && line.text.startsWith('    ')) continue
    if (inNote && line.text.trim() === '' && noteContinuesAfter(lines, line)) continue
    inNote = false
    kept.push(line)
  }
  // The note goes after the last non-blank line; blank lines that close the block stay after it.
  let last = kept.length - 1
  while (last > 0 && kept[last].text.trim() === '') last -= 1
  const noteSep = kept[last].sep || after
  const noteLines = [
    '  reviewNote:',
    `    note: ${JSON.stringify(reviewNote.note)}`,
    `    by: ${JSON.stringify(reviewNote.by)}`,
    `    at: ${JSON.stringify(reviewNote.at)}`,
    ...(reviewNote.receivedAt ? [`    receivedAt: ${JSON.stringify(reviewNote.receivedAt)}`] : []),
    ...(reviewNote.bodyVersion
      ? [`    bodyVersion: ${JSON.stringify(reviewNote.bodyVersion)}`]
      : []),
  ].map((text) => ({ text, sep: noteSep }))
  const rebuilt = [...kept.slice(0, last + 1), ...noteLines, ...kept.slice(last + 1)]
  // Every line but the block's last ends in its own separator (a line that stopped being last
  // takes the one the source had after the block); the last ends where the block did.
  const next = rebuilt
    .map((line, i) => (i === rebuilt.length - 1 ? line.text : line.text + (line.sep || after)))
    .join('')
  const out = source.slice(0, located.index) + next + source.slice(end)
  const parsed = (parseFrontmatterData(out).workflow as Record<string, unknown> | undefined)
    ?.reviewNote as Record<string, unknown> | undefined
  if (
    parsed?.note !== reviewNote.note ||
    parsed?.by !== reviewNote.by ||
    parsed?.at !== reviewNote.at ||
    (parsed?.receivedAt ?? undefined) !== reviewNote.receivedAt ||
    (parsed?.bodyVersion ?? undefined) !== reviewNote.bodyVersion
  ) {
    throw new ContentWriterError('VALIDATION_ERROR', 'The review note did not round-trip.')
  }
  return out
}

/** Refuse unless `existing` is still the version the reviewer saw, and still a draft. */
function assertSeenDraft(
  existing: string,
  input: { collection: string; slug: string; version: string }
) {
  if (documentVersion(existing) !== input.version) {
    throw new ContentWriterError(
      'VERSION_MISMATCH',
      `${input.collection}/${input.slug} changed since it was opened.`
    )
  }
  if (extractFrontmatterBoolean(existing, 'draft') !== true) {
    throw new ContentWriterError(
      'NOT_A_DRAFT',
      `${input.collection}/${input.slug} is not a draft; only a draft can be reviewed.`
    )
  }
}

function publishDraftSource(source: string, base: unknown): string {
  if (base === 'article' || base === 'page') {
    const problems = heroMetadataProblems(parseFrontmatterData(source).hero)
    if (problems.length) throw new ContentWriterError('INVALID_FIELD', fieldProblemText(problems))
  }
  return source.replace(/^draft:\s*true$/m, 'draft: false')
}

export interface PublishDocumentInput {
  /** Built-in: 'posts' | 'pages'. Custom types: pass the type name as a string. */
  collection: string
  slug: string
  date?: string
  /**
   * The version the reviewer saw (documentVersion). When set, the flip happens only on that
   * exact stored text, and only while it is still a draft; anything else is refused
   * (VERSION_MISMATCH / NOT_A_DRAFT) before a write. Absent: unchanged behaviour.
   */
  version?: string
  /** The file the reviewer read (the reader's storedPath); a different resolved file is refused. */
  path?: string
}

/**
 * Input for the generic writeDocument() function. Combines the fields of
 * WritePostInput and WritePageInput, disambiguated by `type` (the content-type
 * name, e.g. 'posts', 'pages', 'comparisons').
 */
export interface WriteDocumentInput {
  /** The registered content-type name (e.g. 'posts', 'pages', 'comparisons'). */
  type: string
  title: string
  description: string
  content: string
  // Post-specific fields (used when type's base is 'article')
  author?: string
  category?: PostCategory
  tags?: string[]
  date?: string
  updatedAt?: string
  featured?: boolean
  draft?: boolean
  slug?: string
  hero?: AssetInput
  faq?: { q: string; a: string }[]
  workflow?: WorkflowProvenance
  // Page-specific fields (used when type's base is 'page')
  navLabel?: string
  showInNavigation?: boolean
  order?: number
  /**
   * The content type's OWN frontmatter — docs `section`, kb `category`,
   * changelog `version`. Serialised AFTER the base keys, so a caller cannot
   * overwrite a base key by passing one here.
   *
   * Without this the studio could not create a valid docs or kb document at
   * all: Velite requires `section: s.string().min(1)`, nothing emitted it,
   * and the file failed the next build. Update was safe only because
   * withPreservedExtraFields re-inserts unknown keys byte-for-byte.
   */
  fields?: Record<string, unknown>
}

export type ContentWriterErrorCode =
  | 'UNSUPPORTED_ENVIRONMENT'
  | 'SLUG_CONFLICT'
  | 'VALIDATION_ERROR'
  /**
   * A slug that cannot become a path. DISTINCT from `VALIDATION_ERROR` on
   * purpose: that code is also raised for GitHub OPERATIONAL failures — a
   * non-OK API response (`readGitHubDocument`/`writeGitHubDocument`) and a
   * missing deploy-branch head sha. Translating `VALIDATION_ERROR` wholesale
   * at the API boundary therefore turned a GitHub OUTAGE into a 400, telling
   * the caller their input was wrong when the remote was down. A caller's bad
   * slug and a remote failure are different answers and need different codes.
   */
  | 'INVALID_SLUG'
  /** A base field the strict build would reject — the caller's input, so a 400, as above. */
  | 'INVALID_FIELD'
  /**
   * A create's caller-supplied `contentId` is already pinned by another
   * document of the type. Refused before any write: the strict build rejects
   * duplicate ids, so persisting one would break the next deploy.
   */
  | 'CONTENT_ID_CONFLICT'
  | 'DOCUMENT_NOT_FOUND'
  /** S5b Discard: the stored document changed since the reviewer read it (or GitHub 409). */
  | 'VERSION_MISMATCH'
  /** S5b Discard: only a draft can be deleted; a published document never is. */
  | 'NOT_A_DRAFT'
  /** S5b Discard (D5): not available in pull-request mode in v1. */
  | 'UNSUPPORTED_MODE'
  /** S5b Send back: the document has no workflow provenance (a person's own draft). */
  | 'NOT_AN_AGENT_DRAFT'
  /** S5b: the slug resolved to a different file than the one the reviewer read (a duplicate). */
  | 'DOCUMENT_MISMATCH'

export class ContentWriterError extends Error {
  public readonly code: ContentWriterErrorCode

  constructor(code: ContentWriterErrorCode, message: string) {
    super(message)
    this.name = 'ContentWriterError'
    this.code = code
  }
}

export type ReadDefaultBranchResult =
  | { ok: true; branch: string | null }
  | { ok: false; status: number }

/**
 * Reads the default_branch for a GitHub repo.
 *
 * Returns `{ ok: true, branch }` on a successful HTTP response (branch may be
 * null/empty when the field is absent). Returns `{ ok: false, status }` on a
 * non-ok HTTP response so callers can distinguish a network/auth failure from
 * a missing field.
 *
 * Callers map failures to their own error types.
 */
export async function readDefaultBranch(
  config: { repo: string; token: string; apiBaseUrl: string },
  fetchImpl: typeof fetch
): Promise<ReadDefaultBranchResult> {
  const [owner, name] = config.repo.split('/')
  const res = await githubFetch(
    fetchImpl,
    `${config.apiBaseUrl}/repos/${owner}/${name}`,
    {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${config.token}`,
      },
      cache: 'no-store',
    },
    {}
  )
  if (!res.ok) return { ok: false, status: res.status }
  const payload = (await res.json()) as { default_branch?: string }
  const branch = payload.default_branch?.trim() || null
  return { ok: true, branch }
}

function repoLookupFailureCode(status: number): ContentApiErrorCode {
  if (status === 401 || status === 403) return 'GITHUB_AUTH_FAILED'
  if (status >= 500) return 'GITHUB_UNAVAILABLE'
  // 404 (repo not found — or a fine-grained PAT with no access to it), 422 and
  // any other 4xx stay a configuration problem: the branch cannot be verified.
  return 'UNSUPPORTED_CONFIGURATION'
}

function repoLookupFailureMessage(repo: string, status: number): string {
  if (status === 401 || status === 403) {
    return (
      `GitHub rejected the content credentials (${status}): repo lookup failed for "${repo}". ` +
      'Check GITHUB_CONTENT_TOKEN, or configure the GitHub App (GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY).'
    )
  }
  if (status >= 500) {
    return `GitHub repo lookup failed (${status}); the content repository is unreachable right now.`
  }
  return `GitHub repo lookup failed (${status}); cannot verify the content branch is safe.`
}

/**
 * Asserts the content branch is safe to write to — i.e. it is not the deploy
 * (default) branch of the repo. Fetches the repo's default_branch from the
 * GitHub API to obtain the ground-truth deploy branch, unless the caller
 * overrides it via `config.deployBranch`.
 *
 * Throws `ContentApiError('UNSUPPORTED_CONFIGURATION', …)` when:
 *   - `config.branch` is empty / whitespace-only
 *   - the repo lookup answers with a 4xx other than 401/403 (e.g. 404 — repo
 *     not found, or a fine-grained PAT with no access to it — or 422)
 *   - the deploy branch cannot be determined (no `config.deployBranch` and no
 *     `default_branch` in the repo lookup response)
 *   - `config.branch` equals the deploy branch (default or explicit)
 *
 * Also throws `ContentApiError('GITHUB_AUTH_FAILED', …)` when the repo lookup
 * itself answers 401/403, and `ContentApiError('GITHUB_UNAVAILABLE', …)` when
 * it answers 5xx, or the request never completes (network failure, or an
 * exhausted rate-limit retry) — see `repoLookupFailureCode` and
 * `classifyGithubReadFailure`. These two codes describe the
 * transport/credential, never the branch topology, so callers cannot mistake
 * them for the safety refusal above. Any other classification failure
 * (a code bug, e.g. malformed JSON) rethrows the original error unchanged,
 * not as a `ContentApiError`.
 *
 * Moved here (from `content-api.ts`) for PR A2: the writer-level deploy-branch
 * guard throws this from `content-writer.ts` directly, and `content-api.ts`
 * imports `content-writer.ts` — so the reverse import would cycle. Re-exported
 * from `content-api.ts` so every existing
 * `from '@archwayai/cms-core/content-api'` import keeps working.
 */
export async function assertContentBranchSafe(
  config: {
    repo: string
    token: string
    branch: string
    apiBaseUrl: string
    deployBranch?: string
  },
  fetchImpl: typeof fetch
): Promise<void> {
  if (!config.branch || !config.branch.trim()) {
    throw new ContentApiError(
      'UNSUPPORTED_CONFIGURATION',
      'GITHUB_CONTENT_BRANCH must be set (a dedicated non-deploy branch, e.g. "content").'
    )
  }

  let defaultBranchResult: ReadDefaultBranchResult
  try {
    defaultBranchResult = await readDefaultBranch(config, fetchImpl)
  } catch (error) {
    // fetch never completed: DNS/TLS/socket failure, or githubFetch gave up on
    // a 429. Not a configuration problem and not a safety refusal.
    //
    // This used to convert EVERY exception here into a blanket
    // GITHUB_UNAVAILABLE — including a malformed-JSON SyntaxError or any other
    // code-bug TypeError, silently swallowing a code bug behind a plausible
    // "unavailable" state. Run it through the SAME classifier the reader
    // boundary uses (`content-api-github-failure.ts`): a recognized
    // transport/rate-limit shape gets the typed, FIXED public message (never
    // interpolate the underlying error); anything else
    // rethrows BY IDENTITY so it fails loud instead of degrading.
    const classified = classifyGithubReadFailure(error)
    if (classified) throw classified
    throw error
  }

  if (!defaultBranchResult.ok) {
    throw new ContentApiError(
      repoLookupFailureCode(defaultBranchResult.status),
      repoLookupFailureMessage(config.repo, defaultBranchResult.status)
    )
  }

  const deploy = (config.deployBranch || defaultBranchResult.branch || '').trim()

  if (!deploy) {
    throw new ContentApiError(
      'UNSUPPORTED_CONFIGURATION',
      'Could not determine the deploy branch from the GitHub API response; refusing to proceed.'
    )
  }

  if (config.branch.trim() === deploy) {
    throw new ContentApiError(
      'UNSUPPORTED_CONFIGURATION',
      `GITHUB_CONTENT_BRANCH ("${config.branch}") must not equal the deploy branch ("${deploy}"). Use a dedicated content branch.`
    )
  }
}

function githubAppMintFailureMessage(status: number | undefined): string {
  const suffix = status !== undefined ? ` (${status})` : ''
  return (
    `Could not mint a GitHub App installation token${suffix}; nothing was written. Check ` +
    'GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY and that the App is installed on the content repo.'
  )
}

/**
 * Resolves `config.token` in place — the ONE owner of the App-over-PAT
 * precedence, shared by the writer (this call) and the content-API service
 * (`content-api.ts`'s `githubGuards.ensureToken` delegates here). A
 * configured GitHub App wins over any PAT, including one injected through
 * `options.github.token`: `resolveGitHubAppToken` is tried first, and its
 * result — when non-null — overwrites `config.token` unconditionally. Only
 * when no App is configured does a non-empty `config.token` survive, falling
 * back to `GITHUB_CONTENT_TOKEN` when even that is empty.
 *
 * A mint failure does NOT fall back to the PAT — that would silently defeat
 * an intentional App-only production cutover (the PAT may be rotated out or
 * dead). It throws a typed `ContentApiError`:
 *   - `GITHUB_AUTH_FAILED` for a mint rejection (4xx, a malformed PEM that
 *     can't sign, or any other non-5xx `GitHubAppTokenError`) — a
 *     configuration problem, not a transient one.
 *   - `GITHUB_UNAVAILABLE` for a 5xx mint response or a network failure
 *     (`TypeError('fetch failed')`, classified the same way the repo-lookup
 *     preflight above does).
 * The mint response body is never interpolated into the thrown message —
 * only a fixed, public-safe string naming the env vars to check.
 *
 * `config.apiBaseUrl` — the writer/service's EFFECTIVE, already-resolved
 * GitHub host (an injected `github.apiBaseUrl` option, else
 * `GITHUB_CONTENT_API_BASE_URL`, else the github.com default) — is passed
 * through to `resolveGitHubAppToken` so the mint request targets the SAME
 * host as every other GitHub call this config makes. Without this, a custom
 * injected `apiBaseUrl` (e.g. a GitHub Enterprise Server base) minted against
 * `GITHUB_CONTENT_API_BASE_URL`/github.com instead, silently splitting the
 * mint request from the repo-lookup/PUT/PR calls.
 *
 * Callers (`createGitHubTokenGuard`, shared by this module's
 * `createGitHubContentWriter` and `content-api.ts`'s `githubGuards`) call
 * this before EVERY operation rather than caching the outcome forever: a
 * success is cheap to re-resolve because `resolveInstallationToken`'s own
 * process-wide cache already returns instantly until the token is genuinely
 * near expiry, and a rejection is memoised there instead, per instance.
 */
export async function resolveGitHubContentToken(
  config: { token: string; apiBaseUrl: string },
  fetchImpl: typeof fetch
): Promise<void> {
  let appToken: string | null
  try {
    appToken = await resolveGitHubAppToken({ fetchImpl, apiBaseUrl: config.apiBaseUrl })
  } catch (error) {
    if (error instanceof GitHubAppTokenError) {
      throw new ContentApiError(
        error.status !== undefined && error.status >= 500
          ? 'GITHUB_UNAVAILABLE'
          : 'GITHUB_AUTH_FAILED',
        githubAppMintFailureMessage(error.status)
      )
    }
    // A network TypeError('fetch failed') maps to GITHUB_UNAVAILABLE; a
    // malformed-JSON SyntaxError or any other code bug rethrows BY IDENTITY
    // (same rule as assertContentBranchSafe above).
    const classified = classifyGithubReadFailure(error)
    if (classified) throw classified
    throw error
  }

  if (appToken) {
    config.token = appToken
  } else if (!config.token?.trim()) {
    config.token = process.env.GITHUB_CONTENT_TOKEN ?? ''
  }

  if (!config.token?.trim()) {
    throw new ContentApiError(
      'UNSUPPORTED_CONFIGURATION',
      'GitHub content auth is not configured: set GITHUB_APP_* or GITHUB_CONTENT_TOKEN.'
    )
  }
}

/**
 * The ONE owner of "how long is a resolved GitHub content token good for",
 * shared by this module's `createGitHubContentWriter` and `content-api.ts`'s
 * `githubGuards` — so the two never drift.
 *
 * `ensureToken()` calls `resolveGitHubContentToken` before EVERY operation
 * rather than caching its outcome for the writer/service's lifetime. A
 * SUCCESS is deliberately not memoised here: re-resolving is cheap, because
 * `resolveGitHubAppToken` → `resolveInstallationToken` already has its own
 * process-wide cache that returns the current token instantly until it is
 * genuinely near its ~1h expiry. Memoising success at THIS layer forever meant
 * a long-lived writer/service kept sending the FIRST installation token past
 * its expiry — every subsequent write/read then 401'd.
 *
 * A REJECTION IS memoised for the life of the returned guard: a broken App
 * config (or an exhausted PAT) should not be retried on every operation — a
 * retry needs a fresh guard, i.e. a fresh writer/service instance. This
 * preserves the original rejection-caching behaviour.
 */
export function createGitHubTokenGuard(
  config: { token: string; apiBaseUrl: string },
  fetchImpl: typeof fetch
): { ensureToken: () => Promise<void> } {
  let tokenFailure: Promise<never> | undefined
  const ensureToken = (): Promise<void> => {
    if (tokenFailure) return tokenFailure
    return resolveGitHubContentToken(config, fetchImpl).catch((error: unknown) => {
      const rejected: Promise<never> = Promise.reject(error)
      tokenFailure = rejected
      return rejected
    })
  }
  return { ensureToken }
}

/**
 * Ensures the dedicated content branch exists in the GitHub repo, creating it
 * from the deploy branch head if it is missing. Treats a 422 "Reference already
 * exists" response as success (concurrent-writer race tolerance).
 *
 * All GitHub calls go through `githubFetch`.
 */
export async function ensureContentBranch(input: {
  config: Required<GitHubContentWriterConfig>
  fetchImpl: typeof fetch
}): Promise<void> {
  const { config, fetchImpl } = input
  const [owner, name] = config.repo.split('/')
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${config.token}`,
  }

  // 1. Content branch already exists?
  const refUrl = `${config.apiBaseUrl}/repos/${owner}/${name}/git/ref/heads/${encodeURIComponent(config.branch)}`
  const refRes = await githubFetch(fetchImpl, refUrl, { headers, cache: 'no-store' }, {})
  if (refRes.ok) return
  if (refRes.status !== 404) {
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      `Content branch ref lookup failed (${refRes.status}).`
    )
  }

  // 2. Get the deploy head sha to branch from.
  let deploy: string | undefined = config.deployBranch
  if (!deploy) {
    const result = await readDefaultBranch(config, fetchImpl)
    if (!result.ok || !result.branch) {
      throw new ContentWriterError(
        'VALIDATION_ERROR',
        'Could not determine the deploy branch; cannot create the content branch.'
      )
    }
    deploy = result.branch
  }

  const baseUrl = `${config.apiBaseUrl}/repos/${owner}/${name}/git/ref/heads/${encodeURIComponent(deploy)}`
  const baseRes = await githubFetch(fetchImpl, baseUrl, { headers, cache: 'no-store' }, {})
  if (!baseRes.ok) {
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      `Deploy branch ref lookup failed (${baseRes.status}).`
    )
  }

  const baseSha = ((await baseRes.json()) as { object?: { sha?: string } }).object?.sha
  if (!baseSha) {
    throw new ContentWriterError('VALIDATION_ERROR', 'Deploy branch has no head sha.')
  }

  // 3. Create the content branch (treat 422 already-exists as success — race).
  const createRes = await githubFetch(
    fetchImpl,
    `${config.apiBaseUrl}/repos/${owner}/${name}/git/refs`,
    {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: `refs/heads/${config.branch}`, sha: baseSha }),
    },
    {}
  )
  if (createRes.ok) return
  if (createRes.status === 422) return // "Reference already exists" — another writer won
  throw new ContentWriterError(
    'VALIDATION_ERROR',
    `Content branch creation failed (${createRes.status}).`
  )
}

/**
 * The character class `topLevelFrontmatterKeys` already assumes when it reads
 * keys back. Values go through escapeYamlScalar; keys were interpolated RAW,
 * so `{'evil: 1\ntitle': 'x'}` emitted a second `title:` that shadowed the
 * real one. Not reachable from a form today — both actions take the key from
 * `descriptor.studio.groupBy`, a server-side constant, and only the VALUE
 * comes from FormData — but `fields` is typed `Record<string, unknown>` on an
 * exported function and stated no key contract. This is that contract.
 */
const FRONTMATTER_KEY_PATTERN = /^[A-Za-z0-9_-]+$/

function assertFrontmatterKey(key: string): void {
  if (!FRONTMATTER_KEY_PATTERN.test(key)) {
    // ContentWriterError, not a bare Error: it is this package's exported
    // failure contract and `app/studio/actions.ts` branches on
    // `instanceof ContentWriterError` to turn a writer failure into a
    // field-level message. Extracting this check out of
    // stringifyFrontmatterEntry originally dropped the type, which
    // silently downgraded this path to an unhandled generic error.
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      `Invalid frontmatter key ${JSON.stringify(key)}: expected letters, digits, "_" or "-".`
    )
  }
}

/**
 * Emit a frontmatter block.
 *
 * Emission used to be hand-rolled per entry. That code was written for
 * `faq` — an array of FLAT objects — and handled exactly that one level.
 * Anything deeper fell through to JavaScript's default coercion and wrote
 *
 *     items: [object Object]
 *
 * to disk. Silent corruption, the same class as the five data-loss defects
 * this branch already fixes.
 *
 * The `yaml` package was ALREADY a dependency: frontmatter.ts parses with
 * it. So only emission was hand-rolled, and only emission could disagree
 * with the reader. Both sides now use one library.
 *
 * The options are chosen to keep the shipped corpus stable rather than to
 * take the library's defaults:
 *
 *   defaultStringType QUOTE_DOUBLE  matches the previous quoting, so the
 *                                   21 existing files do not all churn.
 *   defaultKeyType    PLAIN         keys stay bare — topLevelFrontmatterKeys
 *                                   reads keys via topLevelFrontmatterKeyOf and
 *                                   withPreservedExtraFields depends on it.
 *   lineWidth 0                     never fold. The old emitter never
 *                                   wrapped, and a folded line would break
 *                                   the byte-for-byte block preservation
 *                                   withPreservedExtraFields relies on.
 */
/**
 * Drop `undefined` and `''` at every depth, before emitting.
 *
 * The hand-rolled emitter pruned these inline at each level, and the
 * library does not: it writes `alt: ""`. `normalizeAsset` (assets.ts)
 * ALWAYS returns an `alt`, so without this every hero with no alt text
 * would gain an `alt: ""` line — a diff on many files, for nothing.
 *
 * Caught by comparing against the previous emitter on an input with empty
 * values. The 1507-test suite did not catch it; the fixture that proved
 * "zero churn" happened to have a non-empty alt. Breadth of fixture, not
 * count of tests, is what found this.
 */
function pruneEmpty(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(pruneEmpty)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (nested === undefined || nested === '') continue
      out[key] = pruneEmpty(nested)
    }
    return out
  }
  return value
}

function emitFrontmatter(frontmatter: Record<string, unknown>): string {
  for (const key of Object.keys(frontmatter)) assertFrontmatterKey(key)

  const doc = new Document(pruneEmpty(frontmatter))

  // A sequence of plain scalars stays INLINE — `tags: ["one", "two"]` —
  // because that is what the previous emitter produced and what all 21
  // shipped files contain. Letting the library default it to a block
  // sequence would rewrite every post's tags for no reason and bury the
  // real change in review. A sequence containing maps or nested sequences
  // (faq, and now sections) still renders as a block, which is the shape
  // that was broken.
  visit(doc, (_key, node: unknown) => {
    if (isSeq(node) && node.items.every((item) => !isCollection(item))) {
      node.flow = true
    }
  })

  return doc
    .toString({
      defaultStringType: 'QUOTE_DOUBLE',
      defaultKeyType: 'PLAIN',
      lineWidth: 0,
      // No inner bracket padding: the previous emitter wrote
      // `["one", "two"]`, and the library defaults to `[ "one", "two" ]`.
      // One space per tag list across the corpus is still churn.
      flowCollectionPadding: false,
    })
    .trimEnd()
}

function isCollection(item: unknown): boolean {
  return typeof item === 'object' && item !== null && 'items' in (item as Node)
}

/**
 * Reject an unusable slug BEFORE any path is built.
 *
 * The rule itself lives in `content-types.ts` (`isValidSlug`) and is also
 * enforced at `relativePathFor`, the function that actually turns a slug into a
 * path. Checking here as well is deliberate: this layer raises a
 * `ContentWriterError` that every caller of the writer already handles and
 * surfaces, while the layout backstop is a hard throw for anything that reaches
 * the path builder another way. One rule, two layers.
 *
 * Why it matters: `path.join` normalises `..`, so a slug like `../../x` escapes
 * the collection directory and the write lands outside `content/` — on the
 * GitHub writer, outside the content directory of the deploy branch. Until this
 * check existed, the only slug validation in the codebase ran on the READ path.
 */
/**
 * The slug this write will use: validated, then trimmed, then derived.
 *
 * ORDER, and it is the whole point. Six call sites used to compute
 * `input.slug?.trim() || generateSlug(input.title)` BEFORE `assertSafeSlug`,
 * so a non-string slug from a direct caller threw a raw `TypeError` out of
 * `.trim()` — not `ContentWriterError('INVALID_SLUG')` — which meant it
 * bypassed every error mapping above and surfaced as a 500. The guard was
 * there; the trim ran first.
 *
 * `slugInputProblem` is the same helper the content API and ingest preflights
 * use, so all three surfaces answer "is this a usable slug" identically. An
 * absent slug is still derived from the title.
 */
function assertSafeSlugInput(slug: unknown): void {
  // The LENIENT contract: an absent slug is legal here because the caller
  // derives one from the title, and surrounding whitespace is trimmed before
  // use. `assertSafeSlug` is the STRICT one, for a slug that identifies an
  // existing document and is passed through unchanged.
  const problem = slugInputProblem(slug)
  if (problem) throw new ContentWriterError('INVALID_SLUG', withSlugGuidance(problem))
}

function resolveWriteSlug(input: { slug?: unknown; title: string }): string {
  assertSafeSlugInput(input.slug)
  const supplied = typeof input.slug === 'string' ? input.slug.trim() : ''
  // No slug means one is derived from the title, which calls `.trim()` on it:
  // a non-string title must be a field refusal here, not a TypeError (#178).
  if (!supplied) {
    // A slug is derived from the title, which must then be a real string.
    const problem = requiredStringProblem(input.title, 'title', ' (the slug is derived from it)')
    if (problem) throw new ContentWriterError('INVALID_FIELD', problem)
  }
  const slug = supplied || generateSlug(input.title)
  assertSafeSlug(slug)
  return slug
}

function assertSafeSlug(slug: unknown): asserts slug is string {
  // ONE message for one failure. This used to compose its own wording while
  // `resolveWriteSlug`, the content API and ingest all used
  // `slugInputProblem`, so the same rejection read differently depending on
  // which door it came through — and a test asserting on the text passed or
  // failed for the door, not the rule.
  const problem = slugProblem(slug)
  if (problem) {
    throw new ContentWriterError('INVALID_SLUG', withSlugGuidance(problem))
  }
}

/**
 * A base field the strict build would reject, refused before any IO (#156).
 * The build rejects it too, but under runtime reads a publish serves it first
 * and breaks every later build. Called at the top of each write entry point,
 * ahead of the GitHub writer's pull-request branch, so a refusal leaves
 * nothing behind. `baseFieldProblems` is the one owner of the rule.
 */
function assertBaseFields(input: object, base: unknown): void {
  const problems = baseFieldProblems(input as Record<string, unknown>, base)
  if (problems.length > 0) {
    throw new ContentWriterError('INVALID_FIELD', fieldProblemText(problems))
  }
}

/**
 * The base of a registered collection, for the field checks, or undefined.
 * A plain lookup, NOT `resolveContentType` in a try/catch: that would swallow
 * the fail-closed visibility refusal. Unknown and refused types still throw
 * where they always did, from the entry point's own resolution.
 */
function baseOf(contentTypes: readonly ContentTypeDescriptor[], collection: string): unknown {
  return contentTypes.find((t) => t.name === collection)?.base
}

/**
 * The date an article will be WRITTEN with must parse. An empty one is pruned
 * from the file and the build rejects the missing field. Entry points whose
 * date has no default (`writePost`, and `writeDocument` when one is supplied)
 * check it up front, before any IO; `updateDocument` defaults an empty date
 * to today, so only the serializer sees its resolved value.
 */
function assertResolvedDate(date: unknown): void {
  if (!isParseableDate(date)) {
    throw new ContentWriterError(
      'INVALID_FIELD',
      `date ${JSON.stringify(date)}: Invalid date string`
    )
  }
}

/**
 * The writer's REQUIRED strings. `requiredStringProblem` checks the type
 * before anything trims, so a missing or non-string field is a refusal, not a
 * TypeError (#178). A non-string is `INVALID_FIELD`; a blank one keeps its
 * `VALIDATION_ERROR` "is required".
 */
function assertRequiredStrings(input: object, names: readonly string[]): void {
  const record = input as Record<string, unknown>
  for (const name of names) {
    const problem = requiredStringProblem(record[name], name)
    if (problem) {
      const code = isBlankInput(record[name]) ? 'VALIDATION_ERROR' : 'INVALID_FIELD'
      throw new ContentWriterError(code, problem)
    }
  }
}

function validateWritePostInput(input: WritePostInput) {
  // The serializers are public exports too: a non-object is a refusal here,
  // not a TypeError, even for a caller that skips the writer.
  assertWriteInput(input)
  assertBaseFields(input, 'article')
  assertResolvedDate(input.date)
  assertRequiredStrings(input, ['title', 'description', 'author', 'content'])
}

function validateWritePageInput(input: WritePageInput) {
  assertWriteInput(input)
  assertBaseFields(input, 'page')
  assertRequiredStrings(input, ['title', 'description', 'content'])
}

/**
 * Every writer entry point takes an object; a programmatic caller passing
 * null or a primitive got a TypeError reading its first property (#178).
 */
function assertWriteInput(input: unknown): void {
  if (!isRecord(input)) {
    throw new ContentWriterError('INVALID_FIELD', 'the writer input must be an object')
  }
}

/**
 * A slug derived from a title, guaranteed to satisfy `isValidSlug`.
 *
 * It did not used to be. A title of `"..."`, `"🙂"` or `"   "` reduced to the
 * EMPTY STRING, and an empty slug wrote `blog/.mdx` — a dotfile the content
 * glob never matches, so the document existed on disk and appeared nowhere.
 * Since the writer now validates, that same title would instead throw
 * `VALIDATION_ERROR` blaming a slug the author never supplied. Neither is an
 * acceptable answer to "I titled my post with an emoji".
 *
 * Leading `-`/`.` are stripped (a leading dot is rejected by the rule, and a
 * leading hyphen is ugly in a permalink), and an empty result falls back to
 * `untitled`.
 *
 * The fallback is DETERMINISTIC rather than suffixed with a random id, which
 * matters here: this repo asserts byte-identical writer output
 * (`writeDocument for posts is byte-identical to writePost`), and a random
 * suffix would make two identical calls produce different files. A second
 * untitled document therefore surfaces as `SLUG_CONFLICT` — a clear, actionable
 * error telling the author to set a slug — rather than silently accumulating
 * `untitled-a1b2c3` files nobody can find.
 */
export function generateSlug(title: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[-.]+/, '')
    .replace(/-+$/, '')
  return slug || 'untitled'
}

/**
 * The frontmatter a post WOULD be written with, before validation and before
 * the emitter prunes empty values. The serializer is `validate` + this +
 * `emitFrontmatter`; it is exported so the writer/build agreement test can
 * judge a refused input by what would actually have been written (#178).
 *
 * INPUTS ARE NOT VALIDATED HERE — that is the point of it. Write through
 * `createContentWriter` or `serializePostDocument`, which refuse bad input.
 */
export function postFrontmatter(input: WritePostInput): Record<string, unknown> {
  const hero = normalizeAsset(input.hero)
  return {
    title: input.title,
    description: input.description,
    date: input.date,
    ...(input.updatedAt ? { updatedAt: input.updatedAt } : {}),
    author: input.author,
    ...(input.category ? { category: input.category } : {}),
    tags: input.tags,
    featured: input.featured ?? false,
    draft: input.draft ?? false,
    ...(hero ? { hero } : {}),
    ...(input.faq?.length ? { faq: input.faq } : {}),
    ...(input.workflow ? { workflow: input.workflow } : {}),
    // The type's own fields last and filtered — see serializePageDocument.
    // An article type declares extras too (changelog `version`/`changes`,
    // comparisons `subjects`/`verdict`), and only the PAGE serialiser had
    // this at first, so a changelog release still lost them on create.
    ...extraOnly(input.fields, BASE_OWNED_FRONTMATTER_KEYS),
  }
}

export function serializePostDocument(input: WritePostInput): string {
  validateWritePostInput(input)
  return `---\n${emitFrontmatter(postFrontmatter(input))}\n---\n\n${input.content.trim()}\n`
}

/** The page counterpart of {@link postFrontmatter}. */
export function pageFrontmatter(input: WritePageInput): Record<string, unknown> {
  const hero = normalizeAsset(input.hero)
  return {
    title: input.title,
    description: input.description,
    draft: input.draft ?? false,
    ...(input.navLabel ? { navLabel: input.navLabel } : {}),
    showInNavigation: input.showInNavigation ?? true,
    order: input.order ?? 100,
    ...(hero ? { hero } : {}),
    ...(input.workflow ? { workflow: input.workflow } : {}),
    // The type's own fields LAST, and filtered: a caller must not be able to
    // overwrite a base key by passing `title` or `draft` in here. PAGE_OWNED,
    // not BASE_OWNED — this serializer emits no `category`, so for a page-base
    // type it is an extra to write, not a base key to drop.
    ...extraOnly(input.fields, PAGE_OWNED_FRONTMATTER_KEYS),
  }
}

export function serializePageDocument(input: WritePageInput): string {
  validateWritePageInput(input)
  return `---\n${emitFrontmatter(pageFrontmatter(input))}\n---\n\n${input.content.trim()}\n`
}

/**
 * `postFrontmatter`/`pageFrontmatter` as the emitter would write them, with
 * empty values pruned — what the build would actually read. For the
 * agreement test; never used on a write path.
 */
export function emittedFrontmatter(frontmatter: Record<string, unknown>): Record<string, unknown> {
  return pruneEmpty(frontmatter) as Record<string, unknown>
}

/**
 * A CREATE's fields with its stable content id pinned: the caller's own
 * `contentId` when it passed one (an import keeping its id), else
 * `<type>:<slug>`. Create paths only — an update must never mint an id, or a
 * renamed document would lose its identity; its pinned id rides through
 * `withPreservedExtraFields` untouched.
 */
function withPinnedContentId(
  fields: Record<string, unknown> | undefined,
  typeName: string,
  slug: string
): Record<string, unknown> {
  const pinned = fields?.contentId
  if (pinned !== undefined) {
    // A caller-supplied id (an import keeping its id) is held to the build's
    // rule here, before any IO, rather than failing the next strict build.
    const problem = contentIdProblem(pinned, typeName)
    if (problem) throw new ContentWriterError('VALIDATION_ERROR', problem)
  }
  return {
    ...fields,
    contentId: typeof pinned === 'string' && pinned ? pinned : generateContentId(typeName, slug),
  }
}

/**
 * The ids documents of this type already pin, so a create never re-mints one
 * a RENAMED document still carries (its id is `<type>:<old-slug>`, and a new
 * document may legitimately take `<old-slug>`). The strict build would refuse
 * the duplicate anyway; checking here refuses nothing and loses nothing — the
 * new document just gets the next free id.
 */
async function localTakenContentIds(
  contentRoot: string,
  descriptor: ContentTypeDescriptor
): Promise<Set<string>> {
  const taken = new Set<string>()
  async function walk(dir: string) {
    let entries
    try {
      entries = await readdir(/*turbopackIgnore: true*/ dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.name.endsWith('.mdx')) {
        const id = pinnedContentIdOf(await readFile(/*turbopackIgnore: true*/ path, 'utf8'))
        if (id) taken.add(id)
      }
    }
  }
  await walk(join(contentRoot, descriptor.dir))
  return taken
}

/** blob sha → the contentId that blob pins (null: none). Blobs are immutable. */
const pinnedIdByBlobSha = new Map<string, string | null>()
const PINNED_ID_CACHE_MAX = 20_000
const GITHUB_ID_READ_CONCURRENCY = 8

/**
 * GitHub counterpart: one recursive tree read, then the type's files — each
 * blob read at most once per process, thanks to the sha-keyed cache.
 */
async function githubTakenContentIds(
  config: Required<GitHubContentWriterConfig>,
  fetchImpl: typeof fetch,
  descriptor: ContentTypeDescriptor
): Promise<Set<string>> {
  const { owner, name } = parseGitHubRepo(config.repo)
  const url = `${config.apiBaseUrl}/repos/${owner}/${name}/git/trees/${encodeURIComponent(config.branch)}?recursive=1`
  const response = await githubFetch(
    fetchImpl,
    url,
    {
      method: 'GET',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${config.token}` },
    },
    {}
  )
  // No branch yet means no documents yet.
  if (response.status === 404) return new Set()
  if (!response.ok) {
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      `GitHub tree read failed while checking content ids (${response.status}).`
    )
  }
  const payload = (await response.json()) as {
    truncated?: boolean
    tree?: Array<{ path: string; type: string; sha?: string }>
  }
  if (payload.truncated) {
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      'GitHub tree is truncated; cannot check content ids for uniqueness.'
    )
  }
  const root = toGitHubRepoPath(config, '')
  const prefix = toGitHubRepoPath(config, `${descriptor.dir}/`)
  const taken = new Set<string>()
  const entries = (payload.tree ?? []).filter(
    (e) => e.type === 'blob' && e.path.startsWith(prefix) && e.path.endsWith('.mdx')
  )
  // Content-addressed cache: a blob sha names immutable bytes, so an unchanged
  // file's id is never fetched twice. The first create on a branch reads each
  // file once (a few at a time); later creates read only what changed.
  const uncached = entries.filter((e) => !e.sha || !pinnedIdByBlobSha.has(e.sha))
  for (let i = 0; i < uncached.length; i += GITHUB_ID_READ_CONCURRENCY) {
    await Promise.all(
      uncached.slice(i, i + GITHUB_ID_READ_CONCURRENCY).map(async (entry) => {
        const relativePath = entry.path.slice(root.replace(/\/$/, '').length).replace(/^\//, '')
        // Raw media type, as the content reader reads: it avoids the Contents
        // API's ~1 MB base64 ceiling. By blob sha when the tree gives one.
        const fileUrl = entry.sha
          ? `${config.apiBaseUrl}/repos/${owner}/${name}/git/blobs/${entry.sha}`
          : `${config.apiBaseUrl}/repos/${owner}/${name}/contents/${encodeURIComponent(entry.path)}?ref=${encodeURIComponent(config.branch)}`
        const file = await githubFetch(
          fetchImpl,
          fileUrl,
          {
            method: 'GET',
            headers: {
              Accept: 'application/vnd.github.raw',
              Authorization: `Bearer ${config.token}`,
            },
          },
          {}
        )
        if (file.status === 404) return
        if (!file.ok) {
          throw new ContentWriterError(
            'VALIDATION_ERROR',
            `GitHub content read failed for ${relativePath} while checking content ids (${file.status}).`
          )
        }
        const id = pinnedContentIdOf(await file.text())
        if (entry.sha) {
          if (pinnedIdByBlobSha.size >= PINNED_ID_CACHE_MAX) pinnedIdByBlobSha.clear()
          pinnedIdByBlobSha.set(entry.sha, id)
        } else if (id) taken.add(id)
      })
    )
  }
  for (const entry of entries) {
    const id = entry.sha ? pinnedIdByBlobSha.get(entry.sha) : undefined
    if (id) taken.add(id)
  }
  return taken
}

/**
 * The lazy migration on update: a legacy file with no pinned id gets one on
 * its first save — the next FREE one, since a renamed document may already
 * pin `<type>:<slug>`. A file that already pins an id is returned untouched
 * (and costs no lookup).
 */
async function pinUniqueIfMissing(
  source: string,
  typeName: string,
  slug: string,
  taken: () => Promise<Set<string>>
): Promise<string> {
  if (pinnedContentIdOf(source)) return source
  const id = uniqueContentId(generateContentId(typeName, slug), await taken())
  return pinContentId(source, typeName, slug, id)
}

/**
 * Re-pin a freshly created document to the next free id when the generated
 * `<type>:<slug>` is already pinned elsewhere. A caller-supplied id is never
 * re-minted (it is the caller's identity to keep), so a clash with it is
 * REFUSED here, before any write — the strict build would reject the
 * duplicate, and the publish gate checks one document, not the corpus.
 */
async function withUniqueContentId(
  source: string,
  typeName: string,
  slug: string,
  fields: Record<string, unknown> | undefined,
  taken: () => Promise<Set<string>>
): Promise<string> {
  const supplied = fields?.contentId
  if (typeof supplied === 'string' && supplied) {
    if ((await taken()).has(supplied)) {
      throw new ContentWriterError(
        'CONTENT_ID_CONFLICT',
        `contentId "${supplied}" is already pinned by another ${typeName} document; choose a different id.`
      )
    }
    return source
  }
  const base = generateContentId(typeName, slug)
  const id = uniqueContentId(base, await taken())
  if (id === base) return source
  return source.replace(/^contentId: (["']?)([^"'\n]*)\1$/m, (line, quote, value) =>
    value === base ? `contentId: ${quote}${id}${quote}` : line
  )
}

/**
 * `fields` minus anything THIS serializer already owns.
 *
 * The owned set is per-base, not global: the page serializer has no
 * `category` slot, so for a page-base type `category` is an extra and must
 * be written through here — that is kb's required group key. Mirrors the
 * reader's PAGE_OWNED_FRONTMATTER_KEYS exactly.
 */
function extraOnly(
  fields: Record<string, unknown> | undefined,
  owned: ReadonlySet<string>
): Record<string, unknown> {
  if (!fields) return {}
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(fields)) {
    if (owned.has(k)) continue
    if (v === undefined || v === null || v === '') continue
    out[k] = v
  }
  return out
}

interface ResolvedDocumentPaths {
  absolutePath: string
  relativePath: string
  permalink: string
}

/**
 * Resolve a content-type descriptor by name from the provided registry.
 * Falls back to the built-in descriptors for 'posts' and 'pages' so existing
 * callers that do not supply a registry still work.
 */
function resolveTypeDescriptor(
  contentTypes: readonly ContentTypeDescriptor[],
  typeName: string
): ContentTypeDescriptor {
  return resolveContentType(contentTypes, typeName)
}

/**
 * Resolve a collection descriptor for mutation methods (`updateDocument`,
 * `publishDocument`, `deleteDocument`, `setReviewNote`).
 *
 * Falls back to `BUILTIN_CONTENT_TYPES` ONLY when `typeName` is absent from
 * `contentTypes` (preserving compatibility for callers passing a partial or
 * empty registry with built-in `'posts'`/`'pages'`). Never wraps
 * `resolveContentType` in a `try/catch`, so a registered type refused by
 * fail-closed checks (such as `visibility: 'internal'`) always propagates.
 */
function resolveCollectionDescriptor(
  contentTypes: readonly ContentTypeDescriptor[],
  typeName: string
): ContentTypeDescriptor {
  if (contentTypes.some((t) => t.name === typeName)) {
    return resolveContentType(contentTypes, typeName)
  }
  return resolveContentType(BUILTIN_CONTENT_TYPES, typeName)
}

/**
 * Path a NEW document is written to, honoring the configured `CONTENT_LAYOUT`
 * for article-based types. Page-based types are always flat. The public
 * permalink is basename-slug derived and independent of the on-disk layout.
 *
 * Accepts either a `ContentTypeDescriptor` (preferred for generic path) or the
 * legacy `ContentCollection` string ('posts'|'pages') for the back-compat
 * shims.
 */
function newDocumentPaths(
  contentRoot: string,
  input: {
    collection: string
    slug: string
    date?: string
    descriptor?: ContentTypeDescriptor
  }
): ResolvedDocumentPaths {
  const t = input.descriptor ?? resolveTypeDescriptor(BUILTIN_CONTENT_TYPES, input.collection)
  const relativePath = relativePathFor(t, getContentLayout(), input.slug, input.date)

  return {
    absolutePath: join(contentRoot, relativePath),
    relativePath,
    permalink: permalinkFor(t, input.slug),
  }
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
    const full = join(dir, entry.name)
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
 * Resolve an EXISTING document by slug, layout-agnostically.
 *
 * Because public URLs are derived from the basename slug, a document resolves
 * to the same URL no matter which directory holds it. We first check the
 * known-layout candidate paths, then fall back to a directory walk so a
 * hand-placed file at any depth is still found. This keeps reads and writes in
 * agreement regardless of `CONTENT_LAYOUT`.
 *
 * Accepts either a `ContentTypeDescriptor` (preferred for generic path) or the
 * legacy `ContentCollection` string ('posts'|'pages') for the back-compat
 * shims.
 */
async function findExistingDocumentPaths(
  contentRoot: string,
  input: {
    collection: string
    slug: string
    date?: string
    descriptor?: ContentTypeDescriptor
  }
): Promise<(ResolvedDocumentPaths & Pick<ContentTypeDescriptor, 'base'>) | null> {
  const t = input.descriptor ?? resolveTypeDescriptor(BUILTIN_CONTENT_TYPES, input.collection)
  const candidates = pathCandidatesFor(t, input.slug, input.date)

  for (const relativePath of candidates) {
    const absolutePath = join(contentRoot, relativePath)
    if (existsSync(/*turbopackIgnore: true*/ absolutePath)) {
      return { absolutePath, relativePath, permalink: permalinkFor(t, input.slug), base: t.base }
    }
  }

  // Fallback: directory walk for hand-placed or legacy files under the type's dir
  const collectionRoot = join(contentRoot, t.dir)
  const found = await findFileByName(collectionRoot, `${input.slug}.mdx`)
  if (found) {
    return {
      base: t.base,
      absolutePath: found,
      relativePath: relative(contentRoot, found),
      permalink: permalinkFor(t, input.slug),
    }
  }

  return null
}

function withPreservedUpdatedAt(
  existing: string,
  input: UpdateDocumentInput,
  descriptor?: ContentTypeDescriptor
): UpdateDocumentInput {
  // Only article-based types carry updatedAt (posts and article-like custom types).
  // For built-in pages and page-based types, skip.
  const isArticle = descriptor ? descriptor.base === 'article' : input.collection === 'posts'
  if (!isArticle || input.updatedAt) {
    return input
  }

  const existingUpdatedAt = extractFrontmatterString(existing, 'updatedAt')

  // Only a value the build accepts is carried. An unparseable stored one is
  // dropped, so the write REPAIRS the document instead of refusing it — a
  // refusal here would lock authors out of fixing it through the studio.
  if (!isParseableDate(existingUpdatedAt)) {
    return input
  }

  return { ...input, updatedAt: existingUpdatedAt }
}

/**
 * Re-seed the page-base nav fields the GENERIC studio editor does not collect.
 *
 * serializePageDocument defaults `order` to 100 and omits `navLabel` when
 * absent, so a save through the generic editor reset `order: 20` to 100 and
 * deleted `navLabel` on every help article — reordering the sidebar and
 * dropping the nav label, silently, on a save that touched only the body.
 *
 * Scoped to page-base types OTHER than the built-in `pages`, and that scope
 * is load-bearing rather than incidental: the built-in pages editor DOES
 * collect all three and normalises an empty navLabel to `undefined`
 * (app/studio/actions.ts:187), so for `pages` an absent value means CLEARED
 * and preserving it would defeat the clear. For a custom page-base type
 * there is no field at all, so absent unambiguously means "not collected".
 *
 * The trap this leaves: if the generic editor ever grows an `order` or
 * `navLabel` field, it must send the value on every save — an omitted one
 * will be preserved, not cleared. Same contract withPreservedUpdatedAt
 * already carries for `updatedAt`.
 */
function withPreservedNavFields(
  existing: string,
  input: UpdateDocumentInput,
  descriptor?: ContentTypeDescriptor
): UpdateDocumentInput {
  const isArticle = descriptor ? descriptor.base === 'article' : input.collection === 'posts'
  if (isArticle || !descriptor || descriptor.name === 'pages') {
    return input
  }

  const next = { ...input }
  if (next.order === undefined) {
    const existingOrder = extractFrontmatterNumber(existing, 'order')
    if (existingOrder !== undefined) next.order = existingOrder
  }
  if (next.navLabel === undefined) {
    const existingNavLabel = extractFrontmatterString(existing, 'navLabel')
    if (existingNavLabel) next.navLabel = existingNavLabel
  }
  if (next.showInNavigation === undefined) {
    const existingShow = extractFrontmatterBoolean(existing, 'showInNavigation')
    if (existingShow !== undefined) next.showInNavigation = existingShow
  }
  return next
}

/**
 * The owned set matching the serializer buildNextDocument will pick. Both
 * resolve the base identically, so preservation can never disagree with
 * emission about whether a key is a base field or an extra.
 */
function ownedKeysFor(
  descriptor: ContentTypeDescriptor | undefined,
  collection: string
): ReadonlySet<string> {
  const isArticle = descriptor ? descriptor.base === 'article' : collection === 'posts'
  return isArticle ? BASE_OWNED_FRONTMATTER_KEYS : PAGE_OWNED_FRONTMATTER_KEYS
}

/**
 * The values an update WRITES, after its defaults — the one derivation both
 * the entry check and `buildNextDocument` use. Checking the raw input instead
 * refused a `null` tags or title the update would have defaulted: stricter
 * than the build (#178).
 */
function resolveUpdateFields(input: UpdateDocumentInput): UpdateDocumentInput {
  return {
    ...input,
    title: input.title || input.slug,
    description: input.description || '',
    author: input.author || '',
    tags: input.tags || [],
    date: input.date || new Date().toISOString().slice(0, 10),
  }
}

function buildNextDocument(raw: UpdateDocumentInput, descriptor?: ContentTypeDescriptor) {
  const input = resolveUpdateFields(raw)
  // Use the descriptor's base to determine serialization strategy; fall back to
  // the legacy collection-string check so existing callers (which pass
  // 'posts'|'pages') are byte-identical.
  const isArticle = descriptor ? descriptor.base === 'article' : input.collection === 'posts'
  return isArticle
    ? serializePostDocument({
        title: input.title as string,
        description: input.description as string,
        content: input.content,
        author: input.author as string,
        category: input.category,
        tags: input.tags as string[],
        date: input.date as string,
        updatedAt: input.updatedAt,
        featured: input.featured,
        draft: input.draft,
        slug: input.slug,
        hero: input.hero,
        faq: input.faq,
        workflow: input.workflow,
        fields: input.fields,
      })
    : serializePageDocument({
        title: input.title as string,
        description: input.description as string,
        content: input.content,
        draft: input.draft,
        slug: input.slug,
        navLabel: input.navLabel,
        showInNavigation: input.showInNavigation,
        order: input.order,
        hero: input.hero,
        workflow: input.workflow,
        fields: input.fields,
      })
}

/**
 * An agent's re-ingest replaces the workflow block (new `receivedAt`): carry the existing
 * Studio review note across it (S5b), so the reviewer can check it was addressed and the queue
 * can mark the draft "Revised after send-back". A person's update passes no workflow and keeps
 * the whole block byte-exact (withPreservedWorkflow), so it never touches the note either.
 */
function withCarriedReviewNote(existing: string, input: UpdateDocumentInput): UpdateDocumentInput {
  if (!input.workflow || input.workflow.reviewNote) return input
  let note: unknown
  try {
    const workflow = parseFrontmatterData(existing).workflow
    note =
      workflow && typeof workflow === 'object'
        ? (workflow as Record<string, unknown>).reviewNote
        : undefined
  } catch {
    return input
  }
  if (!note || typeof note !== 'object' || Array.isArray(note)) return input
  const { note: text, by, at, receivedAt, bodyVersion } = note as Record<string, unknown>
  if (typeof text !== 'string' || typeof by !== 'string' || typeof at !== 'string') return input
  return {
    ...input,
    workflow: {
      ...input.workflow,
      reviewNote: {
        note: text,
        by,
        at,
        ...(typeof receivedAt === 'string' ? { receivedAt } : {}),
        ...(typeof bodyVersion === 'string' ? { bodyVersion } : {}),
      },
    },
  }
}

function withPreservedWorkflow(existing: string, next: string, workflow?: WorkflowProvenance) {
  if (workflow) {
    return next
  }

  const existingWorkflowBlock = extractTopLevelFrontmatterBlock(existing, 'workflow')

  if (!existingWorkflowBlock) {
    return next
  }

  return insertTopLevelFrontmatterBlock(next, existingWorkflowBlock)
}

/**
 * Which keys each serializer owns comes from frontmatter-keys.ts — the SAME
 * module the reader uses. The writer kept a private copy of this list, which
 * is exactly the divergence that module's own header warns about: "a key
 * present in one but not the other is exactly how a field gets written and
 * then dropped". It arrived through the one intentional difference —
 * PAGE_OWNED excludes `category` so kb can READ it, while the writer's copy
 * owned `category` unconditionally, so kb's required group key was filtered
 * out of `fields` and never written at all.
 */

/** Top-level frontmatter keys present in `source` (order-preserving). */
function topLevelFrontmatterKeys(source: string): string[] {
  const { frontmatterBlock } = splitFrontmatter(source)
  const keys: string[] = []
  for (const line of frontmatterBlock.split('\n')) {
    // Quoted and spaced keys too: a key this misses is a key
    // withPreservedExtraFields drops (a quoted `"contentId":` was dropped and
    // re-generated, orphaning its signals).
    const key = topLevelFrontmatterKeyOf(line.replace(/\r$/, ''))
    if (key) keys.push(key)
  }
  return keys
}

/**
 * Re-insert any top-level frontmatter block present in `existing` but NOT owned
 * by the serializers, preserving it byte-for-byte. Mirrors withPreservedWorkflow
 * but generalized to every unknown key.
 */
function withPreservedExtraFields(
  existing: string,
  next: string,
  owned: ReadonlySet<string>
): string {
  let out = next
  for (const key of topLevelFrontmatterKeys(existing)) {
    if (owned.has(key)) continue
    if (topLevelFrontmatterKeys(out).includes(key)) continue
    const block = extractTopLevelFrontmatterBlock(existing, key)
    if (block) out = insertTopLevelFrontmatterBlock(out, block)
  }
  return out
}

function resolveProvider(options?: { provider?: ContentWriterProvider }): ContentWriterProvider {
  return options?.provider ?? resolveContentWriterProvider()
}

/**
 * Where an ordinary save goes when no provider is passed: `CONTENT_WRITER_PROVIDER`, else
 * local. GitHub credentials alone never select GitHub. Exported so a surface that NAMES the
 * save target (Studio Home's status strip) shares this one decision.
 */
export function resolveContentWriterProvider(
  env: Record<string, string | undefined> = process.env
): ContentWriterProvider {
  return (env.CONTENT_WRITER_PROVIDER as ContentWriterProvider | undefined) ?? 'local'
}

function resolveGitHubConfig(options?: {
  github?: GitHubContentWriterConfig
}): Required<GitHubContentWriterConfig> {
  const deployBranchResolved =
    options?.github?.deployBranch ?? process.env.GITHUB_DEPLOY_BRANCH ?? ''
  const config = {
    repo: options?.github?.repo ?? process.env.GITHUB_CONTENT_REPO ?? '',
    token: options?.github?.token ?? process.env.GITHUB_CONTENT_TOKEN ?? '',
    branch: options?.github?.branch ?? process.env.GITHUB_CONTENT_BRANCH ?? 'content',
    basePath: options?.github?.basePath ?? process.env.GITHUB_CONTENT_BASE_PATH ?? 'content',
    apiBaseUrl:
      options?.github?.apiBaseUrl ??
      process.env.GITHUB_CONTENT_API_BASE_URL ??
      'https://api.github.com',
    mode:
      options?.github?.mode ??
      (process.env.GITHUB_CONTENT_MODE as 'direct' | 'pull-request' | undefined) ??
      'direct',
    branchPrefix:
      options?.github?.branchPrefix ?? process.env.GITHUB_CONTENT_BRANCH_PREFIX ?? 'content',
    deployBranch: deployBranchResolved,
  }

  if (!config.repo.trim()) {
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      'GitHub content writer requires GITHUB_CONTENT_REPO.'
    )
  }

  // A token is required UNLESS a GitHub App is configured — in that case the
  // installation token is minted lazily by the writer (`resolveGitHubContentToken`)
  // before its first GitHub op, and injected into config.token.
  if (!config.token.trim() && !getGitHubAppConfigFromEnv()) {
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      'GitHub content writer requires GITHUB_CONTENT_TOKEN (or a configured GitHub App).'
    )
  }

  return config
}

function parseGitHubRepo(repo: string) {
  const [owner, name] = repo.split('/')

  if (!owner || !name) {
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      'GITHUB_CONTENT_REPO must use the "owner/repo" format.'
    )
  }

  return { owner, name }
}

/**
 * Exported for tests: a POSIX runner cannot produce a Windows-shaped
 * `relativePath` end to end, so the normalisation has to be exercised directly.
 * Pure, and not part of the package's public surface by intent.
 */
export function toGitHubRepoPath(
  config: Pick<Required<GitHubContentWriterConfig>, 'basePath'>,
  relativePath: string
) {
  // POSIX SEPARATORS, ALWAYS. `relativePath` is built with `path.join`, which
  // follows the HOST — so on Windows it arrives as `blog\welcome.mdx` and this
  // used to hand GitHub `content/blog\welcome.mdx`. A GitHub repo path is a
  // remote identifier, not a filesystem path: it is `/`-separated regardless of
  // who is writing, so an author on Windows would have created a file whose
  // NAME contained a backslash, invisible to every other reader.
  //
  // Same principle as `content-tree.ts` on the read side: remote paths are
  // POSIX, never the host's.
  // FULLY canonical, not just separator-normalised. `filter(Boolean)` already
  // collapsed duplicate and trailing slashes; `.` and `..` segments survived,
  // so `blog/../x.mdx` reached GitHub verbatim. Unreachable through
  // `relativePathFor` today — `path.join` normalises both — but this function
  // is exported and takes any string, and a `..` in a REPO path is a traversal
  // on the remote, which is the whole thing this PR exists to prevent locally.
  const segments = relativePath.split(/[/\\]/).filter((part) => part && part !== '.')
  if (segments.includes('..')) {
    throw new ContentWriterError(
      'INVALID_SLUG',
      `Refusing to build a GitHub path from ${JSON.stringify(relativePath)}: a ".." segment would target a different directory in the repository.`
    )
  }
  return [normalizeBasePath(config.basePath), segments.join('/')].filter(Boolean).join('/')
}

function toGitHubVirtualPath(config: Required<GitHubContentWriterConfig>, relativePath: string) {
  return `github://${config.repo}@${config.branch}/${relativePath}`
}

function buildPullRequestBranchName(input: {
  config: Required<GitHubContentWriterConfig>
  collection: string
  slug: string
}) {
  return `${input.config.branchPrefix}/${input.collection}/${input.slug}-${Date.now()}`
}

function encodeContent(content: string) {
  return Buffer.from(content, 'utf8').toString('base64')
}

function decodeContent(content: string, encoding?: string) {
  if (encoding === 'base64') {
    return Buffer.from(content, 'base64').toString('utf8')
  }

  return content
}

async function readGitHubDocument(input: {
  config: Required<GitHubContentWriterConfig>
  fetchImpl: typeof fetch
  relativePath: string
}): Promise<{ sha: string; content: string } | null> {
  const { owner, name } = parseGitHubRepo(input.config.repo)
  const repoPath = toGitHubRepoPath(input.config, input.relativePath)
  const url = `${input.config.apiBaseUrl}/repos/${owner}/${name}/contents/${encodeURIComponent(repoPath)}?ref=${encodeURIComponent(input.config.branch)}`
  const response = await githubFetch(
    input.fetchImpl,
    url,
    {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${input.config.token}`,
      },
    },
    {}
  )

  if (response.status === 404) {
    return null
  }

  if (!response.ok) {
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      `GitHub content lookup failed for ${input.relativePath} (${response.status}).`
    )
  }

  const payload = (await response.json()) as {
    sha?: string
    content?: string
    encoding?: string
  }

  if (!payload.sha || !payload.content) {
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      `GitHub content lookup returned an incomplete payload for ${input.relativePath}.`
    )
  }

  return {
    sha: payload.sha,
    content: decodeContent(payload.content, payload.encoding),
  }
}

/**
 * GitHub counterpart of {@link findExistingDocumentPaths}: locate an existing
 * document, falling back to layout candidates so update/publish agree with the
 * studio reader. Accepts either a `ContentTypeDescriptor` (generic path) or the
 * legacy `ContentCollection` string ('posts'|'pages') for back-compat.
 */
async function resolveExistingGitHubDocument(input: {
  config: Required<GitHubContentWriterConfig>
  fetchImpl: typeof fetch
  collection: string
  slug: string
  date?: string
  descriptor?: ContentTypeDescriptor
}): Promise<{
  base: ContentTypeDescriptor['base']
  relativePath: string
  permalink: string
  existing: { sha: string; content: string }
} | null> {
  const t = input.descriptor ?? resolveTypeDescriptor(BUILTIN_CONTENT_TYPES, input.collection)
  const candidates = pathCandidatesFor(t, input.slug, input.date)

  for (const relativePath of candidates) {
    const existing = await readGitHubDocument({
      config: input.config,
      fetchImpl: input.fetchImpl,
      relativePath,
    })
    if (existing) {
      return { relativePath, permalink: permalinkFor(t, input.slug), base: t.base, existing }
    }
  }

  return null
}

async function writeGitHubDocument(input: {
  config: Required<GitHubContentWriterConfig>
  fetchImpl: typeof fetch
  relativePath: string
  source: string
  message: string
  sha?: string
  branch?: string
  /**
   * A version-checked write: a stale-sha 409/422 is the reviewer's
   * VERSION_MISMATCH ("reload"), not an operational failure.
   */
  conflictIsVersionMismatch?: boolean
}) {
  const { owner, name } = parseGitHubRepo(input.config.repo)
  const repoPath = toGitHubRepoPath(input.config, input.relativePath)
  const url = `${input.config.apiBaseUrl}/repos/${owner}/${name}/contents/${encodeURIComponent(repoPath)}`
  const response = await githubFetch(
    input.fetchImpl,
    url,
    {
      method: 'PUT',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${input.config.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: input.message,
        branch: input.branch ?? input.config.branch,
        content: encodeContent(input.source),
        ...(input.sha ? { sha: input.sha } : {}),
      }),
    },
    {}
  )

  if (input.conflictIsVersionMismatch && (response.status === 409 || response.status === 422)) {
    throw new ContentWriterError(
      'VERSION_MISMATCH',
      `${input.relativePath} changed on the content branch since it was read (${response.status}).`
    )
  }
  if (!response.ok) {
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      `GitHub content write failed for ${input.relativePath} (${response.status}).`
    )
  }
}

/** Contents API DELETE on the content branch; the blob sha refuses a concurrent change (409). */
async function deleteGitHubDocument(input: {
  config: Required<GitHubContentWriterConfig>
  fetchImpl: typeof fetch
  relativePath: string
  message: string
  sha: string
}) {
  const { owner, name } = parseGitHubRepo(input.config.repo)
  const repoPath = toGitHubRepoPath(input.config, input.relativePath)
  const url = `${input.config.apiBaseUrl}/repos/${owner}/${name}/contents/${encodeURIComponent(repoPath)}`
  const response = await githubFetch(
    input.fetchImpl,
    url,
    {
      method: 'DELETE',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${input.config.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ message: input.message, branch: input.config.branch, sha: input.sha }),
    },
    {}
  )
  if (response.status === 409 || response.status === 422) {
    throw new ContentWriterError(
      'VERSION_MISMATCH',
      `${input.relativePath} changed on the content branch since it was read (${response.status}).`
    )
  }
  // Gone between the read and the delete (a concurrent delete): the reviewer's "no longer
  // exists", never a server error.
  if (response.status === 404) {
    throw new ContentWriterError(
      'DOCUMENT_NOT_FOUND',
      `${input.relativePath} no longer exists on the content branch.`
    )
  }
  if (!response.ok) {
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      `GitHub content delete failed for ${input.relativePath} (${response.status}).`
    )
  }
}

async function createGitHubPullRequestBranch(input: {
  config: Required<GitHubContentWriterConfig>
  fetchImpl: typeof fetch
  branchName: string
}) {
  const { owner, name } = parseGitHubRepo(input.config.repo)
  const baseRefUrl = `${input.config.apiBaseUrl}/repos/${owner}/${name}/git/ref/heads/${encodeURIComponent(input.config.branch)}`
  const baseRefResponse = await githubFetch(
    input.fetchImpl,
    baseRefUrl,
    {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${input.config.token}`,
      },
    },
    {}
  )

  if (!baseRefResponse.ok) {
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      `GitHub base ref lookup failed for ${input.config.branch} (${baseRefResponse.status}).`
    )
  }

  const baseRefPayload = (await baseRefResponse.json()) as {
    object?: { sha?: string }
  }
  const baseSha = baseRefPayload.object?.sha

  if (!baseSha) {
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      `GitHub base ref lookup returned no sha for ${input.config.branch}.`
    )
  }

  const createRefUrl = `${input.config.apiBaseUrl}/repos/${owner}/${name}/git/refs`
  const createRefResponse = await githubFetch(
    input.fetchImpl,
    createRefUrl,
    {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${input.config.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ref: `refs/heads/${input.branchName}`,
        sha: baseSha,
      }),
    },
    {}
  )

  if (!createRefResponse.ok) {
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      `GitHub branch creation failed for ${input.branchName} (${createRefResponse.status}).`
    )
  }
}

async function createGitHubPullRequest(input: {
  config: Required<GitHubContentWriterConfig>
  fetchImpl: typeof fetch
  branchName: string
  title: string
  body: string
}) {
  const { owner, name } = parseGitHubRepo(input.config.repo)
  const url = `${input.config.apiBaseUrl}/repos/${owner}/${name}/pulls`
  const response = await githubFetch(
    input.fetchImpl,
    url,
    {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${input.config.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: input.title,
        head: input.branchName,
        base: input.config.branch,
        body: input.body,
      }),
    },
    {}
  )

  if (!response.ok) {
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      `GitHub pull request creation failed for ${input.branchName} (${response.status}).`
    )
  }
}

/**
 * Open a pull request with explicit `head`/`base` branches and return its URL +
 * number. Unlike the writer's internal pull-request mode (feature → content),
 * this is direction-agnostic — `propose_review` uses it for `content → deploy`.
 *
 * Opening a PR is NOT a write to the base branch, so the runtime deploy-branch
 * write refusal is unaffected; the caller is responsible for resolving a safe
 * `base`/`head`. On failure the GitHub error message is surfaced verbatim (e.g.
 * 422 "No commits between …" when there is nothing to propose).
 */
export async function openPullRequest(input: {
  config: { repo: string; token: string; apiBaseUrl: string }
  fetchImpl: typeof fetch
  head: string
  base: string
  title: string
  body: string
}): Promise<{ url: string; number: number }> {
  const { owner, name } = parseGitHubRepo(input.config.repo)
  const url = `${input.config.apiBaseUrl}/repos/${owner}/${name}/pulls`
  const response = await githubFetch(
    input.fetchImpl,
    url,
    {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${input.config.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: input.title,
        head: input.head,
        base: input.base,
        body: input.body,
      }),
    },
    {}
  )

  if (!response.ok) {
    const message = await response
      .clone()
      .json()
      .then((payload: { message?: string }) => payload.message)
      .catch(() => undefined)
    throw new ContentWriterError(
      'VALIDATION_ERROR',
      message
        ? `GitHub pull request creation failed (${response.status}): ${message}`
        : `GitHub pull request creation failed (${response.status}).`
    )
  }

  const payload = (await response.json()) as { html_url?: string; number?: number }
  return { url: payload.html_url ?? '', number: payload.number ?? 0 }
}

/**
 * Per-run isolation: commit a run's files as ONE atomic Git Data commit onto a
 * branch off the DEPLOY head, then open a PR `runBranch → deploy`. Because the
 * commit is parented on the deploy head and the tree layers only the run's files
 * over deploy's base tree, the PR diff is **exactly that run's drafts** — not the
 * whole `content → deploy` delta. Writes only the run branch + opens a PR; never
 * writes the deploy branch (the runtime refusal is unaffected).
 */
export async function openRunReviewPullRequest(input: {
  config: { repo: string; token: string; apiBaseUrl: string }
  fetchImpl: typeof fetch
  runBranch: string
  deployBranch: string
  files: Array<{ repoPath: string; content: string }>
  message: string
  title: string
  body: string
}): Promise<{ url: string; number: number }> {
  const { owner, name } = parseGitHubRepo(input.config.repo)
  const base = `${input.config.apiBaseUrl}/repos/${owner}/${name}`
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${input.config.token}`,
    'Content-Type': 'application/json',
  }
  const gh = (path: string, init: RequestInit) =>
    githubFetch(input.fetchImpl, base + path, init, {})
  const fail = (msg: string, status: number): never => {
    throw new ContentWriterError('VALIDATION_ERROR', `${msg} (${status}).`)
  }

  // 1. deploy head sha
  const refRes = await gh(`/git/ref/heads/${encodeURIComponent(input.deployBranch)}`, {
    method: 'GET',
    headers,
  })
  if (!refRes.ok) fail('deploy ref lookup failed', refRes.status)
  const deploySha = ((await refRes.json()) as { object?: { sha?: string } }).object?.sha
  if (!deploySha) fail('deploy ref returned no sha', refRes.status)

  // 2. deploy's base tree
  const commitRes = await gh(`/git/commits/${deploySha}`, { method: 'GET', headers })
  if (!commitRes.ok) fail('deploy commit lookup failed', commitRes.status)
  const baseTree = ((await commitRes.json()) as { tree?: { sha?: string } }).tree?.sha
  if (!baseTree) fail('deploy commit returned no tree', commitRes.status)

  // 3. create the run branch off deploy (tolerate already-exists)
  const createRefRes = await gh('/git/refs', {
    method: 'POST',
    headers,
    body: JSON.stringify({ ref: `refs/heads/${input.runBranch}`, sha: deploySha }),
  })
  if (!createRefRes.ok && createRefRes.status !== 422)
    fail('run branch creation failed', createRefRes.status)

  // 4. blobs for each file
  const treeEntries: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string }> = []
  for (const f of input.files) {
    const blobRes = await gh('/git/blobs', {
      method: 'POST',
      headers,
      body: JSON.stringify({ content: f.content, encoding: 'utf-8' }),
    })
    if (!blobRes.ok) fail(`blob create failed for ${f.repoPath}`, blobRes.status)
    const blobSha = ((await blobRes.json()) as { sha?: string }).sha ?? ''
    treeEntries.push({ path: f.repoPath, mode: '100644', type: 'blob', sha: blobSha })
  }

  // 5. tree layering the run's files over deploy's base tree
  const treeRes = await gh('/git/trees', {
    method: 'POST',
    headers,
    body: JSON.stringify({ base_tree: baseTree, tree: treeEntries }),
  })
  if (!treeRes.ok) fail('tree create failed', treeRes.status)
  const treeSha = ((await treeRes.json()) as { sha?: string }).sha

  // 6. commit parented on the deploy head → scoped diff
  const commitCreateRes = await gh('/git/commits', {
    method: 'POST',
    headers,
    body: JSON.stringify({ message: input.message, tree: treeSha, parents: [deploySha] }),
  })
  if (!commitCreateRes.ok) fail('commit create failed', commitCreateRes.status)
  const commitSha = ((await commitCreateRes.json()) as { sha?: string }).sha

  // 7. fast-forward the run branch ref to the new commit
  const patchRes = await gh(`/git/refs/heads/${encodeURIComponent(input.runBranch)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ sha: commitSha, force: true }),
  })
  if (!patchRes.ok) fail('run branch update failed', patchRes.status)

  // 8. PR run-branch → deploy
  return openPullRequest({
    config: input.config,
    fetchImpl: input.fetchImpl,
    head: input.runBranch,
    base: input.deployBranch,
    title: input.title,
    body: input.body,
  })
}

/**
 * One local mutation per document at a time, process-wide: a version-checked
 * delete or review note must not interleave with an update or publish of the same file between
 * its read and its write. Keyed before path resolution, so every method contends on one key.
 */
const localDocumentLocks = new Map<string, Promise<unknown>>()
function withLocalDocumentLock<T>(key: string, run: () => Promise<T>): Promise<T> {
  const prior = localDocumentLocks.get(key) ?? Promise.resolve()
  const next = prior.then(run, run)
  const settled = next.then(
    () => undefined,
    () => undefined
  )
  localDocumentLocks.set(key, settled)
  void settled.then(() => {
    if (localDocumentLocks.get(key) === settled) localDocumentLocks.delete(key)
  })
  return next
}

function createLocalContentWriter(input: {
  contentRoot: string
  environment: WriterEnvironment
  contentTypes: readonly ContentTypeDescriptor[]
}) {
  const { contentRoot, environment, contentTypes } = input

  /**
   * Creates take the same per-document lock as publish, update, delete and send back:
   * a create cannot interleave with them, and two concurrent creates of one slug cannot
   * both pass the collision check. An input whose slug cannot resolve runs unlocked and is
   * refused inside, as before.
   */
  const withLocalCreateLock = <T>(
    collection: unknown,
    write: { slug?: unknown; title: string } | null,
    run: () => Promise<T>
  ): Promise<T> => {
    let slug: string
    try {
      // Not a usable input: unlocked, and refused inside as before.
      if (!write || typeof collection !== 'string') return run()
      slug = resolveWriteSlug(write)
    } catch {
      return run()
    }
    return withLocalDocumentLock(`${contentRoot}\0${collection}\0${slug}`, run)
  }

  return {
    async writePost(input: WritePostInput): Promise<WritePostResult> {
      return withLocalCreateLock('posts', input, async () => {
        assertWriteInput(input)
        if (environment === 'production') {
          throw new ContentWriterError(
            'UNSUPPORTED_ENVIRONMENT',
            'Local file writes are disabled in production. Use a remote content writer adapter instead.'
          )
        }

        // The RESOLVED slug: `input.slug` is optional here and falls back to
        // one generated from the title, so asserting the input would both miss
        // the generated value and reject a legitimate omission.
        const slug = resolveWriteSlug(input)
        // Serialize (and so validate) BEFORE any IO, even the collision read:
        // a refused write touches nothing (#178).
        let source = serializePostDocument({
          ...input,
          slug,
          fields: withPinnedContentId(input.fields, POSTS_TYPE.name, slug),
        })

        // Slug uniqueness is enforced across the WHOLE tree, not just the target
        // directory: any same-basename file resolves to the same /blog/<slug> URL.
        const collision = await findExistingDocumentPaths(contentRoot, {
          collection: 'posts',
          slug,
          date: input.date,
        })
        if (collision) {
          throw new ContentWriterError('SLUG_CONFLICT', `A post already exists for slug "${slug}".`)
        }

        source = await withUniqueContentId(source, POSTS_TYPE.name, slug, input.fields, () =>
          localTakenContentIds(contentRoot, POSTS_TYPE)
        )

        const { absolutePath, relativePath, permalink } = newDocumentPaths(contentRoot, {
          collection: 'posts',
          slug,
          date: input.date,
        })

        await mkdir(/*turbopackIgnore: true*/ dirname(/*turbopackIgnore: true*/ absolutePath), {
          recursive: true,
        })
        await writeFile(/*turbopackIgnore: true*/ absolutePath, source, 'utf8')

        return {
          slug,
          permalink,
          absolutePath,
          relativePath,
        }
      })
    },
    async writePage(input: WritePageInput): Promise<WritePostResult> {
      return withLocalCreateLock('pages', input, async () => {
        assertWriteInput(input)
        if (environment === 'production') {
          throw new ContentWriterError(
            'UNSUPPORTED_ENVIRONMENT',
            'Local file writes are disabled in production. Use a remote content writer adapter instead.'
          )
        }

        // The RESOLVED slug: `input.slug` is optional here and falls back to
        // one generated from the title, so asserting the input would both miss
        // the generated value and reject a legitimate omission.
        const slug = resolveWriteSlug(input)
        // Serialize (and so validate) BEFORE any IO, even the collision read:
        // a refused write touches nothing (#178).
        let source = serializePageDocument({
          ...input,
          slug,
          fields: withPinnedContentId(input.fields, PAGES_TYPE.name, slug),
        })

        const collision = await findExistingDocumentPaths(contentRoot, {
          collection: 'pages',
          slug,
        })
        if (collision) {
          throw new ContentWriterError('SLUG_CONFLICT', `A page already exists for slug "${slug}".`)
        }

        source = await withUniqueContentId(source, PAGES_TYPE.name, slug, input.fields, () =>
          localTakenContentIds(contentRoot, PAGES_TYPE)
        )

        const { absolutePath, relativePath, permalink } = newDocumentPaths(contentRoot, {
          collection: 'pages',
          slug,
        })

        await mkdir(/*turbopackIgnore: true*/ dirname(/*turbopackIgnore: true*/ absolutePath), {
          recursive: true,
        })
        await writeFile(/*turbopackIgnore: true*/ absolutePath, source, 'utf8')

        return {
          slug,
          permalink,
          absolutePath,
          relativePath,
        }
      })
    },
    /**
     * Generic write for any registered content type. The descriptor is resolved
     * from the writer's `contentTypes` registry; article-based types use
     * `serializePostDocument`, page-based types use `serializePageDocument`.
     * Preserves byte-identical output to `writePost`/`writePage` for built-ins.
     */
    async writeDocument(input: WriteDocumentInput): Promise<WritePostResult> {
      return withLocalCreateLock((input as { type?: unknown } | null)?.type, input, async () => {
        assertWriteInput(input)
        if (environment === 'production') {
          throw new ContentWriterError(
            'UNSUPPORTED_ENVIRONMENT',
            'Local file writes are disabled in production. Use a remote content writer adapter instead.'
          )
        }

        const descriptor = resolveTypeDescriptor(contentTypes, input.type)
        // The RESOLVED slug: `input.slug` is optional here and falls back to
        // one generated from the title, so asserting the input would both miss
        // the generated value and reject a legitimate omission.
        const slug = resolveWriteSlug(input)
        // Serialize (and so validate) BEFORE any IO, even the collision read:
        // a refused write touches nothing (#178).
        let source =
          descriptor.base === 'article'
            ? serializePostDocument({
                title: input.title,
                description: input.description,
                content: input.content,
                author: input.author ?? '',
                category: input.category,
                tags: input.tags ?? [],
                date: input.date ?? new Date().toISOString().slice(0, 10),
                updatedAt: input.updatedAt,
                featured: input.featured,
                draft: input.draft,
                slug,
                hero: input.hero,
                faq: input.faq,
                workflow: input.workflow,
                fields: withPinnedContentId(input.fields, input.type, slug),
              })
            : serializePageDocument({
                title: input.title,
                description: input.description,
                content: input.content,
                draft: input.draft,
                slug,
                navLabel: input.navLabel,
                showInNavigation: input.showInNavigation,
                order: input.order,
                hero: input.hero,
                workflow: input.workflow,
                fields: withPinnedContentId(input.fields, input.type, slug),
              })

        const collision = await findExistingDocumentPaths(contentRoot, {
          collection: input.type,
          slug,
          date: input.date,
          descriptor,
        })
        if (collision) {
          throw new ContentWriterError(
            'SLUG_CONFLICT',
            `A ${descriptor.label.toLowerCase()} already exists for slug "${slug}".`
          )
        }

        source = await withUniqueContentId(source, input.type, slug, input.fields, () =>
          localTakenContentIds(contentRoot, descriptor)
        )

        const { absolutePath, relativePath, permalink } = newDocumentPaths(contentRoot, {
          collection: input.type,
          slug,
          date: input.date,
          descriptor,
        })

        await mkdir(/*turbopackIgnore: true*/ dirname(/*turbopackIgnore: true*/ absolutePath), {
          recursive: true,
        })
        await writeFile(/*turbopackIgnore: true*/ absolutePath, source, 'utf8')

        return { slug, permalink, absolutePath, relativePath }
      })
    },
    async updateDocument(input: UpdateDocumentInput) {
      return withLocalDocumentLock(
        `${contentRoot}\0${input?.collection}\0${input?.slug}`,
        async () => {
          assertWriteInput(input)
          // The RESOLVED values' TYPES, before the stored document is read, so a
          // type refusal makes no request. A blank required field is found by the
          // serializer after that read: a read only — no write, no branch.
          assertBaseFields(resolveUpdateFields(input), baseOf(contentTypes, input.collection))
          assertSafeSlug(input.slug)
          if (environment === 'production') {
            throw new ContentWriterError(
              'UNSUPPORTED_ENVIRONMENT',
              'Local file writes are disabled in production. Use a remote content writer adapter instead.'
            )
          }

          // Resolve the descriptor for custom types; fall back to built-ins ONLY
          // when the collection is absent from the registry (never swallowing a
          // fail-closed visibility refusal).
          const descriptor = resolveCollectionDescriptor(contentTypes, input.collection)

          const resolved = await findExistingDocumentPaths(contentRoot, {
            ...input,
            descriptor,
          })

          if (!resolved) {
            throw new ContentWriterError(
              'DOCUMENT_NOT_FOUND',
              `Unable to find ${input.collection} document for slug "${input.slug}".`
            )
          }

          const { absolutePath, relativePath, permalink } = resolved
          const existing = await readFile(/*turbopackIgnore: true*/ absolutePath, 'utf8')
          const nextInput = withCarriedReviewNote(
            existing,
            withPreservedNavFields(
              existing,
              withPreservedUpdatedAt(existing, input, descriptor),
              descriptor
            )
          )
          const nextDoc = withPreservedWorkflow(
            existing,
            buildNextDocument(nextInput, descriptor),
            input.workflow
          )
          await writeFile(
            /*turbopackIgnore: true*/
            absolutePath,
            // A legacy file that predates pinned ids gets one on its first update
            // (the migration, done lazily); a pinned id is never touched.
            await pinUniqueIfMissing(
              withPreservedExtraFields(
                existing,
                nextDoc,
                ownedKeysFor(descriptor, input.collection)
              ),
              descriptor.name,
              input.slug,
              () => localTakenContentIds(contentRoot, descriptor)
            ),
            'utf8'
          )

          return {
            slug: input.slug,
            permalink,
            absolutePath,
            relativePath,
          }
        }
      )
    },
    async publishDocument(input: PublishDocumentInput) {
      return withLocalDocumentLock(
        `${contentRoot}\0${input?.collection}\0${input?.slug}`,
        async () => {
          assertWriteInput(input)
          assertSafeSlug(input.slug)
          if (environment === 'production') {
            throw new ContentWriterError(
              'UNSUPPORTED_ENVIRONMENT',
              'Local file writes are disabled in production. Use a remote content writer adapter instead.'
            )
          }

          const descriptor = resolveCollectionDescriptor(contentTypes, input.collection)

          const resolved = await findExistingDocumentPaths(contentRoot, { ...input, descriptor })

          if (!resolved) {
            throw new ContentWriterError(
              'DOCUMENT_NOT_FOUND',
              `Unable to find ${input.collection} document for slug "${input.slug}".`
            )
          }

          const { absolutePath, permalink, relativePath } = resolved
          assertSameFile(relativePath, input)
          const existing = await readFile(/*turbopackIgnore: true*/ absolutePath, 'utf8')
          if (input.version !== undefined)
            assertSeenDraft(existing, { ...input, version: input.version })
          const next = publishDraftSource(existing, resolved.base)

          await writeFile(/*turbopackIgnore: true*/ absolutePath, next, 'utf8')

          return {
            slug: input.slug,
            permalink,
            absolutePath,
          }
        }
      )
    },

    async deleteDocument(input: DeleteDocumentInput) {
      return withLocalDocumentLock(
        `${contentRoot}\0${input?.collection}\0${input?.slug}`,
        async () => {
          assertWriteInput(input)
          assertSafeSlug(input.slug)
          if (environment === 'production') {
            throw new ContentWriterError(
              'UNSUPPORTED_ENVIRONMENT',
              'Local file writes are disabled in production. Use a remote content writer adapter instead.'
            )
          }
          const descriptor = resolveCollectionDescriptor(contentTypes, input.collection)
          const resolved = await findExistingDocumentPaths(contentRoot, { ...input, descriptor })
          if (!resolved) {
            throw new ContentWriterError(
              'DOCUMENT_NOT_FOUND',
              `Unable to find ${input.collection} document for slug "${input.slug}".`
            )
          }
          const { absolutePath, permalink, relativePath } = resolved
          assertSameFile(relativePath, input)
          assertDeletable(await readFile(/*turbopackIgnore: true*/ absolutePath, 'utf8'), input)
          await rm(/*turbopackIgnore: true*/ absolutePath)
          return { slug: input.slug, permalink, absolutePath }
        }
      )
    },

    async setReviewNote(input: SetReviewNoteInput) {
      return withLocalDocumentLock(
        `${contentRoot}\0${input?.collection}\0${input?.slug}`,
        async () => {
          assertWriteInput(input)
          assertSafeSlug(input.slug)
          if (environment === 'production') {
            throw new ContentWriterError(
              'UNSUPPORTED_ENVIRONMENT',
              'Local file writes are disabled in production. Use a remote content writer adapter instead.'
            )
          }
          const descriptor = resolveCollectionDescriptor(contentTypes, input.collection)
          const resolved = await findExistingDocumentPaths(contentRoot, { ...input, descriptor })
          if (!resolved) {
            throw new ContentWriterError(
              'DOCUMENT_NOT_FOUND',
              `Unable to find ${input.collection} document for slug "${input.slug}".`
            )
          }
          const { absolutePath, permalink, relativePath } = resolved
          assertSameFile(relativePath, input)
          const existing = await readFile(/*turbopackIgnore: true*/ absolutePath, 'utf8')
          assertSeenDraft(existing, input)
          await writeFile(
            /*turbopackIgnore: true*/ absolutePath,
            withReviewNote(existing, input.reviewNote),
            'utf8'
          )
          return { slug: input.slug, permalink, absolutePath }
        }
      )
    },
  }
}

function createGitHubContentWriter(input: {
  github: Required<GitHubContentWriterConfig>
  fetchImpl: typeof fetch
  contentTypes: readonly ContentTypeDescriptor[]
}) {
  const { github, fetchImpl, contentTypes } = input
  const usePullRequestMode = github.mode === 'pull-request'

  /**
   * The App-over-PAT token resolution at the WRITER (PR A4), not only at the
   * content-API service. Before this, a caller that built the raw writer
   * directly (the Studio actions) got an empty `config.token` in App-only
   * mode — `resolveGitHubConfig` allowed it through on the assumption the
   * token would already be resolved, but nothing in the writer ever minted
   * one. `createGitHubTokenGuard` (shared with `content-api.ts`'s
   * `githubGuards`) is the one owner of the App-over-PAT precedence AND of
   * how long a resolved token is trusted for — see its doc comment. A mint
   * failure never falls back to the PAT.
   */
  const { ensureToken } = createGitHubTokenGuard(github, fetchImpl)

  /**
   * The deploy-branch refusal at the WRITER, not only at the content-API
   * service. Every document mutation this adapter exposes calls this first
   * (after `ensureToken()` — the repo lookup this performs needs auth too),
   * so a caller that builds the raw writer directly (the Studio actions,
   * which do not all go through a guarded read first — see PR A2) cannot
   * commit to the deploy branch by misconfiguration.
   *
   * Memoised: one repository lookup per writer instance, UNLIKE `ensureToken`
   * above — this outcome depends only on static config (the branch names),
   * not on token freshness, so re-checking it on every operation would be
   * pure waste. A REJECTION is cached too (`??=` assigns the promise
   * reference on the first call regardless of how it settles), so a
   * transient failure (a network blip, a momentary 5xx) stays refused for
   * the life of this writer instance — a retry needs a new writer, not a
   * second call to this function.
   */
  let branchSafety: Promise<void> | undefined
  const ensureBranchSafe = (): Promise<void> =>
    (branchSafety ??= assertContentBranchSafe(github, fetchImpl))

  async function resolveBranchName(collection: string, slug: string) {
    if (!usePullRequestMode) {
      return undefined
    }

    const branchName = buildPullRequestBranchName({ config: github, collection, slug })
    await createGitHubPullRequestBranch({
      config: github,
      fetchImpl,
      branchName,
    })

    return branchName
  }

  async function finalizePullRequest(input: { branchName?: string; title: string; body: string }) {
    if (!input.branchName) {
      return
    }

    await createGitHubPullRequest({
      config: github,
      fetchImpl,
      branchName: input.branchName,
      title: input.title,
      body: input.body,
    })
  }

  function toResultBranch(relativePath: string, branchName?: string) {
    return toGitHubVirtualPath(
      {
        ...github,
        branch: branchName ?? github.branch,
      },
      relativePath
    )
  }

  return {
    async writePost(input: WritePostInput): Promise<WritePostResult> {
      assertWriteInput(input)
      // The RESOLVED slug: `input.slug` is optional here and falls back to
      // one generated from the title, so asserting the input would both miss
      // the generated value and reject a legitimate omission.
      const slug = resolveWriteSlug(input)
      // Serialize (and so validate) BEFORE any IO, even the collision read:
      // a refused write touches nothing (#178).
      let source = serializePostDocument({
        ...input,
        slug,
        fields: withPinnedContentId(input.fields, POSTS_TYPE.name, slug),
      })

      // The token first (the repo lookup below needs auth), then the
      // deploy-branch refusal — after validation (a refused input still
      // touches nothing, #178), before the first GitHub read.
      await ensureToken()
      await ensureBranchSafe()

      // Uniqueness across known layouts: a same-slug file in any of them maps to
      // the same /blog/<slug> URL, so creating a second would be a silent clash.
      const collision = await resolveExistingGitHubDocument({
        config: github,
        fetchImpl,
        collection: 'posts',
        slug,
        date: input.date,
      })
      if (collision) {
        throw new ContentWriterError('SLUG_CONFLICT', `A post already exists for slug "${slug}".`)
      }

      source = await withUniqueContentId(source, POSTS_TYPE.name, slug, input.fields, () =>
        githubTakenContentIds(github, fetchImpl, POSTS_TYPE)
      )

      const relativePath = postRelativePath(getContentLayout(), slug, input.date)
      const permalink = permalinkFor('posts', slug)
      const branchName = await resolveBranchName('posts', slug)

      await writeGitHubDocument({
        config: github,
        fetchImpl,
        relativePath,
        source,
        message: `Create ${relativePath}`,
        branch: branchName,
      })

      await finalizePullRequest({
        branchName,
        title: `Create ${input.title}`,
        body: `Create ${relativePath} through the GitHub content writer.`,
      })

      return {
        slug,
        permalink,
        absolutePath: toResultBranch(relativePath, branchName),
        relativePath,
      }
    },
    async writePage(input: WritePageInput): Promise<WritePostResult> {
      assertWriteInput(input)
      // The RESOLVED slug: `input.slug` is optional here and falls back to
      // one generated from the title, so asserting the input would both miss
      // the generated value and reject a legitimate omission.
      const slug = resolveWriteSlug(input)
      // Serialize (and so validate) BEFORE any IO, even the collision read:
      // a refused write touches nothing (#178).
      let source = serializePageDocument({
        ...input,
        slug,
        fields: withPinnedContentId(input.fields, PAGES_TYPE.name, slug),
      })

      // The token first (the repo lookup below needs auth), then the
      // deploy-branch refusal — after validation, before the first GitHub read.
      await ensureToken()
      await ensureBranchSafe()

      const collision = await resolveExistingGitHubDocument({
        config: github,
        fetchImpl,
        collection: 'pages',
        slug,
      })
      if (collision) {
        throw new ContentWriterError('SLUG_CONFLICT', `A page already exists for slug "${slug}".`)
      }

      source = await withUniqueContentId(source, PAGES_TYPE.name, slug, input.fields, () =>
        githubTakenContentIds(github, fetchImpl, PAGES_TYPE)
      )

      const relativePath = pageRelativePath(slug)
      const permalink = permalinkFor('pages', slug)
      const branchName = await resolveBranchName('pages', slug)

      await writeGitHubDocument({
        config: github,
        fetchImpl,
        relativePath,
        source,
        message: `Create ${relativePath}`,
        branch: branchName,
      })

      await finalizePullRequest({
        branchName,
        title: `Create ${input.title}`,
        body: `Create ${relativePath} through the GitHub content writer.`,
      })

      return {
        slug,
        permalink,
        absolutePath: toResultBranch(relativePath, branchName),
        relativePath,
      }
    },
    /**
     * Generic write for any registered content type (GitHub mode).
     */
    async writeDocument(input: WriteDocumentInput): Promise<WritePostResult> {
      assertWriteInput(input)
      const descriptor = resolveTypeDescriptor(contentTypes, input.type)
      // The RESOLVED slug: `input.slug` is optional here and falls back to
      // one generated from the title, so asserting the input would both miss
      // the generated value and reject a legitimate omission.
      const slug = resolveWriteSlug(input)
      // Serialize (and so validate) BEFORE any IO, even the collision read:
      // a refused write touches nothing (#178).
      let source =
        descriptor.base === 'article'
          ? serializePostDocument({
              title: input.title,
              description: input.description,
              content: input.content,
              author: input.author ?? '',
              category: input.category,
              tags: input.tags ?? [],
              date: input.date ?? new Date().toISOString().slice(0, 10),
              updatedAt: input.updatedAt,
              featured: input.featured,
              draft: input.draft,
              slug,
              hero: input.hero,
              faq: input.faq,
              workflow: input.workflow,
              fields: withPinnedContentId(input.fields, input.type, slug),
            })
          : serializePageDocument({
              title: input.title,
              description: input.description,
              content: input.content,
              draft: input.draft,
              slug,
              navLabel: input.navLabel,
              showInNavigation: input.showInNavigation,
              order: input.order,
              hero: input.hero,
              workflow: input.workflow,
              fields: withPinnedContentId(input.fields, input.type, slug),
            })

      // The token first (the repo lookup below needs auth), then the
      // deploy-branch refusal — after validation, before the first GitHub read.
      await ensureToken()
      await ensureBranchSafe()

      const collision = await resolveExistingGitHubDocument({
        config: github,
        fetchImpl,
        collection: input.type,
        slug,
        date: input.date,
        descriptor,
      })
      if (collision) {
        throw new ContentWriterError(
          'SLUG_CONFLICT',
          `A ${descriptor.label.toLowerCase()} already exists for slug "${slug}".`
        )
      }

      source = await withUniqueContentId(source, input.type, slug, input.fields, () =>
        githubTakenContentIds(github, fetchImpl, descriptor)
      )

      const relativePath = relativePathFor(descriptor, getContentLayout(), slug, input.date)
      const permalink = permalinkFor(descriptor, slug)
      const branchName = await resolveBranchName(input.type, slug)

      await writeGitHubDocument({
        config: github,
        fetchImpl,
        relativePath,
        source,
        message: `Create ${relativePath}`,
        branch: branchName,
      })

      await finalizePullRequest({
        branchName,
        title: `Create ${input.title}`,
        body: `Create ${relativePath} through the GitHub content writer.`,
      })

      return {
        slug,
        permalink,
        absolutePath: toResultBranch(relativePath, branchName),
        relativePath,
      }
    },
    async updateDocument(input: UpdateDocumentInput) {
      assertWriteInput(input)
      // The RESOLVED values' TYPES, before the stored document is read, so a
      // type refusal makes no request. A blank required field is found by the
      // serializer after that read: a read only — no write, no branch.
      assertBaseFields(resolveUpdateFields(input), baseOf(contentTypes, input.collection))
      assertSafeSlug(input.slug)
      const descriptor = resolveCollectionDescriptor(contentTypes, input.collection)

      // The token first (the repo lookup below needs auth), then the
      // deploy-branch refusal — after validation, before the first GitHub read.
      await ensureToken()
      await ensureBranchSafe()

      const resolved = await resolveExistingGitHubDocument({
        config: github,
        fetchImpl,
        collection: input.collection,
        slug: input.slug,
        date: input.date,
        descriptor,
      })

      if (!resolved) {
        throw new ContentWriterError(
          'DOCUMENT_NOT_FOUND',
          `Unable to find ${input.collection} document for slug "${input.slug}".`
        )
      }

      const { relativePath, permalink, existing } = resolved
      const nextInput = withCarriedReviewNote(
        existing.content,
        withPreservedNavFields(
          existing.content,
          withPreservedUpdatedAt(existing.content, input, descriptor),
          descriptor
        )
      )
      // Built (and so validated) BEFORE the pull-request branch exists.
      const source = await pinUniqueIfMissing(
        withPreservedExtraFields(
          existing.content,
          withPreservedWorkflow(
            existing.content,
            buildNextDocument(nextInput, descriptor),
            input.workflow
          ),
          ownedKeysFor(descriptor, input.collection)
        ),
        descriptor.name,
        input.slug,
        () => githubTakenContentIds(github, fetchImpl, descriptor)
      )
      const branchName = await resolveBranchName(input.collection, input.slug)

      await writeGitHubDocument({
        config: github,
        fetchImpl,
        relativePath,
        source,
        message: commitMessageWithNote(`Update ${relativePath}`, input.changeNote),
        sha: existing.sha,
        branch: branchName,
      })

      await finalizePullRequest({
        branchName,
        title: `Update ${input.title || input.slug}`,
        body: `Update ${relativePath} through the GitHub content writer.`,
      })

      return {
        slug: input.slug,
        permalink,
        absolutePath: toResultBranch(relativePath, branchName),
        relativePath,
      }
    },
    async publishDocument(input: PublishDocumentInput) {
      assertWriteInput(input)
      assertSafeSlug(input.slug)
      const descriptor = resolveCollectionDescriptor(contentTypes, input.collection)

      // The token first (the repo lookup below needs auth), then the
      // deploy-branch refusal — after validation, before the first GitHub read.
      await ensureToken()
      await ensureBranchSafe()

      const resolved = await resolveExistingGitHubDocument({
        config: github,
        fetchImpl,
        collection: input.collection,
        slug: input.slug,
        date: input.date,
        descriptor,
      })

      if (!resolved) {
        throw new ContentWriterError(
          'DOCUMENT_NOT_FOUND',
          `Unable to find ${input.collection} document for slug "${input.slug}".`
        )
      }

      const { relativePath, permalink, existing } = resolved
      assertSameFile(relativePath, input)
      if (input.version !== undefined) {
        assertSeenDraft(existing.content, { ...input, version: input.version })
      }
      const next = publishDraftSource(existing.content, resolved.base)
      const branchName = await resolveBranchName(input.collection, input.slug)

      await writeGitHubDocument({
        config: github,
        fetchImpl,
        relativePath,
        source: next,
        message: `Publish ${relativePath}`,
        sha: existing.sha,
        branch: branchName,
        // A version-checked publish: a stale-sha 409/422 is the reviewer's "reload".
        conflictIsVersionMismatch: input.version !== undefined,
      })

      await finalizePullRequest({
        branchName,
        title: `Publish ${input.slug}`,
        body: `Publish ${relativePath} through the GitHub content writer.`,
      })

      return {
        slug: input.slug,
        permalink,
        absolutePath: toResultBranch(relativePath, branchName),
        relativePath,
      }
    },

    async deleteDocument(input: DeleteDocumentInput) {
      assertWriteInput(input)
      assertSafeSlug(input.slug)
      const descriptor = resolveCollectionDescriptor(contentTypes, input.collection)
      // The deploy-branch refusal first, as for every write (writer-branch-safety), then D5:
      // a delete would need its own PR branch and review flow, so it is refused in v1 before
      // the document is read.
      await ensureToken()
      await ensureBranchSafe()
      if (usePullRequestMode) {
        throw new ContentWriterError(
          'UNSUPPORTED_MODE',
          'Discard is not available in pull-request mode yet.'
        )
      }
      const resolved = await resolveExistingGitHubDocument({
        config: github,
        fetchImpl,
        collection: input.collection,
        slug: input.slug,
        date: input.date,
        descriptor,
      })
      if (!resolved) {
        throw new ContentWriterError(
          'DOCUMENT_NOT_FOUND',
          `Unable to find ${input.collection} document for slug "${input.slug}".`
        )
      }
      const { relativePath, permalink, existing } = resolved
      assertSameFile(relativePath, input)
      assertDeletable(existing.content, input)
      await deleteGitHubDocument({
        config: github,
        fetchImpl,
        relativePath,
        // The ReviewRejectionEvent's reason and note persist in git history.
        message: commitMessageWithNote(`Discard ${relativePath}: ${input.reason}`, input.note),
        sha: existing.sha,
      })
      return { slug: input.slug, permalink, absolutePath: relativePath, relativePath }
    },

    async setReviewNote(input: SetReviewNoteInput) {
      assertWriteInput(input)
      assertSafeSlug(input.slug)
      const descriptor = resolveCollectionDescriptor(contentTypes, input.collection)
      await ensureToken()
      await ensureBranchSafe()
      // Refused in pull-request mode in v1, like Discard: the note would land on a PR branch
      // the queue never reads, so the send-back would never show.
      if (usePullRequestMode) {
        throw new ContentWriterError(
          'UNSUPPORTED_MODE',
          'Send back is not available in pull-request mode yet.'
        )
      }
      const resolved = await resolveExistingGitHubDocument({
        config: github,
        fetchImpl,
        collection: input.collection,
        slug: input.slug,
        date: input.date,
        descriptor,
      })
      if (!resolved) {
        throw new ContentWriterError(
          'DOCUMENT_NOT_FOUND',
          `Unable to find ${input.collection} document for slug "${input.slug}".`
        )
      }
      const { relativePath, permalink, existing } = resolved
      assertSameFile(relativePath, input)
      assertSeenDraft(existing.content, input)
      const source = withReviewNote(existing.content, input.reviewNote)
      await writeGitHubDocument({
        config: github,
        fetchImpl,
        relativePath,
        source,
        message: `Send back ${relativePath}`,
        sha: existing.sha,
        conflictIsVersionMismatch: true,
      })
      return { slug: input.slug, permalink, absolutePath: relativePath, relativePath }
    },
  }
}

export function createContentWriter(options?: {
  contentRoot?: string
  environment?: WriterEnvironment
  provider?: ContentWriterProvider
  github?: GitHubContentWriterConfig
  fetchImpl?: typeof fetch
  /**
   * Content-type registry for the generic writeDocument() path.
   * Defaults to BUILTIN_CONTENT_TYPES (posts + pages).
   * Custom types must be included here for writeDocument() to resolve them.
   * writePost/writePage shims always delegate to the built-in descriptors and
   * are unaffected by this option.
   */
  contentTypes?: readonly ContentTypeDescriptor[]
}) {
  const contentRoot = options?.contentRoot ?? join(process.cwd(), 'content')
  const environment =
    options?.environment ??
    ((process.env.NODE_ENV as WriterEnvironment | undefined) || 'development')
  const provider = resolveProvider(options)
  const contentTypes = options?.contentTypes ?? BUILTIN_CONTENT_TYPES

  if (provider === 'github') {
    return createGitHubContentWriter({
      github: resolveGitHubConfig(options),
      fetchImpl: options?.fetchImpl ?? fetch,
      contentTypes,
    })
  }

  return createLocalContentWriter({
    contentRoot,
    environment,
    contentTypes,
  })
}
