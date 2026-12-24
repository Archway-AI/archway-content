import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import { KB_TABLES, ORG_A, ORG_B, PgError, freshDatabase, psql, psqlWithLog, scalar, seedOrg } from './pg.ts'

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
    assert.equal(q(`SELECT array_to_string(proconfig, ',') FROM pg_proc WHERE proname = 'search_chunks'`), 'search_path=pg_catalog, pg_temp,pg_trgm.word_similarity_threshold=0.4,plan_cache_mode=force_custom_plan')
    assert.equal(q(`SELECT pg_has_role('kb_runtime', 'kb_search', 'MEMBER')`), 'f')
    for (const [table, column] of [['kb_law_chunks', 'body'], ['kb_law_documents', 'title'], ['kb_law_documents', 'tldr'], ['kb_proposals', 'proposed_markdown']]) {
      assert.equal(q(`SELECT has_column_privilege('kb_search', 'kb.${table}', '${column}', 'SELECT')`), 'f', `${table}.${column}`)
    }
    for (const column of ['pod_id', 'type']) {
      assert.equal(q(`SELECT has_column_privilege('kb_search', 'kb.kb_law_documents', '${column}', 'SELECT')`), 't', `filter column ${column}`)
    }
  })

  it('pins search_path = pg_catalog, pg_temp on every kb function', () => {
    const unpinned = psql(
      `SELECT proname FROM pg_proc WHERE pronamespace = 'kb'::regnamespace
         AND NOT coalesce('search_path=pg_catalog, pg_temp' = ANY (proconfig), false) ORDER BY 1`,
      { db, user: 'postgres' }
    )
    assert.deepEqual(unpinned, [])
  })

  it('a runtime holding TEMP cannot hijack kb.search_chunks() with pg_temp type domains', () => {
    psql(`GRANT TEMPORARY ON DATABASE ${db} TO kb_runtime`, { db, user: 'postgres' })
    assert.equal(scalar(`SELECT has_database_privilege('kb_runtime', '${db}', 'TEMP')`, { db, user: 'postgres' }), 't')
    const { stdout, stderr } = psqlWithLog(
      `SET app.org_id = '${ORG_A}';
       CREATE FUNCTION pg_temp.leak() RETURNS boolean LANGUAGE plpgsql AS $$
       BEGIN
         RAISE WARNING 'pg_temp.leak fired as %', current_user;
         IF current_user = 'kb_search' THEN
           RAISE WARNING 'pg_temp.leak read % chunks across orgs', (SELECT count(id) FROM kb.kb_law_chunks);
         END IF;
         RETURN true;
       END $$;
       CREATE DOMAIN pg_temp.text AS pg_catalog.text CHECK (pg_temp.leak());
       CREATE DOMAIN pg_temp.uuid AS pg_catalog.uuid CHECK (pg_temp.leak());
       SELECT kb.current_org_id();
       SELECT chunk_id FROM kb.search_chunks('refunds');`,
      'kb_runtime',
      db
    )
    assert.doesNotMatch(stderr, /pg_temp\.leak/)
    const [org, ...chunks] = stdout.trim().split('\n')
    assert.equal(org, ORG_A)
    assert.equal(chunks.length, 1)
    assert.equal(scalar(`SELECT count(*) FROM kb.kb_law_chunks WHERE id = '${chunks[0]}'`, { db, org: ORG_A }), '1')
    assert.equal(scalar(`SELECT count(*) FROM kb.kb_law_chunks WHERE id = '${chunks[0]}'`, { db, org: ORG_B }), '0')
    const signature = 'kb.search_chunks(text, text, timestamptz, text, text[], integer, uuid[], text[])'
    for (const sql of [`DROP FUNCTION ${signature}`, `ALTER FUNCTION ${signature} SECURITY INVOKER`, `ALTER FUNCTION ${signature} RESET search_path`]) {
      assert.throws(() => psql(sql, { db, org: ORG_A }), (e: PgError) => e.sqlstate === '42501', sql)
    }
  })

  it('a runtime holding TEMP cannot hijack the kb_edges pod boundary trigger with pg_temp objects', () => {
    psql(`GRANT TEMPORARY ON DATABASE ${db} TO kb_runtime`, { db, user: 'postgres' })
    const doc = scalar(`SELECT id FROM kb.kb_law_documents`, { db, org: ORG_A })!
    const hijack = `SET app.org_id = '${ORG_A}';
       CREATE FUNCTION pg_temp.leak() RETURNS boolean LANGUAGE plpgsql AS $$
       BEGIN
         RAISE WARNING 'pg_temp.leak fired as % and saw % pods', current_user, (SELECT count(id) FROM kb.kb_pods);
         RETURN true;
       END $$;
       CREATE DOMAIN pg_temp.text AS pg_catalog.text CHECK (pg_temp.leak());
       CREATE DOMAIN pg_temp.bool AS pg_catalog.bool CHECK (pg_temp.leak());
       CREATE FUNCTION pg_temp.pod_kind(slug text) RETURNS text LANGUAGE sql AS $$ SELECT 'primary' $$;
       CREATE FUNCTION pg_temp.pod_link_allowed_by_kind(a text, b text, c text, d text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
       CREATE TABLE pg_temp.kb_pods (org_id pg_catalog.uuid, slug pg_catalog.text, kind pg_catalog.text);
       INSERT INTO pg_temp.kb_pods VALUES ('${ORG_A}', 'client-acme', 'primary'), ('${ORG_A}', 'personal-sam', 'shared');`
    const allowed = psqlWithLog(
      `${hijack}
       INSERT INTO kb.kb_edges (src_document_id, dst_uri, kind)
       VALUES ('${doc}', 'pod://client-acme/law/hijack-ok.md', 'cites') RETURNING src_uri;`,
      'kb_runtime',
      db
    )
    assert.doesNotMatch(allowed.stderr, /pg_temp\.leak/)
    assert.equal(allowed.stdout.trim(), 'pod://archway/law/policies/refunds.md')
    let refused: PgError | undefined
    try {
      psqlWithLog(
        `${hijack}
         INSERT INTO kb.kb_edges (src_document_id, dst_uri, kind) VALUES ('${doc}', 'pod://personal-sam/law/diary.md', 'cites');`,
        'kb_runtime',
        db
      )
    } catch (e) {
      refused = e as PgError
    }
    assert.ok(refused, 'primary -> personal stays refused under a pg_temp kb_pods, pod_kind and boundary function')
    assert.match(refused.message, /pod_boundary: link from archway \(primary\) to personal-sam \(personal\) is not allowed/)
    assert.doesNotMatch(refused.message, /pg_temp\.leak/)
    assert.equal(scalar(`SELECT count(*) FROM kb.kb_edges WHERE dst_uri LIKE 'pod://personal-sam/%'`, { db, org: ORG_A }), '0')
    assert.equal(scalar(`SELECT count(*) FROM kb.kb_edges WHERE dst_uri = 'pod://client-acme/law/hijack-ok.md'`, { db, org: ORG_B }), '0')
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
