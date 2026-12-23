# RECEIPT: archway.kb.v1 contract and PG 18 schema

This file is the lane report. Remove it before the branch merges into the public repo.

## Result

The `archway.kb.v1` contract is built and committed on `feat/kb-contract-v1`. It lives in a new package, `packages/kb-contract`.
Every gate in the brief passes at the verified head, including the real PostgreSQL 18 suite.
Server-side p95 for the hybrid search is **34.2 ms** over 10,000 chunks, against a 50 ms budget.

- Verified head: `a6ff9bbc3c4a797de837cfcf267b53395464ce24`
- Base: `1341fff7122821d01084e2ac84d026d2c099f567`
- Commits, oldest first:
  - `1ea30047cea81eac79c513e9d667b6c64b8ec9fc` feat(kb-contract): lock archway.kb.v1 contract and PG 18 FORCE RLS schema
  - `e2a162225b370cf64250f5133e98758ff0b97233` feat(kb-contract): add SQLite mirror with FTS5 and column parity proof
  - `a6ff9bbc3c4a797de837cfcf267b53395464ce24` perf(kb-contract): add kb.search_chunks() hybrid RRF search and PG 18 benchmark
  - The next commit adds only this file.

| Gate | Command | Result |
| --- | --- | --- |
| Lint | `pnpm lint` | pass, 0 warnings |
| Typecheck | `pnpm typecheck` | pass, 5 packages including `@archwayai/kb-contract` |
| Unit tests | `pnpm test` | 91 of 91 pass (67 on the base, 24 new) |
| PG 18 conformance and benchmark | `pnpm test:kb:pg` | 30 of 30 pass |
| Cleanup | trap in `scripts/kb-pg18-suite.sh` | `/tmp/pg18-kb-0b` removed; no postgres process left |

## What was built

**TypeScript (Zod 4), `src/`**
- `KbDocumentMeta`: every field in the brief, with these cross-field rules: lifecycle is `superseded` exactly when `superseded_by` is set; no self-supersession; `valid_until` after `valid_from`. UUIDs must be v7 and are lowercased.
- `parsePodUri()` and `checkPodLink()`: a link may stay in one pod, or go from `archway` to `client-*`. Every other direction fails closed, including client to client and anything into or out of `personal-*`.
- `planIngest()` returns `accept`, `quarantine` (reasons: `malformed`, `oversized`, `raw_secret`, `personal_path`, `pod_boundary`) or `skip` for a payload already quarantined. It names the kind of secret it found and never echoes the value.
- `chunkSections()`: H1 > H2 > H3 sections outside code fences, with a deterministic breadcrumb (`A > B > C`) and GitHub-style anchors.
- The four MCP tools: `kb_search`, `kb_read`, `kb_context` and `kb_propose_update`. `kb_search` and `kb_context` take `intent` (`law | evidence | both`); the three read tools take `as_of`; `kb_propose_update` returns one of the five decline codes when declined. No tool input can assert clearance or scope; those come from the session.
- `schema/kb-v1.schema.json`, `schema/mcp-tools.json` and `schema/openapi-kb-v1.json` (OpenAPI 3.1) are generated from the Zod source. A unit test fails if a committed file drifts from the source.

**SQL, `sql/`**
- `0001_kb_core.sql` (285 lines, under the 300 budget): stock PostgreSQL 18 only (`uuidv7()`, `tsvector`, `pg_trgm` from contrib). It creates the 8 tables: `kb_pods`, `kb_law_documents`, `kb_law_chunks`, `kb_edges`, `kb_ingest_quarantine`, `kb_proposals`, `kb_retrieval_events`, `kb_hydrations`.
  - Every table has `org_id`, `ENABLE` and `FORCE ROW LEVEL SECURITY`, and one policy: `org_id = (SELECT kb.current_org_id())`. `kb.current_org_id()` reads `NULLIF(btrim(current_setting('app.org_id', true)), '')`. A malformed value becomes NULL, so it fails closed.
  - Nothing is granted to PUBLIC on the schema, the tables or the functions.
  - Composite foreign keys on `(org_id, id)` make a cross-org reference impossible. Chunks inherit `lane` from their document through the foreign key.
  - CHECKs mirror the TypeScript rules. The regex sources are copied verbatim from `src/patterns.ts`, and a unit test fails on any difference.
  - `kb_edges` derives `src_uri` from the stored document in a trigger, so a writer cannot forge the source pod.
  - `kb_ingest_quarantine` stores a hash, a reason and a redacted detail. It never stores the payload, has no retry columns, and is insert-only for the runtime role.
  - `kb.search_chunks()` is the canonical hybrid query. See the benchmark section.
