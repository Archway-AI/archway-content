import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { chunkSections, checkPodLink } from '../packages/kb-contract/src/index.ts'

const PKG = resolve(import.meta.dirname, '../packages/kb-contract')
const schema = readFileSync(resolve(PKG, 'sql/sqlite_kb_core.sql'), 'utf8')
const cases = JSON.parse(readFileSync(resolve(PKG, 'fixtures/boundary-cases.json'), 'utf8'))

const ORG = '019b4a2e-0000-7000-8000-00000000000a'
const POD = '019b4a2e-0000-7000-8000-0000000000a1'
const DOC = '019b4a2e-0000-7000-8000-0000000000d1'
const hex = (n: number) => n.toString(16).padStart(12, '0')
const id = (n: number) => `019b4a2e-0000-7000-8000-${hex(n)}`

function open(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec(schema)
  db.prepare(`INSERT INTO kb_pods (id, org_id, slug, kind, title) VALUES (?, ?, 'archway', 'primary', 'Archway')`).run(POD, ORG)
  db.prepare(
    `INSERT INTO kb_law_documents (id, org_id, pod_id, path, title, type, lifecycle, lane, authority, content_sha256)
     VALUES (?, ?, ?, 'policies/refunds.md', 'Refund policy', 'policy', 'active', 'law', 'role:support', ?)`
  ).run(DOC, ORG, POD, 'a'.repeat(64))
  return db
}

const rejects = (fn: () => unknown, why: string) => assert.throws(fn, /constraint failed|pod_boundary/, why)

/** Registers each pod with its kind, overriding the default row for archway. */
function register(db: DatabaseSync, kinds: Record<string, string>, from = 500): void {
  const upsert = db.prepare(
    `INSERT INTO kb_pods (id, org_id, slug, kind, title) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (org_id, slug) DO UPDATE SET kind = excluded.kind`
  )
  Object.entries(kinds).forEach(([slug, kind], i) => upsert.run(id(from + i), ORG, slug, kind, slug))
}

