# Changelog

## [Unreleased]

- **`@archwayai/docs-ui@1.3.1`** and **`@archwayai/mdx-blocks@1.0.2`**: Patch version bumps for README-embedded npm release; upgraded `.github/workflows/release.yml` to `pnpm pack` + native `npm publish --provenance` with per-package selection and a tarball `package/README.md` byte-size check.
- **`@archwayai/cms-mcp@1.0.2`**: Version bumped in workspace metadata for OIDC Trusted Publishing validation, pending npm publication. `1.0.1` remains the latest live release on `registry.npmjs.org`.

## docs-ui 1.3.0 (2026-12-22)

- **`@archwayai/docs-ui@1.3.0`**: Added the `@archwayai/docs-ui/help` subpath (`HelpHero`, `HelpSearchField`, `HelpIntentRow`, `HelpCategoryGrid`, `HelpSection`, `HelpSupport` with `href` and `onEscalate`, and `ds-help.css` styles) for white-label multi-tenant Help Center portals with zero hardcoded brand styling.

## docs-ui 1.2.0 (2026-12-18)

- **`@archwayai/docs-ui@1.2.0`**: Added optional `variant?: 'card' | 'hairline'` (`DsCardVariant`) to `DsCardGrid` with open `1px` architectural hairline grid CSS (`ds-layout.css`) and aligned dark-mode `[data-ds-theme='archway']` tokens (`themes/archway.css`, `ds-themes.css`) with Obsidian Carbon (`#09090b`, `#111114`, `#16161a`, `#24242b`, translucent `rgba(250, 250, 249, 0.12)` hairlines, `#70707a` strong edge, `#fafaf9` ink).

## docs-ui 1.1.2 (2026-12-17)

- **`@archwayai/docs-ui@1.1.2`**: Replaced `React.lazy` + `<Suspense>` inside `DsSearchDialog` with an external-store dynamic loader (`searchBodyLoader`) preloaded in parallel with `DsSearchDialog` from `DsSearchProvider`, eliminating React 19's ~300 ms fallback throttle on first search open while preserving zero static edges to `DsSearchDialog`, `DsSearchDialogBody`, `radix-ui`, or `@archwayai/cms-core/search`.

## 2026-12-17 OIDC Trusted Publishing Release

- **`@archwayai/cms-core@1.1.1`** and **`@archwayai/mdx-blocks@1.0.1`**: Patch releases published via GitHub Actions OIDC Trusted Publishing with SLSA v1 provenance.

## docs-ui 1.1.1 (2026-12-17)

- **`@archwayai/docs-ui@1.1.1`**: Added `@archwayai/docs-ui/search-provider` (and re-exported `DsSearchProvider`, `DsSearchConfigProvider`, and `DsSearchTrigger` from `@archwayai/docs-ui/shell`) with zero static module edges to `DsSearchDialog` or `radix-ui` so Next.js 16 Turbopack layouts keep `DsSearchDialog` and Radix Dialog strictly on demand.

## docs-ui 1.1.0 (2026-12-17)

- **`@archwayai/docs-ui@1.1.0`**: Added nine explicit subpath exports (`./shell`, `./theme-provider`, `./portal`, `./search`, `./navigation`, `./reading`, `./home`, `./data-table`, `./icons`), lazy-loaded `DsSearchDialog` and `DsMobileNavDrawer` on demand with modal focus-trap and `useDsPortalScope` portal preservation, made module evaluation pure for tree-shaking (`DsDataTable` lazy `getTableFeatures()`, split `DsButton` and `DsCollapsible`, removed unused `tailwind-merge` imports), and forwarded optional `prefetch` in `DsFooter`.

## 1.1.1 / cms-mcp 1.0.1 (2026-12-13)

- **`@archwayai/cms-mcp@1.0.1`**: Bumped release metadata for Official MCP Registry publication (`packages/cms-mcp/server.json` conforming to the `2025-12-11` schema, `mcpName: "io.github.Archway-AI/cms-mcp"`, and `cms-mcp` default bin alias alongside `archway-cms-mcp` and `archway-cms`).

## 1.1.0 (2026-12-12)

- **`@archwayai/cms-core@1.1.0`**: Exposed 6 explicit subpath exports (`./content-api-error`, `./content-id`, `./dates`, `./frontmatter-keys`, `./last-modified`, `./review-rejection`), hardened `ContentWriter` collection descriptor lookup so `visibility: 'internal'` refusals are never swallowed across mutation methods, and added 12 export-map, headless-boundary, and safety contract tests.

## 1.0.1 / Wave B (2026-12-12)

- **`@archwayai/cms-core@1.0.1` & `@archwayai/docs-ui@1.0.1`**: Clean-room OSS hygiene pass across package declarations, stylesheets, and sourcemaps, backed by automated tarball hygiene verification in `tests/oss-hygiene.test.ts` and `scripts/pack-check.mjs`.
- **`@archwayai/mdx-blocks@1.0.0`**: Published live on `registry.npmjs.org` — lossless, UI-free MDX ↔ structured block (`VBlock[]`) bridge with byte-exact `rawMdx` preservation and `validateMdx()`.
- **`@archwayai/cms-mcp@1.0.0`**: Published live on `registry.npmjs.org` — agent-first, zero-third-party-dependency MCP JSON-RPC 2.0 `stdio` server (`archway-cms-mcp`) and CLI (`archway-cms`) over `@archwayai/cms-core` and `@archwayai/mdx-blocks` with 9 read-only tools, 2 MCP resources, and 2 draft-only write tools gated behind two-key Decision Cards (`confirm: true` + `CMS_MCP_ALLOW_WRITES=1`).

## 1.0.0 (2026-12-11)

Initial Apache-2.0 public release on `registry.npmjs.org`:

- **`@archwayai/cms-core@1.0.0`**: Design-free Git-native MDX content engine — pluggable content-type registry, Velite collection builder, frontmatter/lint/publish-gate pipeline, GEO/AEO extractors, `/llms.txt` & `/llms-full.txt` builders, headless docs navigation, static search engine, and optional runtime Blob projection (`@vercel/blob` and `@vercel/oidc` moved to optional peers).
- **`@archwayai/docs-ui@1.0.0`**: Scoped React 19 / Next 16 UI system for Docs, Help Centers, Changelogs, and Blogs with 8 built-in WCAG-verified themes (`neutral`, `archway`, `mono`, `console`, `paper`, `ink`, `plat`, `press`), `defineDsTheme()` custom theme contract, `DsDataTable`, search primitives, and standalone icon registry (inlined `categorySlug`, zero mandatory `cms-core` runtime dependency).