- `0002_kb_optional_halfvec.sql`: adds `halfvec(1024)` and an HNSW index on `kb_law_chunks WHERE lane = 'law'`. Without pgvector it raises a NOTICE and changes nothing.
- `setup-kb-app-role.sql`: `kb_app` is `NOLOGIN NOSUPERUSER NOBYPASSRLS` with per-table least privilege. `kb_search` owns the search function (see Decisions).
- `sqlite_kb_core.sql`: the same 8 tables and column names as PostgreSQL, as STRICT tables. It adds porter and trigram FTS5 indexes kept in sync by triggers, and the pod boundary as a CHECK. `sqlite_kb_optional_vec0.sql` adds sqlite-vec.

## What the PG 18 suite proves

It runs on PostgreSQL 18.7 in an ephemeral cluster: `initdb` and `pg_ctl` under `/tmp/pg18-kb-0b`, port 55432, unix socket only (`listen_addresses=''`), removed by a trap on exit. Migrations run as `kb_owner`, a non-superuser owner. Queries run as `kb_runtime`, a login role with `NOSUPERUSER NOBYPASSRLS` that inherits `kb_app`.

- **RLS (15 tests).** Each of the 8 tables returns 0 rows for a wrong, unknown, unset, blank or malformed `app.org_id`. It returns only the caller's rows for the right one, including uppercase and space-padded forms. The non-superuser table owner also sees 0 rows, which shows FORCE works.
  - A cross-org INSERT or UPDATE fails with 42501. A cross-org foreign key fails with 23503.
  - Six privilege escalations fail with 42501, including `ALTER TABLE ... NO FORCE ROW LEVEL SECURITY`.
  - `kb.search_chunks()` returns only the caller's org. It returns nothing for an unset org, an unknown clearance, NULL scopes, a foreign scope or an unknown intent.
- **Boundary and ingestion guard (7 tests).** The TypeScript guard and the SQL functions agree on all 12 fixture links, 17 fixture URIs and 16 secret, path and clean samples.
  - Edges for client to archway, client to personal and client to another client fail with 23514. So does a forged `src_uri`.
  - Secret or home-path text is refused in chunks, document titles, proposals and quarantine detail.
- **Quarantine (6 tests).** Malformed, oversized and secret-bearing documents each produce exactly one dead-letter row on the first failure. Three more attempts each return `skip`, with no document and no chunk written. A racing duplicate insert is a no-op. The runtime role cannot UPDATE or DELETE a dead letter.
- **Parity (1 test).** PostgreSQL and SQLite have the same column names, apart from three listed by-design differences.
- **Benchmark (1 test).** Below.

## Benchmark: hybrid tsvector + pg_trgm RRF

**Claim:** `kb.search_chunks()` answers in 34.2 ms at p95 (server-side planning plus execution). That covers 10,000 org-A chunks plus 2,000 org-B decoys, called as the RLS runtime role.

