import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { indexKbFiles, parseTenantSession } from '../../packages/kb-pg-facade/src/index.ts'
import { fakeSecrets } from '../kb-fixtures.ts'
import { ORG_A, ORG_B, ORG_B_ARCHWAY_POD, connect, count, facadeDatabase, kbFile, session, sha256 } from './facade-fixtures.ts'

const db = 'kb_facade_indexer'
const orgA = parseTenantSession(session(ORG_A)).org
const orgB = parseTenantSession(session(ORG_B)).org

const REFUNDS_MD = `# Refunds

Refunds are allowed within 30 days of delivery.

## Exceptions

Damaged shipments are refunded at any time. See pod://client-acme/evidence/tickets/t-1.md for the case.`

const ESCALATION_MDX = `# Escalation

<Callout type="warning">Page the on-call lead for severity one.</Callout>

## Severity two

Open a ticket within one business day.`

describe('kb-pg-facade: merge-to-main indexer', () => {
  const pool = connect(db)
  before(() => facadeDatabase(db))
  after(() => pool.end())

  const docs = (org = ORG_A) => count(db, `SELECT count(*) FROM kb.kb_law_documents`, org)
  const quarantined = (org = ORG_A) => count(db, `SELECT count(*) FROM kb.kb_ingest_quarantine`, org)

  it('indexes Markdown and MDX into documents, chunks and edges with the file hash', async () => {
    const md = kbFile({
      path: 'policies/refunds.md',
      body: REFUNDS_MD,
      evidenceRefs: ['pod://client-acme/evidence/tickets/t-1.md'],
    })
    const mdx = kbFile({ path: 'policies/escalation.mdx', body: ESCALATION_MDX })
    const results = await indexKbFiles(pool, orgA, [md, mdx])
    assert.deepEqual(
      results.map((r) => [r.path, r.status]),
      [
        [md.path, 'indexed'],
        [mdx.path, 'indexed'],
      ]
    )
    for (const f of [md, mdx]) {
      assert.equal(count(db, `SELECT count(*) FROM kb.kb_law_documents WHERE id = '${f.id}' AND content_sha256 = '${sha256(f.source)}'`), 1)
      assert.equal(count(db, `SELECT count(*) FROM kb.kb_law_chunks WHERE document_id = '${f.id}'`), 2)
    }
    assert.equal(
      count(db, `SELECT count(*) FROM kb.kb_edges WHERE src_document_id = '${md.id}' AND dst_uri = 'pod://client-acme/evidence/tickets/t-1.md'`),
      2,
      'one evidence edge from evidence_refs and one cites edge from the body link'
    )
    assert.equal(count(db, `SELECT count(*) FROM kb.kb_law_documents`, ORG_B), 0)
  })

  it('is idempotent: an unchanged file writes nothing, a changed one replaces its chunks', async () => {
    const f = kbFile({ path: 'policies/retention.md', body: '# Retention\n\nKeep invoices for seven years.' })
    assert.equal((await indexKbFiles(pool, orgA, [f]))[0].status, 'indexed')
    const before = count(db, `SELECT count(*) FROM kb.kb_law_chunks`)
    assert.equal((await indexKbFiles(pool, orgA, [f]))[0].status, 'unchanged')
    assert.equal(count(db, `SELECT count(*) FROM kb.kb_law_chunks`), before)

    const changed = kbFile({ id: f.id, path: 'policies/retention.md', body: '# Retention\n\nKeep invoices for ten years.\n\n## Tax\n\nAsk finance.' })
    assert.equal((await indexKbFiles(pool, orgA, [changed]))[0].status, 'indexed')
    assert.deepEqual(
      count(db, `SELECT count(*) FROM kb.kb_law_chunks WHERE document_id = '${f.id}' AND body LIKE '%ten years%'`),
      1
    )
    assert.equal(count(db, `SELECT count(*) FROM kb.kb_law_chunks WHERE document_id = '${f.id}'`), 2)
    assert.equal(count(db, `SELECT count(*) FROM kb.kb_law_chunks WHERE body LIKE '%seven years%'`), 0)
  })

  it('supersedes the old version: exactly one active document per path', async () => {
    const v1 = kbFile({ path: 'policies/travel.md', body: '# Travel\n\nEconomy class only.' })
    await indexKbFiles(pool, orgA, [v1])
    const v2 = kbFile({ path: 'policies/travel.md', body: '# Travel\n\nPremium economy over six hours.', supersedes: v1.id })
    assert.equal((await indexKbFiles(pool, orgA, [v2]))[0].status, 'indexed')
    assert.deepEqual(
      [
        count(db, `SELECT count(*) FROM kb.kb_law_documents WHERE id = '${v1.id}' AND lifecycle = 'superseded' AND superseded_by = '${v2.id}'`),
        count(db, `SELECT count(*) FROM kb.kb_law_documents WHERE path = 'policies/travel.md' AND lifecycle = 'active'`),
      ],
      [1, 1]
    )
  })

  it('indexes under the caller org only', async () => {
    const f = kbFile({ path: 'policies/refunds.md', body: REFUNDS_MD, podId: ORG_B_ARCHWAY_POD })
    assert.equal((await indexKbFiles(pool, orgB, [f]))[0].status, 'indexed')
    assert.equal(docs(ORG_B), 1)
    // Org A's pod id is not visible to org B, so the same file fails the pod check there.
    const leak = kbFile({ path: 'policies/leak.md', body: '# Leak\n\nx' })
    assert.equal((await indexKbFiles(pool, orgB, [leak]))[0].status, 'quarantined')
    assert.equal(count(db, `SELECT count(*) FROM kb.kb_law_documents WHERE id = '${leak.id}'`, ORG_A), 0)
  })

  const secrets = fakeSecrets()
  const rejects: Array<[string, () => { path: string; source: string; id: string }, string]> = [
    ['a personal/ folder', () => ({ ...kbFile({ path: 'personal/notes.md', body: '# N\n\nx' }) }), 'personal_path'],
    ['a Me/ folder', () => ({ ...kbFile({ path: 'notes.md', body: '# N\n\nx' }), path: 'Me/notes.md' }), 'personal_path'],
    ['a private/ folder', () => kbFile({ path: 'private/salaries.md', body: '# S\n\nx' }), 'personal_path'],
    ['an identity/ folder', () => kbFile({ path: 'identity/passport.md', body: '# P\n\nx' }), 'personal_path'],
    ['a personal pod', () => kbFile({ pod: 'personal-sam', path: 'diary.md', body: '# D\n\nx' }), 'personal_path'],
    ['a raw secret', () => kbFile({ path: 'ops/deploy.md', body: `# Deploy\n\nUse ${secrets.github_token} to push.` }), 'raw_secret'],
    ['a home-directory path', () => kbFile({ path: 'ops/paths.md', body: '# Paths\n\nRun /home/sam/bin/fix.' }), 'personal_path'],
    [
      'a reverse evidence_ref from client into archway',
      () => kbFile({ pod: 'client-acme', path: 'notes/a.md', body: '# A\n\nx', evidenceRefs: ['pod://archway/law/policies/refunds.md'] }),
      'pod_boundary',
    ],
    [
      'a reverse body link from client into a personal pod',
      () => kbFile({ pod: 'client-acme', path: 'notes/b.md', body: '# B\n\nSee pod://personal-sam/law/diary.md now.' }),
      'pod_boundary',
    ],
    [
      'a body link from client into archway',
      () => kbFile({ pod: 'client-globex', path: 'notes/c.md', body: '# C\n\nPer pod://archway/law/policies/refunds.md.' }),
      'pod_boundary',
    ],
    ['a pod_id that is not the path pod', () => kbFile({ path: 'x/wrong-pod.md', body: '# W\n\nx', podId: ORG_B_ARCHWAY_POD }), 'pod_boundary'],
    ['invalid MDX', () => kbFile({ path: 'policies/broken.mdx', body: '# Broken\n\n<Callout>never closed' }), 'malformed'],
    ['missing frontmatter', () => ({ path: 'archway/law/policies/bare.md', source: '# Bare\n\nNo metadata.', id: 'none' }), 'malformed'],
    ['an uppercase path', () => ({ ...kbFile({ path: 'policies/upper.md', body: '# U\n\nx' }), path: 'archway/law/policies/Upper.md' }), 'malformed'],
  ]

  for (const [name, make, reason] of rejects) {
    it(`quarantines ${name} with one strike and writes no document`, async () => {
      const f = make()
      const docsBefore = docs()
      const qBefore = quarantined()
      const [first] = await indexKbFiles(pool, orgA, [f])
      assert.equal(first.status, 'quarantined')
      assert.equal(first.status === 'quarantined' && first.reason, reason)
      assert.equal(docs(), docsBefore, 'no document row')
      assert.equal(count(db, `SELECT count(*) FROM kb.kb_law_documents WHERE id::text = '${f.id}'`), 0)
      assert.equal(quarantined(), qBefore + 1)
      assert.equal(
        count(db, `SELECT count(*) FROM kb.kb_ingest_quarantine WHERE content_sha256 = '${sha256(f.source)}' AND reason = '${reason}'`),
        1
      )
      const [again] = await indexKbFiles(pool, orgA, [f])
      assert.equal(again.status, 'skipped', 'a quarantined payload is never retried')
      assert.equal(quarantined(), qBefore + 1)
    })
  }

  it('quarantines a document that would push the org over its law budget', async () => {
    const used = count(db, `SELECT coalesce(sum(octet_length(body)), 0) FROM kb.kb_law_chunks`)
    const f = kbFile({ path: 'policies/big.md', body: `# Big\n\n${'word '.repeat(200)}` })
    const [r] = await indexKbFiles(pool, orgA, [f], { budgetBytes: used + 100 })
    assert.equal(r.status === 'quarantined' && r.reason, 'oversized')
    assert.equal(count(db, `SELECT count(*) FROM kb.kb_law_documents WHERE id = '${f.id}'`), 0)
    const ok = kbFile({ path: 'policies/small.md', body: '# Small\n\nTiny.' })
    assert.equal((await indexKbFiles(pool, orgA, [ok], { budgetBytes: used + 100 }))[0].status, 'indexed')
  })
})
