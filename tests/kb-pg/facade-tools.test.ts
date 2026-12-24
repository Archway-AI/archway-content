import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import {
  createKbTools,
  indexKbFiles,
  parseTenantSession,
  type KbSupplementDraft,
  type Layer23Provider,
} from '../../packages/kb-pg-facade/src/index.ts'
import { fakeSecrets } from '../kb-fixtures.ts'
import { ORG_A, ORG_B, ORG_B_ARCHWAY_POD, connect, count, facadeDatabase, kbFile, session, sha256 } from './facade-fixtures.ts'
import { psql } from './pg.ts'

const db = 'kb_facade_tools'
const orgA = parseTenantSession(session(ORG_A)).org
const orgB = parseTenantSession(session(ORG_B)).org

const refunds = kbFile({
  path: 'policies/refunds.md',
  title: 'Refund policy',
  body: '# Refunds\n\nRefunds are allowed within 30 days of delivery.\n\n## Damaged goods\n\nDamaged refunds are approved at any time.',
  governsContracts: ['refund.request.v1'],
  validFrom: '2026-01-01T00:00:00Z',
})
const travelV1 = kbFile({ path: 'policies/travel.md', body: '# Travel refunds\n\nEconomy refunds only.' })
const travelV2 = kbFile({ path: 'policies/travel.md', body: '# Travel refunds\n\nPremium refunds over six hours.', supersedes: travelV1.id })
const draft = kbFile({ path: 'policies/draft-refunds.md', lifecycle: 'draft', body: '# Draft refunds\n\nRefunds forever.' })
const evidence = kbFile({ lane: 'evidence', path: 'tickets/t-9.md', body: '# Ticket refunds\n\nCustomer asked for refunds twice.' })
const future = kbFile({ path: 'policies/future.md', validFrom: '2030-01-01T00:00:00Z', body: '# Future refunds\n\nRefunds by drone.' })
const big = kbFile({
  path: 'policies/big.md',
  title: 'Refund handbook',
  body: [1, 2, 3, 4, 5].map((n) => `## Refunds part ${n}\n\nRefunds rule number ${n} for refunds.`).join('\n\n'),
})
const confidential = kbFile({ path: 'policies/margins.md', clearance: 'confidential', body: '# Margin refunds\n\nRefunds cost 4% margin.' })
const finance = kbFile({ path: 'policies/finance.md', scope: 'team:finance', body: '# Finance refunds\n\nRefunds post to ledger 4100.' })
const acme = kbFile({ pod: 'client-acme', path: 'policies/acme.md', body: '# Acme refunds\n\nAcme refunds within 60 days.' })
const symbol = kbFile({ path: 'eng/approve.md', governsSymbols: ['RefundService.approve'], body: '# Approve\n\nCall approve only after review.' })
const orgBDoc = kbFile({ podId: ORG_B_ARCHWAY_POD, path: 'policies/b-refunds.md', body: '# B refunds\n\nOrg B refunds secret sauce.' })

const RECEIPTS =
  'Weather: storms in Ohio delay refunds.\nTool receipts:\n  call 1 ok\n  call 2 ok\n\n  call 3 ok\n## Plan\nstdout: {"raw":true}\n[stderr] warn\nShip later.'

