/**
 * Content publish gate — the pure core of the `content-gate` CI job (wave 3,
 * Phase 1). Runs the `lint_draft` quality bar over the posts a `content → deploy`
 * PR is about to publish and **blocks the merge only on error-level findings**
 * (broken internal links — the measured 88% blind-authoring failure — and a
 * heroImage missing alt text). Warn-level findings (thin description, tag count,
 * semantic-duplicate) are reported for visibility but never block.
 *
 * Pure + deterministic: the IO (enumerating the published-slug set from the
 * deploy branch, diffing changed posts, emitting GitHub annotations, the exit
 * code) lives in `scripts/content-gate.mjs` so this stays unit-testable.
 */
import { lintDraft } from './content-lint.ts'

export interface GatePost {
  /** Repo-relative path, used to tag findings (and GitHub file annotations). */
  path: string
  slug: string
  body: string
  /** The document's permalink and date, for the scheduled-link warning's own-day filter. */
  permalink?: string
  revealDate?: string
  frontmatter: {
    title?: string
    description?: string
    tags?: string[]
    heroImage?: string
    heroImageAlt?: string
    faq?: { q?: string; a?: string }[]
  }
  /**
   * The hard `description` maximum for THIS document's base type (160
   * article-base, 180 page-base). Resolve it with
   * `descriptionMaxForBase(descriptor.base)`.
   *
   * OMITTED MEANS THE HARD CHECK DOES NOT RUN — it does NOT fall back to the
   * article maximum. This comment said the opposite while `lintDraft` did the
   * new thing, which would have let a caller for a page or custom type believe
   * it was protected when it was not. Behaviour and docs both live in
   * `lintDraft`; this is a pass-through.
   */
  descriptionMaxLength?: number
  /**
   * The hard `title` maximum for this document (`titleMaxLength`). OMITTED
   * MEANS THE HARD TITLE CHECK DOES NOT RUN — see `lintDraft`.
   */
  titleMaxLength?: number
  /** Whether this document's base declares `faq`. Omitted disables those checks. */
  faqDeclared?: boolean
  /** Real-schema issues for this document — see `lintDraft`. */
  schemaIssues?: readonly { path: string; message: string }[]
}

export interface GateFinding {
  path: string
  level: 'error' | 'warn' | 'info'
  code: string
  message: string
}

export interface GateResult {
  /** True unless any error-level finding was raised — error-level blocks publish. */
  ok: boolean
  findings: GateFinding[]
}

/**
 * Run the publish gate over the changed posts. `publishedSlugs` must be the set
 * of slugs that will be live after the merge (deploy-branch published posts ∪
 * the PR's own to-be-published slugs) so a draft linking a sibling in the same
 * run isn't a false-positive broken link.
 *
 * When `publishedPaths` is provided (full permalink set covering all content types),
 * it takes precedence over `publishedSlugs` for the broken-link check.
 *
 * When `documentRoutePrefixes` is also provided (the registered non-empty document
 * routeBases, e.g. `['/blog', '/comparisons']`), the path-mode broken-link check is
 * scoped to true document permalinks — links outside any document namespace never
 * block. See `lintDraft`'s `documentRoutePrefixes`.
 */
export function runContentGate(
  changed: GatePost[],
  publishedSlugs: Set<string>,
  publishedPaths?: Set<string>,
  documentRoutePrefixes?: readonly string[],
  /** Scheduled documents (permalink → reveal day): warned about, never blocked (#178886). */
  scheduled?: ReadonlyMap<string, string>
): GateResult {
  const findings: GateFinding[] = []
  for (const p of changed) {
    const { findings: raw } = lintDraft({
      body: p.body,
      frontmatter: p.frontmatter,
      publishedSlugs,
      publishedPaths,
      documentRoutePrefixes,
      descriptionMaxLength: p.descriptionMaxLength,
      titleMaxLength: p.titleMaxLength,
      faqDeclared: p.faqDeclared,
      schemaIssues: p.schemaIssues,
      scheduled,
      scheduledSource: { permalink: p.permalink, date: p.revealDate },
    })
    for (const f of raw) {
      findings.push({ path: p.path, level: f.level, code: f.code, message: f.message })
    }
  }
  return { ok: !findings.some((f) => f.level === 'error'), findings }
}
