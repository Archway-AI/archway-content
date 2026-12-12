/**
 * Leaf error module for the content API.
 *
 * `ContentApiError` used to live in `content-api.ts`, but the writer-level
 * deploy-branch guard (PR A2) needs to throw it from `content-writer.ts` too —
 * and `content-api.ts` imports `content-writer.ts` (for `createContentWriter`,
 * `readDefaultBranch`, etc.), so `content-writer.ts` cannot import
 * `content-api.ts` back without a cycle. Moving the error class (and its
 * status-code mapping) to this dependency-free leaf lets both modules import
 * it without either importing the other.
 *
 * `content-api.ts` re-exports everything here, so every existing
 * `from '@archwayai/cms-core/content-api'` import keeps working unchanged —
 * this is a pure relocation, not a new public surface.
 */

export type ContentApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'DOCUMENT_NOT_FOUND'
  | 'DOCUMENT_ALREADY_EXISTS'
  | 'DOCUMENT_PUBLISHED_CONFLICT'
  | 'UNSUPPORTED_CONFIGURATION'
  /**
   * GitHub answered 401/403 to the repo lookup or a later read: the configured
   * credential is rejected. The deploy-branch refusal, the empty-branch
   * refusal, and an undeterminable deploy branch all STAY
   * `UNSUPPORTED_CONFIGURATION` — these two codes describe the
   * transport/credential, never the branch topology.
   */
  | 'GITHUB_AUTH_FAILED'
  /**
   * GitHub answered 5xx, or the request never completed (network failure, or
   * exhausted rate-limit retries) — on the repo-lookup preflight or a later
   * read. See the doc comment on `GITHUB_AUTH_FAILED` for what stays
   * `UNSUPPORTED_CONFIGURATION`.
   */
  | 'GITHUB_UNAVAILABLE'

export class ContentApiError extends Error {
  public readonly code: ContentApiErrorCode

  constructor(code: ContentApiErrorCode, message: string) {
    super(message)
    this.name = 'ContentApiError'
    this.code = code
  }
}

/**
 * Canonical HTTP-status mapping for `ContentApiError` codes.
 * Used by every content API route handler so the mapping stays consistent.
 */
export function mapContentApiErrorStatus(error: ContentApiError): number {
  if (error.code === 'DOCUMENT_ALREADY_EXISTS' || error.code === 'DOCUMENT_PUBLISHED_CONFLICT') {
    return 409
  }

  if (error.code === 'DOCUMENT_NOT_FOUND') {
    return 404
  }

  if (error.code === 'UNSUPPORTED_CONFIGURATION') {
    return 501
  }

  if (error.code === 'GITHUB_AUTH_FAILED' || error.code === 'GITHUB_UNAVAILABLE') {
    // A configured integration that is currently unusable (rejected
    // credential, or GitHub unreachable) — not the caller's fault (400) and not
    // "not configured at all" (501, this repo's fail-closed contract for that).
    return 503
  }

  return 400
}
