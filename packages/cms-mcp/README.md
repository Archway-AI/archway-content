# @archwayai/cms-mcp

Zero-third-party-dependency Apache-2.0 Model Context Protocol (MCP) JSON-RPC 2.0 `stdio` server and `archway-cms` CLI built over `@archwayai/cms-core` and `@archwayai/mdx-blocks`.

## Install

```bash
pnpm add @archwayai/cms-mcp
```

## Quick start

Inspect a local MDX directory with the CLI:

```bash
npx -y -p @archwayai/cms-mcp archway-cms types --content-root ./content
```

Start the MCP `stdio` server directly or wire it into an MCP client config:

```json
{
  "mcpServers": {
    "archway-cms": {
      "command": "npx",
      "args": ["-y", "-p", "@archwayai/cms-mcp", "archway-cms", "mcp", "--content-root", "./content"]
    }
  }
}
```

## Safety model

1. Read-only by default. All 15 inspection, search, navigation, `/llms.txt`, lint, block, config diff, and AST patch dry-run tools execute with zero disk or network writes.
2. Agents never publish. No publish, delete, or deploy-branch write tool exists, and `@archwayai/cms-core/content-api` forces `draft: true` on every document write while refusing to modify published documents.
3. Two-key Decision Card gate. Calling `cms_create_draft`, `cms_update_draft`, or `cms_config_apply` without approval returns a Decision Card proposal with zero writes. Writes run only when both `confirm: true` and `CMS_MCP_ALLOW_WRITES=1` are set, and live `cms_config_apply` also requires `expected_revision` and `plan_hash`.

## MCP tools

The server registers 18 tools and exposes the `archway://content/config/schema` and `archway://cms/block-ast-manifest` resources.

| Tool | Mode | Purpose |
| --- | --- | --- |
| `cms_list_types` | Read-only | List active validated content types, directories, and route bases. |
| `cms_list_documents` | Read-only | List documents in a collection with optional status, query, and limit filters. |
| `cms_get_document` | Read-only | Fetch frontmatter, body, status, and workflow metadata by `slug` or `contentKey`. |
| `cms_search` | Read-only | Search across collections with published-only defaults. |
| `cms_build_docs_nav` | Read-only | Build two-level sidebar navigation and detect category slug clashes. |
| `cms_build_llms_txt` | Read-only | Generate `/llms.txt` and optional `/llms-full.txt` indexes. |
| `cms_lint_draft` | Read-only | Run MDX syntax, broken-link, schema, FAQ, and duplicate checks. |
| `cms_parse_mdx_blocks` | Read-only | Parse MDX into lossless `VBlock[]` JSON with byte-exact `rawMdx` slices. |
| `cms_serialize_mdx_blocks` | Read-only | Validate and serialize `VBlock[]` JSON back into canonical MDX. |
| `cms_config_export` | Read-only | Export effective repository `archway.content.config.v1` JSON. |
| `cms_config_validate` | Read-only | Validate config JSON and optional overlays offline. |
| `cms_config_diff` | Read-only | Diff repository state against desired config with risk and `plan_hash`. |
| `cms_manifest_get` | Read-only | Return the `archway-component-manifest/1` editorial component manifest. |
| `cms_skills_get` | Read-only | List or read embedded editorial `SKILL.md` guides. |
| `cms_document_patch_dry_run` | Read-only | Dry-run lock-checked `archway-ast-patch/1` edits in memory. |
| `cms_create_draft` | Gated write | Propose or write a new draft document with `draft: true` forced. |
| `cms_update_draft` | Gated write | Propose or update an existing draft document by `contentKey`. |
| `cms_config_apply` | Gated write | Preview by default or apply `archway.content.config.v1` changes with two-key approval. |

## CLI commands and environment variables

Binaries `archway-cms`, `archway-cms-mcp`, and `cms-mcp` ship in the package. Key `archway-cms` subcommands cover `mcp`, `types`, `list`, `get`, `search`, `nav`, `llms`, `lint`, `blocks parse`, `blocks serialize`, `draft create`, `draft update`, `config schema`, `config export`, `config validate`, `config diff`, `config drift`, `config apply`, `permissions audit`, and `pack verify`.

| Environment variable | Purpose |
| --- | --- |
| `CMS_CONTENT_ROOT` | Local content directory, defaulting to `./content`. |
| `CMS_CONTENT_TYPES_FILE` | Optional JSON file of custom `ContentTypeDescriptor[]` definitions. |
| `CMS_MCP_ALLOW_WRITES` | Set to `1` to enable gated writes when `confirm: true` is also supplied. |
| `CONTENT_WRITER_PROVIDER` | Persistence backend set to `local` by default or `github`. |

Registry metadata for `registry.modelcontextprotocol.io` lives in `server.json` under `io.github.Archway-AI/cms-mcp`.

## Links

- [Archway Content repository](https://github.com/Archway-AI/archway-content)
- [Package source](https://github.com/Archway-AI/archway-content/tree/main/packages/cms-mcp)
- [Issue tracker](https://github.com/Archway-AI/archway-content/issues)

## License

Apache-2.0. See [LICENSE](https://github.com/Archway-AI/archway-content/blob/main/LICENSE) and [NOTICE](https://github.com/Archway-AI/archway-content/blob/main/NOTICE).
