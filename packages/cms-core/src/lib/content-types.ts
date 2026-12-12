/**
 * Content-type registry. A descriptor is the single source that drives the
 * Velite collection, the ContentSource read seam, the runtime Blob manifest
 * namespace, the api/writer type, the Blob render-key prefix, and the SEO
 * surfaces. posts + pages are the two seeded built-ins; a consumer adds a type
 * by composing a descriptor into the list (never by editing source).
 */

import { ASSET_PROVIDERS, isAssetProvider } from './asset-provider.ts'
import { CONTENT_ID_MAX, CONTENT_TYPE_NAME_MAX, CONTENT_TYPE_NAME_RE } from './content-id.ts'

// ContentTypeSurfaces fields (all optional; validated defaults applied by withSurfaceDefaults):
//   sitemap - listing/detail URLs in sitemap.xml (default true)
//   llms    - included in /llms.txt + /llms-full.txt (default false)
//   rss     - included in /feed.xml RSS (default false)
//   nav     - eligible for site navigation, e.g. pages (default false)
export interface ContentTypeSurfaces {
  sitemap?: boolean
  llms?: boolean
  rss?: boolean
  nav?: boolean
}

// ContentTypeDescriptor fields:
//   name      - PERMANENT identity key: Velite collection name, manifest namespace,
//               api/writer type, AND Blob render-key prefix (content/<name>/<slug>/<rev>.json;
//               content/<name>/<slug>.json for renders written before #681).
//               Renaming requires a reproject; it is NOT an in-place migration. Choose it
//               like a DB table name. Use `label` for anything human-facing/mutable.
//   label     - Mutable display string ('Post' | 'Page' | 'Comparison').
//   dir       - Content subdirectory under the content root.
//   pattern   - Velite glob; defaults to `${dir}/**/*.mdx`.
//   routeBase - Permalink prefix: '/blog' | '' | '/comparisons'. '' is reserved for pages.
//   base      - Shared starting field set: a preset ('article' = dated/authored;
//               'page' = nav-oriented) OR a raw Velite field-set object to compose from
//               when neither preset fits. `extraFields` merges on top.
//   extraFields - Type-specific frontmatter fields (Velite `s.*` declarations).
//   refine    - Object-level cross-field validation, applied inside the collection transform.
//   surfaces  - Which content surfaces include this type (see ContentTypeSurfaces).
//   visibility - 'public' (default). 'internal' is REJECTED by validateContentTypes
//               AND by resolveContentType (see assertVisibilitySupported below) —
//               a raw, unvalidated registry gets the same refusal. It is reserved,
//               not supported: this deployment cannot host confidential content, and
//               the field previously read as though it could.
//   studio    - Studio-surface presentation hints (icon, nav label). Cosmetic only;
//               never affects routing, Velite, or the Blob manifest.
export interface ContentTypeDescriptor {
  name: string
  label: string
  dir: string
  pattern?: string
  routeBase: string
  base: 'article' | 'page' | Record<string, unknown>
  extraFields?: Record<string, unknown>
  /** Object-level cross-field VALIDATION: throw on invalid combinations. Return value is ignored (not a transform). */
  refine?: (data: Record<string, unknown>) => void
  surfaces?: ContentTypeSurfaces
  /** 'public' (default). 'internal' is REJECTED by validateContentTypes and by
   *  resolveContentType — see assertVisibilitySupported in this file. It is
   *  reserved, not supported: this deployment cannot host confidential content. */
  visibility?: 'public' | 'internal'
  /**
   * Studio-surface presentation hints. Cosmetic only — nothing here may
   * change what is published or who can read it.
   *
   * `groupBy` names the frontmatter key this type groups its listing by:
   * 'section' for docs, 'category' for kb. lib/ds-nav.ts's `build()` already
   * takes the group key as a PARAMETER; buildDocsNav/buildKbNav were just
   * that map hard-coded. This makes it data, so the studio can group any
   * type's listing without knowing the type.
   *
   * `createBlocked` states WHY the studio cannot create this type yet, and
   * the create action refuses with that reason. Set it for a type whose
   * Velite-required fields the editor cannot collect — changelog needs
   * `version` + `changes.min(1)`, comparisons needs `subjects.min(2)`, and
   * neither has an editor field. Without it the studio either threw a bare
   * "author is required" or wrote a file that failed the next build. A
   * refused create beats a broken corpus; this is presentation-adjacent but
   * fails CLOSED, like assertVisibilitySupported above.
   */
  studio?: { icon?: string; navLabel?: string; groupBy?: string; createBlocked?: string }
}

