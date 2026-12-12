export interface GithubFetchOptions {
  maxRetries?: number
  baseDelayMs?: number
}

// Retry only transient rate-limit/abuse responses. 403 is retried ONLY when it
// looks like a secondary/abuse limit (Retry-After present or body mentions it);
// a plain 403 (auth) is not retried.
function isRetryable(status: number, retryAfter: string | null, bodyText: string): boolean {
  if (status === 429) return true
  if (status === 403 && (retryAfter !== null || /secondary rate limit|abuse/i.test(bodyText)))
    return true
  return false
}

export async function githubFetch(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  opts: GithubFetchOptions = {}
): Promise<Response> {
  const maxRetries = opts.maxRetries ?? 4
  const baseDelayMs = opts.baseDelayMs ?? 500
  let attempt = 0
  while (true) {
    const response = await fetchImpl(url, init)
    if (response.ok || response.status === 404) return response
    const retryAfter = response.headers.get('retry-after')
    // Clone so the caller can still read the body on the final (thrown) attempt.
    const bodyText = await response
      .clone()
      .text()
      .catch(() => '')
    if (attempt < maxRetries && isRetryable(response.status, retryAfter, bodyText)) {
      const parsedRetryAfter = retryAfter ? Number(retryAfter) : NaN
      const retryAfterMs = Number.isFinite(parsedRetryAfter) ? parsedRetryAfter * 1000 : 0
      const backoff = baseDelayMs * 2 ** attempt
      const jitter = backoff * 0.25 * pseudoRandom(attempt)
      await sleep(Math.max(retryAfterMs, backoff + jitter))
      attempt++
      continue
    }
    if (isRetryable(response.status, retryAfter, bodyText)) {
      throw new Error(
        `GitHub rate limit: gave up after ${attempt + 1} attempts (status ${response.status}).`
      )
    }
    return response // non-retryable non-ok (e.g. 401/403-auth/422/409) — caller maps it
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
// Deterministic, dependency-free jitter (avoid Math.random for testability).
function pseudoRandom(seed: number): number {
  return (Math.sin(seed + 1) + 1) / 2
}