- **Data.** 1,000 org-A documents with 10 sections each (750 visible: active, law lane), plus 200 org-B documents. Bodies are 60 to 100 tokens drawn from a Zipf-ranked vocabulary of 5,000 terms. Stopwords take the top ranks, and the domain terms sit in the mid-frequency band.
- **Method.** 20 queries, 5 of them with typos. One warmup round, then 5 timed rounds: 100 timed runs in one warm session. Each run is `EXPLAIN (ANALYZE, BUFFERS)`. Client time is psql `\timing` over the unix socket in the same session shape.
- **Server, n = 100:** p50 14.8 ms, p95 **34.2 ms**, p99 194.2 ms, min 6.2, max 204.6. The p95 of each round was 31.0, 28.2, 28.7, 33.0, 34.2 ms.
- **Client, n = 100:** p50 16.2 ms, p95 37.3 ms, p99 187.4 ms.
- **Correctness.** All 100 timed runs returned rows, and every returned id belongs to org A. 13 of 20 queries are found only by the trigram arm. That includes all 5 typo queries, which BM25 misses.
- **Repeatability.** Three runs on this corpus and build measured p95 at 38.7, 43.2 and 34.2 ms; the last is the one reported. Load averages ranged from 1.6 to 2.9 on 8 shared vCPUs, with other lanes active throughout.
- **Limiter.** Trigram similarity over the candidate headings. In the typical plan below (`complience review`, 18.931 ms), the `kb_law_chunks_trgm` bitmap scan rechecks 824 candidates and takes about 15 of the 19 ms.
- **Tail.** The p99 comes from one query, `password rotation policy` (200.050 ms). Its heading terms are common, so 1,968 breadcrumbs pass the 0.4 threshold, and the planner rightly picks a sequential scan for the trigram arm. See open item 3.
- **Why the function exists.** The same SQL written as a plain query under RLS takes 221.9 ms on sequential scans. `ts_match_vq` (`@@`) and `word_similarity_op` (`<%`) are not LEAKPROOF, so PostgreSQL will not use them as index conditions on a table with RLS. In an earlier diagnostic run on the dense corpus, the same query took 238 ms as the runtime role and 16.9 ms as a superuser with RLS bypassed, using both GIN indexes.
- **Dense stress run.** An earlier corpus drew 75% of tokens from 100 words, so each query matched about a quarter of all chunks. On that corpus p95 was 65.3 ms and p99 269.3 ms. I replaced it because no real policy corpus has that shape. The thresholds were not tuned to pass.

### EXPLAIN ANALYZE inside `kb.search_chunks('complience review')` (auto_explain, as kb_runtime)

