# Archway Content

[![CI](https://github.com/Archway-AI/archway-content/actions/workflows/ci.yml/badge.svg)](https://github.com/Archway-AI/archway-content/actions/workflows/ci.yml)
[![@archwayai/cms-core](https://img.shields.io/npm/v/@archwayai/cms-core.svg?label=cms-core)](https://www.npmjs.com/package/@archwayai/cms-core)
[![@archwayai/docs-ui](https://img.shields.io/npm/v/@archwayai/docs-ui.svg?label=docs-ui)](https://www.npmjs.com/package/@archwayai/docs-ui)
[![@archwayai/mdx-blocks](https://img.shields.io/npm/v/@archwayai/mdx-blocks.svg?label=mdx-blocks)](https://www.npmjs.com/package/@archwayai/mdx-blocks)
[![@archwayai/cms-mcp](https://img.shields.io/npm/v/@archwayai/cms-mcp.svg?label=cms-mcp)](https://www.npmjs.com/package/@archwayai/cms-mcp)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)

Open-source, **Apache-2.0** building blocks for Git-native MDX blogs, documentation portals, help centers, changelogs, lossless block editors, and agent-first content pipelines.

## Packages

| Package | Version | Description |
| --- | --- | --- |
| [`@archwayai/cms-core`](./packages/cms-core) | `1.1.1` | Design-free content core: pluggable content-type registry, Velite collection builder, draft-forcing GitHub/local writer, in-process publish gate, GEO/AEO + `/llms.txt` builders, headless docs navigation, pure static search, and optional runtime Blob projection. |
| [`@archwayai/docs-ui`](./packages/docs-ui) | `1.3.0` | Scoped React 19 / Next.js 16 reading layouts, navigation, search primitives, `DsDataTable`, and 8 built-in WCAG-verified themes (`neutral`, `archway`, `mono`, `console`, `paper`, `ink`, `plat`, `press`) plus `defineDsTheme()` for custom brand themes. |
| [`@archwayai/mdx-blocks`](./packages/mdx-blocks) | `1.0.1` | Lossless, UI-free MDX ↔ structured block (`VBlock[]`) bridge with byte-exact `rawMdx` preservation for custom JSX, GFM tables, and non-standard Markdown, plus `validateMdx()`. |
| [`@archwayai/cms-mcp`](./packages/cms-mcp) | `1.0.2` | Zero-third-party-dependency MCP JSON-RPC 2.0 `stdio` server (`archway-cms-mcp`) and CLI (`archway-cms`) with read-only inspection, search, docs nav, `/llms.txt`, lint/block tools, and draft-only two-key Decision Card write gates. |

## Install

```bash
pnpm add @archwayai/cms-core @archwayai/docs-ui @archwayai/mdx-blocks @archwayai/cms-mcp
```

All packages are published publicly on `registry.npmjs.org` — no registry authentication required.

## 60-Second Runnable Starter

See [`examples/quickstart/`](./examples/quickstart) for a complete, CI-verified MDX starter (`content/blog`, `content/docs`, `content/pages`, custom `content-types.json`, runnable `demo.mjs`, and copy-pasteable `mcp.json`).

## Agent-First MCP & CLI Quickstart

Inspect, search, lint, and generate `/llms.txt` on any MDX content directory with zero setup (read-only by default; writes are draft-only and require explicit two-key confirmation via `confirm: true` + `CMS_MCP_ALLOW_WRITES=1`):

```bash
npx -y -p @archwayai/cms-mcp archway-cms types --content-root ./content
```

Add to any MCP client configuration:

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

## Lossless MDX Block Bridge

```ts
import { parseMdxToBlocks, blocksToMdx, validateMdx } from '@archwayai/mdx-blocks'

const blocks = parseMdxToBlocks('# Hello\n\n<CustomChart data={[1, 2, 3]} />\n')
const roundTripped = blocksToMdx(blocks) // preserves unknown JSX byte-exact
const check = validateMdx(roundTripped)
```

## Quick Verification (Local Development)

Requires Node.js >= 22.6.0 and pnpm >= 10.0.0:

```bash
pnpm install
pnpm verify
```

## License

Apache-2.0. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
Per Apache-2.0 Section 6, the Archway name and brand marks (`@archwayai/docs-ui/brand`) remain trademarks of Archway AI.
