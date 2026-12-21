import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { posix, join, resolve } from 'node:path'
import ts from 'typescript'
import {
  DS_THEMES,
  DS_THEME_FONTS,
  DS_THEME_LABELS,
  DS_THEME_MODES,
  assertDsThemeFonts,
  defineDsTheme,
  isDsTheme,
} from '../packages/docs-ui/dist/theme.js'
import {
  ARCHWAY_MARK_PATH,
  BRAND_BOX,
  PRODUCT_GLYPH_LETTERS,
  productGlyphVariant,
} from '../packages/docs-ui/dist/brand.js'
import {
  dsDataTableConfirmCopy,
  dsDataTablePageRange,
  dsDataTableReduce,
} from '../packages/docs-ui/dist/dsDataTableModel.js'

const DIST_DIR = resolve(import.meta.dirname, '../packages/docs-ui/dist')

describe('@archwayai/docs-ui', () => {
  it('ships exactly the 8 sanitized public built-in themes and validates custom themes', () => {
    assert.deepEqual(
      [...DS_THEMES],
      ['neutral', 'archway', 'paper', 'ink', 'mono', 'plat', 'press', 'console']
    )
    assert.equal(isDsTheme('mono'), true)
    assert.equal(DS_THEME_LABELS.mono, 'Mono')
    assert.deepEqual(DS_THEME_MODES.mono, ['light', 'dark'])
    assert.deepEqual(DS_THEME_FONTS.mono, ['geist-sans', 'geist-mono'])

    // Unknown or unregistered theme names are rejected by built-in type guards
    assert.equal(isDsTheme('unknown-brand'), false)
    assert.equal(isDsTheme('custom-theme'), false)
    assert.equal(isDsTheme(''), false)

    const custom = defineDsTheme({
      name: 'acme',
      modes: ['light', 'dark'],
      fonts: ['geist-sans', 'geist-mono'],
      schemaVersion: 1,
    })
    assert.equal(custom.name, 'acme')
    assert.doesNotThrow(() => assertDsThemeFonts(custom, ['geist-sans', 'geist-mono']))
    assert.throws(() => assertDsThemeFonts(custom, ['geist-sans']), /requires font variables/)
  })

  it('exports brand geometry and variant helper cleanly', () => {
    assert.equal(BRAND_BOX, 32)
    assert.ok(ARCHWAY_MARK_PATH.startsWith('M13 4'))
    assert.deepEqual([...PRODUCT_GLYPH_LETTERS], ['S', 'B', 'C', 'M', 'P', 'D'])
    assert.equal(productGlyphVariant(16), 'small')
    assert.equal(productGlyphVariant(24), 'detail')
  })

  it('drives pure DsDataTable state transitions, page ranges, and confirmation copy', () => {
    const initial = {
      sorting: [],
      search: '',
      filters: {},
      pageIndex: 0,
      selection: { row1: true },
      selectionCleared: false,
    }
    const searched = dsDataTableReduce(
      initial,
      { type: 'search', search: 'archway' },
      { server: true }
    )
    assert.equal(searched.state.search, 'archway')
    assert.equal(searched.state.selectionCleared, true)
    assert.equal(searched.effects[0]?.type, 'query')

    assert.equal(
      dsDataTablePageRange({ pageIndex: 0, pageSize: 20, rowsOnPage: 20, totalRows: 45 }).visible,
      '1–20 of 45'
    )
    assert.equal(
      dsDataTablePageRange({ pageIndex: 0, pageSize: 20, rowsOnPage: 0, totalRows: 0 }).visible,
      'No rows'
    )

    const copy = dsDataTableConfirmCopy('Remove', { noun: { one: 'member', other: 'members' } }, 2)
    assert.equal(copy.title, 'Remove 2 members?')
    assert.ok(copy.description.includes("You can't undo this."))
  })

  it('keeps icons.js free of @archwayai/cms-core runtime imports and preserves NODE_ENV in dist', () => {
    const iconsJs = readFileSync(resolve(DIST_DIR, 'icons.js'), 'utf8')
    assert.equal(iconsJs.includes('cms-core'), false)

    const dsIconJs = readFileSync(resolve(DIST_DIR, 'DsIcon.js'), 'utf8')
    assert.ok(
      dsIconJs.includes('process.env.NODE_ENV'),
      'DsIcon.js must leave process.env.NODE_ENV for the consumer bundler (esbuild platform: neutral)'
    )
    assert.equal(dsIconJs.includes('"development" === "development"'), false)
  })

  it('ships only the exact 8 built-in theme stylesheets and omits unexported app-shell artifacts', () => {
    for (const forbidden of [
      'DsAppShell.js',
      'DsShellMenus.js',
      'chrome.js',
      'chromeModel.js',
      'chromeTypes.js',
      'ds-chrome.css',
    ]) {
      assert.equal(
        existsSync(resolve(DIST_DIR, forbidden)),
        false,
        `unexpected dist file: ${forbidden}`
      )
    }
    const shippedThemes = readdirSync(resolve(DIST_DIR, 'themes'))
      .filter((file) => file.endsWith('.css'))
      .sort()
    assert.deepEqual(shippedThemes, [
      'archway.css',
      'console.css',
      'ink.css',
      'mono.css',
      'neutral.css',
      'paper.css',
      'plat.css',
      'press.css',
    ])
  })

  it('resolves every package.json subpath export to built dist artifacts', () => {
    const pkgRoot = resolve(DIST_DIR, '..')
    const manifest = JSON.parse(readFileSync(resolve(pkgRoot, 'package.json'), 'utf8')) as {
      exports: Record<string, string | { import?: string; types?: string }>
    }

    const expectedSubpaths = [
      '.',
      './shell',
      './theme',
      './theme-provider',
      './portal',
      './search',
      './search-provider',
      './search-body',
      './navigation',
      './reading',
      './home',
      './data-table',
      './data-table-model',
      './icons',
      './help',
      './brand',
    ]

    for (const subpath of expectedSubpaths) {
      const target = manifest.exports[subpath]
      assert.ok(target && typeof target === 'object', `missing object export for ${subpath}`)
      assert.ok(target.import, `missing import target for ${subpath}`)
      assert.ok(target.types, `missing types target for ${subpath}`)
      assert.equal(
        existsSync(resolve(pkgRoot, target.import)),
        true,
        `missing built ESM file for ${subpath}: ${target.import}`
      )
      assert.equal(
        existsSync(resolve(pkgRoot, target.types)),
        true,
        `missing built declaration file for ${subpath}: ${target.types}`
      )
    }
  })

  it('keeps DsMobileNav lazy-loaded, theme-wired, and free of static radix-ui imports, and forwards DsFooter prefetch', () => {
    const mobileNavJs = readFileSync(resolve(DIST_DIR, 'DsMobileNav.js'), 'utf8')
    assert.equal(
      mobileNavJs.includes('from "radix-ui"') || mobileNavJs.includes("from 'radix-ui'"),
      false
    )
    assert.ok(mobileNavJs.includes('import("./DsMobileNavDrawer.js")'))
    assert.ok(mobileNavJs.includes('hrefFor(tab.href)'))
    assert.ok(mobileNavJs.includes('onClickCapture'))
    assert.match(mobileNavJs, /const decorated = hrefFor\(href\)[\s\S]*router\.push\(decorated\)/)
    assert.equal(mobileNavJs.includes('useSearchParams'), false)
    assert.equal(mobileNavJs.includes('window.location'), false)

    const dataTableJs = readFileSync(resolve(DIST_DIR, 'DsDataTable.js'), 'utf8')
    assert.equal(/^const features = tableFeatures\(/m.test(dataTableJs), false)
    assert.ok(dataTableJs.includes('function getTableFeatures()'))

    const footerJs = readFileSync(resolve(DIST_DIR, 'DsFooter.js'), 'utf8')
    assert.ok(footerJs.includes('prefetch'))

    // Walk the static ESM AST graph from shell.js and search-provider.js to catch
    // single-line, multi-line, side-effect, and subpath imports of DsSearchDialog or radix-ui.
    const collectStaticSpecifiers = (fileName: string, src: string): string[] => {
      const sf = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
      const specs: string[] = []
      const visit = (node: ts.Node) => {
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          specs.push(node.moduleSpecifier.text)
        }
        ts.forEachChild(node, visit)
      }
      visit(sf)
      return specs
    }

    const isForbiddenStaticSpecifier = (fromRel: string, spec: string): boolean => {
      if (
        spec === 'radix-ui' ||
        spec.startsWith('radix-ui/') ||
        spec.startsWith('@radix-ui/') ||
        spec === '@archwayai/cms-core' ||
        spec.startsWith('@archwayai/cms-core/')
      ) {
        return true
      }
      if (spec.startsWith('./') || spec.startsWith('../')) {
        const target = posix.normalize(posix.join(posix.dirname(fromRel), spec))
        return target === 'DsSearchDialog.js' || target === 'DsSearchDialogBody.js'
      }
      return false
    }

    const checkNoStaticDialogOrRadix = (entryFile: string) => {
      const visited = new Set<string>()
      const queue = [entryFile]
      while (queue.length > 0) {
        const rel = queue.pop()!
        if (visited.has(rel)) continue
        visited.add(rel)
        const src = readFileSync(resolve(DIST_DIR, rel), 'utf8')
        for (const spec of collectStaticSpecifiers(rel, src)) {
          assert.equal(
            isForbiddenStaticSpecifier(rel, spec),
            false,
            `${entryFile} statically reaches forbidden module "${spec}" via ${rel}`
          )
          if (spec.startsWith('./') || spec.startsWith('../')) {
            const nextRel = posix.normalize(posix.join(posix.dirname(rel), spec))
            if (nextRel.endsWith('.js')) queue.push(nextRel)
          }
        }
      }
    }
    checkNoStaticDialogOrRadix('shell.js')
    checkNoStaticDialogOrRadix('search-provider.js')

    // DsSearchDialog must keep DsSearchDialogBody and @archwayai/cms-core dynamic (optional peer)
    // and avoid React.lazy/Suspense which triggers React 19's ~300ms fallback throttle on first open.
    const searchDialogJs = readFileSync(resolve(DIST_DIR, 'DsSearchDialog.js'), 'utf8')
    const searchDialogStaticSpecs = collectStaticSpecifiers('DsSearchDialog.js', searchDialogJs)
    assert.equal(
      searchDialogStaticSpecs.some(
        (spec) =>
          spec === './DsSearchDialogBody.js' ||
          spec === '@archwayai/cms-core' ||
          spec.startsWith('@archwayai/cms-core/')
      ),
      false,
      'DsSearchDialog.js must not statically import DsSearchDialogBody or @archwayai/cms-core'
    )
    assert.equal(
      /\bSuspense\b|\blazy\b/.test(searchDialogJs),
      false,
      'DsSearchDialog.js must load DsSearchDialogBody without React.lazy/Suspense'
    )

    const searchProviderJs = readFileSync(resolve(DIST_DIR, 'DsSearchProvider.js'), 'utf8')
    assert.ok(
      searchProviderJs.includes('ensureSearchDialogBodyLoaded'),
      'DsSearchProvider.js must preload DsSearchDialogBody in parallel with DsSearchDialog'
    )

    // Self-check: AST static-edge detector flags multi-line and side-effect static imports
    // while ignoring dynamic import() and type-stripped/commented text.
    const syntheticMultiLine = `
      import {
        DsSearchDialog,
      } from './DsSearchDialog.js'
      import 'radix-ui/internal'
    `
    assert.deepEqual(
      collectStaticSpecifiers('synthetic.js', syntheticMultiLine).filter((s) =>
        isForbiddenStaticSpecifier('synthetic.js', s)
      ),
      ['./DsSearchDialog.js', 'radix-ui/internal']
    )
    const syntheticDynamicOnly = `
      // import './DsSearchDialog.js'
      export const load = () => import('./DsSearchDialog.js')
    `
    assert.deepEqual(collectStaticSpecifiers('dynamic.js', syntheticDynamicOnly), [])
  })

  it('tree-shakes root and subpath bundles without leaking TanStack Table, eager Radix Dialog, or DsSearchDialog', async () => {
    const docsUiRequire = createRequire(resolve(DIST_DIR, '../package.json'))
    const esbuild = docsUiRequire('esbuild') as typeof import('esbuild')

    const external = [
      'react',
      'react-dom',
      'react/jsx-runtime',
      'next',
      'next/*',
      'lucide-react',
      '@archwayai/cms-core',
      '@archwayai/cms-core/*',
    ]

    async function bundleSyncClosure(code: string) {
      const result = await esbuild.build({
        stdin: { contents: code, resolveDir: DIST_DIR, loader: 'js' },
        bundle: true,
        splitting: true,
        format: 'esm',
        outdir: join(tmpdir(), 'archway-docs-ui-treeshake-test'),
        write: false,
        metafile: true,
        minify: true,
        treeShaking: true,
        external,
        define: { 'process.env.NODE_ENV': '"production"' },
      })

      const outputs = result.metafile!.outputs
      const entryKey = Object.keys(outputs).find((key) => key.endsWith('stdin.js'))
      assert.ok(entryKey, 'esbuild output missing stdin.js entry')

      const visited = new Set<string>()
      const stack = [entryKey]
      while (stack.length > 0) {
        const key = stack.pop()!
        if (visited.has(key)) continue
        visited.add(key)
        const out = outputs[key]
        if (!out) continue
        for (const imp of out.imports) {
          if (imp.kind === 'import-statement' && !imp.external && outputs[imp.path]) {
            stack.push(imp.path)
          }
        }
      }

      let syncBytes = 0
      const syncInputs = new Set<string>()
      for (const key of visited) {
        const out = outputs[key]
        if (!out) continue
        syncBytes += out.bytes
        for (const input of Object.keys(out.inputs)) syncInputs.add(input)
      }

      const allOutputInputs = new Set<string>()
      for (const out of Object.values(outputs)) {
        for (const input of Object.keys(out.inputs)) allOutputInputs.add(input)
      }

      return {
        syncBytes,
        totalChunks: result.outputFiles.length,
        syncInputs: [...syncInputs],
        allOutputInputs: [...allOutputInputs],
      }
    }

    const shellFromRoot = await bundleSyncClosure(
      `import { DsSiteShell, DsThemeProvider, DsHeader, DsFooter } from './index.js'; console.log(DsSiteShell, DsThemeProvider, DsHeader, DsFooter);`
    )
    assert.equal(
      shellFromRoot.syncInputs.some((i) => i.includes('@tanstack/react-table')),
      false
    )
    assert.equal(
      shellFromRoot.syncInputs.some((i) => i.includes('DsDataTable')),
      false
    )
    assert.equal(
      shellFromRoot.syncInputs.some((i) => i.includes('radix-ui')),
      false
    )
    assert.equal(
      shellFromRoot.syncInputs.some((i) => i.includes('DsSearchDialog')),
      false
    )
    assert.equal(
      shellFromRoot.syncInputs.some((i) => i.includes('DsMobileNavDrawer')),
      false
    )
    assert.equal(
      shellFromRoot.allOutputInputs.some((i) => i.includes('DsSearchDialog')),
      true
    )
    assert.equal(
      shellFromRoot.allOutputInputs.some((i) => i.includes('DsMobileNavDrawer')),
      true
    )

    const readingFromRoot = await bundleSyncClosure(
      `import { DocsReadingLayout } from './index.js'; console.log(DocsReadingLayout);`
    )
    assert.equal(
      readingFromRoot.syncInputs.some((i) => i.includes('@tanstack/react-table')),
      false
    )
    assert.equal(
      readingFromRoot.syncInputs.some((i) => i.includes('radix-ui')),
      false
    )
    assert.equal(
      readingFromRoot.syncInputs.some((i) => i.includes('tailwind-merge')),
      false
    )
    assert.ok(
      readingFromRoot.syncBytes < 15_000,
      `expected lightweight reading bundle, got ${readingFromRoot.syncBytes} B`
    )

    const themeSubpath = await bundleSyncClosure(
      `import { DsThemeProvider, useDsTheme } from './theme-provider.js'; console.log(DsThemeProvider, useDsTheme);`
    )
    assert.equal(themeSubpath.totalChunks, 1)
    assert.equal(
      themeSubpath.syncInputs.some((i) => i.includes('@tanstack/react-table')),
      false
    )
    assert.equal(
      themeSubpath.syncInputs.some((i) => i.includes('radix-ui')),
      false
    )
    assert.equal(
      themeSubpath.syncInputs.some((i) => i.includes('tailwind-merge')),
      false
    )
    assert.ok(
      themeSubpath.syncBytes < 3_000,
      `expected tiny theme-provider bundle, got ${themeSubpath.syncBytes} B`
    )

    const homeSubpath = await bundleSyncClosure(
      `import { DsProductHome } from './home.js'; console.log(DsProductHome);`
    )
    assert.equal(homeSubpath.totalChunks, 1)
    assert.equal(
      homeSubpath.syncInputs.some((i) => i.includes('radix-ui')),
      false
    )
    assert.equal(
      homeSubpath.syncInputs.some((i) => i.includes('tailwind-merge')),
      false
    )
    assert.ok(
      homeSubpath.syncBytes < 15_000,
      `expected lightweight home bundle, got ${homeSubpath.syncBytes} B`
    )
  })

  it('supports DsCardGrid hairline variant with matching CSS and TypeScript exports', async () => {
    const { DsCardGrid } = await import('../packages/docs-ui/dist/DsCardGrid.js')
    const sample = [
      { title: 'Connections', description: 'Event routing', href: '/docs/connections' },
    ]

    const cardEl = DsCardGrid({ items: sample, layout: 'grid', columns: 2 })
    assert.equal(cardEl.props['data-ds-card-layout'], 'grid')
    assert.equal(cardEl.props['data-ds-card-columns'], 2)
    assert.equal(cardEl.props['data-ds-card-variant'], undefined)

    const hairlineEl = DsCardGrid({
      items: sample,
      layout: 'grid',
      columns: 3,
      variant: 'hairline',
    })
    assert.equal(hairlineEl.props['data-ds-card-layout'], 'grid')
    assert.equal(hairlineEl.props['data-ds-card-columns'], 3)
    assert.equal(hairlineEl.props['data-ds-card-variant'], 'hairline')

    const dts = readFileSync(resolve(DIST_DIR, 'DsCardGrid.d.ts'), 'utf8')
    assert.match(dts, /export type DsCardVariant = 'card' \| 'hairline'/)
    assert.match(dts, /variant\?: DsCardVariant/)

    const layoutCss = readFileSync(resolve(DIST_DIR, 'ds-layout.css'), 'utf8')
    assert.ok(layoutCss.includes(".ds-cards[data-ds-card-variant='hairline']"))
    assert.ok(layoutCss.includes("data-ds-card-columns='2']"))
    assert.ok(layoutCss.includes("data-ds-card-columns='3']"))
  })

  it('keeps themes/archway.css synchronized with ds-themes.css and aligned with Obsidian Carbon dark tokens', () => {
    const archwayCss = readFileSync(resolve(DIST_DIR, 'themes/archway.css'), 'utf8')
    const themesCss = readFileSync(resolve(DIST_DIR, 'ds-themes.css'), 'utf8')
    assert.ok(
      themesCss.includes(archwayCss.trim()),
      'dist/ds-themes.css must contain a verbatim copy of dist/themes/archway.css'
    )

    const darkStart = archwayCss.indexOf("[data-ds-mode='dark'] [data-ds-theme='archway']")
    assert.ok(darkStart >= 0, 'missing dark Archway theme block')
    const darkBlock = archwayCss.slice(darkStart)

    for (const expected of [
      '--ds-background: #09090b;',
      '--ds-surface: #111114;',
      '--ds-surface-strong: #16161a;',
      '--ds-hover: #24242b;',
      '--ds-line: rgba(250, 250, 249, 0.12);',
      '--ds-line-strong: #70707a;',
      '--ds-foreground: #fafaf9;',
    ]) {
      assert.ok(darkBlock.includes(expected), `dark Archway theme missing ${expected}`)
    }

    for (const banned of ['#3f3f46', '#0c0a09', '#141210', '#1c1917', '#24211f', '#292524']) {
      assert.equal(
        darkBlock.toLowerCase().includes(banned),
        false,
        `dark Archway theme must not use banned color ${banned}`
      )
    }

    function luminance(hex: string): number {
      const value = parseInt(hex.slice(1), 16)
      const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) => {
        const srgb = channel / 255
        return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    function contrastRatio(a: string, b: string): number {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
      return (hi + 0.05) / (lo + 0.05)
    }

    const tokenValue = (name: string): string => {
      const match = darkBlock.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))
      assert.ok(match, `missing hex token ${name} in dark Archway theme`)
      return match[1]!
    }
    const grounds = [
      tokenValue('--ds-background'),
      tokenValue('--ds-surface'),
      tokenValue('--ds-surface-strong'),
      tokenValue('--ds-hover'),
    ]
    const floors: Record<string, number> = {
      '--ds-foreground': 7,
      '--ds-muted': 4.5,
      '--ds-dim': 3,
      '--ds-accent': 4.5,
      '--ds-line-strong': 3,
    }
    for (const ground of grounds) {
      for (const [token, floor] of Object.entries(floors)) {
        const ratio = contrastRatio(tokenValue(token), ground)
        assert.ok(
          ratio >= floor,
          `dark Archway ${token} on ${ground} measured ${ratio.toFixed(2)}, below ${floor}`
        )
      }
    }
  })
})