// ResolvedContentType: a descriptor with surface + visibility defaults applied
// (sitemap on, others off; visibility 'public' unless set).
export interface ResolvedContentType extends ContentTypeDescriptor {
  surfaces: Required<ContentTypeSurfaces>
  visibility: 'public' | 'internal'
}

/**
 * Reserved studio route segments: a registered type's `name` must never collide
 * with one of these, or the static studio route (e.g. `/studio/review`) would be
 * shadowed by — or would shadow — a generic `/studio/[type]` listing.
 *
 * `signals`, `inbox`, `tags`, `edit`, `new`, `review`, `health`, `settings`,
 * `sign-in`, `content` are reserved for built-in static studio routes so custom
 * content types never collide with them.
 * `pages` is already unavailable via the plain duplicate-name check (it's a
 * seeded `BUILTIN_CONTENT_TYPES` entry), so it isn't listed here too.
 */
/**
 * The HARD `description` maximum per base type — the single source of truth for
 * BOTH the Velite schema (`articleBaseFields` / `pageBaseFields` in
 * `content-schema.mjs`) and the publish gate (`lintDraft`).
 *
 * These two had drifted apart once already, in opposite directions: the schema
 * enforced 160/180 while the gate only warned above 160, so the build rejected
 * documents the gate had admitted. Fixing that by hard-coding 160 in the gate
 * then rejected page-base documents the build ACCEPTS (a 176-char docs
 * description is legal at 180) — caught by CI, not by review. Two numbers in two
 * files cannot be kept in agreement by comment; they have to be one constant.
 *
 * A base not listed here has no `description` field of its own (the `raw` base),
 * so nothing to bound — see `descriptionMaxForBase`.
 */
/**
 * Hard `faq` bounds from `faqSchema` in `content-schema.mjs`. Unlike the
 * description maximum these are BASE-INDEPENDENT constants, so the publish gate
 * can enforce them unconditionally — there is no caller that legitimately does
 * not know them.
 *
 * They were warn-level in `content-lint.ts` while the schema treated them as
 * hard caps, which is the same publish-gate-vs-build-gate disagreement
 * `description` had: Studio would accept a 301-character question, commit it,
 * serve it under `CONTENT_READ_SOURCE=runtime`, and then every strict build
 * would fail until someone hand-edited the file.
 */
export const FAQ_BOUNDS = {
  /** `q: s.string().min(1).max(300)` */
  questionMax: 300,
  /** `a: s.string().min(1).max(1200)` */
  answerMax: 1200,
  /** `.max(20)` on the array */
  entriesMax: 20,
} as const

/**
 * Default `titleMaxLength` for `articleBaseFields` / `pageBaseFields`.
 *
 * CONFIGURABLE per consumer via `buildContentCollections({ titleMaxLength })`,
 * which is why the lint only enforces it when a caller passes the resolved
 * value. Guessing it would block a consumer who raised the bound — the same
 * false-block the description default caused.
 */
export const DEFAULT_TITLE_MAX = 100

/**
 * Whether a base declares the `faq` field at all.
 *
 * `faqSchema` is part of `articleBaseFields` ONLY — `pageBaseFields` (pages,
 * docs, kb) declares no `faq`, and its object schema accepts and strips the
 * unknown key. So a page-base document carrying an over-long faq is ACCEPTED by
 * `velite --strict` and must not be blocked by the gate: the hard faq caps are
 * base-dependent after all, and applying them everywhere was a false block on
 * exactly the documents the schema ignores.
 */
/**
 * The string-typed frontmatter fields a base actually DECLARES.
 *
 * Velite strips an unknown key and accepts the document, so type-checking a
 * field the base does not declare is a false block: `pageBaseFields` has no
 * `author`, `date`, `category` or `tags`, and a docs page carrying
 * `author: 42` builds fine. The first version of the type-parity check ran the
 * same field list against every base and blocked exactly those documents.
 *
 * Sources: `articleBaseFields` / `pageBaseFields` in `content-schema.mjs`.
 */
export function stringFieldsForBase(base: unknown): readonly string[] {
  const shared = ['title', 'description', 'heroImage', 'heroImageAlt', 'slug']
  if (base === 'article') {
    return [...shared, 'date', 'updatedAt', 'author', 'category']
  }
  if (base === 'page') return shared
  return []
}