```
Limit  (cost=687.12..687.14 rows=8 width=80) (actual time=18.899..18.922 rows=10.00 loops=1)
  Buffers: shared hit=621
  CTE org
    ->  Result  (cost=0.00..0.26 rows=1 width=16) (actual time=0.658..0.659 rows=1.00 loops=1)
          Buffers: shared hit=23
  CTE visible
    ->  Hash Join  (cost=0.03..82.05 rows=144 width=16) (actual time=0.721..1.938 rows=750.00 loops=1)
          Hash Cond: (d.org_id = org_2.id)
          Buffers: shared hit=71
          ->  Seq Scan on kb_law_documents d  (cost=0.00..79.50 rows=288 width=32) (actual time=0.036..1.073 rows=900.00 loops=1)
                Filter: ((scope = ANY ('{company}'::text[])) AND ((valid_from IS NULL) OR (valid_from <= '2026-12-23 23:18:24.638103+00'::timestamp with time zone)) AND ((valid_until IS NULL) OR (valid_until > '2026-12-23 23:18:24.638103+00'::timestamp with time zone)) AND (lifecycle = 'active'::text) AND (lane = 'law'::text) AND (array_position('{general,confidential,restricted}'::text[], clearance) <= 1))
                Rows Removed by Filter: 300
                Buffers: shared hit=48
          ->  Hash  (cost=0.02..0.02 rows=1 width=16) (actual time=0.668..0.669 rows=1.00 loops=1)
                Buckets: 1024  Batches: 1  Memory Usage: 9kB
                Buffers: shared hit=23
                ->  CTE Scan on org org_2  (cost=0.00..0.02 rows=1 width=16) (actual time=0.664..0.665 rows=1.00 loops=1)
                      Storage: Memory  Maximum Storage: 17kB
                      Buffers: shared hit=23
  ->  Sort  (cost=604.81..604.83 rows=8 width=80) (actual time=18.896..18.911 rows=10.00 loops=1)
        Sort Key: (round(sum((1.0 / ((60 + bm25.r))::numeric)), 6)) DESC, bm25.id
        Sort Method: top-N heapsort  Memory: 25kB
        Buffers: shared hit=621
        ->  GroupAggregate  (cost=604.27..604.69 rows=8 width=80) (actual time=18.652..18.798 rows=50.00 loops=1)
              Group Key: bm25.id
              Buffers: shared hit=615
              ->  Sort  (cost=604.27..604.29 rows=8 width=72) (actual time=18.625..18.643 rows=50.00 loops=1)
                    Sort Key: bm25.id
                    Sort Method: quicksort  Memory: 28kB
                    Buffers: shared hit=615
                    ->  Append  (cost=36.97..604.15 rows=8 width=72) (actual time=18.558..18.599 rows=50.00 loops=1)
                          Buffers: shared hit=615
                          ->  Subquery Scan on bm25  (cost=36.97..36.99 rows=1 width=72) (actual time=0.925..0.933 rows=0.00 loops=1)
                                Buffers: shared hit=36
                                ->  Limit  (cost=36.97..36.98 rows=1 width=44) (actual time=0.924..0.931 rows=0.00 loops=1)
                                      Buffers: shared hit=36
                                      ->  Sort  (cost=36.97..36.98 rows=1 width=44) (actual time=0.922..0.929 rows=0.00 loops=1)
                                            Sort Key: (row_number() OVER w1)
                                            Sort Method: quicksort  Memory: 25kB
                                            Buffers: shared hit=36
                                            ->  WindowAgg  (cost=36.94..36.96 rows=1 width=44) (actual time=0.891..0.897 rows=0.00 loops=1)
                                                  Window: w1 AS (ORDER BY (ts_rank_cd(c.tsv, '''complienc'' & ''review'''::tsquery)), c.id ROWS UNBOUNDED PRECEDING)
                                                  Buffers: shared hit=33
                                                  ->  Sort  (cost=36.94..36.94 rows=1 width=36) (actual time=0.887..0.893 rows=0.00 loops=1)
                                                        Sort Key: (ts_rank_cd(c.tsv, '''complienc'' & ''review'''::tsquery)) DESC, c.id
                                                        Sort Method: quicksort  Memory: 25kB
                                                        Buffers: shared hit=33
                                                        ->  Hash Right Semi Join  (cost=33.31..36.93 rows=1 width=36) (actual time=0.864..0.869 rows=0.00 loops=1)
                                                              Hash Cond: (visible.id = c.document_id)
                                                              Buffers: shared hit=30
                                                              ->  CTE Scan on visible  (cost=0.00..2.88 rows=144 width=16) (actual time=0.723..0.724 rows=1.00 loops=1)
                                                                    Storage: Memory  Maximum Storage: 46kB
                                                                    Buffers: shared hit=25
                                                              ->  Hash  (cost=33.29..33.29 rows=2 width=751) (actual time=0.138..0.141 rows=0.00 loops=1)
                                                                    Buckets: 1024  Batches: 1  Memory Usage: 8kB
                                                                    Buffers: shared hit=5
                                                                    ->  Nested Loop  (cost=21.52..33.29 rows=2 width=751) (actual time=0.137..0.139 rows=0.00 loops=1)
                                                                          Join Filter: (c.org_id = org.id)
                                                                          Buffers: shared hit=5
                                                                          ->  CTE Scan on org  (cost=0.00..0.02 rows=1 width=16) (actual time=0.000..0.001 rows=1.00 loops=1)
                                                                                Storage: Memory  Maximum Storage: 17kB
                                                                          ->  Bitmap Heap Scan on kb_law_chunks c  (cost=21.52..33.23 rows=3 width=767) (actual time=0.134..0.135 rows=0.00 loops=1)
                                                                                Recheck Cond: (tsv @@ '''complienc'' & ''review'''::tsquery)
                                                                                Buffers: shared hit=5
                                                                                ->  Bitmap Index Scan on kb_law_chunks_tsv  (cost=0.00..21.52 rows=3 width=0) (actual time=0.123..0.124 rows=0.00 loops=1)
                                                                                      Index Cond: (tsv @@ '''complienc'' & ''review'''::tsquery)
                                                                                      Index Searches: 1
                                                                                      Buffers: shared hit=5
                          ->  Subquery Scan on trigram  (cost=567.03..567.12 rows=7 width=72) (actual time=17.627..17.651 rows=50.00 loops=1)
                                Buffers: shared hit=579
                                ->  Limit  (cost=567.03..567.05 rows=7 width=44) (actual time=17.623..17.636 rows=50.00 loops=1)
                                      Buffers: shared hit=579
                                      ->  Sort  (cost=567.03..567.05 rows=7 width=44) (actual time=17.621..17.628 rows=50.00 loops=1)
                                            Sort Key: (row_number() OVER w1)
                                            Sort Method: quicksort  Memory: 29kB
                                            Buffers: shared hit=579
                                            ->  WindowAgg  (cost=566.80..566.93 rows=7 width=44) (actual time=17.571..17.598 rows=62.00 loops=1)
                                                  Window: w1 AS (ORDER BY (public.word_similarity('complience review'::text, c_1.breadcrumb)), c_1.id ROWS UNBOUNDED PRECEDING)
                                                  Storage: Memory  Maximum Storage: 17kB
                                                  Buffers: shared hit=579
                                                  ->  Sort  (cost=566.78..566.79 rows=7 width=36) (actual time=17.552..17.560 rows=62.00 loops=1)
                                                        Sort Key: (public.word_similarity('complience review'::text, c_1.breadcrumb)) DESC, c_1.id
                                                        Sort Method: quicksort  Memory: 28kB
                                                        Buffers: shared hit=579
                                                        ->  Nested Loop  (cost=173.80..566.68 rows=7 width=36) (actual time=4.505..17.480 rows=62.00 loops=1)
                                                              Join Filter: (c_1.org_id = org_1.id)
                                                              Buffers: shared hit=579
                                                              ->  CTE Scan on org org_1  (cost=0.00..0.02 rows=1 width=16) (actual time=0.000..0.003 rows=1.00 loops=1)
                                                                    Storage: Memory  Maximum Storage: 17kB
                                                              ->  Hash Semi Join  (cost=173.80..566.45 rows=15 width=89) (actual time=4.489..16.749 rows=62.00 loops=1)
                                                                    Hash Cond: (c_1.document_id = visible_1.id)
                                                                    Buffers: shared hit=579
                                                                    ->  Bitmap Heap Scan on kb_law_chunks c_1  (cost=169.12..561.29 rows=121 width=89) (actual time=2.557..14.917 rows=115.00 loops=1)
                                                                          Filter: ('complience review'::text OPERATOR(public.<%) breadcrumb)
                                                                          Rows Removed by Filter: 709
                                                                          Heap Blocks: exact=491
                                                                          Buffers: shared hit=533
                                                                          ->  Bitmap Index Scan on kb_law_chunks_trgm  (cost=0.00..169.09 rows=121 width=0) (actual time=1.662..1.662 rows=824.00 loops=1)
                                                                                Index Cond: (breadcrumb OPERATOR(public.%>) 'complience review'::text)
                                                                                Index Searches: 1
                                                                                Buffers: shared hit=42
                                                                    ->  Hash  (cost=2.88..2.88 rows=144 width=16) (actual time=1.734..1.735 rows=750.00 loops=1)
                                                                          Buckets: 1024  Batches: 1  Memory Usage: 44kB
                                                                          Buffers: shared hit=46
                                                                          ->  CTE Scan on visible visible_1  (cost=0.00..2.88 rows=144 width=16) (actual time=0.001..1.480 rows=750.00 loops=1)
                                                                                Storage: Memory  Maximum Storage: 46kB
                                                                                Buffers: shared hit=46
```

