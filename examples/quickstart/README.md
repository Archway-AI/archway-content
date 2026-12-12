# Archway Content — 60-Second Quickstart

A minimal, zero-auth starter showing how **`@archwayai/cms-core`**, **`@archwayai/mdx-blocks`**, and **`@archwayai/cms-mcp`** work together on a plain Git-native MDX folder (`./content`).

## 1. Try the CLI & MCP Server Immediately (No Install Needed)

From this directory (`examples/quickstart/`):

```bash
# List validated content types (posts, pages, plus custom docs collection)
npx -y -p @archwayai/cms-mcp archway-cms types --content-root ./content --types-file ./content-types.json --pretty

# Build two-level docs navigation
npx -y -p @archwayai/cms-mcp archway-cms nav docs --content-root ./content --types-file ./content-types.json --group-by section --route-base /docs --pretty

# Search across all collections
npx -y -p @archwayai/cms-mcp archway-cms search "Decision Cards" --content-root ./content --types-file ./content-types.json --pretty

# Generate /llms.txt
npx -y -p @archwayai/cms-mcp archway-cms llms --content-root ./content --types-file ./content-types.json --site-name "Archway Quickstart" --site-description "Minimal MDX site" --site-url https://example.com
```

## 2. Run the Programmatic API Demo

```bash
pnpm install
pnpm demo
```

`demo.mjs` loads `./content` through `createContentApiService`, builds sidebar navigation (`buildNav` / `siblingsOf`), indexes and queries static search (`buildIndex` / `searchDocs`), formats `/llms.txt` (`buildLlmsIndex`), lints internal links (`lintDraft`), and round-trips MDX through lossless structured blocks (`parseMdxToBlocks` → `blocksToMdx` → `validateMdx`).

## 3. Connect Your AI Agent via MCP

Copy [`mcp.json`](./mcp.json) into your MCP client configuration (Claude Code, Cursor, Codex, Antigravity, etc.):

```json
{
  "mcpServers": {
    "archway-cms": {
      "command": "npx",
      "args": [
        "-y",
        "-p",
        "@archwayai/cms-mcp",
        "archway-cms",
        "mcp",
        "--content-root",
        "./content",
        "--types-file",
        "./content-types.json"
      ]
    }
  }
}
```

The server starts **read-only by default**. Calling `cms_create_draft` or `cms_update_draft` without `confirm: true` returns a structured **Decision Card** proposal with lint checks and writes nothing; writes execute only when both `confirm: true` and `CMS_MCP_ALLOW_WRITES=1` are set, with `draft: true` always forced.

## 4. Add Scoped Docs UI in Next.js 16 / React 19

```bash
pnpm add @archwayai/docs-ui @archwayai/ui
```

```tsx
import '@archwayai/docs-ui/styles.css'
import '@archwayai/docs-ui/themes/archway.css'
import { DsThemeScope, DsShell, DsSidebarNav } from '@archwayai/docs-ui'
```
