# @archwayai/kb-pg-facade

The PostgreSQL 18 side of `archway.kb.v1`. It gives a host such as Archway Connect the four `kb_*` MCP tools and the merge-to-main indexer, so the host writes no SQL of its own.

## Tenancy

Every call runs in one transaction from `withTenant(pool, org, work)`:

- It sets `app.org_id` for that transaction only (`set_config(..., true)`, the same as `SET LOCAL`).
- In the same round trip it checks the role. A superuser, a `BYPASSRLS` role or the owner of the kb tables (`kb_owner`) gets `UnsafeRoleError` before any work runs. Connect as a login that inherits `kb_app`, such as `kb_runtime`.
- `FORCE ROW LEVEL SECURITY` then limits every row to that org.

The caller's `PrincipalLens` (`principal`, `pods`, `scopes`, `max_clearance`) comes from the host's authenticated session, never from tool input. Every read filters on all three axes. A document outside the lens and a document that does not exist get the same `not_found` answer, byte for byte.

## Tools

`registerKbTools(server, { pool, resolveSession, allowWrites?, env?, layer23? })` registers `kb_search`, `kb_read`, `kb_context` and `kb_propose_update`, and nothing else. Names, JSON Schemas and annotations come from `@archwayai/kb-contract/schema/mcp-tools.json` as published. `server` needs one method, `registerTool(name, config, handler)`. Wrapping an MCP SDK server takes a few lines.

- `kb_search` ranks with `kb.search_chunks()`, which applies the lens's pods and the requested `types` before it takes its top 50. It returns active documents only, at most two chunks per document, and logs `kb_retrieval_events`.
- `kb_read` takes a UUIDv7 or a `pod://` URI. It returns `content_sha256`.
- All three read tools refuse to serve text that matches a secret or home-path pattern. `kb_read` answers `not_found`; `kb_search` and `kb_context` drop the chunk.
- `kb_context` returns governing documents first, then search hits, then Layer 2/3 supplements. The serialized output stays under 32 KiB and within `token_budget`. Each call logs `kb_hydrations`.
- `kb_propose_update` rejects secrets, links across a forbidden pod boundary (judged by the org's pod kinds) and invalid MDX. It then applies the `@archwayai/cms-mcp` two-key gate. It writes one `open` row in `kb_proposals` only when `confirm: true` is set, `CMS_MCP_ALLOW_WRITES=1` is set in `env` (default `process.env`), and the host did not pass `allowWrites: false`. `allowWrites: true` alone does not open the gate. Otherwise it returns the Decision Card. It never changes `kb_law_documents`.

A `Layer23Provider` lets the host add agent commitments, weather or Action Ledger receipts. The facade drops raw `stdout:`/`stderr:` lines and every `Tool receipts` block: from a `Tool receipts:` marker anywhere in a line, or a `Tool receipts` heading, to the next other heading or the end. It also drops any supplement that carries a secret.

## Indexer

`indexKbFiles(pool, org, files, { budgetBytes })` indexes files merged to main. Each file has a path `<pod>/<law|evidence>/<path>` and YAML frontmatter that matches `KbDocumentMeta`. Each file commits on its own, behind a per-org advisory lock.

- These files are quarantined with one strike and write no document: personal, private, identity and `Me/` paths, personal pods, raw secrets, home-directory paths, reverse `pod://` links in `evidence_refs` or the body, a `pod_id` that is not the path's pod, invalid MDX, and a file that would push the org past its chunk byte budget (default 50 MB).
- A quarantined (source, hash) pair is skipped on every later run.
- An unchanged file writes nothing.
- A document id belongs to one pod, lane and path. A file that reuses it from another pod is quarantined as `pod_boundary`; from another lane or path, as `malformed`. The existing document is not changed.
- `supersedes` must name a document in the same pod and lane. Another pod is `pod_boundary`; another lane or a missing document is `malformed`. The target is not changed.
- A new active version that `supersedes` the old one retires it in the same transaction.
- A refused file rolls back every write it made.

Links in the body and in `evidence_refs` are judged by the org's registered pod kinds (`podKindsIn(tx)`), so a `primary` pod such as `fieldwork-goods` may cite a `shared` pod such as `shopify-docs`. A file in a pod registered as `personal` is quarantined as `personal_path`, whatever its slug. The database trigger on `kb_edges` applies the same rule again.

## Pods and lenses

- `ensurePod(pool, org, { slug, title, kind?, description?, group? })` registers a pod or converges an existing one to the spec, and returns its row. `kind` defaults to `inferPodKind(slug)`. Run it with the provisioning role (the schema owner): `kb_app` can only read `kb_pods`, so the runtime gets permission denied. The indexer checks the pod and never creates it.
- `lensForPrincipal(pool, org, { principal, pods, scopes, max_clearance })` turns a pod grant into a `PrincipalLens` of registered slugs. `'*'` means every `primary` and `shared` pod. A personal pod is in the lens only when it is named. Names that are not registered drop out, and a lens with no pod left throws.

## Tests

```sh
node --test --experimental-strip-types tests/kb-pg-facade.test.ts
pnpm test:kb:pg   # ephemeral PostgreSQL 18 cluster; KB_PG_TESTS='tests/kb-pg/facade-*.test.ts' runs just this package
```
