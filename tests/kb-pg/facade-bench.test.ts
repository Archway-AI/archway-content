import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createKbTools, parseTenantSession, withTenant, type Layer23Provider } from '../../packages/kb-pg-facade/src/index.ts'
import { QUERIES, seed, stats } from './bench-corpus.ts'
import { ORG_A, ORG_B, POD_IDS, connect, facadeDatabase, session } from './facade-fixtures.ts'
import { psql, scalar } from './pg.ts'

const db = 'kb_facade_bench'
const ROUNDS = 5
const TOOL_P95_MS = 150
const SQL_MEDIAN_MS = 50
const CONTRACTS = Array.from({ length: 50 }, (_, i) => `bench.contract.${i}`)

// Layer 3 as a host might send it: useful text wrapped in tool receipts and raw stdout.
const layer23: Layer23Provider = {
  fetch: async () => [
    { layer: 3, source: 'al_receipts', id: 'r-1', text: 'Refund approved for order 1182.\nTool receipts:\n  kb_search ok 12ms\n  ledger.write ok\n\nstdout: {"ok":true}\nShip by Friday.' },
    { layer: 3, source: 'weather', id: 'w-1', text: `Storm delays in the midwest.\n[stdout] ${'x'.repeat(200)}` },
    { layer: 2, source: 'agent_commitments', id: 'c-1', text: 'Promised a callback to the customer.' },
  ],
}

describe('kb-pg-facade: kb_search and kb_context latency on PG 18', () => {
  const pool = connect(db)
  const tools = createKbTools({ pool, allowWrites: false, layer23 })
  const lens = { pods: ['archway' as const], scopes: ['company'], max_clearance: 'general' as const }
  const as = session(ORG_A, lens)

  before(() => {
    facadeDatabase(db)
    seed(db, ORG_A, 1000, 0.42)
    seed(db, ORG_B, 200, 0.17)
    // Half of org A's documents govern one of 50 contracts, so kb_context exercises its governing join.
    psql(
      `UPDATE kb.kb_law_documents SET governs_contracts = ARRAY['bench.contract.' || (abs(hashtext(id::text)) % 50)]
       WHERE abs(hashtext(path)) % 2 = 0`,
      { db, user: 'kb_owner', org: ORG_A }
    )
    psql(`VACUUM ANALYZE kb.kb_law_documents; VACUUM ANALYZE kb.kb_law_chunks;`, { db, user: 'postgres' })
  })
  after(() => pool.end())

  it(`full kb_search and kb_context answer in under ${TOOL_P95_MS} ms at p95 over 10,000 chunks plus 2,000 decoys`, async () => {
    assert.equal(scalar(`SELECT count(*) FROM kb.kb_law_chunks`, { db, org: ORG_A }), '10000')
    assert.equal(scalar(`SELECT count(*) FROM kb.kb_law_chunks`, { db, org: ORG_B }), '2000')
    assert.equal(scalar(`SELECT count(*) FROM kb.kb_pods WHERE id = '${POD_IDS.archway}'`, { db, org: ORG_A }), '1')
    const orgB = new Set(psql(`SELECT id FROM kb.kb_law_chunks`, { db, user: 'kb_owner', org: ORG_B }).map((r) => r[0]))

    const timings = { search: [] as number[][], context: [] as number[][], sql: [] as number[][] }
    let emptySearches = 0
    let maxContextBytes = 0
    const leaks: string[] = []
    for (let round = 0; round <= ROUNDS; round++) {
      const r = { search: [] as number[], context: [] as number[], sql: [] as number[] }
      for (const [i, query] of QUERIES.entries()) {
        let t = performance.now()
        const s = await tools.kb_search(as, { query, intent: 'law', limit: 10 })
        r.search.push(performance.now() - t)
        assert.ok(s.ok)
        if (s.value.hits.length === 0) emptySearches += 1
        if (s.value.hits.some((h) => orgB.has(h.chunk_id))) leaks.push(query)

        t = performance.now()
        const c = await tools.kb_context(as, { task: query, token_budget: 32000, governs_contracts: [CONTRACTS[i % CONTRACTS.length]] })
        r.context.push(performance.now() - t)
        assert.ok(c.ok)
        const text = JSON.stringify(c.value)
        maxContextBytes = Math.max(maxContextBytes, Buffer.byteLength(text))
        assert.doesNotMatch(text, /Tool receipts:|stdout|kb_search ok|ledger\.write/)
        if (c.value.items.some((item) => orgB.has(item.chunk_id))) leaks.push(`context:${query}`)

        t = performance.now()
        await withTenant(pool, parseTenantSession(as).org, (tx) =>
          tx.query(`SELECT * FROM kb.search_chunks($1, 'law', now(), 'general', ARRAY['company'], 50)`, [query])
        )
        r.sql.push(performance.now() - t)
      }
      // Round 0 warms caches and connections and is not counted.
      if (round > 0) for (const k of ['search', 'context', 'sql'] as const) timings[k].push(r[k])
    }

    const median = (xs: number[]) => stats(xs).p50
    const summary = {
      server: execFileSync(`${process.env.KB_PGBIN}/postgres`, ['--version'], { encoding: 'utf8' }).trim(),
      load: execFileSync('uptime', { encoding: 'utf8' }).trim(),
      cpus: Number(execFileSync('nproc', { encoding: 'utf8' }).trim()),
      measured: 'wall time in this process per tool call over a unix socket: BEGIN, tenant guard, SQL, telemetry insert, COMMIT, Layer 2/3 merge',
      calls: { perTool: ROUNDS * QUERIES.length, warmupRoundsDropped: 1 },
      kbSearchMs: stats(timings.search.flat()),
      kbContextMs: stats(timings.context.flat()),
      searchChunksSqlMs: { ...stats(timings.sql.flat()), perRoundMedian: timings.sql.map(median), medianOfRounds: median(timings.sql.map(median)) },
      maxContextBytes,
      emptySearches,
    }
    if (process.env.KB_FACADE_BENCH_OUT) writeFileSync(process.env.KB_FACADE_BENCH_OUT, JSON.stringify(summary, null, 2))
    console.log(JSON.stringify(summary, null, 2))

    assert.deepEqual(leaks, [], 'no org B chunk may reach an org A caller')
    assert.equal(emptySearches, 0, 'every query must return hits, or the timing measured nothing')
    assert.ok(maxContextBytes < 32 * 1024, `kb_context returned ${maxContextBytes} bytes`)
    assert.ok(summary.kbSearchMs.p95 < TOOL_P95_MS, `kb_search p95 ${summary.kbSearchMs.p95.toFixed(1)} ms`)
    assert.ok(summary.kbContextMs.p95 < TOOL_P95_MS, `kb_context p95 ${summary.kbContextMs.p95.toFixed(1)} ms`)
    assert.ok(summary.searchChunksSqlMs.medianOfRounds < SQL_MEDIAN_MS, `search_chunks median ${summary.searchChunksSqlMs.medianOfRounds.toFixed(1)} ms`)
  })
})
