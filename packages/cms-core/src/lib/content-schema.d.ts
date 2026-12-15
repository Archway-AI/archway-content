/**
 * Type declarations for `content-schema.mjs`.
 *
 * The module is plain `.mjs` because Velite loads the config by bundling it and
 * this file is imported from `velite.config.mjs`. Without these declarations a
 * `.ts` module cannot import it — which is exactly why the publish gate ended
 * up hand-maintaining a parallel field list instead of asking the schema.
 */

import type { s } from 'velite'

export interface BuildContentCollectionsOptions {
  contentTypes?: readonly unknown[]
  categorySlugs?: readonly string[]
  /** Author-registry slugs that article `authors[]` must name. Default: any non-empty string. */
  authorSlugs?: readonly string[]
  extraPostFields?: Record<string, unknown>
  extraPageFields?: Record<string, unknown>
  titleMaxLength?: number
  /**
   * Require a pinned `contentId` in article/page frontmatter (default `true`).
   * Set to `false` when migrating legacy corpora that predate pinned ids; any
   * `contentId` that IS present is still validated for format and `<type>:` prefix.
   */
  requireContentId?: boolean
}

/**
 * Velite's `s.isodate()`, except that an unparseable value is reported as an
 * issue against its file instead of throwing out of the transform and aborting
 * the whole build unnamed (#156). Use it for a date in your own `extraFields`.
 */
export function isodate(): ReturnType<typeof s.isodate>

/**
 * Whether `value` is an absolute http(s) URL: parseable by `new URL()`, with
 * `protocol` exactly `http:` or `https:` and a non-empty `hostname`. Used to
 * validate `seo.canonical`. Exported for direct unit testing.
 */
export function isAbsoluteHttpUrl(value: string): boolean

export function buildContentCollections(
  options?: BuildContentCollectionsOptions
): Record<string, unknown>

export interface BaseSchemaIssue {
  /** Dotted frontmatter path, or `(root)` / `(schema)`. */
  path: string
  message: string
}

/**
 * Validate raw frontmatter against the real base schema. Returns an empty array
 * when the schema accepts the document.
 */
export function validateBaseFrontmatter(
  base: unknown,
  raw: Record<string, unknown>,
  options?: {
    categorySlugs?: readonly string[]
    authorSlugs?: readonly string[]
    /** The document's content-type name; enables the `contentId` `<type>:` prefix check. */
    typeName?: string
    titleMaxLength?: number
    /**
     * Require a pinned `contentId` in frontmatter (default `true`). When `false`,
     * omitted `contentId` is accepted while any present value is still validated.
     */
    requireContentId?: boolean
  }
): BaseSchemaIssue[]
