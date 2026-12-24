import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { UnsafeRoleError, parseTenantSession, withTenant } from '../../packages/kb-pg-facade/src/index.ts'
import { ORG_A, ORG_B, connect, facadeDatabase, session } from './facade-fixtures.ts'

const db = 'kb_facade_session'

describe('kb-pg-facade: tenant session', () => {
  const pools: Array<ReturnType<typeof connect>> = []
  const pool = (role: Parameters<typeof connect>[1] = 'kb_runtime') => {
    const p = connect(db, role)
    pools.push(p)
    return p
  }
  before(() => facadeDatabase(db))
  after(async () => {
    await Promise.all(pools.map((p) => p.end()))
  })

  it('sets app.org_id for one transaction only, as kb_runtime', async () => {
    const p = pool()
    const org = parseTenantSession(session(ORG_A)).org
    const seen = await withTenant(p, org, async (tx) => {
      const { rows } = await tx.query(`SELECT current_user AS who, current_setting('app.org_id') AS org, count(*)::int AS pods FROM kb.kb_pods`)
      return rows[0]
    })
    assert.deepEqual(seen, { who: 'kb_runtime', org: ORG_A, pods: 4 })
    const client = await p.connect()
    try {
      const { rows } = await client.query(`SELECT coalesce(current_setting('app.org_id', true), '') AS org, count(*)::int AS pods FROM kb.kb_pods`)
      assert.deepEqual(rows[0], { org: '', pods: 0 }, 'the setting must not leak to the next user of the connection')
    } finally {
      client.release()
    }
  })

  it('sees only its own org', async () => {
    const p = pool()
    const b = await withTenant(p, parseTenantSession(session(ORG_B)).org, async (tx) => (await tx.query(`SELECT slug FROM kb.kb_pods`)).rows)
    assert.deepEqual(b, [{ slug: 'archway' }])
  })

  for (const role of ['postgres', 'kb_owner'] as const) {
    it(`refuses to run as ${role}`, async () => {
      const p = pool(role)
      let ran = false
      await assert.rejects(
        withTenant(p, parseTenantSession(session(ORG_A)).org, async () => {
          ran = true
        }),
        UnsafeRoleError
      )
      assert.equal(ran, false)
    })
  }

  it('rolls back when the work throws', async () => {
    const p = pool()
    const org = parseTenantSession(session(ORG_A)).org
    await assert.rejects(
      withTenant(p, org, async (tx) => {
        await tx.query(`INSERT INTO kb.kb_retrieval_events (tool, principal, intent, as_of, latency_ms) VALUES ('kb_search', 'x', 'law', now(), 1)`)
        throw new Error('boom')
      }),
      /boom/
    )
    const n = await withTenant(p, org, async (tx) => (await tx.query(`SELECT count(*)::int AS n FROM kb.kb_retrieval_events`)).rows[0].n)
    assert.equal(n, 0)
  })

  it('accepts only a lowercase-normalized UUIDv7 org and a complete lens', () => {
    assert.equal(parseTenantSession(session(ORG_A.toUpperCase())).org, ORG_A)
    for (const org of ['', 'not-a-uuid', '019b4a2e-0000-4000-8000-00000000000a', `${ORG_A}' OR true --`]) {
      assert.throws(() => parseTenantSession(session(org)), `${org} must be rejected`)
    }
    assert.throws(() => parseTenantSession({ org: ORG_A, lens: { principal: 'x', pods: [], scopes: ['company'], max_clearance: 'general' } }))
    assert.throws(() => parseTenantSession(session(ORG_A, { max_clearance: 'top-secret' as never })))
    assert.throws(() => parseTenantSession(session(ORG_A, { pods: ['../archway' as never] })))
  })
})
