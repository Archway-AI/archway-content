# @archwayai/docs-ui

Scoped **Apache-2.0** React 19 & Next.js 16 reading layouts, navigation, search primitives, and `DsDataTable` for documentation portals, help centers, changelogs, and blogs. Content loading, MDX rendering, fonts, authentication, and transports remain host-owned.

Ships compiled ESM, TypeScript declarations, and pure CSS without requiring `transpilePackages` or consumer Tailwind compilation.

## Install

```bash
pnpm add @archwayai/docs-ui lucide-react
# Optional peer when using DsSearchDialogBody search matching:
pnpm add @archwayai/cms-core
```

## Styles & Themes

Import the base stylesheet once and load one or more built-in themes:

```ts
import '@archwayai/docs-ui/styles.css'
import '@archwayai/docs-ui/themes/neutral.css'
```

Built-in themes (8): `neutral`, `archway`, `mono`, `console`, `paper`, `ink`, `plat`, and `press`. Required font variables for each theme are exported via `DS_THEME_FONTS` from `@archwayai/docs-ui/theme`.

### Custom Brand Themes

Define custom themes in your own host app via `defineDsTheme()` and scope CSS tokens under `[data-ds-root][data-ds-theme="your-theme"]`:

```ts
import { defineDsTheme } from '@archwayai/docs-ui/theme'

export const acmeTheme = defineDsTheme({
  name: 'acme',
  modes: ['light', 'dark'],
  fonts: ['geist-sans', 'geist-mono'],
  schemaVersion: 1,
})
```

## Key Exports

The root entry `@archwayai/docs-ui` re-exports all public components and is tree-shakeable (`sideEffects: ["**/*.css"]`). `DsSearchDialog` and `DsMobileNavDrawer` load on demand when opened or hovered/focused so initial page loads avoid eager Radix Dialog bundles. `DsFooter` also accepts an optional `prefetch` boolean forwarded to Next.js `<Link>`.

For explicit module boundaries without traversing the root barrel, import from a subpath:

- `@archwayai/docs-ui`: full public surface (`DocsReadingLayout`, `DsShell`, `DsSiteShell`, `DsThemeScope`, `DsScopeRoot`, `DsSidebarNav`, `DsToc`, `DsSearchProvider`, `DsSearchDialog`, `DsDataTable`, `DsProductHome`, `DsIntentRouter`, the help center blocks, `DsIcon`, and helpers)
- `@archwayai/docs-ui/shell`: `DsSiteShell`, `DsShell`, `DsHeader`, `DsFooter`, `DsTabs`, `DsScopeRoot`, `DsMobileNav`, `DsSearchProvider`, `DsSearchConfigProvider`, `DsSearchTrigger`, `prefetchDsSearchDialog`, `useDsSearch` (zero static Radix Dialog imports)
- `@archwayai/docs-ui/theme`: `DS_THEMES`, `DS_THEME_MODES`, `DS_THEME_LABELS`, `DS_THEME_FONTS`, `defineDsTheme`, `assertDsThemeFonts` (pure JS, no React runtime)
- `@archwayai/docs-ui/theme-provider`: `DsThemeProvider`, `useDsTheme`, `DsThemeScope`
- `@archwayai/docs-ui/portal`: `DsPortalContainerContext`, `DsScopePortalContext`, `createDsPortalContainerStore`, `useDsPortalContainerStore`, `useDsPortalContainer`, `useDsScopePortalContainer`, `useDsPortalScope`, `DsScopeRoot`
- `@archwayai/docs-ui/search-provider`: `DsSearchProvider`, `DsSearchConfigProvider`, `DsSearchTrigger`, `prefetchDsSearchDialog`, `useDsSearch`, `useSearchSignals`, `emitDsSearchSignal` (zero static `DsSearchDialog` or Radix Dialog imports; preferred for Next.js Turbopack layouts)
- `@archwayai/docs-ui/search`: full search surface including `DsSearchDialog`
- `@archwayai/docs-ui/search-body`: lazy-loaded search modal body (`DsSearchDialogBody`, uses optional peer `@archwayai/cms-core/search`)
- `@archwayai/docs-ui/navigation`: `DsSidebarNav`, `DsToc`, `DsBreadcrumb`, `DsTabs`, `DsMobileNav`
- `@archwayai/docs-ui/reading`: `DocsReadingLayout`, `DsPageHeader`, `DsRelated`, `DsPager`, `DsFeedback`, `DsChangeList`, `DsCardGrid` (`variant="card" | "hairline"`), `DsIntentRouter`
- `@archwayai/docs-ui/home`: `DsProductHome`, `DsHomeButton`, `DsHomeProofRow`, `DsHomeSection`
- `@archwayai/docs-ui/help`: white-label help center blocks `HelpHero`, `HelpSearchField` (inside `DsSearchProvider`), `HelpIntentRow`, `HelpCategoryGrid`, `HelpSection`, `HelpSupport` (`href` link and/or `onEscalate` callback, e.g. to open an in-app messenger); styled by `ds-help.css` in `styles.css`
- `@archwayai/docs-ui/data-table`: `DsDataTable`, `dsDataTableConfirmCopy`, `dsDataTablePageRange`
- `@archwayai/docs-ui/data-table-model`: pure table reducer and model helpers (no React runtime)
- `@archwayai/docs-ui/icons`: `DsIcon`, `DsIconTile`, `DsIconGallery`, `DsIconScale`, `DS_ICON_REGISTRY`, `DS_ICON_CONCEPTS`, `DS_ICON_SIZES`, `DS_ICON_GROUPS`, `DsBrandMark`
- `@archwayai/docs-ui/brand`: Archway Refined A mark and product letter glyphs (`ArchwayMark`, `ProductGlyph`, raw SVG paths; trademarks excluded per Apache-2.0 Section 6)
- `@archwayai/docs-ui/styles.css`, `@archwayai/docs-ui/themes/*.css`, `@archwayai/docs-ui/styles/ds-content-bridge.css`, `@archwayai/docs-ui/styles/ds-home.css`

> For authenticated multi-workspace admin app chrome (`AppShell`, collapsible rail, CSP-hashed pre-paint scripts, Decision Cards), use [`@archwayai/ui`](https://www.npmjs.com/package/@archwayai/ui).

## License

Apache-2.0. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
Per Apache-2.0 Section 6, the Archway mark and product glyphs in `@archwayai/docs-ui/brand` remain trademarks of Archway AI.
