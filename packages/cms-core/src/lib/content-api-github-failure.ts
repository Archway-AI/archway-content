import { ContentApiError } from './content-api-error.ts'

/**
 * Classifies a transport/credential failure thrown by a GitHub call into the
 * typed `GITHUB_AUTH_FAILED` / `GITHUB_UNAVAILABLE` codes. Returns `null` for
 * everything else — including a 404 — which callers must rethrow unchanged.
 *
 * Shared by two call sites that both need to turn an unclassified `Error`
 * into a typed one without either importing the other:
 *   - `content-api.ts`'s `withGithubReadNormalization` (the READER boundary —
 *     a successful `ensureSafe()` preflight does not guarantee a LATER GitHub
 *     read succeeds; `content-tree.ts` throws plain, unclassified `Error`s on
 *     a non-ok response or a network failure).
 *   - `content-writer.ts`'s `assertContentBranchSafe` (the repo-lookup
 *     preflight itself — `readDefaultBranch` can throw on a network failure or
 *     an exhausted rate-limit retry, see `github-fetch.ts`).
 *
 * Matches exactly the known throw shapes (`"GitHub tree fetch failed
 * (STATUS)."`, `"GitHub content read failed for PATH (STATUS)."`, the
 * rate-limit "gave up" message, and a raw network `TypeError`). A `SyntaxError`
 * (malformed JSON) or any other code-bug `TypeError` is NOT a transport
 * failure and must fail loud rather than degrade into a plausible-looking
 * "unavailable" state — so this returns `null` for those, and the caller
 * rethrows the original error by identity.
 */
export function classifyGithubReadFailure(error: unknown): ContentApiError | null {
  if (error instanceof ContentApiError) return null
  const message = error instanceof Error ? error.message : String(error)

  const statusMatch = message.match(
    /^GitHub (?:tree fetch|content read) failed(?: for [^(]+)? \((\d{3})\)\.?$/
  )
  if (statusMatch) {
    const status = Number(statusMatch[1])
    if (status === 401 || status === 403) {
      return new ContentApiError(
        'GITHUB_AUTH_FAILED',
        `GitHub rejected the content credentials (${status}) while reading content. ` +
          'Check GITHUB_CONTENT_TOKEN, or configure the GitHub App (GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY).'
      )
    }
    if (status >= 500) {
      return new ContentApiError(
        'GITHUB_UNAVAILABLE',
        `GitHub content read failed (${status}); the content repository is unreachable right now.`
      )
    }
    // 404/422/etc — not-found or configuration territory. Leave unclassified.
    return null
  }

  if (/^GitHub rate limit: gave up/.test(message)) {
    return new ContentApiError(
      'GITHUB_UNAVAILABLE',
      'GitHub repo lookup failed (network); try again shortly.'
    )
  }

  // Only undici's transport failure (`TypeError: fetch failed`) is a network
  // problem. Any other TypeError is a code bug and must fail loud, not degrade
  // Studio behind a plausible "unavailable" state.
  if (error instanceof TypeError && error.message === 'fetch failed') {
    // A raw fetch failure (DNS/TLS/socket) that never produced a Response.
    // Fixed public message — never interpolate the underlying error.
    return new ContentApiError(
      'GITHUB_UNAVAILABLE',
      'GitHub repo lookup failed (network); try again shortly.'
    )
  }

  return null
}
