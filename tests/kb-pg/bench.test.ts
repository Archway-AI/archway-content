import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { ORG_A, ORG_B, freshDatabase, lit, psql, psqlRaw, psqlWithLog, scalar } from './pg.ts'

const db = 'kb_bench'
const CHUNKS_PER_DOC = 10
const ROUNDS = 5
const P95_BUDGET_MS = 50

const QUERIES = [
  'refund window for annual subscription',
  'chargeback escalation process',
  'how long do we retain customer data',
  'vendor procurement approval threshold',
  'password rotation policy',
  'incident severity and outage communication',
  'travel expense reimbursement limits',
  'contract renewal notice period',
  'privacy deletion request deadline',
  'warranty exception for damaged shipping',
  'discount approval for enterprise pricing',
  'backup encryption key access',
  'onboarding checklist for new hires',
  'overtime payroll holiday rules',
  'audit evidence export',
  'cancelation fee',
  'reimbursment receipts',
  'escalaton matrix',
  'subscripton downgrade',
  'complience review',
]

const DOMAIN_WORDS = `refund window annual subscription chargeback escalation process retain customer data vendor
procurement approval threshold password rotation policy incident severity outage communication travel expense
reimbursement limit contract renewal notice period privacy deletion request deadline warranty exception damaged
shipping discount enterprise pricing backup encryption key access onboarding checklist hire overtime payroll holiday
rule audit evidence export cancellation fee receipt matrix downgrade compliance review invoice liability retention
security owner manager region tax credit dispute portal agent ticket priority response target uptime credit
quarter fiscal budget forecast headcount laptop device stipend remote office lease insurance claim`
  .split(/\s+/)
  .filter(Boolean)

const STOPWORDS = `the of and to a in is that for it as with be on not this by are or at from but have an they
which you were all we there when your can more if will each about how up out them then she many some so these would`
  .split(/\s+/)
  .filter(Boolean)

/**
 * A Zipf-ranked vocabulary of about 5,000 terms: stopwords take the top ranks
 * (to_tsvector drops them), domain terms are spread through the mid-frequency
 * band, and deterministic pseudo-words fill the long tail, as in real prose.
 */
function zipfVocabulary(size = 5000): string[] {
  let x = 0x9e3779b9
  const next = () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32)
  const pseudo = () => Array.from({ length: 4 + Math.floor(next() * 7) }, () => 'bcdfghjklmnprstvwaeiou'[Math.floor(next() * 22)]).join('')
  const vocab = [...STOPWORDS]
  let domain = 0
  while (vocab.length < size) {
    const rank = vocab.length - STOPWORDS.length
    vocab.push(rank % 45 === 0 && domain < DOMAIN_WORDS.length ? DOMAIN_WORDS[domain++] : pseudo())
  }
  return vocab
}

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

function seed(org: string, docs: number, seedValue: number): void {
  const words = `ARRAY[${DOMAIN_WORDS.map(lit).join(',')}]`
  const vocab = `ARRAY[${zipfVocabulary().map(lit).join(',')}]`
  // Headings: two domain terms; the salt keeps the subquery correlated so each row draws anew.
  const phrase = (n: number, salt: string) =>
    `(SELECT string_agg(initcap(w[1 + floor(random() * cardinality(w))::int]), ' ')
      FROM generate_series(1, ${n} + 0 * length(${salt})) AS t, (SELECT ${words} AS w) AS v)`
  psql(
    `SELECT setseed(${seedValue});
     INSERT INTO kb.kb_law_documents (pod_id, path, title, type, lifecycle, lane, authority, content_sha256)
     SELECT p.id, format('bench/doc-%s.md', lpad(g::text, 5, '0')), ${phrase(2, 'g::text')} || ' policy', 'policy',
            CASE WHEN g % 20 = 0 THEN 'retired' WHEN g % 20 = 1 THEN 'draft' ELSE 'active' END,
            CASE WHEN g % 5 = 0 THEN 'evidence' ELSE 'law' END, 'role:bench', md5(g::text) || md5(g::text)
     FROM generate_series(1, ${docs}) AS g, kb.kb_pods p WHERE p.slug = 'archway';
     INSERT INTO kb.kb_law_chunks (document_id, lane, ord, heading_path, breadcrumb, anchor, body)
     SELECT d.id, d.lane, s, ARRAY[d.title, h.heading], d.title || ' > ' || h.heading, 'section-' || s,
            (SELECT string_agg(w[least(cardinality(w), floor(exp(random() * ln(cardinality(w))))::int)], ' ')
             FROM generate_series(1, 60 + (s % 3) * 20 + 0 * length(d.path)) AS t, (SELECT ${vocab} AS w) AS v)
     FROM kb.kb_law_documents d, generate_series(0, ${CHUNKS_PER_DOC - 1}) AS s,
          LATERAL (SELECT ${phrase(2, 'd.path || s')} AS heading) AS h;`,
    { db, user: 'kb_owner', org }
  )
}

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
const stats = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b)
  return { n: s.length, p50: percentile(s, 50), p95: percentile(s, 95), p99: percentile(s, 99), min: s[0], max: s[s.length - 1] }
}

describe('PG 18: hybrid tsvector + pg_trgm RRF search benchmark', () => {
  before(() => {
    freshDatabase(db)
    for (const org of [ORG_A, ORG_B]) {
      psql(`INSERT INTO kb.kb_pods (slug, title) VALUES ('archway', 'Archway')`, { db, user: 'kb_owner', org })
    }
    seed(ORG_A, 1000, 0.42)
    seed(ORG_B, 200, 0.17)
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
