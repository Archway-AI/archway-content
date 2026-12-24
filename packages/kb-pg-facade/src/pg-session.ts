import { CLEARANCES, Clearance, PodSlug, Scope, Uuidv7 } from '@archwayai/kb-contract'
import { z } from 'zod'

export const OrgId = Uuidv7.brand<'OrgId'>()
export type OrgId = z.infer<typeof OrgId>

/**
 * What the authenticated caller may see. It comes from the host's session,
 * never from tool input, and every read filters on all three axes.
 */
export const PrincipalLens = z.strictObject({
  principal: z.string().trim().min(1).max(200),
  pods: z.array(PodSlug).min(1).max(50),
  scopes: z.array(Scope).min(1).max(50),
  max_clearance: Clearance,
})
export type PrincipalLens = z.infer<typeof PrincipalLens>

export const TenantSession = z.strictObject({ org: OrgId, lens: PrincipalLens })
export type TenantSession = z.infer<typeof TenantSession>

export const parseTenantSession = (raw: unknown): TenantSession => TenantSession.parse(raw)

/** The lens as SQL parameters: allowed clearances, scopes and pod slugs. */
export function lensParams(lens: PrincipalLens): { clearances: string[]; scopes: string[]; pods: string[] } {
  return {
    clearances: CLEARANCES.slice(0, CLEARANCES.indexOf(lens.max_clearance) + 1),
    scopes: [...lens.scopes],
    pods: [...lens.pods],
  }
}

/** The subset of a node-postgres client the facade uses. */
export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: any[] }>
}
export interface KbPool {
  connect(): Promise<Queryable & { release(err?: Error | boolean): void }>
}

export class UnsafeRoleError extends Error {
  constructor() {
    super('kb-pg-facade must connect as a kb_app member that is not a superuser, does not bypass RLS and does not own kb tables')
    this.name = 'UnsafeRoleError'
  }
}

// One round trip: scope app.org_id to this transaction (SET LOCAL) and prove
// the role is subject to FORCE RLS. A superuser, a BYPASSRLS role or the
// table owner (kb_owner) fails the check before any work runs.
const ENTER_TENANT = `
SELECT set_config('app.org_id', $1, true) = $1
   AND NOT r.rolsuper AND NOT r.rolbypassrls
   AND pg_has_role(current_user, 'kb_app', 'MEMBER')
   AND NOT pg_has_role(current_user, c.relowner, 'MEMBER') AS safe
FROM pg_roles r, pg_class c
WHERE r.rolname = current_user AND c.oid = 'kb.kb_law_documents'::regclass`

/** Runs `work` in one transaction scoped to `org`. Commits on success, rolls back on any error. */
export async function withTenant<T>(pool: KbPool, org: OrgId, work: (tx: Queryable) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  let broken: Error | undefined
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(ENTER_TENANT, [org])
    if (rows[0]?.safe !== true) throw new UnsafeRoleError()
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK').catch((e: Error) => {
      broken = e
    })
    throw err
  } finally {
    client.release(broken)
  }
}
