import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { checkPodLink, ingestViolation, parsePodUri } from '../../packages/kb-contract/src/index.ts'
import { fakeSecrets } from '../kb-fixtures.ts'
import { ORG_A, PgError, freshDatabase, lit, psql, scalar, seedOrg, textArray } from './pg.ts'

const db = 'kb_boundary'
const cases = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../packages/kb-contract/fixtures/boundary-cases.json'), 'utf8')
)
const as = { db, org: ORG_A }
const isCheckViolation = (constraint?: string) => (e: PgError) =>
  e.sqlstate === '23514' && (!constraint || e.message.includes(constraint))

function docIn(pod: string, path: string): string {
  return scalar(
    `INSERT INTO kb.kb_law_documents (pod_id, path, title, type, lane, authority, content_sha256)
     SELECT id, ${lit(path)}, 'Doc', 'note', 'law', 'role:x', repeat('c', 64) FROM kb.kb_pods WHERE slug = ${lit(pod)}
     RETURNING id`,
    as
  )!
}

describe('PG 18: pod:// boundary and ingestion guard', () => {
  before(() => {
    freshDatabase(db)
    seedOrg(db, ORG_A)
  })

  it('kb.pod_link_allowed() and checkPodLink() agree on every fixture link', () => {
    for (const { src, dst, allowed } of cases.links) {
      assert.equal(checkPodLink(src, dst).ok, allowed, `ts ${src} -> ${dst}`)
      assert.equal(scalar(`SELECT kb.pod_link_allowed(${lit(src)}, ${lit(dst)})`, as), allowed ? 't' : 'f', `pg ${src} -> ${dst}`)
    }
    assert.equal(scalar(`SELECT kb.pod_link_allowed(NULL, 'pod://archway/law/a.md')`, as), 'f', 'NULL never passes')
  })

  it('kb.pod_uris_valid() and parsePodUri() agree on every fixture URI', () => {
    for (const { uri, valid } of cases.uris) {
      assert.equal(parsePodUri(uri).ok, valid, `ts ${uri}`)
      assert.equal(scalar(`SELECT kb.pod_uris_valid(${textArray([uri])})`, as), valid ? 't' : 'f', `pg ${uri}`)
    }
  })

  it('stores archway -> client edges and rejects client -> archway / personal reverse links', () => {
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
      assert.throws(() => edge(clientDoc, dst), isCheckViolation('kb_edges_pod_boundary'), dst)
    }
    assert.throws(
      () => edge(clientDoc, 'pod://archway/law/pricing.md', 'pod://archway/law/pricing.md'),
      isCheckViolation('kb_edges_pod_boundary'),
      'a forged src_uri is overwritten from the source document'
    )
    assert.throws(() => edge(archwayDoc, 'pod://archway/law/../x.md'), isCheckViolation('kb_edges_pod_boundary'))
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
    for (const slug of ['vendor-x', 'client-', 'Client-acme', 'personal-a_b']) {
      assert.throws(
        () => psql(`INSERT INTO kb.kb_pods (slug, title) VALUES (${lit(slug)}, 'x')`, { db, user: 'kb_owner', org: ORG_A }),
        isCheckViolation(),
        slug
      )
    }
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
