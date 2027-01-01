import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const PACKAGES = [
  { dir: 'packages/cms-core', name: '@archwayai/cms-core' },
  { dir: 'packages/docs-ui', name: '@archwayai/docs-ui' },
  { dir: 'packages/mdx-blocks', name: '@archwayai/mdx-blocks' },
  { dir: 'packages/cms-mcp', name: '@archwayai/cms-mcp' },
]

const FORBIDDEN_PATTERNS = [
  /@archway-ai\//,
  /npm\.pkg\.github\.com/i,
  /\/Users\/[a-zA-Z0-9._-]+/,
  /\/home\/[a-zA-Z0-9._-]+/,
  /Projects\/worktrees/i,
  /\b(CLAUDE\.md|AGENTS\.md)\b/,
  /docs\/superpowers|docs\/plans/i,
  /\bds-chrome\.css\b/,
  /\(owner note\)|DEC row \d+/i,
  /\b(ghp_|gho_|github_pat_|sk_live_)[A-Za-z0-9_]+/,
  /BEGIN [A-Z ]*PRIVATE KEY/,
]

const work = mkdtempSync(join(tmpdir(), 'archway-content-pack-check-'))

function walk(dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, acc)
    else acc.push(full)
  }
  return acc
}

try {
  const packed = []
  for (const pkg of PACKAGES) {
    const pkgDir = join(ROOT, pkg.dir)
    const out = execFileSync('pnpm', ['pack', '--pack-destination', work], {
      cwd: pkgDir,
      encoding: 'utf8',
    })
    const tgz = out
      .trim()
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.endsWith('.tgz'))
    assert.ok(tgz, `pnpm pack produced no tarball for ${pkg.name}: ${out}`)
    const tgzPath = tgz.startsWith('/') ? tgz : join(work, tgz)

    const extractDir = join(work, pkg.dir.replace('/', '-'))
    mkdirSync(extractDir, { recursive: true })
    execFileSync('tar', ['-xzf', tgzPath, '-C', extractDir])
    const pkgRoot = join(extractDir, 'package')
    const manifest = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'))
    assert.equal(manifest.name, pkg.name)
    assert.equal(manifest.license, 'Apache-2.0')
    assert.equal(manifest.publishConfig?.access, 'public')
    assert.equal(manifest.publishConfig?.registry, 'https://registry.npmjs.org')

    // Ensure workspace:* specifiers were rewritten on pack
    for (const [dep, spec] of Object.entries(manifest.dependencies ?? {})) {
      assert.equal(
        String(spec).startsWith('workspace:'),
        false,
        `${pkg.name} tarball still has unrewritten workspace specifier for ${dep}: ${spec}`
      )
    }

    // Verify bin targets exist, have shebang, and are executable when present
    if (manifest.bin && typeof manifest.bin === 'object') {
      for (const [binName, relTarget] of Object.entries(manifest.bin)) {
        const binPath = join(pkgRoot, String(relTarget))
        const mode = statSync(binPath).mode
        assert.ok(
          (mode & 0o111) !== 0,
          `${pkg.name} bin "${binName}" (${relTarget}) is not executable`
        )
        const firstLine = readFileSync(binPath, 'utf8').split('\n')[0]
        assert.equal(
          firstLine,
          '#!/usr/bin/env node',
          `${pkg.name} bin "${binName}" missing #!/usr/bin/env node shebang`
        )
      }
    }

    const files = walk(pkgRoot)
    const rels = files.map((f) => f.slice(pkgRoot.length + 1))
    assert.ok(rels.includes('LICENSE'), `${pkg.name} tarball missing LICENSE`)
    assert.ok(rels.includes('NOTICE'), `${pkg.name} tarball missing NOTICE`)
    assert.ok(rels.includes('README.md'), `${pkg.name} tarball missing README.md`)
    const readmeText = readFileSync(join(pkgRoot, 'README.md'), 'utf8')
    assert.ok(
      Buffer.byteLength(readmeText, 'utf8') > 500,
      `${pkg.name} tarball README.md must exceed 500 bytes`
    )
    assert.equal(
      manifest.readme,
      readmeText,
      `${pkg.name} packed package.json missing embedded readme for registry publish`
    )

    // Hygiene scan across every shipped file in the tarball
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      for (const re of FORBIDDEN_PATTERNS) {
        assert.equal(
          re.test(text),
          false,
          `Forbidden pattern ${re} leaked into ${pkg.name} tarball file ${file.slice(pkgRoot.length + 1)}`
        )
      }
    }

    packed.push({ ...pkg, tgzPath, pkgRoot, fileCount: files.length })
    console.log(
      `✔ ${pkg.name}@${manifest.version} (${files.length} files verified, 0 hygiene leaks)`
    )
  }

  // Consumer ESM runtime smoke & TypeScript declaration check
  const consumer = join(work, 'consumer')
  mkdirSync(join(consumer, 'node_modules', '@archwayai'), { recursive: true })
  for (const p of packed) {
    const sub = p.name.split('/')[1]
    execFileSync('cp', ['-R', p.pkgRoot, join(consumer, 'node_modules', '@archwayai', sub)])
  }

  // Link workspace dev/runtime deps so unpacked consumer resolves transitive deps offline
  for (const dep of [
    'react',
    'react-dom',
    'next',
    'lucide-react',
    'clsx',
    'tailwind-merge',
    'radix-ui',
    '@tanstack',
    '@types',
    'yaml',
    'unified',
    'remark-parse',
    'remark-gfm',
    'remark-mdx',
    'mdast-util-gfm',
    'mdast-util-mdx',
    'mdast-util-mdx-jsx',
    'mdast-util-to-markdown',
    'rehype-slug',
    'rehype-pretty-code',
    '@mdx-js',
  ]) {
    const candidates = [
      join(ROOT, 'node_modules', dep),
      join(ROOT, 'packages/cms-core/node_modules', dep),
      join(ROOT, 'packages/docs-ui/node_modules', dep),
      join(ROOT, 'packages/mdx-blocks/node_modules', dep),
      join(ROOT, 'packages/cms-mcp/node_modules', dep),
    ]
    const src = candidates.find((c) => {
      try {
        readdirSync(c)
        return true
      } catch {
        return false
      }
    })
    if (src) {
      const dest = join(consumer, 'node_modules', dep)
      mkdirSync(join(dest, '..'), { recursive: true })
      execFileSync('ln', ['-s', src, dest])
    }
  }

  writeFileSync(
    join(consumer, 'package.json'),
    JSON.stringify({ name: 'consumer-smoke', private: true, type: 'module' }, null, 2)
  )
  writeFileSync(
    join(consumer, 'smoke.mjs'),
    `import assert from 'node:assert/strict'
import { buildNav, categorySlug } from '@archwayai/cms-core/docs-nav'
import { buildIndex, searchDocs } from '@archwayai/cms-core/search'
import { buildLlmsIndex } from '@archwayai/cms-core/llms'
import { isContentId, generateContentId } from '@archwayai/cms-core/content-id'
import { validateReviewRejectionEvent } from '@archwayai/cms-core/review-rejection'
import { dateModifiedOf } from '@archwayai/cms-core/dates'
import { lastModifiedOf } from '@archwayai/cms-core/last-modified'
import { BASE_OWNED_FRONTMATTER_KEYS } from '@archwayai/cms-core/frontmatter-keys'
import { ContentApiError } from '@archwayai/cms-core/content-api-error'
import { buildGateDoc, gatePublish } from '@archwayai/cms-core/studio-publish'
import { BUILTIN_CONTENT_TYPES } from '@archwayai/cms-core/content-types'
import { DS_THEMES, defineDsTheme, isDsTheme } from '@archwayai/docs-ui/theme'
import { ARCHWAY_MARK_PATH } from '@archwayai/docs-ui/brand'
import { dsDataTablePageRange } from '@archwayai/docs-ui/data-table-model'
import {
  parseMdxToBlocks,
  blocksToMdx,
  validateMdx,
  vBlocksToPageAst,
  pageAstToVBlocks,
  editorialSectionSignifierAttributes,
  editorialBlockSignifierAttributes,
} from '@archwayai/mdx-blocks'
import {
  CmsMcpServer,
  buildContextFromEnv,
  buildEditorialComponentManifest,
  coerceSingleLevelJsonArgs,
  createCmsTools,
} from '@archwayai/cms-mcp'

const nav = buildNav(
  [{ slug: 'intro', title: 'Intro', section: 'Getting Started', order: 1 }],
  { routeBase: '/docs', groupBy: 'section' }
)
assert.equal(nav.length, 1)
assert.equal(categorySlug('Getting Started'), 'getting-started')

const idx = buildIndex(
  { docs: [{ slug: 'intro', title: 'Intro', permalink: '/docs/intro', body: 'Hello Archway' }] },
  { order: ['docs'], labels: { docs: 'Docs' } }
)
assert.equal(searchDocs(idx, 'archway').length, 1)

const llms = buildLlmsIndex(
  [{ collection: 'docs', title: 'Intro', description: 'Start here', permalink: '/docs/intro' }],
  { name: 'Acme', description: 'Acme documentation', url: 'https://example.com' },
  { order: ['docs'], headings: { docs: 'Docs' } }
)
assert.ok(llms.includes('# Acme'))

assert.equal(isContentId(generateContentId('docs', 'intro')), true)
assert.deepEqual(
  validateReviewRejectionEvent({
    runId: 'run-1',
    slug: 'intro',
    type: 'docs',
    reason: 'duplicate',
    at: '2026-12-12T12:00:00.000Z',
  }),
  []
)
assert.equal(dateModifiedOf('2026-01-15', '2026-03-01'), '2026-03-01')
assert.equal(lastModifiedOf('2026-03-01', undefined).lastModifiedSource, 'frontmatter')
assert.equal(BASE_OWNED_FRONTMATTER_KEYS.has('title'), true)
assert.equal(new ContentApiError('DOCUMENT_NOT_FOUND', 'missing').code, 'DOCUMENT_NOT_FOUND')
const legacyDetail = {
  collection: 'posts',
  slug: 'legacy-intro',
  title: 'Legacy Intro',
  description: 'A migrated post without a pinned contentId yet.',
  draft: true,
  permalink: '/blog/legacy-intro',
  date: '2026-01-15',
  storedDates: { date: '2026-01-15' },
  body: 'Hello legacy corpus.',
  author: 'Editorial Team',
  tags: ['guides'],
  fields: {},
}
assert.ok(buildGateDoc(legacyDetail, BUILTIN_CONTENT_TYPES).schemaIssues?.some((i) => i.path === 'contentId'))
assert.equal(
  buildGateDoc(legacyDetail, BUILTIN_CONTENT_TYPES, undefined, { requireContentId: false }).schemaIssues,
  undefined
)
assert.equal(
  gatePublish(legacyDetail, 'posts', [], undefined, undefined, BUILTIN_CONTENT_TYPES, undefined, undefined, {
    requireContentId: false,
  }).ok,
  true
)

assert.deepEqual([...DS_THEMES], ['neutral', 'archway', 'paper', 'ink', 'mono', 'plat', 'press', 'console'])
assert.equal(isDsTheme('mono'), true)
assert.equal(isDsTheme('unknown-brand'), false)
assert.equal(isDsTheme(''), false)
assert.equal(defineDsTheme({ name: 'custom', modes: ['light'], fonts: ['geist-sans'], schemaVersion: 1 }).name, 'custom')
assert.ok(ARCHWAY_MARK_PATH.length > 10)
assert.equal(dsDataTablePageRange({ pageIndex: 0, pageSize: 10, rowsOnPage: 10, totalRows: 25 }).visible, '1–10 of 25')

const mdx = '# Hello\\n\\n<Callout type="info" title="Tip">Works.</Callout>\\n\\n<CustomBox a={1} />\\n'
assert.equal(validateMdx(mdx).ok, true)
const blocks = parseMdxToBlocks(mdx)
assert.equal(blocks.some((b) => b.kind === 'callout'), true)
assert.equal(blocks.some((b) => b.kind === 'rawMdx' && b.text === '<CustomBox a={1} />'), true)
assert.equal(blocksToMdx(parseMdxToBlocks(blocksToMdx(blocks))), blocksToMdx(blocks))

const ast = vBlocksToPageAst(blocks, { pageKey: 'smoke_post', slug: '/blog/smoke', title: 'Hello' })
assert.equal(ast.schemaVersion, 'archway-page-block/1')
assert.equal(ast.pageKind, 'editorial')
assert.equal(blocksToMdx(pageAstToVBlocks(ast)), blocksToMdx(blocks))
assert.equal(editorialSectionSignifierAttributes(ast, ast.sections[0], 2)['data-archway-page-rev'], '2')
assert.equal(editorialBlockSignifierAttributes(ast.sections[0].blocks[0])['data-archway-component'], 'archway.mdx_heading@1')

const manifest = buildEditorialComponentManifest()
assert.equal(manifest.schemaVersion, 'archway-component-manifest/1')
assert.equal(coerceSingleLevelJsonArgs({ a: '{"x":1}' }, { properties: { a: { type: 'object' } } }).ok, true)

const tools = createCmsTools()
assert.equal(tools.size, 18)
const ctx = buildContextFromEnv({})
const server = new CmsMcpServer({ ctx })
const initReply = await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
assert.equal(initReply?.result?.serverInfo?.name, '@archwayai/cms-mcp')
console.log('✔ unpacked npm tarballs runtime smoke passed')
`
  )
  execFileSync(process.execPath, [join(consumer, 'smoke.mjs')], { stdio: 'inherit' })

  // Execute the unpacked CLI and MCP stdio binaries directly
  const cliBin = join(consumer, 'node_modules/@archwayai/cms-mcp/dist/cli-main.js')
  const mcpBin = join(consumer, 'node_modules/@archwayai/cms-mcp/dist/mcp-main.js')
  const cmsMcpPkg = JSON.parse(
    readFileSync(join(consumer, 'node_modules/@archwayai/cms-mcp/package.json'), 'utf8')
  )
  const cliVer = execFileSync(cliBin, ['--version'], { cwd: consumer, encoding: 'utf8' }).trim()
  assert.equal(cliVer, cmsMcpPkg.version)
  const mcpOut = execFileSync(mcpBin, [], {
    cwd: consumer,
    input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`,
    encoding: 'utf8',
  }).trim()
  assert.deepEqual(JSON.parse(mcpOut), { jsonrpc: '2.0', id: 1, result: {} })
  console.log('✔ unpacked @archwayai/cms-mcp CLI and MCP stdio binaries verified')

  writeFileSync(
    join(consumer, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          jsx: 'react-jsx',
        },
        include: ['types-check.tsx'],
      },
      null,
      2
    )
  )
  writeFileSync(
    join(consumer, 'types-check.tsx'),
    `import type { Post, Page } from '@archwayai/cms-core'
import { buildNav } from '@archwayai/cms-core/docs-nav'
import { searchDocs } from '@archwayai/cms-core/search'
import { isContentId, generateContentId } from '@archwayai/cms-core/content-id'
import { validateReviewRejectionEvent, type ReviewRejectionEvent } from '@archwayai/cms-core/review-rejection'
import { dateModifiedOf } from '@archwayai/cms-core/dates'
import { lastModifiedOf, type LastModified } from '@archwayai/cms-core/last-modified'
import { BASE_OWNED_FRONTMATTER_KEYS, topLevelFrontmatterKeyOf } from '@archwayai/cms-core/frontmatter-keys'
import { ContentApiError, mapContentApiErrorStatus } from '@archwayai/cms-core/content-api-error'
import { buildGateDoc, gatePublish, type GateDocOptions } from '@archwayai/cms-core/studio-publish'
import { DsThemeScope, DsDataTable, DocsReadingLayout } from '@archwayai/docs-ui'
import { DsSiteShell, DsShell, DsHeader, DsFooter } from '@archwayai/docs-ui/shell'
import { DS_THEMES, defineDsTheme } from '@archwayai/docs-ui/theme'
import { DsThemeProvider, useDsTheme } from '@archwayai/docs-ui/theme-provider'
import { DsPortalContainerContext, useDsPortalContainer, DsScopeRoot } from '@archwayai/docs-ui/portal'
import { DsSearchProvider, DsSearchTrigger, prefetchDsSearchDialog } from '@archwayai/docs-ui/search'
import {
  DsSearchConfigProvider as SearchConfigProviderSubpath,
  DsSearchProvider as SearchProviderOnlySubpath,
  DsSearchTrigger as SearchTriggerOnlySubpath,
} from '@archwayai/docs-ui/search-provider'
import { DsSidebarNav, DsToc, DsBreadcrumb, DsTabs, DsMobileNav } from '@archwayai/docs-ui/navigation'
import { DocsReadingLayout as ReadingLayoutSubpath, DsPageHeader, DsCardGrid } from '@archwayai/docs-ui/reading'
import { DsProductHome, DsHomeButton } from '@archwayai/docs-ui/home'
import { DsDataTable as DataTableSubpath, dsDataTablePageRange } from '@archwayai/docs-ui/data-table'
import { DsIcon, DS_ICON_CONCEPTS, DsBrandMark } from '@archwayai/docs-ui/icons'
import { ArchwayMark } from '@archwayai/docs-ui/brand'
import { parseMdxToBlocks, blocksToMdx, validateMdx, type VBlock } from '@archwayai/mdx-blocks'
import { CmsMcpServer, runCli, buildDecisionCard, type DecisionCard } from '@archwayai/cms-mcp'

export type Check = [
  Post,
  Page,
  typeof buildNav,
  typeof searchDocs,
  typeof isContentId,
  typeof generateContentId,
  typeof validateReviewRejectionEvent,
  ReviewRejectionEvent,
  typeof dateModifiedOf,
  typeof lastModifiedOf,
  LastModified,
  typeof BASE_OWNED_FRONTMATTER_KEYS,
  typeof topLevelFrontmatterKeyOf,
  typeof ContentApiError,
  typeof mapContentApiErrorStatus,
  typeof buildGateDoc,
  typeof gatePublish,
  GateDocOptions,
  typeof DsThemeScope,
  typeof DsDataTable,
  typeof DocsReadingLayout,
  typeof DsSiteShell,
  typeof DsShell,
  typeof DsHeader,
  typeof DsFooter,
  typeof DS_THEMES,
  typeof defineDsTheme,
  typeof DsThemeProvider,
  typeof useDsTheme,
  typeof DsPortalContainerContext,
  typeof useDsPortalContainer,
  typeof DsScopeRoot,
  typeof DsSearchProvider,
  typeof DsSearchTrigger,
  typeof prefetchDsSearchDialog,
  typeof SearchConfigProviderSubpath,
  typeof SearchProviderOnlySubpath,
  typeof SearchTriggerOnlySubpath,
  typeof DsSidebarNav,
  typeof DsToc,
  typeof DsBreadcrumb,
  typeof DsTabs,
  typeof DsMobileNav,
  typeof ReadingLayoutSubpath,
  typeof DsPageHeader,
  typeof DsCardGrid,
  typeof DsProductHome,
  typeof DsHomeButton,
  typeof DataTableSubpath,
  typeof dsDataTablePageRange,
  typeof DsIcon,
  typeof DS_ICON_CONCEPTS,
  typeof DsBrandMark,
  typeof ArchwayMark,
  typeof parseMdxToBlocks,
  typeof blocksToMdx,
  typeof validateMdx,
  VBlock,
  typeof CmsMcpServer,
  typeof runCli,
  typeof buildDecisionCard,
  DecisionCard,
]
`
  )
  execFileSync(join(ROOT, 'node_modules/.bin/tsc'), ['-p', join(consumer, 'tsconfig.json')], {
    stdio: 'inherit',
  })
  console.log('✔ unpacked npm tarballs TypeScript .d.ts consumer check passed')
} finally {
  rmSync(work, { recursive: true, force: true })
}