/** Whether a base declares the `tags` array (article-base only). */
export function baseDeclaresTags(base: unknown): boolean {
  return base === 'article'
}

/**
 * Whether a descriptor declares a RAW field-map base (rather than 'article' /
 * 'page').
 *
 * `buildContentCollections` validates one with `s.object(fields)`, so
 * `velite --strict` enforces its required fields, types and bounds. Neither
 * gate path can: a raw base's values are Velite `s.*` schemas that live in
 * `velite.config.mjs`, the app registry is metadata-only and must not import
 * `s`, and the studio path must not import the schema module at all (it pulls
 * velite + esbuild into the Next server bundle and breaks `next build`).
 *
 * So both paths REFUSE, from the descriptor alone. Silence would be the leak
 * direction -- a publish that succeeds and then kills every later production
 * deploy -- and refusing on only one path is worse than either, because the
 * two gates must agree.
 */
export function isRawFieldMapBase(base: unknown): boolean {
  return !!base && typeof base === 'object'
}

/**
 * The refusal both gate paths raise for a raw field-map base.
 *
 * ONE owner, deliberately: the CI path (`validateBaseFrontmatter`) and the
 * studio path (`buildGateDoc`) reach it from different modules, and two copies
 * of a refusal cannot be kept in agreement by comment -- the same reason
 * `DESCRIPTION_MAX_BY_BASE` lives here.
 */
export const RAW_BASE_REFUSAL = {
  path: '(base)',
  message:
    'this content type declares a raw field-map base, whose constraints live in ' +
    '`velite.config.mjs` and are invisible to both gate paths, while `velite --strict` ' +
    'enforces them — publishing would commit a document the next build rejects. Declare ' +
    "the type with base 'article' or 'page' and put its own fields in `extraFields`",
} as const

/**
 * The one rule for what a slug may contain.
 *
 * Lives here because this module is a leaf — `content-layout.ts` (which turns a
 * slug into a path) and `studio-documents.ts` (which resolves one to a file)
 * both need it, and `studio-documents` already imports `content-layout`, so
 * putting it in either of those would be an import cycle. Same reason
 * `DESCRIPTION_MAX_BY_BASE` and `FAQ_BOUNDS` live here: a constraint with two
 * copies has no owner.
 *
 * Deliberately strict. A slug is not just a name — it selects a FILE PATH, and
 * `path.join` normalises `..`, so `../../x` escapes the collection directory
 * entirely. Allowing only `[a-zA-Z0-9._-]` means no separators (`/`, `\`), no
 * traversal, no whitespace, and nothing that needs URL-escaping in a permalink.
 */
export const SAFE_SLUG_RE = /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/

/**
 * The problem with a slug arriving from UNTRUSTED input, or null if there is none.
 *
 * Returns a message rather than throwing, because each write surface reports it
 * in its own error type — `ContentApiError` at the content API,
 * `ContentIngestError` at ingest — while the RULE stays here, in one place.
 * Two preflights with their own copies of this logic is exactly how they drift.
 *
 * TYPE FIRST, then trim. Both preflights originally called `.trim()` before
 * checking the type, so a JSON body with `slug: 123` (or `{}`, `[]`, `true`)
 * threw a TypeError, bypassed the error mapping and returned 500 — the exact
 * "the server broke" answer these guards exist to replace with a 400.
 *
 * ABSENT is not a problem: `undefined`, `null` and an empty/whitespace string
 * all mean "derive one from the title", which every writer does.
 */
export function slugInputProblem(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') return notAString(value)
  const slug = value.trim()
  if (!slug) return null
  return isValidSlug(slug) ? null : notUsable(value)
}

/**
 * The problem with a slug that is REQUIRED, or null if there is none.
 *
 * Strict where {@link slugInputProblem} is lenient, and the difference is not
 * cosmetic. `updateDocument` and `publishDocument` receive a slug that
 * identifies an EXISTING document and pass it through unchanged — nothing
 * trims it and nothing derives it — so `''`, `'   '` and `' welcome '` must all
 * be errors there. Under the lenient contract they passed the guard and failed
 * later in `relativePathFor` as a plain `Error`, which bypasses `INVALID_SLUG`
 * and the API's 400 mapping: a 500 for a bad request.
 *
 * Same message text either way; only the decision differs.
 */
export function slugProblem(value: unknown): string | null {
  if (typeof value !== 'string') return notAString(value)
  return isValidSlug(value) ? null : notUsable(value)
}

