import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { checkPodLink, inferPodKind, ingestViolation, parsePodUri } from '../../packages/kb-contract/src/index.ts'
import { fakeSecrets } from '../kb-fixtures.ts'
import { ORG_A, ORG_B, PgError, type PsqlOptions, freshDatabase, lit, psql, scalar, seedOrg, textArray } from './pg.ts'

const db = 'kb_boundary'
const cases = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../packages/kb-contract/fixtures/boundary-cases.json'), 'utf8')
)
const as = { db, org: ORG_A }
const owner = { db, user: 'kb_owner' as const, org: ORG_A }
const isBoundary = (e: PgError) => e.sqlstate === '23514' && e.message.includes('pod_boundary')
const isCheckViolation = (constraint?: string) => (e: PgError) =>
  e.sqlstate === '23514' && (!constraint || e.message.includes(constraint))

function docIn(pod: string, path: string, opts = as, lane = 'law'): string {
  return scalar(
    `INSERT INTO kb.kb_law_documents (pod_id, path, title, type, lane, authority, content_sha256)
     SELECT id, ${lit(path)}, 'Doc', 'note', ${lit(lane)}, 'role:x', repeat('c', 64) FROM kb.kb_pods WHERE slug = ${lit(pod)}
     RETURNING id`,
    opts
  )!
}

const edgeFrom = (doc: string, dst: string, opts: PsqlOptions = as) =>
  psql(`INSERT INTO kb.kb_edges (src_document_id, dst_uri, kind) VALUES ('${doc}', ${lit(dst)}, 'cites') RETURNING src_uri`, opts)

const registerPod = (slug: string, kind: string) =>
  `INSERT INTO kb.kb_pods (slug, kind, title) VALUES (${lit(slug)}, ${lit(kind)}, ${lit(slug)})
   ON CONFLICT (org_id, slug) DO UPDATE SET kind = EXCLUDED.kind;`

