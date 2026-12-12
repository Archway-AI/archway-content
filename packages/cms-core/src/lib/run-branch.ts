/**
 * Single source of truth for the optimizer run PR head branch.
 * content-api.ts opens PRs on `content/run/<sanitized-runId>`; the v2d outcome
 * poll joins back on `pr.head.ref`. Both MUST agree — keep the regex here only.
 */
export const RUN_BRANCH_PREFIX = 'content/run/' as const

/** Mirror of content-api.ts:1021 — the ONE place the sanitization lives. */
export function runBranchFor(runId: string): string {
  return `${RUN_BRANCH_PREFIX}${runId.replace(/[^a-zA-Z0-9._-]/g, '-')}`
}

/**
 * Inverse for the poll: a head.ref → the (sanitized) runId, or null if the branch
 * is not an optimizer run branch. Because sanitization is one-way, the returned
 * value is the SANITIZED suffix — which is exactly the identity the poll sees, so
 * downstream joins on it directly (Rev 4: never reconstruct an unsanitized runId).
 */
export function runIdFromBranch(ref: string): string | null {
  if (!ref.startsWith(RUN_BRANCH_PREFIX)) return null
  return ref.slice(RUN_BRANCH_PREFIX.length)
}
