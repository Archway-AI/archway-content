/**
 * Review-queue run grouping — groups agent-authored drafts by workflow provenance.
 *
 * The frontmatter schema already carries `workflow: { tool, workflowId, runId,
 * contentKey, agent, ingestKey, receivedAt }` for every agent-authored draft
 * (`WorkflowRef`, built by `buildWorkflowMetadata` in content-api.ts as
 * `ingestKey = "${tool}:${workflowId}:${runId}"`). The review queue therefore
 * needs NO new store and NO new status field: a "run" is just the drafts that
 * share a `tool:workflowId:runId` provenance triple, and "needs review" is
 * derived from `draft && workflow` — not a status flag written anywhere.
 *
 * PURE module: no fs, no network, no framework imports. Callers inject lint
 * findings and dedupe signals (computed elsewhere, e.g. via `lintDraft` /
 * `content-embeddings`) so this stays trivially unit-testable and reusable from
 * both the MCP propose path and a future studio review-queue UI.
 */
import type { WorkflowRef } from '../types/content.ts'

/**
 * Safely joins a tuple of identity parts (e.g. `(type, slug)`) into a single
 * string key that cannot collide across different tuples even when a part
 * contains a delimiter character a naive `a:b` or `a,b` join would be fooled
 * by (a slug or type name containing a colon or comma). `JSON.stringify` on
 * an array quote-escapes each element, so the whole array's serialization is
 * unambiguous and injective — use this everywhere a multi-field identity
 * becomes a Map key or a hash-input string, rather than a raw template-string
 * join.
 */
export function compositeKey(...parts: string[]): string {
  return JSON.stringify(parts)
}

/** One draft document as seen by the review queue — type-agnostic (any registered content type). */
export interface ReviewDraftDoc {
  slug: string
  /** The registered content-type name ('posts', 'pages', 'docs', 'comparisons', …). */
  type: string
  title: string
  permalink: string
  draft: boolean
  workflow?: WorkflowRef
}

/** Grouping key for drafts with no workflow provenance (human-authored or legacy drafts). */
export const UNASSIGNED_RUN_KEY = 'unassigned'

export interface ReviewRun {
  /** `${tool}:${workflowId}:${runId}`, or `UNASSIGNED_RUN_KEY` for provenance-less drafts. */
  runKey: string
  tool?: string
  workflowId?: string
  runId?: string
  /**
   * The agent that authored the run. When docs in the same run disagree (should
   * not happen in practice — one run is one agent's write), first-seen wins.
   */
  agent?: string
  /** Earliest `receivedAt` (ISO) among the run's member docs; undefined for `UNASSIGNED_RUN_KEY`. */
  receivedAt?: string
  /** Unique registered content-type names represented in this run, sorted. */
  targetTypes: string[]
  docs: ReviewDraftDoc[]
}

/**
 * A document "needs review" iff it is an unpublished draft written by a
 * provenance-tracked workflow (an agent, a crawl, an ingest run — anything that
 * stamped `workflow`). A human-authored draft with no `workflow` is just a normal
 * in-progress edit, not something waiting in a review queue.
 *
 * DERIVED — never backed by a stored status field.
 */
export function needsReview(doc: Pick<ReviewDraftDoc, 'draft' | 'workflow'>): boolean {
  return doc.draft === true && doc.workflow != null
}

/**
 * Group drafts into runs keyed by their `tool:workflowId:runId` provenance
 * triple. Drafts with no `workflow` provenance collapse into ONE synthetic
 * `UNASSIGNED_RUN_KEY` run (rather than one run per document), since they share
 * no run identity to group by.
 *
 * O(n): one pass building a Map keyed by the run triple, plus a second O(n)
 * pass to dedupe each run's `targetTypes` — no nested per-document scans, so
 * grouping stays linear even at hundreds of drafts per run.
 */
