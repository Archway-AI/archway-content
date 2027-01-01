# @archwayai/mdx-blocks

Lossless, UI-free Apache-2.0 bridge between MDX documents, structured `VBlock[]` arrays, and `archway-page-block/1` editorial page documents. It has zero React, BlockNote, or Next.js dependencies and preserves unknown JSX, dynamic expressions, GFM tables, and non-standard Markdown byte-for-byte.

## Install

```bash
pnpm add @archwayai/mdx-blocks
```

## Quick start

```ts
import {
  blocksToMdx,
  pageAstToVBlocks,
  parseMdxToBlocks,
  validateMdx,
  vBlocksToPageAst,
} from '@archwayai/mdx-blocks'

const source = `# Hello

A **bold** paragraph with [a link](https://example.com).

<Callout type="warning" title="Heads up">Be **careful** here.</Callout>

<CustomWidget count={42} />
`

const check = validateMdx(source)
const blocks = parseMdxToBlocks(source)
const roundTripped = blocksToMdx(blocks)

const pageAst = vBlocksToPageAst(blocks, {
  pageKey: 'hello',
  slug: '/docs/hello',
  title: 'Hello',
})
const projected = pageAstToVBlocks(pageAst)
```

## Key entry points and lossless contract

All exports come from the root entry `@archwayai/mdx-blocks`.

| Export group | Symbols |
| --- | --- |
| MDX block bridge | `parseMdxToBlocks`, `blocksToMdx`, `validateMdx`, `inspectMdxSemantics` |
| Editorial page AST | `vBlocksToPageAst`, `pageAstToVBlocks`, `projectPageAstToVBlocks`, `applyLocksToPageAst` |
| DOM signifiers | `editorialSectionSignifierAttributes`, `editorialBlockSignifierAttributes`, `escapeHtmlAttributeValue` |
| Mapping helpers | `MODELED_COMPONENTS`, `SUPPORTED_INLINE`, `isLosslessNode`, `componentPropsAreSupported` |

Modeled block kinds cover `heading`, `paragraph`, `bulletItem`, `numberedItem`, `quote`, `code`, `image`, `divider`, `callout`, `pullquote`, `figure`, and `video`. Any node that cannot round-trip cleanly is sliced verbatim from source offsets into a `rawMdx` block and emitted untouched on serialize. Repeated round-trips are idempotent (`blocksToMdx(parseMdxToBlocks(blocksToMdx(parseMdxToBlocks(x)))) === blocksToMdx(parseMdxToBlocks(x))`).

## Links

- [Archway Content repository](https://github.com/Archway-AI/archway-content)
- [Package source](https://github.com/Archway-AI/archway-content/tree/main/packages/mdx-blocks)
- [Issue tracker](https://github.com/Archway-AI/archway-content/issues)

## License

Apache-2.0. See [LICENSE](https://github.com/Archway-AI/archway-content/blob/main/LICENSE) and [NOTICE](https://github.com/Archway-AI/archway-content/blob/main/NOTICE).
