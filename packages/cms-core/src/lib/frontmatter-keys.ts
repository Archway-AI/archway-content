/**
 * Which top-level frontmatter keys the BASE owns.
 *
 * A content type declares `extraFields` in velite.config.mjs — docs has
 * `section` and `related`, kb has `category` and `jobToBeDone`, changelog has
 * `version` and `changes`, comparisons has `subjects` and `verdict`. None of
 * those belong to the base shape, and until now the studio read seam dropped
 * every one of them: `parseDocumentFromSource` reconstructs a document from an
 * ENUMERATED field list, so anything the base does not name simply vanished.
 *
 * Three live consequences, all fixed by carrying the rest through as `fields`:
 *
 *   1. The studio could not create a valid docs or kb document at all. Velite
 *      requires `section: s.string().min(1)`, the writer had no slot for it,
 *      and the file failed the next build.
 *   2. Under CONTENT_READ_SOURCE=runtime an instant-published doc reached the
 *      manifest with no `section`, so ds-nav skipped it: reachable at its URL,
 *      invisible in the hub and sidebar, no prev/next.
 *   3. A github-mode reproject stripped `section` from every doc and
 *      `version`/`changes` from every release.
 *
 * ONE list, shared by the reader and the writer. They previously kept separate
 * ideas of "owned" — the writer's SERIALIZER_OWNED_FRONTMATTER_KEYS and the
 * reader's implicit enumeration — and a key present in one but not the other
 * is exactly how a field gets written and then dropped on the next read.
 */
export const BASE_OWNED_FRONTMATTER_KEYS: ReadonlySet<string> = new Set([
  'title',
  'description',
  'date',
  'updatedAt',
  'author',
  'category',
  'tags',
  'featured',
  'draft',
  'navLabel',
  'showInNavigation',
  'order',
  'hero',
  'faq',
  'workflow',
  'slug',
])

/**
 * Everything in `frontmatter` the base does not own, in source order.
 *
 * `category` is deliberately in the owned set even though kb uses it as its
 * GROUP key: the article base reads it as a PostCategory, so it is already
 * carried for article types. Page-base types get it back through `fields`
 * because the page branch never read it — which is why `/studio/kb?category=`
 * always came back empty.
 */
export function extraFrontmatter(
  frontmatter: Record<string, unknown>,
  ownedByThisBase: ReadonlySet<string> = BASE_OWNED_FRONTMATTER_KEYS
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(frontmatter)) {
    if (ownedByThisBase.has(key)) continue
    if (value === undefined) continue
    out[key] = value
  }
  return out
}

/**
 * The page base never reads `category`, so it is an extra field there.
 *
 * Nor `updatedAt`: the page serializer never emits it and no page reader
 * collects it, so while the page base CLAIMED it, a studio save deleted a
 * doc's `updatedAt` (neither re-seeded nor preserved). As an extra field it is
 * kept byte-exact on save and reaches the runtime projection via `fields`.
 */
export const PAGE_OWNED_FRONTMATTER_KEYS: ReadonlySet<string> = new Set(
  [...BASE_OWNED_FRONTMATTER_KEYS].filter((k) => k !== 'category' && k !== 'updatedAt')
)

/**
 * The top-level key a frontmatter line opens, unquoted — or null when the line
 * opens none (indented, a comment, a continuation).
 *
 * ONE grammar for every text-level reader of frontmatter keys. YAML accepts a
 * key bare, double-quoted or single-quoted, with optional space before the
 * `:`. pinnedContentIdOf (content-id.ts) recognised all of those while the
 * writer's update path read only a bare `key:` — so a `"contentId": posts:old`
 * was detected as pinned, then dropped by the rewrite and replaced by a newly
 * generated id on the next save, orphaning its signals. The same reader
 * silently deleted every other quoted or spaced extra (`"version": …`) too.
 * The `:` must end the line or be followed by whitespace, as in YAML.
 */
const TOP_LEVEL_KEY_RE =
  /^(?:([A-Za-z0-9_-]+)|"([A-Za-z0-9_-]+)"|'([A-Za-z0-9_-]+)')[ \t]*:(?=$|[ \t])/

export function topLevelFrontmatterKeyOf(line: string): string | null {
  const m = TOP_LEVEL_KEY_RE.exec(line)
  return m ? (m[1] ?? m[2] ?? m[3]) : null
}
