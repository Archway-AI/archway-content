import type { Lane, PodKind } from './envelope.ts'
import { POD_URI_MAX, POD_URI_RE } from './patterns.ts'

export interface PodUriParts {
  pod: string
  podKind: PodKind
  lane: Lane
  path: string
}

export type PodUriResult = { ok: true; value: PodUriParts } | { ok: false; error: string }
export type PodLinkResult = { ok: true } | { ok: false; reason: 'malformed_uri' | 'link_not_allowed' }

const URI = new RegExp(POD_URI_RE)

export function podKindOf(slug: string): PodKind {
  if (slug === 'archway') return 'archway'
  return slug.startsWith('client-') ? 'client' : 'personal'
}

export function parsePodUri(uri: string): PodUriResult {
  const m = uri.length <= POD_URI_MAX ? URI.exec(uri) : null
  if (!m) return { ok: false, error: 'not a pod://<pod>/<law|evidence>/<path> URI' }
  const pod = m[1]
  return { ok: true, value: { pod, podKind: podKindOf(pod), lane: m[4] as Lane, path: m[5] } }
}

/**
 * The only cross-pod direction is archway -> client: the company may cite a
 * client's records, never the reverse, and personal pods are sealed. Anything
 * not listed here is rejected. Mirrored by kb.pod_link_allowed() in SQL.
 */
const CROSS_POD_ALLOWED: ReadonlySet<string> = new Set(['archway->client'])

export function checkPodLink(srcUri: string, dstUri: string): PodLinkResult {
  const src = parsePodUri(srcUri)
  const dst = parsePodUri(dstUri)
  if (!src.ok || !dst.ok) return { ok: false, reason: 'malformed_uri' }
  if (src.value.pod === dst.value.pod) return { ok: true }
  return CROSS_POD_ALLOWED.has(`${src.value.podKind}->${dst.value.podKind}`)
    ? { ok: true }
    : { ok: false, reason: 'link_not_allowed' }
}
