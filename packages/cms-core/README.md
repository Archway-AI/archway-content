# @archwayai/cms-core

Design-free Apache-2.0 content core for Git-native MDX sites. It provides pluggable content types, Velite collection builders, validated draft writes, publish gating, GEO extractors, `/llms.txt` generators, headless docs navigation, static search, and optional runtime Blob projection.

## Install

```bash
pnpm add @archwayai/cms-core
```

Install optional peer adapters only when you import their subpaths:

- `velite` for `@archwayai/cms-core/schema` (`buildContentCollections`).
- `@vercel/blob` and `@vercel/oidc` for `@archwayai/cms-core/content-source/vercel-blob-store`.

## Quick start

```ts
import { buildNav } from '@archwayai/cms-core/docs-nav'
import { buildIndex, searchDocs } from '@archwayai/cms-core/search'
import { buildLlmsIndex } from '@archwayai/cms-core/llms'

const nav = buildNav(
  [{ slug: 'intro', title: 'Intro', section: 'Getting Started', order: 1 }],
  { routeBase: '/docs', groupBy: 'section' }
)

const index = buildIndex(
  { docs: [{ slug: 'intro', title: 'Intro', permalink: '/docs/intro', body: 'Hello Archway' }] },
  { order: ['docs'], labels: { docs: 'Docs' } }
)
const matches = searchDocs(index, 'archway')

const llmsTxt = buildLlmsIndex(
  [{ collection: 'docs', title: 'Intro', description: 'Start here', permalink: '/docs/intro' }],
  { name: 'Acme', description: 'Acme documentation', url: 'https://example.com' },
  { order: ['docs'], headings: { docs: 'Docs' } }
)
```

## Key entry points

Import value modules from their explicit subpaths so consumers control their dependency graph.

| Subpath | Role |
| --- | --- |
| `@archwayai/cms-core` | Core TypeScript types (`Post`, `Page`, `AssetRef`, `WorkflowRef`). |
| `@archwayai/cms-core/schema` | `buildContentCollections` Velite collection schema builder. |
| `@archwayai/cms-core/content-types` | Pluggable `ContentTypeDescriptor` registry and `BUILTIN_CONTENT_TYPES`. |
| `@archwayai/cms-core/content-api` | `createContentApiService` and `createContentReader`. |
| `@archwayai/cms-core/content-api-error` | Leaf `ContentApiError` class and HTTP status mapping. |
| `@archwayai/cms-core/content-writer` | `createContentWriter` for local filesystem and GitHub branch draft writes. |
| `@archwayai/cms-core/content-id` | Stable `contentId` generation, validation, and frontmatter pinning. |
| `@archwayai/cms-core/frontmatter` | Frontmatter parser alongside `@archwayai/cms-core/frontmatter-keys`. |
| `@archwayai/cms-core/dates` | `dateModifiedOf` alongside `lastModifiedOf` in `@archwayai/cms-core/last-modified`. |
| `@archwayai/cms-core/content-lint` | Frontmatter and internal-link checks alongside `@archwayai/cms-core/content-gate`. |
| `@archwayai/cms-core/studio-publish` | `buildGateDoc`, `gatePublish`, and status helpers in `@archwayai/cms-core/studio-status`. |
| `@archwayai/cms-core/review-runs` | Review run grouping and `validateReviewRejectionEvent` in `@archwayai/cms-core/review-rejection`. |
| `@archwayai/cms-core/docs-nav` | Headless sidebar helpers (`buildNav`, `siblingsOf`, `relatedItems`, `categorySlug`). |
| `@archwayai/cms-core/search` | Pure static search index and query engine (`buildIndex`, `searchDocs`, `groupMatches`, `highlightTerms`). |
| `@archwayai/cms-core/llms` | `buildLlmsIndex` for `/llms.txt` and `buildLlmsFull` for `/llms-full.txt`. |
| `@archwayai/cms-core/geo/extract` | GEO extractors alongside `@archwayai/cms-core/geo/faq` and `@archwayai/cms-core/geo/comparison`. |
| `@archwayai/cms-core/content-source/runtime-source` | Runtime manifest, projector, reprojector, and optional Vercel Blob adapter. |

## Links

- [Archway Content repository](https://github.com/Archway-AI/archway-content)
- [Package source](https://github.com/Archway-AI/archway-content/tree/main/packages/cms-core)
- [Issue tracker](https://github.com/Archway-AI/archway-content/issues)

## License

Apache-2.0. See [LICENSE](https://github.com/Archway-AI/archway-content/blob/main/LICENSE) and [NOTICE](https://github.com/Archway-AI/archway-content/blob/main/NOTICE).
