/**
 * Stable content ids.
 *
 * A slug is a file basename, so it is unique only WITHIN a collection: docs and
 * kb can both publish `getting-started`, and anything keyed by slug alone (reader
 * feedback, search clicks, a contact hand-off) cannot tell them apart. A slug
 * also changes on rename, which orphans every signal recorded against it.
 *
 * A content id is `<type>:<key>`, PINNED in frontmatter: generated once when
 * the document is created (the content writer) or by the one-off migration
 * (`scripts/pin-content-ids.mjs`), and never derived again. The strict build
 * requires it on every document, requires the prefix to be the document's own
 * type, and refuses two documents claiming one id (`findContentModelProblems`).
 *
 * No velite import: this is shared by the schema, the writer, the CI gate and
 * the signal endpoints, and must stay loadable in the Next server bundle.
 */

import { topLevelFrontmatterKeyOf } from './frontmatter-keys.ts'

/**
 * A content type's NAME grammar, which is the `<type>` half of every id:
 * lowercase letters, digits and hyphens, starting with a letter. Enforced by
 * `validateContentTypes`, so no registered type can mint an id the build rejects.
 */
export const CONTENT_TYPE_NAME_RE = /^[a-z][a-z0-9-]*$/

/**
 * A registered type name is the `<type>:` namespace of every id it mints, and
 * `fitContentId` only ever shortens the KEY half of an id, never the
 * namespace — so the name itself must leave room for a `:`, a non-empty key,
 * and a `-N` uniqueness suffix (from `uniqueContentId`) within CONTENT_ID_MAX
 * (120). 40 is generous for a type name (a human-chosen identifier, not a
 * slug) while leaving 79+ characters for the key and its suffix. Enforced by
 * `validateContentTypes` — the one place a type name is accepted — so this is
 * the SINGLE owner of the bound; `generateContentId`/`fitContentId` trust it
 * rather than re-checking.
 */
export const CONTENT_TYPE_NAME_MAX = 40

/** `<type>:<key>` — lowercase letters, digits and hyphens on both sides; max 120. */
export const CONTENT_ID_RE = /^[a-z][a-z0-9-]*:[a-z0-9]+(?:-[a-z0-9]+)*$/
export const CONTENT_ID_MAX = 120

export const CONTENT_ID_GUIDANCE =
  'contentId must look like "<type>:<key>" (lowercase letters, digits and hyphens), e.g. "kb:reset-password"'

export function isContentId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= CONTENT_ID_MAX && CONTENT_ID_RE.test(value)
}

/**
 * The id a NEW document is created with. Only the writer's create paths and
 * the migration call this; nothing reading content may, or a rename would
 * silently mint a new identity.
 */
export function generateContentId(typeName: string, slug: string): string {
  // The writer's slug rule is looser than the id grammar (it allows capitals,
  // "_", "." and any length), so the key is normalised: lowercase, runs of
  // anything else become "-", bounded so the whole id fits CONTENT_ID_MAX.
  const key =
    slug
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'untitled'
  return fitContentId(`${typeName}:${key}`, '')
}

/**
 * `id` + `suffix`, cutting the KEY (never the `<type>:` namespace) so the
 * result fits CONTENT_ID_MAX. `id` is always `<type>:<key>` here (both
 * callers build it that way), so the cut point is anchored to the first
 * `:` rather than to a byte offset — a long type name can never lose its
 * `:` and collapse into an id `CONTENT_ID_RE` rejects. `CONTENT_TYPE_NAME_MAX`
 * (enforced by `validateContentTypes`) is what guarantees room is left over
 * for a non-empty key plus this suffix.
 */
function fitContentId(id: string, suffix: string): string {
  const room = CONTENT_ID_MAX - suffix.length
  if (id.length <= room) return `${id}${suffix}`
  const colon = id.indexOf(':')
  if (colon === -1) {
    // Defensive only: every real caller passes `<type>:<key>`.
    return `${id.slice(0, room).replace(/-+$/, '')}${suffix}`
  }
  const namespace = id.slice(0, colon + 1) // "<type>:"
  const keyRoom = room - namespace.length
  const key = id
    .slice(colon + 1)
    .slice(0, Math.max(keyRoom, 0))
    .replace(/-+$/, '')
  return `${namespace}${key}${suffix}`
}

/** Why `value` is not a valid pinned id for a document of `typeName`, or null. */
export function contentIdProblem(value: unknown, typeName: string): string | null {
  if (value === undefined || value === null || value === '') {
    return `contentId is required: pin one in frontmatter, e.g. "${typeName}:<key>" (pnpm content:pin-ids adds it)`
  }
  if (!isContentId(value)) return CONTENT_ID_GUIDANCE
  if (!value.startsWith(`${typeName}:`)) {
    return `contentId "${value}" must start with "${typeName}:" (the document's own type)`
  }
  return null
}

/** The frontmatter block of `source` (LF or CRLF), or null when it has none. */
function frontmatterBounds(source: string): { eol: string; end: number } | null {
  const eol = source.startsWith('---\r\n') ? '\r\n' : source.startsWith('---\n') ? '\n' : null
  if (!eol) return null
  const end = source.indexOf(`${eol}---`, 3)
  return end === -1 ? null : { eol, end }
}

/**
 * The raw value after the top-level `contentId` key in `source`'s frontmatter,
 * or null when there is no such key. The key grammar (bare or quoted, optional
 * space before `:`) is topLevelFrontmatterKeyOf's — the SAME one the writer's
 * update path uses to preserve extras, so a key this recognises as pinned is a
 * key the rewrite keeps.
 */
function contentIdValueOf(source: string): string | null {
  const bounds = frontmatterBounds(source)
  if (!bounds) return null
  for (const line of source.slice(0, bounds.end).split(/\r?\n/)) {
    if (topLevelFrontmatterKeyOf(line) === 'contentId') return line.slice(line.indexOf(':') + 1)
  }
  return null
}

/** The contentId pinned in `source`'s frontmatter, unquoted, or null. */
export function pinnedContentIdOf(source: string): string | null {
  const raw = contentIdValueOf(source)
  if (raw === null) return null
  // The value may carry a trailing YAML comment.
  const value = raw
    .replace(/\s+#.*$/, '')
    .trim()
    .replace(/^(["'])(.*)\1$/, '$2')
  return value || null
}

/**
 * `base` if no document already pins it, else `base-2`, `base-3`, …: the id a
 * NEW document gets when a renamed document still pins `<type>:<slug>` for the
 * slug being reused. Never changes the renamed document's id.
 */
export function uniqueContentId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) {
    const candidate = fitContentId(base, `-${n}`)
    if (!taken.has(candidate)) return candidate
  }
}

/**
 * `source` with `contentId: <type>:<slug>` added as the last frontmatter key,
 * or unchanged when it already has one (bare or quoted key). Text-level (one
 * inserted line, in the file's own line ending), so every other byte of the
 * file is kept. Used by the one-off migration (`scripts/pin-content-ids.mjs`)
 * and by the writer when it updates a legacy file that predates pinned ids —
 * both are "pin once", never "re-derive".
 */
export function pinContentId(
  source: string,
  typeName: string,
  slug: string,
  /** The id to pin; defaults to the generated one (callers that checked uniqueness pass theirs). */
  id: string = generateContentId(typeName, slug)
): string {
  const bounds = frontmatterBounds(source)
  if (!bounds) return source
  if (contentIdValueOf(source) !== null) return source
  return `${source.slice(0, bounds.end)}${bounds.eol}contentId: ${id}${source.slice(bounds.end)}`
}