/** One wording for "not a string", so every surface reports it identically. */
function notAString(value: unknown): string {
  return `slug must be a string, received ${Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value}`
}

/** One wording for "not a usable slug". */
function notUsable(value: string): string {
  return `slug ${JSON.stringify(value)} is not usable: letters, digits, dot, underscore and hyphen only, and it must not start with a dot`
}

/**
 * The ONE explanation appended to every slug rejection, from every layer.
 *
 * It lives here, in the leaf that already owns `SAFE_SLUG_RE` and
 * `slugProblem`, because the writer and `relativePathFor` were each composing
 * their own wording — so the same rejection read differently depending on which
 * door caught it, and one of the two copies was wrong in a way the other was
 * not. The rule has one owner; so does the sentence that explains it.
 *
 * ROUTE-AGNOSTIC. Post, page and custom-type writes all share this text, and it
 * once said the permalink would be "/blog/." — true only for posts. Neither the
 * writer nor the layout resolver knows the route at this point, and inventing
 * one is worse than describing the shape.
 *
 * ACCURATE ABOUT LEADING DOTS, which the first version was not. Three rejected
 * shapes, three different reasons, and they were being conflated:
 *
 *   "a/b", "a\\b"  a separator selects a different DIRECTORY
 *   "..", "."       a bare path SEGMENT, not a name
 *   ".hidden"       a dotfile — ".hidden.mdx" — that the content glob never
 *                   matches, so the document exists and appears nowhere
 *
 * The old text explained ".hidden" with the middle reason, claiming it "makes
 * the permalink end in a bare '.' segment". It does not: it permalinks at
 * ".hidden".
 */
export const SLUG_GUIDANCE =
  'Separators ("/", "\\") and ".." segments would select a different directory. ' +
  'A leading dot does not, but it writes a dotfile — ".hidden" becomes ".hidden.mdx" — ' +
  'that the content glob never matches, so the document would exist and appear nowhere; ' +
  'and a slug of exactly "." or ".." is a bare path segment rather than a name. ' +
  'Try "hidden" rather than ".hidden".'

/** `problem` plus the shared explanation, as one sentence-joined message. */
export function withSlugGuidance(problem: string): string {
  return `${problem}. ${SLUG_GUIDANCE}`
}

/** Whether `slug` is safe to turn into a path or a permalink. */
export function isValidSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && SAFE_SLUG_RE.test(slug)
}

export function baseDeclaresFaq(base: unknown): boolean {
  return base === 'article'
}

export const DESCRIPTION_MAX_BY_BASE = {
  article: 160,
  page: 180,
} as const

/**
 * The `description` maximum a document of this base must satisfy, or
 * `undefined` when the base declares no `description` field.
 *
 * `base` may also be a raw field-set object (the `raw` base), which is why this
 * takes `unknown` rather than a union: callers hold `descriptor.base`.
 */
export function descriptionMaxForBase(base: unknown): number | undefined {
  if (base === 'article') return DESCRIPTION_MAX_BY_BASE.article
  if (base === 'page') return DESCRIPTION_MAX_BY_BASE.page
  return undefined
}

export const RESERVED_STUDIO_ROUTE_NAMES: readonly string[] = [
  'review',
  'health',
  'settings',
  'signals',
  'inbox',
  'tags',
  'sign-in',
  'edit',
  'new',
  'content',
  // S3: the Library listing (/studio/library) is a static route.
  'library',
]

export const POSTS_TYPE: ContentTypeDescriptor = {
  name: 'posts',
  label: 'Post',
  dir: 'blog',
  routeBase: '/blog',
  base: 'article',
  surfaces: { sitemap: true, llms: true, rss: true },
}

export const PAGES_TYPE: ContentTypeDescriptor = {
  name: 'pages',
  label: 'Page',
  dir: 'pages',
  routeBase: '',
  base: 'page',
  surfaces: { sitemap: true, nav: true },
}

export const BUILTIN_CONTENT_TYPES: readonly ContentTypeDescriptor[] = [POSTS_TYPE, PAGES_TYPE]

