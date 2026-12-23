import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import { KB_TABLES, ORG_A, ORG_B, PgError, freshDatabase, psql, scalar, seedOrg } from './pg.ts'

const db = 'kb_rls'

describe('PG 18: FORCE RLS tenant isolation', () => {
  before(() => {
    freshDatabase(db)
    seedOrg(db, ORG_A)
    seedOrg(db, ORG_B)
  })

  it('has exactly the eight budgeted tables, each with RLS enabled, forced and one tenant policy', () => {
    const rows = psql(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
              (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid)
       FROM pg_class c WHERE c.relnamespace = 'kb'::regnamespace AND c.relkind = 'r' ORDER BY 1`,
      { db, user: 'postgres' }
    )
    assert.deepEqual(rows.map((r) => r[0]), [...KB_TABLES].sort())
    for (const [name, enabled, forced, policies] of rows) {
      assert.deepEqual([enabled, forced, policies], ['t', 't', '1'], name)
    }
  })

  it('runs as NOSUPERUSER NOBYPASSRLS roles and grants nothing to PUBLIC', () => {
    const roles = psql(
      `SELECT rolname, rolsuper, rolbypassrls, rolcanlogin FROM pg_roles
       WHERE rolname IN ('kb_app', 'kb_runtime', 'kb_owner') ORDER BY 1`,
      { db, user: 'postgres' }
    )
    assert.deepEqual(roles, [
      ['kb_app', 'f', 'f', 'f'],
      ['kb_owner', 'f', 'f', 't'],
      ['kb_runtime', 'f', 'f', 't'],
    ])
    const publicGrants = scalar(
      `SELECT count(*) FROM pg_class c, aclexplode(c.relacl) a
       WHERE c.relnamespace = 'kb'::regnamespace AND a.grantee = 0`,
      { db, user: 'postgres' }
    )
    assert.equal(publicGrants, '0')
    const publicFns = scalar(
      `SELECT count(*) FROM pg_proc p, aclexplode(p.proacl) a
       WHERE p.pronamespace = 'kb'::regnamespace AND a.grantee = 0`,
      { db, user: 'postgres' }
    )
    assert.equal(publicFns, '0')
    assert.equal(scalar(`SELECT has_schema_privilege('public', 'kb', 'USAGE')`, { db, user: 'postgres' }), 'f')
  })

  for (const table of KB_TABLES) {
    it(`${table}: each org sees only its own row; wrong, unset, blank or malformed org sees 0`, () => {
      const count = (org: string | null, user: 'kb_runtime' | 'kb_owner' = 'kb_runtime') =>
        scalar(`SELECT count(*) FROM kb.${table}`, { db, org, user })
      const expected = table === 'kb_pods' ? '4' : '1'
      assert.equal(count(ORG_A), expected)
      assert.equal(count(ORG_B), expected)
      assert.equal(count(ORG_A.toUpperCase()), expected, 'uppercase org id canonicalizes')
      assert.equal(count(` ${ORG_A} `), expected, 'surrounding whitespace is trimmed')
      assert.equal(count('019b4a2e-0000-7000-8000-0000000000ff'), '0', 'unknown org')
      assert.equal(count(null), '0', 'unset app.org_id')
      assert.equal(count(''), '0', 'blank app.org_id')
      assert.equal(count('not-a-uuid'), '0', 'malformed app.org_id')
      assert.equal(count(null, 'kb_owner'), '0', 'FORCE RLS binds the table owner too')
      const orgs = psql(`SELECT DISTINCT org_id FROM kb.${table}`, { db, org: ORG_A })
      assert.deepEqual(orgs, [[ORG_A]])
    })
  }

  it('kb.search_chunks() returns only the caller org and fails closed on unset org or bad filters', () => {
    const search = (org: string | null, args = `'law', now(), 'general', ARRAY['company']`) =>
      psql(`SELECT chunk_id FROM kb.search_chunks('refunds allowed', ${args}, 10)`, { db, org })
    const [a] = search(ORG_A)
    const [b] = search(ORG_B)
    assert.ok(a && b && a[0] !== b[0])
    assert.equal(scalar(`SELECT count(*) FROM kb.kb_law_chunks WHERE id = '${a[0]}'`, { db, org: ORG_A }), '1')
    assert.equal(scalar(`SELECT count(*) FROM kb.kb_law_chunks WHERE id = '${a[0]}'`, { db, org: ORG_B }), '0')
    assert.deepEqual(search(null), [])
    assert.deepEqual(search('not-a-uuid'), [])
    for (const args of [
      `'law', now(), 'top-secret', ARRAY['company']`,
      `'law', now(), 'general', NULL`,
      `'law', now(), 'general', ARRAY['team:other']`,
      `'rumor', now(), 'general', ARRAY['company']`,
    ]) {
      assert.deepEqual(search(ORG_A, args), [], args)
    }
  })

  it('runs kb.search_chunks() as a body-blind NOLOGIN definer that the runtime cannot become', () => {
    const q = (sql: string) => scalar(sql, { db, user: 'postgres' })
    assert.equal(q(`SELECT rolsuper::text || rolbypassrls::text || rolcanlogin::text FROM pg_roles WHERE rolname = 'kb_search'`), 'falsetruefalse')
    assert.equal(q(`SELECT pg_get_userbyid(proowner) || ' ' || prosecdef FROM pg_proc WHERE proname = 'search_chunks'`), 'kb_search true')
    assert.equal(q(`SELECT array_to_string(proconfig, ',') FROM pg_proc WHERE proname = 'search_chunks'`), 'search_path=pg_catalog,pg_trgm.word_similarity_threshold=0.4,plan_cache_mode=force_custom_plan')
    assert.equal(q(`SELECT pg_has_role('kb_runtime', 'kb_search', 'MEMBER')`), 'f')
    for (const [table, column] of [['kb_law_chunks', 'body'], ['kb_law_documents', 'title'], ['kb_law_documents', 'tldr'], ['kb_proposals', 'proposed_markdown']]) {
      assert.equal(q(`SELECT has_column_privilege('kb_search', 'kb.${table}', '${column}', 'SELECT')`), 'f', `${table}.${column}`)
    }
  })

  it('rejects writes into another org and cannot touch its rows', () => {
    assert.throws(
      () =>
        psql(
          `INSERT INTO kb.kb_retrieval_events (org_id, tool, principal, intent, as_of, latency_ms)
           VALUES ('${ORG_B}', 'kb_read', 'agent:x', 'law', now(), 1)`,
          { db, org: ORG_A }
        ),
      (e: PgError) => e.sqlstate === '42501' && /row-level security/.test(e.message)
    )
    const updated = psql(`UPDATE kb.kb_law_documents SET title = 'pwned' RETURNING id`, { db, org: ORG_A })
    assert.equal(updated.length, 1)
    assert.equal(scalar(`SELECT title FROM kb.kb_law_documents`, { db, org: ORG_B }), 'Refund policy')
    assert.throws(
      () => psql(`UPDATE kb.kb_law_documents SET org_id = '${ORG_B}'`, { db, org: ORG_A }),
      (e: PgError) => e.sqlstate === '42501'
    )
    assert.throws(
      () =>
        psql(`INSERT INTO kb.kb_retrieval_events (tool, principal, intent, as_of, latency_ms)
              VALUES ('kb_read', 'agent:x', 'law', now(), 1)`, { db, org: null }),
      (e: PgError) => e.sqlstate === '42501',
      'unset org leaves org_id NULL, which the WITH CHECK policy rejects'
    )
  })

  it('keeps the runtime role least-privilege', () => {
    const denied = [
      `INSERT INTO kb.kb_pods (slug, title) VALUES ('client-new', 'New')`,
      `UPDATE kb.kb_ingest_quarantine SET reason = 'oversized'`,
      `DELETE FROM kb.kb_ingest_quarantine`,
      `DELETE FROM kb.kb_retrieval_events`,
      `TRUNCATE kb.kb_hydrations`,
      `ALTER TABLE kb.kb_pods NO FORCE ROW LEVEL SECURITY`,
    ]
    for (const sql of denied) {
      assert.throws(() => psql(sql, { db, org: ORG_A }), (e: PgError) => e.sqlstate === '42501', sql)
    }
  })

  it('cannot reference another org document through a foreign key', () => {
    const otherDoc = scalar(`SELECT id FROM kb.kb_law_documents`, { db, org: ORG_B })!
    assert.throws(
      () =>
        psql(
          `INSERT INTO kb.kb_proposals (target_document_id, proposed_by, proposed_markdown, rationale)
           VALUES ('${otherDoc}', 'agent:x', 'x', 'y')`,
          { db, org: ORG_A }
        ),
      (e: PgError) => e.sqlstate === '23503'
    )
  })
})
