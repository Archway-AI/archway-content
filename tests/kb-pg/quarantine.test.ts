import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import { planIngest, type IngestInput, type IngestPlan } from '../../packages/kb-contract/src/index.ts'
import { fakeSecrets, validMeta } from '../kb-fixtures.ts'
import { ORG_A, PgError, freshDatabase, lit, psql, scalar, seedOrg, textArray } from './pg.ts'

const db = 'kb_quarantine'
const as = { db, org: ORG_A }

/** The ingest worker's loop body: plan once, write once, never retry a quarantined payload. */
async function ingestOnce(input: IngestInput): Promise<IngestPlan> {
  const quarantined = new Set(
    psql(`SELECT source_uri, content_sha256 FROM kb.kb_ingest_quarantine`, as).map(([uri, sha]) => `${uri} ${sha}`)
  )
  const plan = await planIngest(input, { isQuarantined: (uri, sha) => quarantined.has(`${uri} ${sha}`) })
  if (plan.kind === 'quarantine') {
    psql(
      `INSERT INTO kb.kb_ingest_quarantine (source_uri, content_sha256, reason, detail, byte_size)
       VALUES (${lit(input.sourceUri)}, '${plan.sha256}', '${plan.reason}', ${lit(plan.detail)}, ${plan.byteSize})
       ON CONFLICT (org_id, source_uri, content_sha256) DO NOTHING`,
      as
    )
  }
  if (plan.kind === 'accept') {
    const d = plan.document
    const chunks = plan.chunks
      .map(
        (c) => `INSERT INTO kb.kb_law_chunks (document_id, lane, ord, heading_path, breadcrumb, anchor, body)
                VALUES ('${d.id}', '${d.lane}', ${c.ord}, ${textArray(c.heading_path)}, ${lit(c.breadcrumb)}, ${lit(c.anchor)}, ${lit(c.body)});`
      )
      .join('\n')
    psql(
      `BEGIN;
       INSERT INTO kb.kb_law_documents (id, pod_id, path, title, tldr, type, lifecycle, lane, authority, scope,
         clearance, evidence_refs, content_sha256)
       SELECT '${d.id}', id, ${lit(d.path)}, ${lit(d.title)}, ${lit(d.tldr)}, '${d.type}', '${d.lifecycle}', '${d.lane}',
         ${lit(d.authority)}, ${lit(d.scope)}, '${d.clearance}', ${textArray(d.evidence_refs)}, '${plan.sha256}'
       FROM kb.kb_pods WHERE slug = 'archway';
       ${chunks}
       COMMIT;`,
      as
    )
  }
  return plan
}

const rows = (table: string) => Number(scalar(`SELECT count(*) FROM kb.${table}`, as))

describe('PG 18: one-strike ingest quarantine', () => {
  before(() => {
    freshDatabase(db)
    seedOrg(db, ORG_A)
  })

  it('accepts a clean document with its section chunks', async () => {
    const meta = { ...validMeta(), id: '019b4a2e-7c1d-7a3b-8f00-0000000000c1', path: 'policies/returns.md' }
    const plan = await ingestOnce({
      sourceUri: 'pod://archway/law/policies/returns.md',
      meta,
      body: '# Returns\n\nWithin 30 days.\n\n## Exceptions\n\nFinal sale.\n',
    })
    assert.equal(plan.kind, 'accept')
    assert.deepEqual(
      psql(`SELECT breadcrumb FROM kb.kb_law_chunks WHERE document_id = '${meta.id}' ORDER BY ord`, as),
      [['Returns'], ['Returns > Exceptions']]
    )
  })

  for (const [label, input] of [
    ['malformed metadata', { sourceUri: 'pod://archway/law/bad.md', meta: { title: 42 }, body: '# x' }],
    [
      'oversized document',
      { sourceUri: 'pod://archway/law/policies/huge.md', meta: { ...validMeta(), path: 'policies/huge.md' }, body: 'z'.repeat(300_000) },
    ],
    [
      'raw secret',
      {
        sourceUri: 'pod://archway/law/policies/keys.md',
        meta: { ...validMeta(), id: '019b4a2e-7c1d-7a3b-8f00-0000000000c2', path: 'policies/keys.md' },
        body: `# Keys\n\nprod key ${fakeSecrets().stripe_key}`,
      },
    ],
  ] as const) {
    it(`isolates ${label} on the first failure and never retries it`, async () => {
      const before = { docs: rows('kb_law_documents'), chunks: rows('kb_law_chunks'), q: rows('kb_ingest_quarantine') }
      const first = await ingestOnce(input as IngestInput)
      assert.equal(first.kind, 'quarantine')
      assert.equal(rows('kb_ingest_quarantine'), before.q + 1)

      for (let attempt = 0; attempt < 3; attempt++) {
        const again = await ingestOnce(input as IngestInput)
        assert.equal(again.kind, 'skip', 'a quarantined payload is not re-planned')
      }
      assert.equal(rows('kb_ingest_quarantine'), before.q + 1, 'still exactly one dead-letter row')
      assert.equal(rows('kb_law_documents'), before.docs, 'no document row')
      assert.equal(rows('kb_law_chunks'), before.chunks, 'no chunk rows')

      const stored = psql(`SELECT * FROM kb.kb_ingest_quarantine WHERE source_uri = ${lit(input.sourceUri)}`, as)
      assert.equal(JSON.stringify(stored).includes(fakeSecrets().stripe_key), false, 'the payload is never stored')
    })
  }

  it('a racing second writer of the same failure is a no-op, and nothing can reset a dead letter', () => {
    const insert = `INSERT INTO kb.kb_ingest_quarantine (source_uri, content_sha256, reason, detail, byte_size)
      VALUES ('pod://archway/law/race.md', repeat('f', 64), 'malformed', 'x', 1)
      ON CONFLICT (org_id, source_uri, content_sha256) DO NOTHING RETURNING id`
    assert.equal(psql(insert, as).length, 1)
    assert.equal(psql(insert, as).length, 0)
    for (const sql of [`UPDATE kb.kb_ingest_quarantine SET detail = 'retry'`, `DELETE FROM kb.kb_ingest_quarantine`]) {
      assert.throws(() => psql(sql, as), (e: PgError) => e.sqlstate === '42501', sql)
    }
    const columns = psql(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'kb' AND table_name = 'kb_ingest_quarantine' ORDER BY ordinal_position`,
      { db, user: 'postgres' }
    ).map((r) => r[0])
    assert.deepEqual(columns, ['id', 'org_id', 'source_uri', 'content_sha256', 'reason', 'detail', 'byte_size', 'quarantined_at'])
  })

  it('the database itself rejects an oversized chunk if a buggy writer skips the planner', () => {
    const doc = scalar(`SELECT id FROM kb.kb_law_documents WHERE path = 'policies/refunds.md'`, as)!
    assert.throws(
      () =>
        psql(
          `INSERT INTO kb.kb_law_chunks (document_id, lane, ord, heading_path, breadcrumb, body)
           VALUES ('${doc}', 'law', 50, '{}', '', repeat('y', 40000))`,
          as
        ),
      (e: PgError) => e.sqlstate === '23514'
    )
  })
})
