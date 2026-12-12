# `@archwayai/cms-mcp`

Agent-first, **Apache-2.0** Model Context Protocol (MCP) JSON-RPC 2.0 `stdio` server and `archway-cms` CLI built directly over [`@archwayai/cms-core`](../cms-core) and [`@archwayai/mdx-blocks`](../mdx-blocks).

## Install

```bash
pnpm add @archwayai/cms-mcp
```

## Safety Model

1. **Read-only by default:** All 9 inspection, search, navigation, `/llms.txt`, lint, and MDX block tools work out of the box with zero side effects.
2. **Agents never publish:** No publish, delete, or deploy-branch write tool is exposed. Every write goes through `@archwayai/cms-core/content-api`, which hardcodes `draft: true`, refuses to modify already-published documents, and refuses if `GITHUB_CONTENT_BRANCH` matches the repository deploy branch.
3. **Two-key Decision Card gate:** Calling `cms_create_draft` or `cms_update_draft` without `confirm: true` returns a structured Decision Card proposal (including deterministic lint and duplicate-similarity previews) with zero disk or network writes. Actual writes execute **only** when BOTH `confirm: true` AND `CMS_MCP_ALLOW_WRITES=1` are set.

## MCP Server (`stdio`)

```bash
CMS_CONTENT_ROOT=./content npx archway-cms-mcp
# or:
npx archway-cms mcp --content-root ./content
```

### Tools

| Tool | Mode | Description |
| --- | --- | --- |
| `cms_list_types` | Read-only | List active validated content types, dirs, routeBases, and surfaces. |
| `cms_list_documents` | Read-only | List documents in a collection with optional status/query/limit filters. |
| `cms_get_document` | Read-only | Fetch full frontmatter, body, status, and workflow metadata by `slug` or `contentKey`. |
| `cms_search` | Read-only | Static search across collections (published-only by default; optional `includeDrafts`). |
| `cms_build_docs_nav` | Read-only | Build flat two-level docs/help sidebar navigation and check category slug clashes. |
| `cms_build_llms_txt` | Read-only | Generate `/llms.txt` and optional `/llms-full.txt` answer-engine indexes. |
| `cms_lint_draft` | Read-only | Run MDX syntax, broken-link, schema-bound, FAQ, anti-slop, scheduled-link, and dedup checks. |
| `cms_parse_mdx_blocks` | Read-only | Parse MDX into lossless `VBlock[]` with byte-exact `rawMdx` slices. |
| `cms_serialize_mdx_blocks` | Read-only | Validate and serialize `VBlock[]` back into canonical MDX. |
| `cms_create_draft` | Draft-only (gated) | Propose or write a new **draft** document (`draft: true` forced). |
| `cms_update_draft` | Draft-only (gated) | Propose or update an existing **draft** document by `contentKey` (`draft: true` forced). |

### Environment Variables

- `CMS_CONTENT_ROOT`: Local content directory (default: `<cwd>/content`).
- `CMS_CONTENT_TYPES_FILE`: Optional JSON file defining custom `ContentTypeDescriptor[]` (validated fail-closed via `validateContentTypes`).
- `CMS_MCP_ALLOW_WRITES`: Set to `1` to allow draft-only writes when `confirm: true` is also supplied.
- `CONTENT_WRITER_PROVIDER`: `local` (default) or `github` (uses `GITHUB_CONTENT_REPO`, `GITHUB_CONTENT_BRANCH`, and `GITHUB_CONTENT_TOKEN` or `GITHUB_APP_*`).

## MCP Registry

Registry metadata lives in [`server.json`](./server.json) (`name: "io.github.Archway-AI/cms-mcp"`, matching `package.json` `mcpName` for official MCP Registry verification at `registry.modelcontextprotocol.io`).

## License

Apache-2.0. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
