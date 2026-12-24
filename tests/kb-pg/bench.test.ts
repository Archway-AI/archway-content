import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { QUERIES, seed, stats } from './bench-corpus.ts'
import { ORG_A, ORG_B, freshDatabase, lit, psql, psqlRaw, psqlWithLog, scalar } from './pg.ts'

const db = 'kb_bench'
const ROUNDS = 5
const P95_BUDGET_MS = 50

const searchSql = (query: string) => `SELECT * FROM kb.search_chunks(${lit(query)}, 'law', now(), 'general', ARRAY['company'], 10)`

/** The same ranking written as a plain query, which RLS restricts to sequential scans. Diagnostic only. */
const rlsBoundSql = (query: string) => {
  const q = lit(query)
  return `WITH visible AS (SELECT id FROM kb.kb_law_documents WHERE lifecycle = 'active' AND lane = 'law'),
bm25 AS (SELECT c.id, row_number() OVER (ORDER BY ts_rank_cd(c.tsv, websearch_to_tsquery('english', ${q})) DESC, c.id) AS r
  FROM kb.kb_law_chunks c WHERE c.tsv @@ websearch_to_tsquery('english', ${q}) AND c.document_id IN (SELECT id FROM visible) ORDER BY r LIMIT 50),
trigram AS (SELECT c.id, row_number() OVER (ORDER BY word_similarity(${q}, c.breadcrumb) DESC, c.id) AS r
  FROM kb.kb_law_chunks c WHERE ${q} <% c.breadcrumb AND c.document_id IN (SELECT id FROM visible) ORDER BY r LIMIT 50)
SELECT id, sum(1.0 / (60 + r)) AS rrf FROM (SELECT * FROM bm25 UNION ALL SELECT * FROM trigram) u GROUP BY id ORDER BY rrf DESC LIMIT 10`
}

