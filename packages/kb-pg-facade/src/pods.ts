import { Clearance, PodKind, PodSlug, Scope, inferPodKind, type PodKinds } from '@archwayai/kb-contract'
import { z } from 'zod'
import { PrincipalLens, withTenant, type KbPool, type OrgId, type Queryable } from './pg-session.ts'

/** Selects every primary and shared pod. A personal pod joins a lens only by name. */
export const ALL_PODS = '*'

export const PodSpec = z.strictObject({
  slug: PodSlug,
  title: z.string().trim().min(1).max(300),
  /** A new pod defaults to inferPodKind(slug). An existing pod keeps its stored kind. */
  kind: PodKind.optional(),
  /** Omitted: a new pod gets '', an existing pod keeps its description. */
  description: z.string().trim().max(500).optional(),
  /** Omitted: keep the stored group. null clears it. */
  group: z.string().trim().min(1).max(100).nullable().optional(),
})
export type PodSpec = z.input<typeof PodSpec>

export interface KbPodRow {
  id: string
  slug: string
  kind: PodKind
  title: string
  description: string
  group: string | null
}

// A field the spec omits keeps its stored value, so a refresh that leaves out
// kind never turns a personal pod into a shared one.
const UPSERT_POD = `
INSERT INTO kb.kb_pods (slug, kind, title, description, pod_group)
VALUES ($1, coalesce($2, $3), $4, coalesce($5, ''), $6)
ON CONFLICT (org_id, slug) DO UPDATE SET kind = coalesce($2, kb_pods.kind), title = EXCLUDED.title,
  description = coalesce($5, kb_pods.description), pod_group = CASE WHEN $7 THEN $6 ELSE kb_pods.pod_group END
RETURNING id, slug, kind, title, description, pod_group AS "group"`

/**
 * Registers a pod in `org`, or converges an existing one to `spec`. Run it
 * with the provisioning role (the schema owner): kb_app may only read pods,
 * so the runtime gets permission denied (42501). FORCE RLS still scopes the
 * row to `org`. Changing a pod's kind does not re-check its stored edges.
 */
export async function ensurePod(pool: KbPool, org: OrgId, spec: PodSpec): Promise<KbPodRow> {
  const pod = PodSpec.parse(spec)
  const client = await pool.connect()
  let broken: Error | undefined
  try {
    await client.query('BEGIN')
    await client.query(`SELECT set_config('app.org_id', $1, true)`, [org])
    const { rows } = await client.query(UPSERT_POD, [
      pod.slug, pod.kind ?? null, inferPodKind(pod.slug), pod.title, pod.description ?? null, pod.group ?? null, pod.group !== undefined,
    ])
    await client.query('COMMIT')
    return rows[0] as KbPodRow
  } catch (err) {
    await client.query('ROLLBACK').catch((e: Error) => {
      broken = e
    })
    throw err
  } finally {
    client.release(broken)
  }
}

/** The org's registered kind for every pod, read through RLS. */
export async function podKindsIn(tx: Queryable): Promise<PodKinds> {
  const { rows } = await tx.query('SELECT slug, kind FROM kb.kb_pods')
  return Object.fromEntries(rows.map((r: { slug: string; kind: PodKind }) => [r.slug, r.kind]))
}

export const LensRequest = z.strictObject({
  principal: z.string().trim().min(1).max(200),
  pods: z.array(z.union([z.literal(ALL_PODS), PodSlug])).min(1).max(50),
  scopes: z.array(Scope).min(1).max(50),
  max_clearance: Clearance,
})
export type LensRequest = z.input<typeof LensRequest>

/**
 * Resolves a principal's pod grant to the registered pods of `org`, sorted.
 * `*` means every pod whose kind is not personal; a personal pod is only
 * included when named. Unregistered names drop out, and a lens left with no
 * pod throws, so the host refuses the session instead of serving an empty one.
 */
export async function lensForPrincipal(pool: KbPool, org: OrgId, request: LensRequest): Promise<PrincipalLens> {
  const { pods, ...rest } = LensRequest.parse(request)
  const named = pods.filter((p) => p !== ALL_PODS)
  const { rows } = await withTenant(pool, org, (tx) =>
    tx.query(`SELECT slug FROM kb.kb_pods WHERE ($1 AND kind <> 'personal') OR slug = ANY ($2::text[]) ORDER BY slug`, [
      pods.includes(ALL_PODS),
      named,
    ])
  )
  return PrincipalLens.parse({ ...rest, pods: rows.map((r: { slug: string }) => r.slug) })
}