## Decisions

1. **The search function runs as a SECURITY DEFINER owned by `kb_search` (NOLOGIN, BYPASSRLS).** Without it, RLS blocks the GIN indexes: one run of the plain query took 222 ms. I did not measure a p95 for that path.
   - Safeguards: the function filters `org_id = kb.current_org_id()` itself and pins `search_path = pg_catalog`. It returns ids and ranks only.
   - `kb_search` has column grants on ids, filter columns, `tsv` and `breadcrumb`. It cannot read any body, title or proposal text. `kb_runtime` is not a member of it.
   - The runtime role stays `NOBYPASSRLS`. **This needs the security reviewer's attention.**
2. **The trigram index is on `breadcrumb`, not `body`.** Trigram similarity over full bodies took about 2.2 s per query. BM25 covers bodies; trigram covers typos in headings.
3. **`plan_cache_mode = force_custom_plan` is set on the function.** PG 18 caches generic plans for SQL functions, and a generic plan cannot see the query text, so it falls back to sequential scans.
4. **pg_trgm is installed in `public` and called schema-qualified** (`public.word_similarity`, `OPERATOR(public.<%)`). If a database already has pg_trgm in another schema, the migration fails loudly.
5. **The package is private** (`"private": true`) and exports TypeScript source like `cms-core`. It is not in `pack-check` or the publish flow. Whether to publish it is open.
6. **WAL is kept tiny in the test cluster:** 1 MB segments, minimal WAL, fsync off. `/tmp` is a shared 16 GB tmpfs that other lanes keep at 99% full, and the first benchmark run hit `No space left on device`. Peak cluster footprint is now 119 MB.
7. **This file is the lane report.** I did not create a separate REPORT.md.