describe('PG 18: hybrid tsvector + pg_trgm RRF search benchmark', () => {
  before(() => {
    freshDatabase(db)
    for (const org of [ORG_A, ORG_B]) {
      psql(`INSERT INTO kb.kb_pods (slug, title) VALUES ('archway', 'Archway')`, { db, user: 'kb_owner', org })
    }
    seed(db, ORG_A, 1000, 0.42)
    seed(db, ORG_B, 200, 0.17)
    psql(`VACUUM ANALYZE kb.kb_law_documents; VACUUM ANALYZE kb.kb_law_chunks;`, { db, user: 'kb_owner' })
  })

  it(`kb.search_chunks() answers in under ${P95_BUDGET_MS} ms at p95 over 10,000 chunks, as the RLS runtime role`, () => {
    const as = { db, org: ORG_A }
    assert.equal(scalar(`SELECT count(*) FROM kb.kb_law_chunks`, as), '10000')
    assert.equal(scalar(`SELECT count(*) FROM kb.kb_law_chunks`, { db, org: ORG_B }), '2000')
    const load = execFileSync('uptime', { encoding: 'utf8' }).trim()

    // Correctness first: what each query returns, which arm found it, and that every id is org A's.
    const orgAChunks = new Set(psql(`SELECT id FROM kb.kb_law_chunks`, as).map((r) => r[0]))
    const results = QUERIES.map((query) => {
      const rows = psql(searchSql(query), as)
      assert.ok(rows.every(([chunk]) => orgAChunks.has(chunk)), `${query}: a result left org A`)
      return { query, rows: rows.length, bm25: rows.filter((r) => r[2] !== '').length, trigram: rows.filter((r) => r[3] !== '').length }
    })

    // Server-side timing: one warm session, one warmup round, then ROUNDS timed rounds.
    const marker = '---kb-bench---'
    const order: Array<{ query: string; round: number }> = []
    const statements: string[] = []
    for (let round = 0; round <= ROUNDS; round++) {
      for (const query of QUERIES) {
        statements.push(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${searchSql(query)};`, `\\echo ${marker}`)
        order.push({ query, round })
      }
    }
    const plans = psqlRaw(statements.join('\n'), as)
      .split(marker)
      .slice(0, order.length)
      .map((s) => JSON.parse(s.trim())[0])
    const runs = plans.map((plan, i) => ({ ...order[i], ms: plan['Planning Time'] + plan['Execution Time'], rows: plan.Plan['Actual Rows'] }))
    const timed = runs.filter((r) => r.round > 0)

    // Client-side timing over the unix socket, same session shape, psql \timing.
    const client = psqlRaw(
      ['\\timing on', ...Array.from({ length: ROUNDS + 1 }, () => QUERIES.map((q) => `${searchSql(q)};`)).flat()].join('\n'),
      as
    )
    const clientMs = [...client.matchAll(/^Time: ([0-9.]+) ms/gm)].map((m) => Number(m[1])).slice(QUERIES.length)

    // Explain the number: the inner plan of the function (auto_explain), and the RLS-bound equivalent.
    const slowest = [...timed].sort((a, b) => b.ms - a.ms)[0].query
    const typo = 'complience review'
    const innerPlan = (query: string) => {
      const log = psqlWithLog(
        `LOAD 'auto_explain';
         SET auto_explain.log_min_duration = 0; SET auto_explain.log_analyze = on; SET auto_explain.log_buffers = on;
         SET auto_explain.log_nested_statements = on; SET client_min_messages = log;
         SET ROLE kb_runtime; SET app.org_id = '${ORG_A}';
         ${searchSql(query)};`,
        'postgres',
        db
      ).stderr
      const start = log.indexOf('WITH org AS')
      return log.slice(log.lastIndexOf('LOG:', start), log.indexOf('LOG:', start)).replace(/\n\s*\n/g, '\n').trim()
    }
    const rlsBound = psqlRaw(`SET pg_trgm.word_similarity_threshold = 0.4; EXPLAIN (ANALYZE) ${rlsBoundSql(slowest)};`, as)

    const summary = {
      load,
      cpus: Number(execFileSync('nproc', { encoding: 'utf8' }).trim()),
      server: execFileSync(`${process.env.KB_PGBIN}/postgres`, ['--version'], { encoding: 'utf8' }).trim(),
      chunks: { orgA: 10000, orgBDecoys: 2000 },
      serverMs: {
        ...stats(timed.map((r) => r.ms)),
        perRoundP95: Array.from({ length: ROUNDS }, (_, i) => stats(timed.filter((r) => r.round === i + 1).map((r) => r.ms)).p95),
      },
      clientMs: stats(clientMs),
      emptyTimedRuns: timed.filter((r) => r.rows === 0).length,
      results,
      slowest,
      rlsBoundExecutionMs: Number(/Execution Time: ([0-9.]+) ms/.exec(rlsBound)?.[1]),
      typicalPlan: innerPlan(typo),
      slowestPlan: innerPlan(slowest),
      rlsBoundPlan: rlsBound.trim(),
    }
    if (process.env.KB_BENCH_OUT) writeFileSync(process.env.KB_BENCH_OUT, JSON.stringify(summary, null, 2))
    console.log(JSON.stringify({ ...summary, typicalPlan: undefined, slowestPlan: undefined, rlsBoundPlan: undefined }, null, 2))

    assert.equal(clientMs.length, ROUNDS * QUERIES.length)
    assert.equal(summary.emptyTimedRuns, 0, 'every query must return results, or the timing measured nothing')
    assert.ok(results.every((r) => r.rows > 0))
    assert.ok(results.some((r) => r.trigram > 0 && r.bm25 === 0), 'the trigram arm must rescue at least one typo query')
    assert.match(summary.typicalPlan, /Bitmap Index Scan on kb_law_chunks_tsv/, 'the definer function must reach the tsv index')
    assert.match(summary.typicalPlan, /Bitmap Index Scan on kb_law_chunks_trgm/, 'the definer function must reach the trigram index')
    assert.ok(summary.serverMs.p95 < P95_BUDGET_MS, `server p95 ${summary.serverMs.p95.toFixed(2)} ms exceeds ${P95_BUDGET_MS} ms`)
  })
})
