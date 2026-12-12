import categoryData from './taxonomy.data.json' with { type: 'json' }

/**
 * Category registry — the crawlable, first-class half of the blog taxonomy
 * (mirrors `lib/authors.ts`).
 *
 * The canonical list lives in `lib/taxonomy.data.json` so it is a SINGLE source
 * of truth shared by this module (app/tests) AND `velite.config.mjs`, which
 * imports the same JSON to validate `post.category` at build time. Keeping it as
 * editable DATA (not a code constant) means a non-dev — or an agent — can add a
 * category without touching TypeScript, the same rationale as
 * `lib/redirects.data.json`.
 *
 * To add a category, edit ONLY `lib/taxonomy.data.json`. A post's `category`
 * value is the category `slug`.
 *
 * Tags, by contrast, are free-form (`post.tags: string[]`); their archive pages
 * are derived from content at build time rather than from a registry.
 */
export interface Category {
  readonly slug: string
  readonly name: string
  readonly description: string
}

/** Kebab-case a free-form label (category name or tag) into a URL slug. */
export function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

const categories = categoryData as ReadonlyArray<Category>

export const CATEGORIES: Record<string, Category> = Object.fromEntries(
  categories.map((category) => [category.slug, category])
)

/** Ordered list of valid category slugs (the source for Velite's enum). */
export const CATEGORY_SLUGS: ReadonlyArray<string> = categories.map((category) => category.slug)

/** Look up a category by its slug. Unknown slug -> undefined. */
export function getCategory(slug: string): Category | undefined {
  return CATEGORIES[slug]
}

/** Turn a kebab/space slug into a Title Case label: `personalized-books` -> `Personalized Books`. */
export function humanizeSlug(slug: string): string {
  return slug
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/**
 * Human-readable category label for display (eyebrow, badge, breadcrumb).
 * Uses the registry `name` when the category is registered; otherwise humanizes
 * the raw slug so free-form categories (`category` is an open string) render as
 * `Personalized Books`, never the raw `personalized-books` slug.
 */
export function categoryLabel(slug: string): string {
  return getCategory(slug)?.name ?? humanizeSlug(slug)
}