describe('PG 18: pod:// boundary and ingestion guard', () => {
  before(() => {
    freshDatabase(db)
    seedOrg(db, ORG_A)
  })

  it('kb.pod_link_allowed() and checkPodLink() agree on every fixture link judged by slug alone', () => {
    for (const { src, dst, kinds, allowed } of cases.links) {
      if (kinds) continue
      assert.equal(checkPodLink(src, dst).ok, allowed, `ts ${src} -> ${dst}`)
      assert.equal(scalar(`SELECT kb.pod_link_allowed(${lit(src)}, ${lit(dst)})`, as), allowed ? 't' : 'f', `pg ${src} -> ${dst}`)
    }
    assert.equal(scalar(`SELECT kb.pod_link_allowed(NULL, 'pod://archway/law/a.md')`, as), 'f', 'NULL never passes')
  })

  it('the kb_edges trigger and checkPodLink() agree on every fixture link with registered kinds', () => {
    for (const { src, dst, kinds, allowed } of cases.links) {
      const from = parsePodUri(src)
      assert.ok(from.ok, src)
      const registered: Record<string, string> = { [from.value.pod]: inferPodKind(from.value.pod), ...kinds }
      const sql = `BEGIN;
        ${Object.entries(registered).map(([slug, kind]) => registerPod(slug, kind)).join('\n')}
        WITH d AS (
          INSERT INTO kb.kb_law_documents (pod_id, path, title, type, lane, authority, content_sha256)
          SELECT id, ${lit(from.value.path)}, 'Doc', 'note', ${lit(from.value.lane)}, 'role:x', repeat('c', 64)
          FROM kb.kb_pods WHERE slug = ${lit(from.value.pod)} RETURNING id)
        INSERT INTO kb.kb_edges (src_document_id, dst_uri, kind) SELECT id, ${lit(dst)}, 'cites' FROM d RETURNING src_uri;
        ROLLBACK;`
      assert.equal(checkPodLink(src, dst, kinds).ok, allowed, `ts ${src} -> ${dst}`)
      if (allowed) assert.deepEqual(psql(sql, owner), [[src]], `pg ${src} -> ${dst}`)
      else assert.throws(() => psql(sql, owner), isBoundary, `pg ${src} -> ${dst}`)
    }
  })

  it('kb.pod_kind() and kb.pod_link_allowed_by_kind() match inferPodKind() and podLinkAllowed()', () => {
    for (const slug of ['archway', 'personal', 'personal-alex', 'fieldwork-goods', 'northwind-cdp', 'client-acme', 'personalalex']) {
      assert.equal(scalar(`SELECT kb.pod_kind(${lit(slug)})`, as), inferPodKind(slug), slug)
    }
    const kinds = ['primary', 'shared', 'personal']
    const pg = psql(
      `SELECT s, d, kb.pod_link_allowed_by_kind('a', s, 'b', d), kb.pod_link_allowed_by_kind('a', s, 'a', d)
       FROM unnest(${textArray(kinds)}) s, unnest(${textArray(kinds)}) d ORDER BY 1, 2`,
      as
    )
    for (const [s, d, cross, same] of pg) {
      assert.equal(cross, s === 'primary' && d === 'shared' ? 't' : 'f', `${s} -> ${d}`)
      assert.equal(same, 't', `same pod ${s}`)
    }
    assert.equal(scalar(`SELECT kb.pod_link_allowed_by_kind(NULL, 'primary', 'b', 'shared') IS NOT NULL`, as), 't', 'never NULL')
  })

  it('kb.pod_uris_valid() and parsePodUri() agree on every fixture URI', () => {
    for (const { uri, valid } of cases.uris) {
      assert.equal(parsePodUri(uri).ok, valid, `ts ${uri}`)
      assert.equal(scalar(`SELECT kb.pod_uris_valid(${textArray([uri])})`, as), valid ? 't' : 'f', `pg ${uri}`)
    }
  })

  it('stores primary -> shared edges and rejects shared -> primary, shared -> shared and -> personal links', () => {
    const archwayDoc = docIn('archway', 'pricing.md')
    const clientDoc = docIn('client-acme', 'sla.md')
    const edge = (src: string, dst: string, forgedSrc?: string) =>
      psql(
        `INSERT INTO kb.kb_edges (src_document_id, ${forgedSrc ? 'src_uri, ' : ''}dst_uri, kind)
         VALUES ('${src}', ${forgedSrc ? `${lit(forgedSrc)}, ` : ''}${lit(dst)}, 'cites') RETURNING src_uri`,
        as
      )
    assert.deepEqual(edge(archwayDoc, 'pod://client-acme/law/sla.md'), [['pod://archway/law/pricing.md']])
    assert.deepEqual(edge(clientDoc, 'pod://client-acme/evidence/tickets/t-9.md'), [['pod://client-acme/law/sla.md']])
    for (const dst of ['pod://archway/law/pricing.md', 'pod://personal-sam/law/notes.md', 'pod://client-globex/law/a.md']) {
      assert.throws(() => edge(clientDoc, dst), isBoundary, dst)
    }
    assert.throws(
      () => edge(clientDoc, 'pod://archway/law/pricing.md', 'pod://archway/law/pricing.md'),
      isBoundary,
      'a forged src_uri is overwritten from the source document'
    )
    assert.throws(() => edge(archwayDoc, 'pod://archway/law/../x.md'), isBoundary)
    assert.throws(() => edge(archwayDoc, 'pod://personal-sam/law/notes.md'), isBoundary, 'primary -> personal')
  })

  it('enforces kinds stored in kb_pods for neutral slugs, for the runtime role, on insert and update', () => {
    psql(
      `${registerPod('fieldwork-goods', 'primary')} ${registerPod('shopify-docs', 'shared')}
       INSERT INTO kb.kb_pods (slug, title) VALUES ('northwind-cdp', 'Northwind CDP');
       ${registerPod('personal-alex', 'personal')} ${registerPod('alex-notes', 'personal')}`,
      owner
    )
    assert.equal(scalar(`SELECT kind FROM kb.kb_pods WHERE slug = 'northwind-cdp'`, as), 'shared', 'kind defaults to shared')
    const fieldwork = docIn('fieldwork-goods', 'brand/voice.md')
    const shopify = docIn('shopify-docs', 'api/orders.md')
    const northwind = docIn('northwind-cdp', 'segments/q3.md', as, 'evidence')
    assert.deepEqual(edgeFrom(fieldwork, 'pod://shopify-docs/law/api/orders.md'), [['pod://fieldwork-goods/law/brand/voice.md']])
    assert.deepEqual(edgeFrom(fieldwork, 'pod://northwind-cdp/evidence/segments/q3.md'), [['pod://fieldwork-goods/law/brand/voice.md']])
    assert.deepEqual(edgeFrom(fieldwork, 'pod://unregistered/law/x.md'), [['pod://fieldwork-goods/law/brand/voice.md']], 'unregistered falls back to shared')
    assert.deepEqual(edgeFrom(northwind, 'pod://northwind-cdp/law/x.md'), [['pod://northwind-cdp/evidence/segments/q3.md']], 'same pod')
    const refused: Array<[string, string, string]> = [
      [shopify, 'pod://fieldwork-goods/law/brand/voice.md', 'shopify-docs (shared) to fieldwork-goods (primary)'],
      [northwind, 'pod://shopify-docs/law/api/orders.md', 'northwind-cdp (shared) to shopify-docs (shared)'],
      [fieldwork, 'pod://personal-alex/law/diary.md', 'fieldwork-goods (primary) to personal-alex (personal)'],
      [fieldwork, 'pod://alex-notes/law/diary.md', 'fieldwork-goods (primary) to alex-notes (personal)'],
      [fieldwork, 'pod://personal-zoe/law/diary.md', 'fieldwork-goods (primary) to personal-zoe (personal)'],
      [fieldwork, 'pod://archway/law/pricing.md', 'fieldwork-goods (primary) to archway (primary)'],
    ]
    for (const [doc, dst, words] of refused) {
      assert.throws(() => edgeFrom(doc, dst), (e: PgError) => isBoundary(e) && e.message.includes(`link from ${words} is not allowed`), words)
    }
    const edge = scalar(`SELECT id FROM kb.kb_edges WHERE dst_uri = 'pod://shopify-docs/law/api/orders.md'`, as)!
    assert.throws(() => psql(`UPDATE kb.kb_edges SET dst_uri = 'pod://personal-alex/law/x.md' WHERE id = '${edge}'`, as), isBoundary)
    assert.throws(() => psql(`UPDATE kb.kb_edges SET src_document_id = '${shopify}', dst_uri = 'pod://fieldwork-goods/law/x.md' WHERE id = '${edge}'`, as), isBoundary)
    assert.equal(scalar(`SELECT dst_uri FROM kb.kb_edges WHERE id = '${edge}'`, as), 'pod://shopify-docs/law/api/orders.md')
  })

  it('reads kinds from the writing org only: a kind registered in one org never applies in another', () => {
    const b = { db, org: ORG_B }
    psql(`${registerPod('archway', 'shared')} ${registerPod('client-acme', 'shared')} ${registerPod('fieldwork-goods', 'shared')}`, { ...owner, org: ORG_B })
    const bArchway = docIn('archway', 'pricing.md', b)
    const bFieldwork = docIn('fieldwork-goods', 'brand/voice.md', b)
    assert.throws(() => edgeFrom(bArchway, 'pod://client-acme/law/sla.md', b), isBoundary, 'a stored kind beats the archway default')
    assert.throws(() => edgeFrom(bFieldwork, 'pod://shopify-docs/law/api/orders.md', b), isBoundary, 'org A registered fieldwork-goods as primary, org B did not')
    assert.throws(
      () => edgeFrom(bFieldwork, 'pod://shopify-docs/law/api/orders.md', { db, user: 'postgres', org: ORG_B }),
      isBoundary,
      'a superuser bypasses RLS, so only the trigger org_id predicate keeps org A kinds out'
    )
    assert.equal(scalar(`SELECT count(*) FROM kb.kb_pods WHERE kind = 'primary'`, b), '0')
    assert.equal(scalar(`SELECT count(*) FROM kb.kb_edges`, b), '0')
  })

  it('kb.ingest_violation() and ingestViolation() agree on secrets, personal paths and clean text', () => {
    const samples = [
      ...Object.values(fakeSecrets()).map((s) => `pasted: ${s}\nend`),
      'exported from /Users/sam/Desktop',
      'see /home/sam/kb for the draft',
      'C:\\Users\\sam\\notes.txt',
      'run it from ~/work',
      'Refunds are allowed within 30 days.',
      'docs/home/intro.md and /v1/kb/docs/123',
      'pod://archway/law/policies/refunds.md',
      'sk-short',
    ]
    for (const body of samples) {
      const pg = scalar(`SELECT coalesce(kb.ingest_violation(${lit(body)}), 'clean')`, as)
      assert.equal(pg, ingestViolation(body) ?? 'clean', body.slice(0, 40))
    }
  })

  it('refuses secret-bearing or personal-path content in every table that stores text', () => {
    const doc = scalar(`SELECT id FROM kb.kb_law_documents WHERE path = 'policies/refunds.md'`, as)!
    const secret = fakeSecrets().github_token
    const writes = [
      `INSERT INTO kb.kb_law_chunks (document_id, lane, ord, heading_path, breadcrumb, body)
       VALUES ('${doc}', 'law', 7, '{}', '', ${lit(`token ${secret}`)})`,
      `INSERT INTO kb.kb_law_chunks (document_id, lane, ord, heading_path, breadcrumb, body)
       VALUES ('${doc}', 'law', 8, '{}', '', 'copied from /home/sam/notes')`,
      `INSERT INTO kb.kb_law_documents (pod_id, path, title, type, lane, authority, content_sha256)
       SELECT id, 'x.md', ${lit(`Doc ${secret}`)}, 'note', 'law', 'role:x', repeat('d', 64) FROM kb.kb_pods WHERE slug = 'archway'`,
      `INSERT INTO kb.kb_proposals (proposed_by, proposed_markdown, rationale)
       VALUES ('agent:x', ${lit(`use ${fakeSecrets().aws_access_key}`)}, 'r')`,
      `INSERT INTO kb.kb_ingest_quarantine (source_uri, content_sha256, reason, detail, byte_size)
       VALUES ('pod://archway/law/x.md', repeat('e', 64), 'raw_secret', ${lit(`leaked ${secret}`)}, 1)`,
    ]
    for (const sql of writes) assert.throws(() => psql(sql, as), isCheckViolation(), sql.slice(0, 60))
  })

  it('refuses dot segments, absolute paths, uppercase and bad slugs in paths and pods', () => {
    for (const path of ['../etc/passwd', '/etc/passwd', 'a/./b.md', 'Policies/A.md', '.env', 'a//b.md']) {
      assert.throws(() => docIn('archway', path), isCheckViolation(), path)
    }
    const badPods = [
      ...['Archway', '123', '-foo', 'foo-', 'foo--bar', 'client-', 'Client-acme', 'foo_bar', 'foo/bar', '', 'a'.repeat(65)].map(
        (slug) => `(${lit(slug)}, 'shared', 'x', '', NULL)`
      ),
      `('ok-a', 'client', 'x', '', NULL)`,
      `('ok-b', 'archway', 'x', '', NULL)`,
      `('ok-c', 'shared', 'x', ${lit('d'.repeat(501))}, NULL)`,
      `('ok-d', 'shared', 'x', '', ' ')`,
      `('ok-e', 'shared', 'x', '', ${lit('g'.repeat(101))})`,
    ]
    for (const row of badPods) {
      assert.throws(
        () => psql(`INSERT INTO kb.kb_pods (slug, kind, title, description, pod_group) VALUES ${row}`, owner),
        isCheckViolation(),
        row.slice(0, 40)
      )
    }
    psql(`INSERT INTO kb.kb_pods (slug, kind, title, description, pod_group) VALUES ('vendor-x', 'shared', 'Vendor X', 'Docs', 'Vendors')`, owner)
    assert.deepEqual(psql(`SELECT kind, description, pod_group FROM kb.kb_pods WHERE slug = 'vendor-x'`, as), [['shared', 'Docs', 'Vendors']])
  })

  it('enforces lifecycle/supersession, decline-code and breadcrumb invariants', () => {
    const doc = scalar(`SELECT id FROM kb.kb_law_documents WHERE path = 'policies/refunds.md'`, as)!
    const bad = [
      `UPDATE kb.kb_law_documents SET lifecycle = 'superseded' WHERE id = '${doc}'`,
      `UPDATE kb.kb_law_documents SET lifecycle = 'archived' WHERE id = '${doc}'`,
      `UPDATE kb.kb_law_documents SET supersedes = id WHERE id = '${doc}'`,
      `UPDATE kb.kb_law_documents SET valid_from = now(), valid_until = now() - interval '1 day' WHERE id = '${doc}'`,
      `UPDATE kb.kb_proposals SET status = 'declined', decided_by = 'human:mo', decided_at = now()`,
      `UPDATE kb.kb_proposals SET status = 'declined', decline_code = 'nope', decided_by = 'human:mo', decided_at = now()`,
      `UPDATE kb.kb_proposals SET decline_code = 'timing_only'`,
      `INSERT INTO kb.kb_law_chunks (document_id, lane, ord, heading_path, breadcrumb, body)
       VALUES ('${doc}', 'law', 9, ARRAY['A', 'B'], 'A / B', 'x')`,
      `INSERT INTO kb.kb_law_chunks (document_id, lane, ord, heading_path, breadcrumb, body)
       VALUES ('${doc}', 'law', 9, ARRAY['A', 'B', 'C', 'D'], 'A > B > C > D', 'x')`,
      `INSERT INTO kb.kb_law_chunks (document_id, lane, ord, heading_path, breadcrumb, body)
       VALUES ('${doc}', 'evidence', 9, '{}', '', 'lane must match the parent')`,
    ]
    for (const sql of bad) {
      assert.throws(() => psql(sql, as), (e: PgError) => ['23514', '23503'].includes(e.sqlstate), sql.slice(0, 70))
    }
    const declined = psql(
      `UPDATE kb.kb_proposals SET status = 'declined', decline_code = 'bad_or_stale_data',
         decided_by = 'human:mo', decided_at = now() RETURNING decline_code`,
      as
    )
    assert.deepEqual(declined, [['bad_or_stale_data']])
  })
})
