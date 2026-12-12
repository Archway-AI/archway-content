/**
 * The review-queue's `RejectionEvent` contract.
 *
 * A human REJECTING an agent-proposed DRAFT in the review queue emits one of
 * these. It is a data contract only: this module types + validates the shape,
 * it does not persist, emit, or POST it anywhere (no store, no HTTP call).
 *
 * ── Relationship to patch-level optimizer `RejectionEvent` types ─────────────
 * A content optimizer may separately define a type also named `RejectionEvent`:
 *
 *   { ts, runId, slug, dimension, code, kind, signal, candidateSlug?, prNumber?, note? }
 *
 * That type is a DIFFERENT concept at a different grain: it records a human
 * rejecting ONE SUGGESTED EDIT (e.g. "insert this internal link") to an
 * ALREADY-PUBLISHED post, keyed by an analyzer `dimension`/`code` and a
 * pr-outcome `signal` ('pr-closed-unmerged' | 'edit-reverted' | 'manual'), so
 * the optimizer's suggestion generator can learn to stop re-suggesting it.
 *
 * This module's `ReviewRejectionEvent` records a human rejecting an entire
 * PROPOSED DRAFT (a whole document, not one suggested edit) in the review
 * queue, keyed by a coarse editorial `reason` — there is no analyzer
 * dimension/code and no pr-outcome signal because the unit being rejected is
 * the draft itself, not a patch to a published document.
 *
 * The two are NOT unified here because their fields don't actually overlap
 * beyond `runId`/`slug`/`note`, and forcing one shape onto both would leave
 * meaningless fields on one side or the other (a draft rejection has no
 * `dimension`/`code`/`kind`/`candidateSlug`/`prNumber`; a suggestion rejection
 * has no editorial `reason` taxonomy). Given the name collision, this type is
 * deliberately named `ReviewRejectionEvent` (not `RejectionEvent`) so the two
 * can be imported side by side without a clash. A future learning loop over
 * DRAFT rejections (which draft-shaped things get rejected and why) would
 * consume `ReviewRejectionEvent`, not the optimizer's `RejectionEvent`.
 */

export const REVIEW_REJECTION_REASONS = [
  'duplicate',
  'off-topic',
  'low-quality',
  'wrong-surface',
  'other',
] as const

export type ReviewRejectionReason = (typeof REVIEW_REJECTION_REASONS)[number]

export interface ReviewRejectionEvent {
  /** The run this draft was proposed as part of (a `groupDraftsIntoRuns` `runKey`, or the source PR/run id). */
  runId: string
  /** The rejected draft's slug. */
  slug: string
  /** The rejected draft's registered content-type name. */
  type: string
  reason: ReviewRejectionReason
  /** Optional free-text context ("reads like the FAQ post"). */
  note?: string
  /** ISO timestamp of the rejection. */
  at: string
}

export function isValidReviewRejectionReason(value: string): value is ReviewRejectionReason {
  return (REVIEW_REJECTION_REASONS as readonly string[]).includes(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

// Matches the shape `at` is expected to always carry in practice
// (`new Date().toISOString()`, e.g. "2026-09-17T12:00:00.000Z"), with an
// optional fractional-seconds part and either "Z" or a numeric UTC offset.
// `new Date(value)` alone is too permissive — it also accepts non-ISO strings
// like "2026" or "Sept 2026", which would otherwise pass as a valid `at`.
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/

function isIsoTimestamp(value: unknown): boolean {
  if (typeof value !== 'string' || !ISO_TIMESTAMP_RE.test(value)) return false
  const parsed = new Date(value)
  return !Number.isNaN(parsed.getTime())
}

/**
 * Validate a `ReviewRejectionEvent`-shaped value. Returns an array of
 * human-readable error strings (empty = valid). Pure — no throwing, so a
 * caller can surface every problem at once (e.g. in a form or a batch import).
 *
 * Accepts `unknown` at the boundary (not just the typed partial) because this
 * validates data a caller has NOT yet established the shape of — e.g. a
 * parsed JSON request body, where `null`, a string, or an array are all
 * runtime possibilities the TS parameter type doesn't rule out. A `null`/
 * non-object `event` returns an error list rather than throwing, matching
 * the "no throwing" contract above.
 */
export function validateReviewRejectionEvent(event: unknown): string[] {
  if (typeof event !== 'object' || event === null || Array.isArray(event)) {
    return ['event must be a non-null object.']
  }
  const e = event as Partial<Record<keyof ReviewRejectionEvent, unknown>>
  const errors: string[] = []
  if (!isNonEmptyString(e.runId)) errors.push('runId must be a non-empty string.')
  if (!isNonEmptyString(e.slug)) errors.push('slug must be a non-empty string.')
  if (!isNonEmptyString(e.type)) errors.push('type must be a non-empty string.')
  if (typeof e.reason !== 'string' || !isValidReviewRejectionReason(e.reason)) {
    errors.push(
      `reason must be one of: ${REVIEW_REJECTION_REASONS.join(', ')} (got ${JSON.stringify(
        e.reason
      )}).`
    )
  }
  if (e.note !== undefined && typeof e.note !== 'string') {
    errors.push('note, when present, must be a string.')
  }
  if (!isIsoTimestamp(e.at)) {
    errors.push('at must be a valid ISO timestamp string.')
  }
  return errors
}