/**
 * FAIL CLOSED. 'internal' used to be accepted and merely asserted that every
 * surface flag was off. That is discovery, not authorization, and it was not
 * enough to make the label true:
 *
 *   - The Blob projection writes `access: 'public'` at deterministic keys
 *     (content/manifest.json, content/<type>/<slug>.json), and none of the
 *     three projection writers checks visibility. Bodies would sit at a
 *     guessable public URL that no application auth can protect.
 *   - Surface gating is not even uniform. `posts` bypasses it in
 *     app/sitemap.ts and app/feed.xml/route.ts, which reach for the type by
 *     name through dedicated helpers. The gate that did hold held partly by
 *     accident.
 *   - The public read seam (lib/content.ts) filters draft and date, never
 *     visibility, so any routed type flipped to internal keeps rendering.
 *
 * A half-enforced confidentiality boundary is worse than none, because
 * someone puts a runbook behind it. Supporting it needs a separate private
 * content repo, an authenticated deployment, isolated storage and retrieval,
 * and explicit promotion into public publishing — none of which exist here.
 *
 * The field is kept in the type rather than deleted ON PURPOSE: a deleted
 * field means a config can carry `visibility: 'internal'` and be silently
 * ignored. Declaring it and refusing it is the only way the mistake is loud.
 *
 * Called from `withSurfaceDefaults` (not just `validateContentTypes`) so a
 * caller who never runs a registry through `validateContentTypes` — e.g. a
 * raw registry handed straight to `resolveContentType`, `createContentApiService`,
 * `createContentWriter`, or `projectPublishedDocument` — still gets refused
 * rather than silently defaulting to 'public'/serving an unvalidated type.
 */
function assertVisibilitySupported(t: ContentTypeDescriptor): void {
  if (t.visibility !== 'internal') return
  throw new Error(
    `Content types: "${t.name}" declares visibility:"internal", which this configuration does not support. ` +
      `Internal content cannot be hosted safely here: the Blob projection writes public, deterministically-keyed objects with no visibility check, and the public read seam filters only draft and date. ` +
      `Serving confidential content requires a separate private content repository, an authenticated deployment, and isolated storage and retrieval — not a flag. ` +
      `If the content does not actually need confidentiality, remove the field (it defaults to 'public'). ` +
      `Otherwise this deployment is the wrong place for it — use a deployment built for it, not this flag.`
  )
}

function withSurfaceDefaults(t: ContentTypeDescriptor): ResolvedContentType {
  assertVisibilitySupported(t)
  return {
    ...t,
    surfaces: {
      sitemap: t.surfaces?.sitemap ?? true,
      llms: t.surfaces?.llms ?? false,
      rss: t.surfaces?.rss ?? false,
      nav: t.surfaces?.nav ?? false,
    },
    visibility: t.visibility ?? 'public',
  }
}

/**
 * Validate + resolve a composed registry. Throws a legible error on duplicate
 * name, duplicate/overlapping dir, or duplicate routeBase ('' reserved for the
 * built-in pages type). Returns descriptors with surface defaults applied.
 */
export function validateContentTypes(
  types: readonly ContentTypeDescriptor[]
): ResolvedContentType[] {
  const names = new Set<string>()
  const dirs: string[] = []
  const routeBases = new Set<string>()
  for (const t of types) {
    // The name is the `<type>:` prefix of every contentId the writer mints, so
    // it must satisfy the id grammar, or the next strict build rejects them.
    if (typeof t.name !== 'string' || !CONTENT_TYPE_NAME_RE.test(t.name))
      throw new Error(
        `Content types: name ${JSON.stringify(t.name)} is invalid — use lowercase letters, digits and hyphens, starting with a letter (e.g. "product-reviews"). The name prefixes every contentId.`
      )
    // The name also has to leave room, inside CONTENT_ID_MAX, for the ":", a
    // non-empty key and a "-N" uniqueness suffix — `fitContentId` shortens
    // only the key, never this namespace, so an unbounded name could mint an
    // id with no key left at all. One owner: CONTENT_TYPE_NAME_MAX.
    if (t.name.length > CONTENT_TYPE_NAME_MAX)
      throw new Error(
        `Content types: name "${t.name}" is ${t.name.length} characters — the maximum is ${CONTENT_TYPE_NAME_MAX}. ` +
          `The name is the "<type>:" namespace of every contentId (max ${CONTENT_ID_MAX} total), and only the key half is ever shortened, so a longer name would leave no room for a key.`
      )
    if (!t.dir || !t.dir.trim())
      throw new Error(`Content types: dir must be a non-empty string (got "" for "${t.name}").`)
    if (names.has(t.name)) throw new Error(`Content types: duplicate name "${t.name}".`)
    names.add(t.name)
    if (RESERVED_STUDIO_ROUTE_NAMES.includes(t.name))
      throw new Error(
        `Content types: "${t.name}" is a reserved studio route name (${RESERVED_STUDIO_ROUTE_NAMES.join(
          ', '
        )}) and cannot be used as a content type name — it would collide with a static /studio route.`
      )
    // FAIL CLOSED — see assertVisibilitySupported for the full rationale. Checked
    // here too (not just via the final withSurfaceDefaults map below) so this
    // throws before any of the other structural checks below it obscure the
    // reason with an unrelated error on the same malformed registry.
    assertVisibilitySupported(t)
    for (const d of dirs) {
      if (d === t.dir || `${d}/`.startsWith(`${t.dir}/`) || `${t.dir}/`.startsWith(`${d}/`)) {
        throw new Error(`Content types: dir "${t.dir}" overlaps existing dir "${d}".`)
      }
    }
    dirs.push(t.dir)
    if (t.routeBase !== '' && !t.routeBase.startsWith('/'))
      throw new Error(
        `Content types: routeBase "${t.routeBase}" for "${t.name}" must start with "/" (or be "" for the root pages type).`
      )
    if (routeBases.has(t.routeBase)) {
      const hint =
        t.routeBase === '' ? ' (routeBase "" is already in use by the built-in pages type)' : ''
      throw new Error(`Content types: duplicate routeBase "${t.routeBase}"${hint}.`)
    }
    routeBases.add(t.routeBase)
  }
  return types.map(withSurfaceDefaults)
}

