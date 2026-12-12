# @archwayai/cms-core

Design-free **Apache-2.0** content core for Git-native MDX platforms: pluggable content types, Velite schema generation, validated draft-only authoring, in-process publish gating, GEO/AEO extractors, `/llms.txt` & `/llms-full.txt` generators, headless docs navigation, pure static search, and optional runtime Blob projection.

## Install

```bash
pnpm add @archwayai/cms-core
```

Optional peer adapters (install only if used):

- `velite` — if using `@archwayai/cms-core/schema` (`buildContentCollections`)
- `@vercel/blob` and `@vercel/oidc` — only if using `@archwayai/cms-core/content-source/vercel-blob-store`

## Key Subpath Exports

| Subpath | Purpose |
| --- | --- |
| `@archwayai/cms-core` | Core content types (`Post`, `Page`, `AssetRef`, etc.) |
| `@archwayai/cms-core/schema` | `buildContentCollections({ contentTypes })` Velite schema generator |
| `@archwayai/cms-core/content-types` | Pluggable `ContentTypeDescriptor` registry (`posts`, `pages`, plus custom types) |
| `@archwayai/cms-core/content-api` / `/content-api-error` | `createContentApiService`, `createContentReader`, and leaf `ContentApiError` |
| `@archwayai/cms-core/content-writer` | `createContentWriter` — local filesystem and GitHub branch writes with deploy-branch refusal |
| `@archwayai/cms-core/content-id` | Stable `<type>:<key>` `contentId` validation, generation, and frontmatter pinning |
| `@archwayai/cms-core/frontmatter` / `/frontmatter-keys` | Frontmatter parsing and base-owned key sets (`BASE_OWNED_FRONTMATTER_KEYS`) |
| `@archwayai/cms-core/dates` / `/last-modified` | Safe `dateModifiedOf` and `lastModifiedOf` derivation for articles and pages |
| `@archwayai/cms-core/review-runs` / `/review-rejection` | Review run grouping and structured draft `ReviewRejectionEvent` validation |
| `@archwayai/cms-core/content-lint` / `/content-gate` | Deterministic frontmatter & internal-link publish gate |
| `@archwayai/cms-core/studio-publish` / `/studio-status` | In-process `gatePublish` and publish status derivation |
| `@archwayai/cms-core/docs-nav` | Headless two-level sidebar builder (`buildNav`, `siblingsOf`, `resolveRelated`, `categorySlug`) |
| `@archwayai/cms-core/search` | Pure static search index & query engine (`buildIndex`, `searchDocs`, `groupMatches`, `highlightTerms`) |
| `@archwayai/cms-core/llms` | Curated `/llms.txt` and raw `/llms-full.txt` builders |
| `@archwayai/cms-core/geo/{extract,faq,comparison}` | Structured GEO/AEO extractors for FAQ, HowTo, and comparison tables |
| `@archwayai/cms-core/content-source/*` | Runtime manifest, projector, reprojector, and optional Vercel Blob adapter |

## Usage

```ts
import { buildNav } from '@archwayai/cms-core/docs-nav'
import { buildIndex, searchDocs } from '@archwayai/cms-core/search'
import { buildLlmsIndex } from '@archwayai/cms-core/llms'
```

## License

Apache-2.0. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