describe('kb-pg-facade: kb_search, kb_read and kb_context', () => {
  const pool = connect(db)
  const supplements: KbSupplementDraft[] = [
    { layer: 3, source: 'weather', id: 'w-1', text: RECEIPTS },
    { layer: 2, source: 'agent_commitments', id: 'c-1', text: `Promised a refund. Key ${fakeSecrets().stripe_key}` },
    { layer: 2, source: 'agent_commitments', id: 'c-2', text: 'Promised a callback on Friday.' },
  ]
  const layer23: Layer23Provider = { fetch: async () => supplements }
  const kb = createKbTools({ pool, allowWrites: false, layer23 })
  const plain = createKbTools({ pool, allowWrites: false })

  before(async () => {
    facadeDatabase(db)
    const files = [refunds, travelV1, travelV2, draft, evidence, future, big, confidential, finance, acme, symbol]
    for (const r of await indexKbFiles(pool, orgA, files)) assert.equal(r.status, 'indexed', r.path)
    assert.equal((await indexKbFiles(pool, orgB, [orgBDoc]))[0].status, 'indexed')
  })
  after(() => pool.end())

  const search = async (input: Record<string, unknown>, lens = {}, org = ORG_A) => {
    const r = await plain.kb_search(session(org, lens), input)
    assert.ok(r.ok, JSON.stringify(r))
    return r.value
  }
  const docIds = (hits: Array<{ document_id: string }>) => new Set(hits.map((h) => h.document_id))

  describe('kb_search', () => {
    it('returns active law only, with the superseding version and never the draft', async () => {
      const { hits } = await search({ query: 'refunds', intent: 'law', limit: 50 })
      const ids = docIds(hits)
      for (const d of [refunds, travelV2, big, confidential, acme]) assert.ok(ids.has(d.id), d.path)
      for (const d of [travelV1, draft, evidence, future, orgBDoc]) assert.ok(!ids.has(d.id), d.path)
      assert.ok(hits.every((h) => h.lane === 'law' && h.lifecycle === 'active'))
      assert.equal(hits.find((h) => h.document_id === refunds.id)?.uri, 'pod://archway/law/policies/refunds.md')
    })

    it('respects intent', async () => {
      const ev = await search({ query: 'refunds', intent: 'evidence' })
      assert.deepEqual([...docIds(ev.hits)], [evidence.id])
      const both = docIds((await search({ query: 'refunds', intent: 'both', limit: 50 })).hits)
      assert.ok(both.has(evidence.id) && both.has(refunds.id))
    })

    it('respects as_of', async () => {
      assert.ok(!docIds((await search({ query: 'drone refunds' })).hits).has(future.id))
      const later = await search({ query: 'drone refunds', as_of: '2031-01-01T00:00:00Z' })
      assert.ok(docIds(later.hits).has(future.id))
      assert.equal(later.as_of, '2031-01-01T00:00:00Z')
      assert.ok(!docIds((await search({ query: 'refunds', as_of: '2025-06-01T00:00:00Z', limit: 50 })).hits).has(refunds.id))
    })

    it('returns at most two chunks per document', async () => {
      const { hits } = await search({ query: 'refunds rule', limit: 50 })
      const perDoc = new Map<string, number>()
      for (const h of hits) perDoc.set(h.document_id, (perDoc.get(h.document_id) ?? 0) + 1)
      assert.equal(perDoc.get(big.id), 2)
      assert.ok([...perDoc.values()].every((n) => n <= 2))
    })

    it('filters by the lens: clearance, scope and pods', async () => {
      const general = docIds((await search({ query: 'refunds', limit: 50 }, { max_clearance: 'general' })).hits)
      assert.ok(!general.has(confidential.id) && general.has(refunds.id))
      const company = docIds((await search({ query: 'refunds', limit: 50 }, { scopes: ['company'] })).hits)
      assert.ok(!company.has(finance.id))
      const financeLens = docIds((await search({ query: 'refunds', limit: 50 }, { scopes: ['company', 'team:finance'] })).hits)
      assert.ok(financeLens.has(finance.id))
      const archwayOnly = docIds((await search({ query: 'refunds', limit: 50 }, { pods: ['archway'] })).hits)
      assert.ok(!archwayOnly.has(acme.id))
      const askedForAcme = docIds((await search({ query: 'refunds', pods: ['client-acme'], limit: 50 }, { pods: ['archway'] })).hits)
      assert.equal(askedForAcme.size, 0, 'input pods narrow the lens, never widen it')
    })

    it('never returns another org', async () => {
      const b = await search({ query: 'refunds', limit: 50 }, {}, ORG_B)
      assert.deepEqual([...docIds(b.hits)], [orgBDoc.id])
    })

    it('logs one retrieval event with the returned chunk ids', async () => {
      const before = count(db, `SELECT count(*) FROM kb.kb_retrieval_events WHERE tool = 'kb_search'`)
      const { hits } = await search({ query: 'damaged refunds', limit: 3 })
      const [row] = psql(
        `SELECT intent, query, cardinality(result_chunk_ids), result_chunk_ids::text FROM kb.kb_retrieval_events WHERE tool = 'kb_search' ORDER BY created_at DESC, id DESC LIMIT 1`,
        { db, user: 'kb_owner', org: ORG_A }
      )
      assert.equal(count(db, `SELECT count(*) FROM kb.kb_retrieval_events WHERE tool = 'kb_search'`), before + 1)
      assert.deepEqual(row.slice(0, 3), ['both', 'damaged refunds', String(hits.length)])
      assert.equal(row[3], `{${hits.map((h) => h.chunk_id).join(',')}}`)
    })

    it('adds Layer 2/3 supplements without receipts, raw stdout or secrets', async () => {
      const r = await kb.kb_search(session(ORG_A), { query: 'refunds' })
      assert.ok(r.ok)
      assert.deepEqual(r.value.supplements, [
        { layer: 3, source: 'weather', id: 'w-1', text: 'Weather: storms in Ohio delay refunds.\n## Plan\nShip later.' },
        { layer: 2, source: 'agent_commitments', id: 'c-2', text: 'Promised a callback on Friday.' },
      ])
    })

    it('rejects input outside the contract', async () => {
      for (const bad of [{ query: '' }, { query: 'x', intent: 'all' }, { query: 'x', clearance: 'restricted' }, { query: 'x', limit: 51 }]) {
        const r = await plain.kb_search(session(ORG_A), bad)
        assert.equal(!r.ok && r.error.code, 'invalid_input', JSON.stringify(bad))
      }
    })
  })

  describe('kb_read', () => {
    it('reads by id with the content hash, lifecycle, lane and validity window', async () => {
      const r = await plain.kb_read(session(ORG_A), { ref: refunds.id })
      assert.ok(r.ok, JSON.stringify(r))
      assert.equal(r.value.content_sha256, sha256(refunds.source))
      assert.equal(r.value.uri, 'pod://archway/law/policies/refunds.md')
      const { lifecycle, lane, valid_from, valid_until } = r.value.document
      assert.deepEqual({ lifecycle, lane, valid_from, valid_until }, {
        lifecycle: 'active',
        lane: 'law',
        valid_from: '2026-01-01T00:00:00.000Z',
        valid_until: null,
      })
      assert.deepEqual(r.value.sections.map((s) => s.anchor), ['refunds', 'damaged-goods'])
    })

    it('reads the active version by pod:// URI and one section by anchor', async () => {
      const r = await plain.kb_read(session(ORG_A), { ref: 'pod://archway/law/policies/travel.md' })
      assert.ok(r.ok)
      assert.equal(r.value.document.id, travelV2.id)
      const s = await plain.kb_read(session(ORG_A), { ref: refunds.id, anchor: 'damaged-goods' })
      assert.ok(s.ok)
      assert.deepEqual(s.value.sections.map((x) => x.anchor), ['damaged-goods'])
    })

    it('answers denied and nonexistent reads byte for byte the same', async () => {
      const denied = [
        await plain.kb_read(session(ORG_A, { max_clearance: 'general' }), { ref: confidential.id }),
        await plain.kb_read(session(ORG_A, { scopes: ['company'] }), { ref: finance.id }),
        await plain.kb_read(session(ORG_A, { pods: ['archway'] }), { ref: acme.id }),
        await plain.kb_read(session(ORG_A, { pods: ['archway'] }), { ref: 'pod://client-acme/law/policies/acme.md' }),
        await plain.kb_read(session(ORG_B), { ref: refunds.id }),
        await plain.kb_read(session(ORG_A), { ref: orgBDoc.id }),
        await plain.kb_read(session(ORG_A), { ref: '019b4a2e-7c1d-7a3b-8f00-ffffffffffff' }),
        await plain.kb_read(session(ORG_A), { ref: 'pod://archway/law/policies/nope.md' }),
        await plain.kb_read(session(ORG_A), { ref: refunds.id, anchor: 'no-such-section' }),
        await plain.kb_read(session(ORG_A), { ref: future.id }),
      ]
      const expected = JSON.stringify(denied[6])
      assert.match(expected, /not_found/)
      for (const [i, r] of denied.entries()) assert.equal(JSON.stringify(r), expected, `case ${i}`)
    })

    it('returns no rows for wrong or unset app.org_id at the SQL layer', () => {
      for (const org of [null, '019b4a2e-0000-7000-8000-0000000000ff']) {
        const n = psql(`SELECT count(*) FROM kb.search_chunks('refunds', 'both', now(), 'restricted', ARRAY['company'], 50)`, { db, org })
        assert.deepEqual(n, [['0']])
        assert.deepEqual(psql(`SELECT count(*) FROM kb.kb_law_documents`, { db, org }), [['0']])
      }
    })
  })

  describe('kb_context', () => {
    it('puts governing documents first, then search hits, and logs a hydration', async () => {
      const r = await kb.kb_context(session(ORG_A), {
        task: 'refunds',
        governs_contracts: ['refund.request.v1'],
        governs_symbols: ['RefundService.approve'],
      })
      assert.ok(r.ok, JSON.stringify(r))
      const { items } = r.value
      assert.equal(items[0].document_id, refunds.id)
      assert.equal(items[0].why, 'governs_contract')
      assert.ok(items.some((i) => i.document_id === symbol.id && i.why === 'governs_symbol'))
      assert.ok(items.some((i) => i.why === 'search'))
      assert.ok(items.every((i) => i.lane === 'law'))
      assert.equal(new Set(items.map((i) => i.chunk_id)).size, items.length, 'no chunk twice')
      assert.equal(r.value.supplements.length, 2)
      const [row] = psql(`SELECT tokens_used, token_budget, cardinality(chunk_ids) FROM kb.kb_hydrations WHERE id = '${r.value.hydration_id}'`, {
        db,
        user: 'kb_owner',
        org: ORG_A,
      })
      assert.deepEqual(row.map(Number), [r.value.tokens_used, 4000, items.length])
    })

    it('stays under its token budget and under 32 KiB', async () => {
      for (const token_budget of [256, 4000, 32000]) {
        const r = await kb.kb_context(session(ORG_A), { task: 'refunds', token_budget })
        assert.ok(r.ok)
        assert.ok(r.value.tokens_used <= token_budget, `${r.value.tokens_used} > ${token_budget}`)
        assert.ok(Buffer.byteLength(JSON.stringify(r.value)) < 32 * 1024)
      }
    })
  })
})

