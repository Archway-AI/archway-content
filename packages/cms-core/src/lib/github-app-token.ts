/**
 * GitHub App installation-token minting.
 *
 * Lets the CMS authenticate as a GitHub App (least-privilege, bot identity,
 * higher rate limits, survives offboarding) instead of a personal PAT. The flow:
 *   1. Build a short-lived App JWT (RS256, signed with the App private key).
 *   2. Exchange it for an installation access token (cached until ~expiry).
 * The writer/reader already accept any bearer token, so the integration is just
 * resolving this token (when GITHUB_APP_* is configured) at the entrypoints and
 * passing it as `github.token`; otherwise callers fall back to GITHUB_CONTENT_TOKEN.
 */
import { createSign } from 'node:crypto'

/**
 * Typed mint failure. `status` carries the HTTP status when the failure came
 * from the `/access_tokens` response (a non-ok status, or a 200 missing
 * `token`); it is `undefined` for a local failure before any request went out
 * (e.g. a malformed `GITHUB_APP_PRIVATE_KEY` that `createSign(...).sign()`
 * rejects). Callers map this to a typed, FIXED public error — never
 * interpolate `.message` into anything a caller might render, since it can
 * carry the raw mint response body.
 */
export class GitHubAppTokenError extends Error {
  readonly status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'GitHubAppTokenError'
    this.status = status
  }
}

export interface GitHubAppConfig {
  appId: string
  privateKey: string // PEM
  installationId: string
  apiBaseUrl: string
}

export interface MintDeps {
  fetchImpl?: typeof fetch
  now?: () => number
}

/** PEM keys stored in env often carry literal `\n` — restore real newlines. */
function normalizePrivateKey(key: string): string {
  return key.includes('\\n') ? key.replace(/\\n/g, '\n') : key
}

/** Resolve App config from env, or null when any field is missing (→ PAT fallback). */
export function getGitHubAppConfigFromEnv(): GitHubAppConfig | null {
  const appId = process.env.GITHUB_APP_ID?.trim()
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY?.trim()
  const installationId = process.env.GITHUB_APP_INSTALLATION_ID?.trim()
  if (!appId || !privateKey || !installationId) return null
  return {
    appId,
    privateKey: normalizePrivateKey(privateKey),
    installationId,
    apiBaseUrl: process.env.GITHUB_CONTENT_API_BASE_URL?.trim() || 'https://api.github.com',
  }
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/** Build the App JWT. GitHub requires exp ≤ 10 min; we use 9 and back-date iat for clock skew. */
export function buildAppJwt(config: GitHubAppConfig, nowMs: number): string {
  const iat = Math.floor(nowMs / 1000) - 30
  const exp = iat + 9 * 60
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const payload = base64url(JSON.stringify({ iat, exp, iss: config.appId }))
  const signingInput = `${header}.${payload}`
  let signature: Buffer
  try {
    signature = createSign('RSA-SHA256').update(signingInput).end().sign(config.privateKey)
  } catch (error) {
    // The most likely production misconfiguration: a malformed/truncated PEM
    // in GITHUB_APP_PRIVATE_KEY. No request has gone out yet, so there is no
    // HTTP status to carry — GitHubAppTokenError.status stays undefined,
    // which the writer maps to GITHUB_AUTH_FAILED (a configuration problem,
    // not a transient one).
    throw new GitHubAppTokenError(
      `GitHub App token mint failed: could not sign the App JWT (${error instanceof Error ? error.message : String(error)})`
    )
  }
  return `${signingInput}.${base64url(signature)}`
}

export async function mintInstallationToken(
  config: GitHubAppConfig,
  deps?: MintDeps
): Promise<{ token: string; expiresAtMs: number }> {
  const fetchImpl = deps?.fetchImpl ?? fetch
  const now = deps?.now ?? Date.now
  const jwt = buildAppJwt(config, now())
  const res = await fetchImpl(
    `${config.apiBaseUrl}/app/installations/${encodeURIComponent(config.installationId)}/access_tokens`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt}`, Accept: 'application/vnd.github+json' },
    }
  )
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new GitHubAppTokenError(
      `GitHub App token mint failed: ${res.status} ${text}`.trim(),
      res.status
    )
  }
  const data = (await res.json()) as { token?: string; expires_at?: string }
  if (!data.token)
    throw new GitHubAppTokenError('GitHub App token response missing token', res.status)
  const expiresAtMs = data.expires_at ? Date.parse(data.expires_at) : now() + 50 * 60 * 1000
  return { token: data.token, expiresAtMs }
}

const tokenCache = new Map<string, { token: string; expiresAtMs: number }>()

/**
 * Mint (or reuse a cached) installation token. Refreshes ~60s before expiry.
 * The cache key includes `apiBaseUrl` so a token minted for one GitHub host
 * (e.g. a GitHub Enterprise Server base) is never handed to a caller
 * configured against a different host, even under the same App/installation
 * id.
 */
export async function resolveInstallationToken(
  config: GitHubAppConfig,
  deps?: MintDeps
): Promise<string> {
  const now = deps?.now ?? Date.now
  const key = `${config.appId}/${config.installationId}/${config.apiBaseUrl}`
  const cached = tokenCache.get(key)
  if (cached && cached.expiresAtMs - 60_000 > now()) return cached.token
  const { token, expiresAtMs } = await mintInstallationToken(config, deps)
  tokenCache.set(key, { token, expiresAtMs })
  return token
}

/** Reset the in-process token cache (tests). */
export function _clearTokenCache(): void {
  tokenCache.clear()
}

/**
 * The GitHub App installation token when GITHUB_APP_* is configured, else null
 * (caller falls back to GITHUB_CONTENT_TOKEN). Resolve at the content-service
 * entrypoints and pass as `github.token`.
 *
 * `apiBaseUrl`, when given, OVERRIDES the env-derived default
 * (`GITHUB_CONTENT_API_BASE_URL`, else `https://api.github.com`) from
 * `getGitHubAppConfigFromEnv`. Callers pass their own resolved, EFFECTIVE
 * `config.apiBaseUrl` (which already accounts for an injected
 * `github.apiBaseUrl` option ahead of the env var) here so the mint request
 * targets the SAME host every other GitHub call on that writer/service uses —
 * without it, a custom injected `apiBaseUrl` (e.g. a GitHub Enterprise Server
 * base) silently split the mint request from the repo-lookup/PUT/PR calls.
 */
export async function resolveGitHubAppToken(
  deps?: MintDeps & { apiBaseUrl?: string }
): Promise<string | null> {
  const config = getGitHubAppConfigFromEnv()
  if (!config) return null
  const effectiveConfig = deps?.apiBaseUrl ? { ...config, apiBaseUrl: deps.apiBaseUrl } : config
  return resolveInstallationToken(effectiveConfig, deps)
}
