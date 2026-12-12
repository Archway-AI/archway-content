# Contributing to Archway Content

Thank you for contributing to Archway Content (`@archwayai/cms-core`, `@archwayai/docs-ui`, `@archwayai/mdx-blocks`, and `@archwayai/cms-mcp`)!

## Development Setup

Requires Node.js >= 22.6.0 and pnpm >= 10.0.0.

```bash
pnpm install
pnpm verify
```

`pnpm verify` builds all packages, runs `tsc --noEmit`, ESLint (`--max-warnings=0`), unit & hygiene tests, and `scripts/pack-check.mjs` (tarball hygiene scan, unpacked ESM smoke test, CLI/MCP binary checks, and TypeScript `.d.ts` consumer verification).

## Commit Sign-Off (DCO)

All commits require a Developer Certificate of Origin sign-off (`git commit -s`).

## License

Contributions are licensed under the Apache License, Version 2.0. See [LICENSE](./LICENSE).