/**
 * Resolve one type by name from a (validated or raw) registry; throws if absent
 * or if the found descriptor declares visibility:"internal" (see
 * assertVisibilitySupported) — a raw registry gets the same fail-closed refusal
 * as one run through validateContentTypes.
 */
export function resolveContentType(
  types: readonly ContentTypeDescriptor[],
  name: string
): ResolvedContentType {
  const found = types.find((t) => t.name === name)
  if (!found) throw new Error(`Unknown content type "${name}".`)
  return withSurfaceDefaults(found)
}

/** Velite glob pattern for a descriptor; defaults to the dir with a recursive mdx match. */
export function patternFor(t: ContentTypeDescriptor): string {
  return t.pattern ?? `${t.dir}/**/*.mdx`
}

/** Exactly Velite `s.isodate()`'s refinement: `!isNaN(Date.parse(value))`. */
export function isParseableDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

/**
 * TWO definitions of "absent", because a date can be missing in two ways that
 * mean different things, and conflating them makes one side looser than the
 * build:
 *
 * - INPUT (`inputDateProblem`): what a caller sends to the writer, API or
 *   ingest. `undefined`, `null` and `''` are absent — every caller defaults
 *   them (a create stamps today, an update keeps or stamps).
 * - STORED (`storedDateProblem`): the raw YAML value already in a file, as the
 *   build sees it. Only a missing key is absent. `''`, `null`, and any
 *   non-string (YAML `date: 2026` is a NUMBER) are problems, exactly as
 *   Velite's string-only `s.isodate()` rejects them.
 */
/** One problem with one base field. `field` is the frontmatter key it concerns. */
export interface FieldProblem {
  field: string
  message: string
}

/**
 * A value for a refusal message, which must never throw: `JSON.stringify`
 * throws on a circular object or a BigInt, and a TypeError there was a 500
 * where a 400 was meant. Long values are cut so a message stays readable.
 */
function describeValue(value: unknown): string {
  let text: string
  try {
    text = JSON.stringify(value) ?? String(value)
  } catch {
    text = `<${Array.isArray(value) ? 'array' : typeof value}>`
  }
  return text.length > 80 ? `${text.slice(0, 77)}...` : text
}

const invalidDate = (field: string, value: unknown): FieldProblem => ({
  field,
  message: `${field} ${describeValue(value)}: Invalid date string`,
})
const wrongType = (field: string, value: unknown, expected: string): FieldProblem => ({
  field,
  message: `${field} ${describeValue(value)}: expected ${expected}`,
})

export function inputDateProblem(field: string, value: unknown): FieldProblem | null {
  if (value === undefined || value === null || value === '') return null
  return isParseableDate(value) ? null : invalidDate(field, value)
}

export function storedDateProblem(
  field: string,
  value: unknown,
  required = false
): FieldProblem | null {
  if (value === undefined) return required ? { field, message: `${field}: is required` } : null
  return isParseableDate(value) ? null : invalidDate(field, value)
}

