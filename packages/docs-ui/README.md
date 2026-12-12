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

- `@archwayai/docs-ui` — `DocsReadingLayout`, `DsShell`, `DsSiteShell`, `DsThemeScope`, `DsScopeRoot`, `DsSidebarNav`, `DsToc`, `DsSearchProvider`, `DsSearchDialog`, `DsDataTable`, `DsProductHome`, `DsIntentRouter`, `DsIcon`, and primitives
- `@archwayai/docs-ui/theme` — `DS_THEMES`, `DS_THEME_MODES`, `DS_THEME_LABELS`, `DS_THEME_FONTS`, `defineDsTheme`, `assertDsThemeFonts`
- `@archwayai/docs-ui/search-body` — lazy-loaded search modal body (`DsSearchDialogBody`, uses optional peer `@archwayai/cms-core/search`)
- `@archwayai/docs-ui/brand` — Archway Refined A mark and product letter glyphs (trademarks excluded per Apache-2.0 §6)
- `@archwayai/docs-ui/styles.css`, `@archwayai/docs-ui/themes/*.css`, `@archwayai/docs-ui/styles/ds-content-bridge.css`, `@archwayai/docs-ui/styles/ds-home.css`

> For authenticated multi-workspace admin app chrome (`AppShell`, collapsible rail, CSP-hashed pre-paint scripts, Decision Cards), use [`@archwayai/ui`](https://www.npmjs.com/package/@archwayai/ui).

## License

Apache-2.0. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
Per Apache-2.0 Section 6, the Archway mark and product glyphs in `@archwayai/docs-ui/brand` remain trademarks of Archway AI.