export function groupDraftsIntoRuns(docs: readonly ReviewDraftDoc[]): ReviewRun[] {
  const order: string[] = []
  const byKey = new Map<string, ReviewRun>()

  for (const d of docs) {
    const wf = d.workflow
    // Key by the already-computed, already-validated `ingestKey` rather than
    // re-deriving `tool:workflowId:runId` here. `toWorkflowRef` (content-api.ts)
    // only requires `ingestKey` to be non-empty — it independently coalesces a
    // missing `tool`/`workflowId`/`runId` to `''` — so a partially-migrated or
    // hand-edited doc can carry a valid `ingestKey` with empty sub-fields.
    // Re-deriving the key from the (possibly-empty) parts would collapse every
    // such doc onto the same `"::"` key regardless of their real, distinct
    // `ingestKey`s. Falls back to `UNASSIGNED_RUN_KEY` only when `ingestKey`
    // itself is falsy (defensive; the type contract guarantees non-empty).
    const key = wf?.ingestKey || UNASSIGNED_RUN_KEY
    let run = byKey.get(key)
    if (!run) {
      run = {
        runKey: key,
        tool: wf?.tool,
        workflowId: wf?.workflowId,
        runId: wf?.runId,
        agent: wf?.agent,
        receivedAt: wf?.receivedAt,
        targetTypes: [],
        docs: [],
      }
      byKey.set(key, run)
      order.push(key)
    }
    run.docs.push(d)
    if (wf?.receivedAt && (!run.receivedAt || wf.receivedAt < run.receivedAt)) {
      run.receivedAt = wf.receivedAt
    }
  }

  for (const run of byKey.values()) {
    run.targetTypes = [...new Set(run.docs.map((d) => d.type))].sort()
  }

  return order.map((k) => byKey.get(k)!)
}

// ---------------------------------------------------------------------------
// Triage bucketing — Blocked > Duplicates > Warnings > Untouched.
// ---------------------------------------------------------------------------

export type TriageBucket = 'blocked' | 'warnings' | 'duplicates' | 'untouched'

export interface TriageFinding {
  level: 'error' | 'warn' | 'info'
  code: string
  message: string
}

export interface TriageSignal {
  /** Lint/gate findings for this draft (e.g. from `lintDraft`). */
  findings?: TriageFinding[]
  /** Dedup signal against published docs OR other drafts in the run; null/absent = no match. */
  dedupe?: { slug: string; score: number } | null
  /** Overrides the default dedupe threshold (0.82, matching the propose-path default). */
  dedupeThreshold?: number
}

const DEFAULT_DEDUPE_THRESHOLD = 0.82

/**
 * Bucket ONE draft's triage signal. Precedence: an error-level finding always
 * wins (Blocked) regardless of a dedupe match; a dedupe match at/above threshold
 * is Duplicates (it has its own resolution path — "merge into dup" — so it is
 * surfaced distinctly from a generic warning); a warn-level finding with neither
 * is Warnings; otherwise Untouched.
 */
export function triageBucket(signal: TriageSignal): TriageBucket {
  const findings = signal.findings ?? []
  if (findings.some((f) => f.level === 'error')) return 'blocked'
  if (
    signal.dedupe &&
    signal.dedupe.score >= (signal.dedupeThreshold ?? DEFAULT_DEDUPE_THRESHOLD)
  ) {
    return 'duplicates'
  }
  if (findings.some((f) => f.level === 'warn')) return 'warnings'
  return 'untouched'
}

/**
 * Bucket every doc in a run (or any doc list) by its injected triage signal.
 * `signalsBySignalKey` is keyed by `compositeKey(doc.type, doc.slug)`, NOT
 * bare slug — a run can span multiple registered types (`targetTypes`), and
 * slug alone is not a safe cross-type identity (see `compositeKey`'s doc).
 */
export function bucketRunDocs(
  docs: readonly ReviewDraftDoc[],
  signalsBySignalKey: ReadonlyMap<string, TriageSignal>
): Record<TriageBucket, ReviewDraftDoc[]> {
  const out: Record<TriageBucket, ReviewDraftDoc[]> = {
    blocked: [],
    duplicates: [],
    warnings: [],
    untouched: [],
  }
  for (const doc of docs) {
    const signal = signalsBySignalKey.get(compositeKey(doc.type, doc.slug)) ?? {}
    out[triageBucket(signal)].push(doc)
  }
  return out
}