describe('SQLite mirror: sqlite_kb_core.sql', () => {
  let db: DatabaseSync
  beforeEach(() => {
    db = open()
  })

  it('declares the same eight tables as the PostgreSQL core', () => {
    const tables = db
      .prepare(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'kb\\_%' ESCAPE '\\' AND name NOT LIKE '%\\_fts%' ESCAPE '\\' AND name NOT LIKE '%\\_trgm%' ESCAPE '\\' ORDER BY name`)
      .all()
      .map((r: any) => r.name)
    assert.deepEqual(tables, [
      'kb_edges',
      'kb_hydrations',
      'kb_ingest_quarantine',
      'kb_law_chunks',
      'kb_law_documents',
      'kb_pods',
      'kb_proposals',
      'kb_retrieval_events',
    ])
  })

  it('indexes chunks in FTS5 (porter) and FTS5 trigram, kept in sync by triggers', () => {
    const md = '# Refunds\n\nCustomers may request refunds within thirty days.\n\n## Eligibility\n\nReceipts are required.\n'
    const insert = db.prepare(
      `INSERT INTO kb_law_chunks (id, org_id, document_id, lane, ord, heading_path, breadcrumb, anchor, body)
       VALUES (?, ?, ?, 'law', ?, ?, ?, ?, ?)`
    )
    for (const c of chunkSections(md)) {
      insert.run(id(100 + c.ord), ORG, DOC, c.ord, JSON.stringify(c.heading_path), c.breadcrumb, c.anchor, c.body)
    }
    const bm25 = db
      .prepare(
        `SELECT c.breadcrumb FROM kb_law_chunks_fts f JOIN kb_law_chunks c ON c.rowid = f.rowid
         WHERE kb_law_chunks_fts MATCH 'refund' ORDER BY bm25(kb_law_chunks_fts)`
      )
      .all()
      .map((r: any) => r.breadcrumb)
    assert.deepEqual(bm25, ['Refunds', 'Refunds > Eligibility'], 'porter stems refunds; breadcrumbs are indexed too')
    const trigram = db
      .prepare(`SELECT c.breadcrumb FROM kb_law_chunks_trgm t JOIN kb_law_chunks c ON c.rowid = t.rowid WHERE kb_law_chunks_trgm MATCH 'eceipt'`)
      .all()
      .map((r: any) => r.breadcrumb)
    assert.deepEqual(trigram, ['Refunds > Eligibility'])

    db.prepare(`UPDATE kb_law_chunks SET body = 'Receipts are optional now.' WHERE ord = 1`).run()
    assert.equal(db.prepare(`SELECT count(*) n FROM kb_law_chunks_fts WHERE kb_law_chunks_fts MATCH 'optional'`).get()!.n, 1)
    db.prepare(`DELETE FROM kb_law_documents`).run()
    assert.equal(db.prepare(`SELECT count(*) n FROM kb_law_chunks`).get()!.n, 0, 'chunks cascade with their document')
    assert.equal(db.prepare(`SELECT count(*) n FROM kb_law_chunks_fts WHERE kb_law_chunks_fts MATCH 'refund'`).get()!.n, 0)
  })

  it('edge triggers reproduce checkPodLink() with registered kinds on every fixture link', () => {
    cases.links.forEach(({ src, dst, kinds, allowed }: { src: string; dst: string; kinds?: Record<string, string>; allowed: boolean }, i: number) => {
      const fresh = open()
      if (kinds) register(fresh, kinds)
      assert.equal(checkPodLink(src, dst, kinds as never).ok, allowed)
      const run = () =>
        fresh
          .prepare(`INSERT INTO kb_edges (id, org_id, src_document_id, src_uri, dst_uri, kind) VALUES (?, ?, ?, ?, ?, 'cites')`)
          .run(id(200 + i), ORG, DOC, src, dst)
      if (allowed) run()
      else rejects(run, `${src} -> ${dst}`)
    })
  })

  it('edge CHECK and triggers reject every malformed fixture URI', () => {
    const insert = db.prepare(
      `INSERT INTO kb_edges (id, org_id, src_document_id, src_uri, dst_uri, kind)
       VALUES (?, ?, ?, 'pod://archway/law/a.md', ?, 'cites')`
    )
    cases.uris.forEach(({ uri, valid }: { uri: string; valid: boolean }, i: number) => {
      const run = () => insert.run(id(300 + i), ORG, DOC, uri)
      if (valid && checkPodLink('pod://archway/law/a.md', uri).ok) run()
      else rejects(run, uri)
    })
  })

  it('the update trigger re-checks the boundary with the stored pod kinds', () => {
    register(db, { 'fieldwork-goods': 'primary', 'shopify-docs': 'shared', 'northwind-cdp': 'shared', 'personal-alex': 'personal' })
    db.prepare(
      `INSERT INTO kb_edges (id, org_id, src_document_id, src_uri, dst_uri, kind)
       VALUES (?, ?, ?, 'pod://fieldwork-goods/law/a.md', 'pod://shopify-docs/law/b.md', 'cites')`
    ).run(id(600), ORG, DOC)
    for (const [src, dst] of [
      ['pod://fieldwork-goods/law/a.md', 'pod://personal-alex/law/b.md'],
      ['pod://shopify-docs/law/a.md', 'pod://fieldwork-goods/law/b.md'],
      ['pod://northwind-cdp/law/a.md', 'pod://shopify-docs/law/b.md'],
    ]) {
      rejects(() => db.prepare(`UPDATE kb_edges SET src_uri = ?, dst_uri = ? WHERE id = ?`).run(src, dst, id(600)), `${src} -> ${dst}`)
    }
    assert.equal(db.prepare(`SELECT dst_uri FROM kb_edges WHERE id = ?`).get(id(600))!.dst_uri, 'pod://shopify-docs/law/b.md')
  })

  it('stores neutral slugs with an explicit kind, a description and an optional group', () => {
    const insert = db.prepare(`INSERT INTO kb_pods (id, org_id, slug, kind, title, description, pod_group) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    insert.run(id(700), ORG, 'fieldwork-goods', 'primary', 'Fieldwork Goods', 'Brand law', 'Clients')
    db.prepare(`INSERT INTO kb_pods (id, org_id, slug, title) VALUES (?, ?, 'northwind-cdp', 'Northwind')`).run(id(701), ORG)
    assert.deepEqual(
      db.prepare(`SELECT slug, kind, description, pod_group FROM kb_pods WHERE slug <> 'archway' ORDER BY slug`).all().map((r: any) => ({ ...r })),
      [
        { slug: 'fieldwork-goods', kind: 'primary', description: 'Brand law', pod_group: 'Clients' },
        { slug: 'northwind-cdp', kind: 'shared', description: '', pod_group: null },
      ]
    )
    const bad: Array<[string, string, string, string | null]> = [
      ['Archway', 'shared', '', null], ['123', 'shared', '', null], ['-foo', 'shared', '', null], ['foo-', 'shared', '', null],
      ['foo--bar', 'shared', '', null], ['client-', 'shared', '', null], ['foo_bar', 'shared', '', null], ['foo/bar', 'shared', '', null],
      ['', 'shared', '', null], ['a'.repeat(65), 'shared', '', null], ['ok', 'client', '', null], ['ok', 'archway', '', null],
      ['ok', 'shared', 'x'.repeat(501), null], ['ok', 'shared', '', ' '], ['ok', 'shared', '', 'x'.repeat(101)],
    ]
    bad.forEach(([slug, kind, description, group], i) => {
      assert.throws(() => insert.run(id(710 + i), ORG, slug, kind, 'x', description, group), /constraint failed/, `${slug} ${kind}`)
    })
  })

  it('enforces ids, enums, supersession, decline codes, breadcrumbs and foreign keys', () => {
    const bad: Array<[string, string]> = [
      [`UPDATE kb_law_documents SET id = upper(id)`, 'uppercase uuid'],
      [`UPDATE kb_law_documents SET id = '019b4a2e-0000-4000-8000-0000000000d1'`, 'uuid v4'],
      [`UPDATE kb_law_documents SET lifecycle = 'archived'`, 'lifecycle enum'],
      [`UPDATE kb_law_documents SET lifecycle = 'superseded'`, 'superseded without successor'],
      [`UPDATE kb_law_documents SET path = 'a/../b.md'`, 'dot segment'],
      [`UPDATE kb_law_documents SET scope = 'org:acme'`, 'scope grammar'],
      [`UPDATE kb_law_documents SET answers = '{"a":1}'`, 'answers must be a JSON array'],
      [
        `INSERT INTO kb_law_chunks (id, org_id, document_id, lane, ord, heading_path, breadcrumb, body)
         VALUES ('${id(400)}', '${ORG}', '${DOC}', 'law', 0, '["A","B"]', 'A / B', 'x')`,
        'breadcrumb must be heading_path joined by " > "',
      ],
      [
        `INSERT INTO kb_law_chunks (id, org_id, document_id, lane, ord, heading_path, breadcrumb, body)
         VALUES ('${id(401)}', '${ORG}', '${DOC}', 'evidence', 0, '[]', '', 'x')`,
        'chunk lane must match its document',
      ],
      [
        `INSERT INTO kb_proposals (id, org_id, proposed_by, proposed_markdown, rationale, status, decided_by, decided_at)
         VALUES ('${id(402)}', '${ORG}', 'agent:x', 'x', 'y', 'declined', 'human:mo', '2026-12-23T00:00:00Z')`,
        'decline needs a code',
      ],
      [
        `INSERT INTO kb_ingest_quarantine (id, org_id, source_uri, content_sha256, reason, detail, byte_size)
         VALUES ('${id(403)}', '${ORG}', 'pod://archway/law/x.md', '${'f'.repeat(64)}', 'flaky', 'x', 1)`,
        'quarantine reason enum',
      ],
    ]
    for (const [sql, why] of bad) assert.throws(() => db.exec(sql), /constraint failed/, why)
    db.exec(
      `INSERT INTO kb_proposals (id, org_id, proposed_by, proposed_markdown, rationale, status, decline_code, decided_by, decided_at)
       VALUES ('${id(404)}', '${ORG}', 'agent:x', 'x', 'y', 'declined', 'timing_only', 'human:mo', '2026-12-23T00:00:00Z')`
    )
  })
})
