# @archwayai/docs-ui

Scoped Apache-2.0 React 19 and Next.js 16 reading layouts, navigation, search primitives, help blocks, and data tables for documentation portals, help centers, changelogs, and blogs. Content loading, MDX rendering, fonts, authentication, and transports remain host-owned.

## Install

```bash
pnpm add @archwayai/docs-ui lucide-react
```

Install the optional `@archwayai/cms-core` peer dependency if you load `@archwayai/docs-ui/search-body` (`DsSearchDialogBody`). The package ships compiled ESM, TypeScript declarations, and plain CSS without requiring `transpilePackages` or consumer Tailwind compilation.

## Quick start

Import the base stylesheet and one theme stylesheet once, then wrap your reading layout in `DsThemeScope`:

```tsx
import '@archwayai/docs-ui/styles.css'
import '@archwayai/docs-ui/themes/neutral.css'
import { DsThemeScope } from '@archwayai/docs-ui/theme-provider'
import { DocsReadingLayout } from '@archwayai/docs-ui/reading'

export function DocsPage({ children }: { children: React.ReactNode }) {
  return (
    <DsThemeScope theme="neutral" mode="light" availableFonts={['geist-sans', 'geist-mono']}>
      <DocsReadingLayout title="Quick start" description="First page" renderer={children} />
    </DsThemeScope>
  )
}
```

## Built-in and custom themes

The package includes 8 built-in themes named `neutral`, `archway`, `paper`, `ink`, `mono`, `plat`, `press`, and `console`. Import matching theme CSS from `@archwayai/docs-ui/themes/<name>.css` and inspect required font variables through `DS_THEME_FONTS` from `@archwayai/docs-ui/theme`.

Define custom brand themes in your host app with `defineDsTheme()` and scope CSS tokens under `[data-ds-root][data-ds-theme="acme"]`:

```ts
import { defineDsTheme } from '@archwayai/docs-ui/theme'

export const acmeTheme = defineDsTheme({
  name: 'acme',
  modes: ['light', 'dark'],
  fonts: ['geist-sans', 'geist-mono'],
  schemaVersion: 1,
})
```

## Key entry points

The root entry `@archwayai/docs-ui` is tree-shakeable and loads `DsSearchDialog` and `DsMobileNavDrawer` on demand. Import explicit subpaths to keep module boundaries tight.

| Subpath | Exports |
| --- | --- |
| `@archwayai/docs-ui` | Full public component and helper surface. |
| `@archwayai/docs-ui/shell` | `DsSiteShell`, `DsShell`, `DsHeader`, `DsFooter`, `DsTabs`, `DsScopeRoot`, `DsMobileNav`, and search provider hooks without static Radix Dialog imports. |
| `@archwayai/docs-ui/theme` | `DS_THEMES`, `DS_THEME_MODES`, `DS_THEME_LABELS`, `DS_THEME_FONTS`, `isDsTheme`, `defineDsTheme`, and `assertDsThemeFonts`. |
| `@archwayai/docs-ui/theme-provider` | `DsThemeProvider`, `useDsTheme`, and `DsThemeScope`. |
| `@archwayai/docs-ui/portal` | `DsScopeRoot`, `DsPortalContainerContext`, `useDsPortalContainer`, and `useDsPortalScope`. |
| `@archwayai/docs-ui/search-provider` | `DsSearchProvider`, `DsSearchConfigProvider`, `DsSearchTrigger`, `prefetchDsSearchDialog`, `useDsSearch`, and `useSearchSignals`. |
| `@archwayai/docs-ui/search` | Full search surface including `DsSearchDialog`. |
| `@archwayai/docs-ui/search-body` | Lazy-loaded `DsSearchDialogBody` backed by optional `@archwayai/cms-core/search`. |
| `@archwayai/docs-ui/navigation` | `DsSidebarNav`, `DsToc`, `DsBreadcrumb`, `DsTabs`, and `DsMobileNav`. |
| `@archwayai/docs-ui/reading` | `DocsReadingLayout`, `DsPageHeader`, `DsRelated`, `DsPager`, `DsFeedback`, `DsChangeList`, `DsCardGrid`, and `DsIntentRouter`. |
| `@archwayai/docs-ui/home` | `DsProductHome`, `DsHomeButton`, `DsHomeProofRow`, and `DsHomeSection`. |
| `@archwayai/docs-ui/help` | `HelpHero`, `HelpSearchField`, `HelpIntentRow`, `HelpCategoryGrid`, `HelpSection`, and `HelpSupport`. |
| `@archwayai/docs-ui/data-table` | `DsDataTable`, `dsDataTableConfirmCopy`, and `dsDataTablePageRange`. |
| `@archwayai/docs-ui/data-table-model` | Pure table state reducer and model helpers with no React runtime. |
| `@archwayai/docs-ui/icons` | `DsIcon`, `DsIconTile`, `DsIconGallery`, `DsIconScale`, `DS_ICON_REGISTRY`, `DS_ICON_CONCEPTS`, and `DsBrandMark`. |
| `@archwayai/docs-ui/brand` | `ArchwayMark`, `ProductGlyph`, and `ARCHWAY_MARK_PATH`. |

For authenticated multi-workspace admin app chrome, use [`@archwayai/ui`](https://www.npmjs.com/package/@archwayai/ui).

## Links

- [Archway Content repository](https://github.com/Archway-AI/archway-content)
- [Package source](https://github.com/Archway-AI/archway-content/tree/main/packages/docs-ui)
- [Issue tracker](https://github.com/Archway-AI/archway-content/issues)

## License

Apache-2.0. See [LICENSE](https://github.com/Archway-AI/archway-content/blob/main/LICENSE) and [NOTICE](https://github.com/Archway-AI/archway-content/blob/main/NOTICE). Per Apache-2.0 Section 6, the Archway mark and product glyphs in `@archwayai/docs-ui/brand` remain trademarks of Archway AI.