export function heroMetadataProblems(hero: unknown): FieldProblem[] {
  if (!isRecord(hero)) return []
  const problems: FieldProblem[] = []
  for (const field of ['width', 'height'] as const) {
    const value = hero[field]
    if (value !== undefined && (typeof value !== 'number' || Number.isNaN(value))) {
      problems.push(wrongType(`hero.${field}`, value, 'a number'))
    }
  }
  if (hero.provider !== undefined && !isAssetProvider(hero.provider)) {
    problems.push(wrongType('hero.provider', hero.provider, `one of ${ASSET_PROVIDERS.join(', ')}`))
  }
  return problems
}

/**
 * `faqSchema` exactly (content-schema.mjs): an array of at most
 * `FAQ_BOUNDS.entriesMax` entries, each `{ q, a }` strings of length 1..max.
 */
function faqProblem(value: unknown): FieldProblem | null {
  const expected = `a list of at most ${FAQ_BOUNDS.entriesMax} { q, a } entries`
  if (!Array.isArray(value) || value.length > FAQ_BOUNDS.entriesMax) {
    return wrongType('faq', value, expected)
  }
  // `Array.from`, not `.some()` directly: `.some()` skips array HOLES, so a
  // sparse faq passed while the build, which reads every index, rejected it.
  const bad = Array.from(value).some((entry) => {
    const { q, a } = (entry ?? {}) as { q?: unknown; a?: unknown }
    return (
      typeof q !== 'string' ||
      typeof a !== 'string' ||
      q.length < 1 ||
      q.length > FAQ_BOUNDS.questionMax ||
      a.length < 1 ||
      a.length > FAQ_BOUNDS.answerMax
    )
  })
  return bad ? wrongType('faq', value, expected) : null
}

/**
 * Problems in the base fields a CALLER's input would write, for this base.
 *
 * Each check fires only when the serializer would EMIT the value, and uses the
 * schema's own predicate (content-schema.mjs `articleBaseFields` /
 * `pageBaseFields`). A value the serializer defaults or drops is not a
 * problem, or the writer would refuse what the build accepts:
 *   - `featured`, `showInNavigation`, `order`, `tags`: defaulted when
 *     null/undefined, or when `''` (the emitter prunes a top-level empty
 *     string, and the build then applies its default)
 *   - `navLabel`: emitted only when truthy
 *   - `faq`: emitted only when it has a truthy `length`
 * `title`/`description`/`author` are type-checked so a non-string is a 400,
 * not a TypeError from `.trim()`; their REQUIRED-ness stays with the writer.
 */
export function baseFieldProblems(input: Record<string, unknown>, base: unknown): FieldProblem[] {
  if (base !== 'article' && base !== 'page') return []
  const out: (FieldProblem | null)[] = []
  const str = (field: string) => {
    const v = input[field]
    if (v !== undefined && typeof v !== 'string') out.push(wrongType(field, v, 'a string'))
  }
  str('title')
  str('description')
  // `draft ?? false`, and a top-level '' is pruned: anything else must be a boolean.
  if (!absentOrPruned(input.draft) && typeof input.draft !== 'boolean') {
    out.push(wrongType('draft', input.draft, 'true or false'))
  }
  const hero = input.hero
  if (isRecord(hero)) {
    const notString = (v: unknown) => v !== undefined && v !== null && typeof v !== 'string'
    for (const key of ['src', 'key'] as const) {
      if (notString(hero[key])) out.push(wrongType(`hero.${key}`, hero[key], 'a string'))
    }
    const emitted = [hero.src, hero.key].some((v) => typeof v === 'string' && v.trim() !== '')
    if (emitted) {
      if (notString(hero.alt)) out.push(wrongType('hero.alt', hero.alt, 'a string'))
      out.push(
        ...heroMetadataProblems({
          width: hero.width || undefined,
          height: hero.height || undefined,
          provider: absentOrPruned(hero.provider) ? undefined : hero.provider,
        })
      )
    }
  }
  // S2c: the shared-base `sample` flag reaches disk only through `fields`, and
  // the build's schema is `s.boolean().optional()`: refuse anything else
  // before IO, or a writer caller commits a document the next build rejects.
  const fields = input.fields
  if (isRecord(fields) && fields.sample !== undefined && typeof fields.sample !== 'boolean') {
    out.push(wrongType('fields.sample', fields.sample, 'true or false'))
  }
  if (base === 'article') {
    str('author')
    out.push(inputDateProblem('date', input.date))
    // `updatedAt` is emitted only when TRUTHY (the serializer drops 0, false
    // and ''), so only a truthy one can be a problem.
    if (input.updatedAt) out.push(inputDateProblem('updatedAt', input.updatedAt))
    const tags = input.tags
    if (tags !== undefined && tags !== '' && !isStringList(tags)) {
      out.push(wrongType('tags', tags, 'a list of strings'))
    }
    const featured = input.featured
    if (!absentOrPruned(featured) && typeof featured !== 'boolean') {
      out.push(wrongType('featured', featured, 'true or false'))
    }
    if ((input.faq as { length?: unknown } | null | undefined)?.length) {
      out.push(faqProblem(input.faq))
    }
  } else {
    const navLabel = input.navLabel
    if (navLabel && typeof navLabel !== 'string') {
      out.push(wrongType('navLabel', navLabel, 'a string'))
    }
    const show = input.showInNavigation
    if (!absentOrPruned(show) && typeof show !== 'boolean') {
      out.push(wrongType('showInNavigation', show, 'true or false'))
    }
    const order = input.order
    if (!absentOrPruned(order) && !(typeof order === 'number' && !Number.isNaN(order))) {
      out.push(wrongType('order', order, 'a number'))
    }
  }
  return out.filter((p): p is FieldProblem => p !== null)
}