describe('kb-pg-facade: pod and type filters apply before the top-50 search pool', () => {
  const starvedDb = 'kb_facade_starvation'
  const pool = connect(starvedDb)
  const kb = createKbTools({ pool, allowWrites: false })
  // Sixty archway policies rank above everything else for "warranty": the
  // word in the heading and five times in the body. The two weak matches
  // are indexed last, so they also lose every rank tie on chunk id.
  const strong = Array.from({ length: 60 }, (_, n) =>
    kbFile({ path: `policies/warranty-${n}.md`, body: `# Warranty ${n}\n\n${'Warranty covers parts and labor. '.repeat(5)}` })
  )
  const acmeWeak = kbFile({ pod: 'client-acme', path: 'policies/acme-terms.md', body: '# Acme terms\n\nAcme repairs under warranty once.' })
  const runbookWeak = kbFile({ path: 'runbooks/returns.md', type: 'runbook', body: '# Returns desk\n\nCheck the warranty card first.' })

  before(async () => {
    facadeDatabase(starvedDb)
    for (const r of await indexKbFiles(pool, orgA, [...strong, acmeWeak, runbookWeak])) assert.equal(r.status, 'indexed', r.path)
  })
  after(() => pool.end())

  const strongIds = new Set(strong.map((f) => f.id))

  it('kb_search finds the one client-acme document for a client-acme lens', async () => {
    const r = await kb.kb_search(session(ORG_A, { pods: ['client-acme'] }), { query: 'warranty' })
    assert.ok(r.ok, JSON.stringify(r))
    assert.deepEqual([...new Set(r.value.hits.map((h) => h.document_id))], [acmeWeak.id])
    assert.ok(r.value.hits.every((h) => !strongIds.has(h.document_id)))
  })

  it('kb_search finds a client-acme document when the input narrows pods', async () => {
    const r = await kb.kb_search(session(ORG_A), { query: 'warranty', pods: ['client-acme'] })
    assert.ok(r.ok, JSON.stringify(r))
    assert.deepEqual([...new Set(r.value.hits.map((h) => h.document_id))], [acmeWeak.id])
  })

  it('kb_context finds the one client-acme document for a client-acme lens', async () => {
    const r = await kb.kb_context(session(ORG_A, { pods: ['client-acme'] }), { task: 'warranty' })
    assert.ok(r.ok, JSON.stringify(r))
    assert.ok(r.value.items.length >= 1)
    assert.deepEqual([...new Set(r.value.items.map((i) => i.document_id))], [acmeWeak.id])
  })

  it('kb_search types: ["runbook"] finds the runbook behind sixty policies', async () => {
    const r = await kb.kb_search(session(ORG_A), { query: 'warranty', types: ['runbook'] })
    assert.ok(r.ok, JSON.stringify(r))
    assert.deepEqual([...new Set(r.value.hits.map((h) => h.document_id))], [runbookWeak.id])
  })

  it('returns no hits, and runs no search, when requested pods leave the lens', async () => {
    const r = await kb.kb_search(session(ORG_A, { pods: ['archway'] }), { query: 'warranty', pods: ['client-acme'] })
    assert.ok(r.ok, JSON.stringify(r))
    assert.deepEqual(r.value.hits, [])
  })
})
