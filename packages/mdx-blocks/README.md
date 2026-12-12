# `@archwayai/mdx-blocks`

Lossless, UI-free **Apache-2.0** MDX ↔ structured block (`VBlock[]`) bridge.

Zero React, zero BlockNote, and zero Next.js dependencies — designed for block editors, headless CMS tools, and AI agent content pipelines that must preserve custom JSX components, GFM tables, expressions, and non-standard Markdown byte-for-byte.

## Install

```bash
pnpm add @archwayai/mdx-blocks
```

## Usage

```ts
import { parseMdxToBlocks, blocksToMdx, validateMdx } from '@archwayai/mdx-blocks'

const source = `# Hello

A **bold** paragraph with [a link](https://example.com).

<Callout type="warning" title="Heads up">Be **careful** here.</Callout>

<CustomWidget count={42} />
`

const check = validateMdx(source) // { ok: true }
const blocks = parseMdxToBlocks(source)
// -> heading, paragraph, callout (modeled), rawMdx (byte-exact slice for <CustomWidget />)

const roundTripped = blocksToMdx(blocks)
```

## Lossless Contract

- **Modeled blocks:** `heading`, `paragraph`, `bulletItem`, `numberedItem`, `quote`, `code` (without fence meta), `image` (including linked images `[![alt](src)](href)`), `divider`, `callout`, `pullquote`, `figure`, and `video`.
- **Byte-exact `rawMdx` fallback:** Anything that cannot be represented losslessly (unknown components, dynamic JSX expressions, unknown/mismatched component props, GFM tables, task lists, code fences with meta, titled links, multi-paragraph blockquotes/callouts) is sliced verbatim from source offsets into a `{ kind: 'rawMdx', text }` block and emitted untouched on serialize.
- **Idempotent:** `blocksToMdx(parseMdxToBlocks(blocksToMdx(parseMdxToBlocks(x)))) === blocksToMdx(parseMdxToBlocks(x))`.

## License

Apache-2.0. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
