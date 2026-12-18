# Archway Content Agent Operating Rules

Use this self-contained agent pack to inspect, validate, diff, and safely promote declarative Archway Content repository configuration (`archway.content.config.v1`) via JSON files, `archway-cms` CLI, and `@archwayai/cms-mcp` stdio MCP tools.

## Surface Support Matrix

| Estate Surface | Status | Notes |
| --- | --- | --- |
| **JSON Files & Overlays** | Supported | `archway.content.config.v1` + minimal environment overlays (`content/overlays/*.json`). |
| **CLI (`archway-cms`)** | Supported | `config schema\|export\|validate\|diff\|drift\|apply`, `permissions audit`, `pack verify`. |
| **MCP (`archway-cms-mcp`)** | Supported | `cms_config_export`, `cms_config_validate`, `cms_config_diff`, `cms_config_apply`, plus `archway://content/config/schema`. |
| **HTTP API (`/v1/config/*`)** | **N/A — stateless Git-native toolkit** | Not applicable until a hosted Archway Content control-plane service exists. |
| **DB Multi-Tenant Surface** | **N/A — stateless Git-native toolkit** | Configuration lives in Git repositories (`content-types.json`, `taxonomy.data.json`, `.archway/content.config.json`). |

## Non-Negotiable Safety Rules

1. **Zero raw secrets.** Never commit raw API keys, GitHub tokens, Blob read/write tokens, or embedded URL credentials in config files, overlays, `mcp.json`, or MDX templates. Use `{ "$secretRef": "env:..." }` (or `custody:`, `connect:`, `vault:`, `kms:`, `aws-sm:`, `doppler:`) pointers only.
2. **Validate and diff before applying.** Always run `archway-cms config validate` and `archway-cms config diff` (or `cms_config_validate` / `cms_config_diff`) to inspect resource operations, risk tier, and `plan_hash` before proposing a live write.
3. **Human approval & two-key write gate.** Live `cms_config_apply`, `cms_create_draft`, and `cms_update_draft` require explicit human approval (`confirm: true`), `CMS_MCP_ALLOW_WRITES=1` set at runtime (never in committed `mcp.json`), and for config apply both matching `expected_revision` and `plan_hash`.
4. **No implicit external host sync.** Applying repository config updates local JSON files atomically and never mutates live GitHub branches, Vercel Blob buckets, or hosted search indexes.
5. **Default-deny permissions & zero symlinks.** Keep `permissions.json` default-deny with explicit allowlists and verify pack integrity with `archway-cms pack verify agent-pack` in CI.
