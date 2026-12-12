/**
 * Headless comparison descriptor extractor (cms-core).
 *
 * Takes the structured comparison fields (subjects, verdict, pros, cons) from
 * frontmatter and returns a NORMALIZED plain descriptor — pure data, no
 * schema.org shaping, no @type keys. The brand-side node builder
 * (lib/structured-data.ts getComparisonSchema) is responsible for assembling
 * the schema.org ItemList / Review nodes from this descriptor.
 *
 * Design-free: no React, no Next, no schema.org references. Mirrors the
 * pattern of geo/extract.ts returning GeoDescriptors (headless) and the brand
 * building getArticleSchema / getFaqSchema from those descriptors.
 */

// ──────────────────────────────────────────────────────────────────────────────
// Public types
// ──────────────────────────────────────────────────────────────────────────────

/** One subject in the comparison (no @type — purely structural). */
export interface ComparisonSubjectDescriptor {
  name: string
  url?: string
}

/** Optional verdict descriptor. */
export interface ComparisonVerdictDescriptor {
  winner?: string
  summary: string
}

/**
 * Normalized comparison descriptor — the shape returned by extractComparisonDescriptor.
 * Contains NO @type, @context, or any schema.org keys: it is a pure data structure
 * that the brand node builder can shape into whatever schema.org form it needs.
 */
export interface ComparisonDescriptor {
  subjects: ComparisonSubjectDescriptor[]
  verdict?: ComparisonVerdictDescriptor
  /** Per-subject list of pros. Keys are subject names. */
  pros?: Record<string, string[]>
  /** Per-subject list of cons. Keys are subject names. */
  cons?: Record<string, string[]>
}

// ──────────────────────────────────────────────────────────────────────────────
// Input shape (accepts app-side Comparison's rich fields)
// ──────────────────────────────────────────────────────────────────────────────

export interface ComparisonInput {
  subjects: Array<{ name: string; url?: string }>
  verdict?: { winner?: string; summary: string }
  pros?: Record<string, string[]>
  cons?: Record<string, string[]>
}

// ──────────────────────────────────────────────────────────────────────────────
// Public API
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Extract a normalized, headless comparison descriptor from the comparison's
 * structured frontmatter fields.
 *
 * The returned descriptor contains no schema.org @type keys — it is a pure
 * structural/data shape. The brand-side getComparisonSchema in lib/structured-data.ts
 * is responsible for building schema.org ItemList / Review nodes from it.
 *
 * @param input - The comparison's rich fields (subjects, verdict, pros, cons).
 * @returns A ComparisonDescriptor with normalized subjects and optional
 *          verdict/pros/cons. Optional fields are `undefined` when absent.
 */
export function extractComparisonDescriptor(input: ComparisonInput): ComparisonDescriptor {
  const subjects: ComparisonSubjectDescriptor[] = input.subjects.map((s) => ({
    name: s.name,
    ...(s.url !== undefined ? { url: s.url } : {}),
  }))

  const verdict: ComparisonVerdictDescriptor | undefined =
    input.verdict !== undefined
      ? {
          summary: input.verdict.summary,
          ...(input.verdict.winner !== undefined ? { winner: input.verdict.winner } : {}),
        }
      : undefined

  const pros = input.pros !== undefined ? { ...input.pros } : undefined
  const cons = input.cons !== undefined ? { ...input.cons } : undefined

  return {
    subjects,
    ...(verdict !== undefined ? { verdict } : {}),
    ...(pros !== undefined ? { pros } : {}),
    ...(cons !== undefined ? { cons } : {}),
  }
}
