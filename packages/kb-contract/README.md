# @archwayai/kb-contract

The `archway.kb.v1` contract. One source for every service that reads or writes the Archway knowledge base.

| File | What it is |
| --- | --- |
| `src/envelope.ts` | Zod schema for document metadata (`KbDocumentMeta`) and its enums. |
| `src/pod-uri.ts` | `pod://<pod>/<law\|evidence>/<path>` parser and the one-way boundary guard. |
| `src/ingest.ts` | `planIngest()`: accept, quarantine once, or skip a payload that already failed. |
| `src/chunks.ts` | H1 > H2 > H3 section chunker with a deterministic breadcrumb and anchor. |
| `src/tools.ts` | MCP tool and HTTP request and response schemas. |
| `schema/*.json` | Generated JSON Schema, MCP tool descriptors and OpenAPI 3.1. Do not edit by hand. |
| `sql/0001_kb_core.sql` | PostgreSQL 18 core schema: 8 tables, `FORCE ROW LEVEL SECURITY`, `uuidv7()`, `tsvector`, `pg_trgm`. |
| `sql/0002_kb_optional_halfvec.sql` | Optional `halfvec(1024)` + HNSW on law chunks. Does nothing without pgvector. |
| `sql/setup-kb-app-role.sql` | `kb_app`: a `NOSUPERUSER NOBYPASSRLS` runtime role with least privilege. |
| `sql/sqlite_kb_core.sql` | SQLite mirror with FTS5 (porter and trigram). `sqlite_kb_optional_vec0.sql` adds sqlite-vec. |
| `fixtures/boundary-cases.json` | URI and link verdicts every implementation must reproduce. |

## Pods

A pod slug is any lowercase kebab-case name that starts with a letter, up to 64 characters: `archway`, `fieldwork-goods`, `northwind-cdp`, `vendor-x`. The slug names no owner. What a pod may link to comes from its kind, stored in `kb_pods.kind`:

| Kind | Meaning |
| --- | --- |
| `primary` | The org's own pod. It may cite `shared` pods. |
| `shared` | A pod the primary pod may cite, such as a client's or a vendor's docs. It cites only itself. |
| `personal` | Sealed. Nothing links in or out. |

A pod with no `kb_pods` row gets a default from `inferPodKind()` and the SQL function `kb.pod_kind()`: `archway` is `primary`, `personal` and `personal-*` are `personal`, and every other slug is `shared`. A registered kind always wins. A new `kb_pods` row without a kind is `shared`.

`kb_pods` also stores `title`, `description` (empty by default) and an optional `pod_group` label such as `Clients`. `KbBase` returns them as `title`, `description` and `group`.

## Pod boundary

A link may stay inside one pod, or go from a `primary` pod to a `shared` pod. Every other direction is rejected: shared to primary, shared to shared, and anything into or out of a personal pod.

- `podLinkAllowed(srcPod, srcKind, dstPod, dstKind)` is the rule. `kb.pod_link_allowed_by_kind()` is the same rule in SQL.
- `checkPodLink(srcUri, dstUri, kinds?)` parses both URIs and looks each pod up in `kinds`, falling back to `inferPodKind()`. `planIngest()` takes the same map as `podKinds`.
- `kb.pod_link_allowed(src, dst)` is the SQL check with inferred kinds only.
- The `kb_edges_pod_boundary` trigger runs on every insert and update of `kb_edges`. It reads both kinds from the writing org's `kb_pods` rows, falls back to `kb.pod_kind()`, and raises `check_violation` with a message that starts `pod_boundary:`. `kb_edges` derives its source URI from the stored document, so a writer cannot forge it.
- Changing a pod's kind does not re-check edges that are already stored.

## Tenancy

Every table has `org_id` and one policy: `org_id = kb.current_org_id()`, read from `app.org_id`. An unset, blank or malformed value matches no rows. Set it per transaction:

```sql
SET LOCAL app.org_id = '019b4a2e-0000-7000-8000-00000000000a';
```

Caller identity, scopes and clearance come from the authenticated session. No tool input can widen them.

## Search

`kb.search_chunks(query, intent, as_of, max_clearance, scopes, max_results, pod_ids, doc_types)` is the one hybrid retrieval query: `ts_rank_cd` over `tsv` and trigram similarity over `breadcrumb`, fused by reciprocal rank (k = 60). It returns chunk ids, document ids and per-arm ranks, never text.

Under RLS, PostgreSQL will not use a GIN index for `@@` or `<%`, because those operators are not `LEAKPROOF`. So the function is `SECURITY DEFINER` and owned by `kb_search`: a `NOLOGIN BYPASSRLS` role with column grants on ids, filter columns, `tsv` and `breadcrumb` only. The function filters on `kb.current_org_id()` itself and returns nothing when `app.org_id` is unset. Read the matching text through the RLS-protected tables.

## Commands

```sh
pnpm --filter @archwayai/kb-contract generate   # rewrite schema/*.json from the Zod source
pnpm test                                        # unit tests, including JSON and SQL drift checks
pnpm test:kb:pg                                  # PostgreSQL 18 conformance and benchmark suite
```

`pnpm test:kb:pg` starts a throwaway cluster that listens only on a unix socket in a fresh `mktemp -d` directory on a free port, and deletes it on exit, so concurrent runs never collide.