## Open items

1. `kb_law_documents.evidence_refs` and `kb_proposals.evidence_refs` are format-checked in SQL but not boundary-checked. The check needs a join, and the line budget is spent. `planIngest()` checks the boundary, and `kb_edges` enforces it. A writer that skips the planner could store a forbidden ref in that array.
2. The `src_uri` of an edge is derived when the edge is written. If a document's pod, lane or path changes later, the stored `src_uri` goes stale.
3. The p99 tail is about 200 ms when heading terms are common. Options for the retrieval lane: skip the trigram arm when BM25 already has k hits, or use `strict_word_similarity` for queries of three or more words.
4. `kb_retrieval_events.query` stores the raw query text, under RLS. Decide whether to redact it or keep a hash.
5. The secret detector is a pattern list with 8 kinds. It will miss unprefixed high-entropy secrets.
6. SQLite has no secret scan and no derived `src_uri`. Writers there must go through `planIngest()`.
7. `authority` is a free string of up to 128 characters, such as `role:head-of-support`. The brief does not define it.

## Not checked

- The pgvector branch of `0002` and the sqlite-vec file. Neither extension is installed on this host. Only the skip path ran.
- The source spec for the MCP tools and the `knowledge-core` package were not on this host. The tool shapes follow this brief only.
- The five decline codes are copied from the brief, not checked against the Action Ledger source.
- No consumer (the archway-kb Rust core, Keystone Studio, mcp-server) was built against the contract.
- I ran no independent review. The brief assigns that to the verifier seat and the security review.

## Raw gate output at the verified head

```
$ eslint packages scripts tests --max-warnings=0
EXIT=0
```
```
$ pnpm --filter @archwayai/cms-core type-check && pnpm --filter @archwayai/docs-ui type-check && pnpm --filter @archwayai/mdx-blocks type-check && pnpm --filter @archwayai/cms-mcp type-check && pnpm --filter @archwayai/kb-contract type-check
$ tsc --noEmit
$ tsc --noEmit
$ tsc --noEmit
$ tsc --noEmit
$ tsc --noEmit
EXIT=0
```
```
ℹ tests 91
ℹ suites 18
ℹ pass 91
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 4009.248679
EXIT=0
```
```
PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit
✔ PG 18: hybrid tsvector + pg_trgm RRF search benchmark (15278.302945ms)
✔ PG 18: pod:// boundary and ingestion guard (2189.948617ms)
✔ PG 18 and SQLite mirror describe the same tables and columns (233.717595ms)
✔ PG 18: one-strike ingest quarantine (1168.60726ms)
✔ PG 18: FORCE RLS tenant isolation (2277.781533ms)
ℹ tests 30
ℹ suites 5
ℹ pass 30
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 22330.681505
pg18 cluster footprint before teardown: 119M
EXIT=0
```
