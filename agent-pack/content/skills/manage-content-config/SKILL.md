---
name: manage-content-config
description: Export, validate, diff, and safely apply declarative Archway Content repository configuration (archway.content.config.v1) across JSON files, overlays, CLI, and MCP without direct ad-hoc edits.
allowed-tools:
  - cms_config_export
  - cms_config_validate
  - cms_config_diff
  - cms_config_apply
---

# Manage Archway Content Config as Code

Use this skill for declarative changes to content types, taxonomy, site surfaces (`/llms.txt`, sitemap, RSS, docs nav), theme tokens, and provider secret references in a Git-native Archway Content repository.

## Workflow

1. **Export current effective config** via `cms_config_export` (or `archway-cms config export --root .`) to capture the current `revision` (`cfg_<16-hex>`) and `content_sha256`.
2. **Edit declarative JSON** in `content/config.example.json` (or `.archway/content.config.json`) and environment overlays (`content/overlays/*.json`), keeping all credentials as `{ "$secretRef": "env:..." }`.
3. **Validate offline** with `cms_config_validate` (or `archway-cms config validate <file> --overlay <overlay>`), confirming zero schema, SSRF, or secret-scan issues.
4. **Diff and inspect risk** with `cms_config_diff` (or `archway-cms config diff <file> --root .`), noting `plan_hash`, `risk.level`, and any `unmanaged` items.
5. **Preview dry-run Decision Card** via `cms_config_apply` (`dry_run: true`, default) and obtain explicit non-self human approval before live apply.
6. **Apply atomically** only after approval with `dry_run: false`, `confirm: true`, `CMS_MCP_ALLOW_WRITES=1`, matching `expected_revision`, and exact `plan_hash`. Re-run `config drift` to confirm exit code `0` (`in_sync: true`).

## Safety Boundaries

- HTTP API (`/v1/config/*`) and DB multi-tenant surfaces are **N/A** for this stateless Git-native toolkit.
- Never pass `prune: true` unless every deletion in `operations` was explicitly reviewed.
- Local apply never mutates remote GitHub, Blob, or Search infrastructure.
