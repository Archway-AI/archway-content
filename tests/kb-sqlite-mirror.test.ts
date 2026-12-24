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
  db.prepare(`INSERT INTO kb_pods (id, org_id, slug, title) VALUES (?, ?, 'archway', 'Archway')`).run(POD, ORG)
  db.prepare(
    `INSERT INTO kb_law_documents (id, org_id, pod_id, path, title, type, lifecycle, lane, authority, content_sha256)
     VALUES (?, ?, ?, 'policies/refunds.md', 'Refund policy', 'policy', 'active', 'law', 'role:support', ?)`
  ).run(DOC, ORG, POD, 'a'.repeat(64))
  return db
}

const rejects = (fn: () => unknown, why: string) => assert.throws(fn, /constraint failed/, why)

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

  it('edge CHECK reproduces checkPodLink() on every well-formed fixture link', () => {
    const insert = db.prepare(
      `INSERT INTO kb_edges (id, org_id, src_document_id, src_uri, dst_uri, kind) VALUES (?, ?, ?, ?, ?, 'cites')`
    )
    cases.links.forEach(({ src, dst, allowed }: { src: string; dst: string; allowed: boolean }, i: number) => {
      assert.equal(checkPodLink(src, dst).ok, allowed)
      const run = () => insert.run(id(200 + i), ORG, DOC, src, dst)
      if (allowed) run()
      else rejects(run, `${src} -> ${dst}`)
    })
  })

  it('edge CHECK rejects every malformed fixture URI', () => {
    const insert = db.prepare(
      `INSERT INTO kb_edges (id, org_id, src_document_id, src_uri, dst_uri, kind)
       VALUES (?, ?, ?, 'pod://archway/law/a.md', ?, 'cites')`
    )
    cases.uris.forEach(({ uri, valid }: { uri: string; valid: boolean }, i: number) => {
      const run = () => insert.run(id(300 + i), ORG, DOC, uri)
      if (valid && !uri.startsWith('pod://personal-')) run()
      else rejects(run, uri)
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