/** A JSON object — not null, an array or a primitive. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Absent for a REQUIRED input: missing, null, or a blank string. Never throws. */
export function isBlankInput(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && !value.trim())
}

/**
 * The problem with a REQUIRED string from untrusted input, or null. The type
 * is checked before anything trims it: `.trim()` on a number or null threw a
 * TypeError, a 500 where a 400 is meant (#178). Shared by the writer, the
 * content API and ingest, so all three word it the same way.
 */
export function requiredStringProblem(value: unknown, name: string, suffix = ''): string | null {
  if (isBlankInput(value)) return `${name} is required${suffix}`
  return typeof value === 'string' ? null : `${name} must be a string`
}

/**
 * Only the named keys of `input`, AS THE CONTENT API AND INGEST WRITE THEM,
 * for their preflights: each checks exactly what reaches the writer. Both pass
 * `tags: input.tags || []`, so a falsy `tags` is written as `[]`.
 */
export function pickWritten(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!isRecord(input)) return {}
  const out: Record<string, unknown> = Object.fromEntries(
    keys.filter((k) => k in input).map((k) => [k, input[k]])
  )
  if ('tags' in out) out.tags = out.tags || []
  return out
}

/** Every index a string. `Array.from` visits holes, which `.every()` skips. */
function isStringList(value: unknown): boolean {
  return Array.isArray(value) && Array.from(value).every((t) => typeof t === 'string')
}

/** Defaulted by the serializer (`??`) or pruned by the emitter (`''`). */
function absentOrPruned(value: unknown): boolean {
  return value === undefined || value === null || value === ''
}

/** The problems as one message, for an error. */
export function fieldProblemText(problems: readonly FieldProblem[]): string {
  return problems.map((p) => p.message).join('; ')
}

/**
 * The raw, UNCOERCED stored values the stored checks need, taken from parsed
 * frontmatter. A key that is missing stays missing (so it reads as absent);
 * a present key keeps its YAML type. Shared by the content reader and the
 * gate-build-parity harness so both see exactly what the build sees.
 */
export function storedDateFields(frontmatter: Record<string, unknown>): {
  date?: unknown
  updatedAt?: unknown
} {
  const out: { date?: unknown; updatedAt?: unknown } = {}
  if (Object.hasOwn(frontmatter, 'date')) out.date = frontmatter.date
  if (Object.hasOwn(frontmatter, 'updatedAt')) out.updatedAt = frontmatter.updatedAt
  return out
}

/** Problems in the base fields a STORED document carries, raw. */
export function storedBaseFieldProblems(
  stored: { date?: unknown; updatedAt?: unknown },
  base: 'article' | 'page' | unknown
): FieldProblem[] {
  if (base !== 'article') return []
  // Required-ness mirrors the article schema: `date: isodate()` is required,
  // `updatedAt: isodate().optional()` is not (content-schema.mjs).
  return [
    storedDateProblem('date', stored.date, true),
    storedDateProblem('updatedAt', stored.updatedAt),
  ].filter((p): p is FieldProblem => p !== null)
}
