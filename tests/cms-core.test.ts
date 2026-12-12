import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  BUILTIN_CONTENT_TYPES,
  validateContentTypes,
  resolveContentType,
} from '../packages/cms-core/src/lib/content-types.ts'
import {
  buildNav,
  categorySlug,
  findCategorySlugClash,
  siblingsOf,
} from '../packages/cms-core/src/lib/docs-nav.ts'
import { buildIndex, countEligible, groupMatches, searchDocs } from '../packages/cms-core/src/lib/search.ts'
import { buildLlmsFull, buildLlmsIndex } from '../packages/cms-core/src/lib/llms.ts'
import { TREE_SOFT_WARN_ENTRIES, treeSizeWarning } from '../packages/cms-core/src/lib/content-tree.ts'
import { brokenInternalLinks, extractInternalLinks } from '../packages/cms-core/src/lib/content-lint.ts'
import { getStudioStatus } from '../packages/cms-core/src/lib/studio-status.ts'

describe('@archwayai/cms-core', () => {
  it('validates built-in and custom content types', () => {
    const validated = validateContentTypes([
      ...BUILTIN_CONTENT_TYPES,
      {
        name: 'docs',
        label: 'Docs',
        dir: 'docs',
        routeBase: '/docs',
        base: 'page',
      },
    ])
    assert.equal(resolveContentType(validated, 'posts')?.routeBase, '/blog')
    assert.equal(resolveContentType(validated, 'docs')?.dir, 'docs')
  })

  it('builds flat two-level docs navigation, siblings, and category slugs', () => {
    const groups = buildNav(
      [
        { slug: 'quickstart', title: 'Quickstart', section: 'Getting Started', order: 1 },
        { slug: 'install', title: 'Install', section: 'Getting Started', order: 2 },
        { slug: 'draft-doc', title: 'Draft', section: 'Getting Started', draft: true, order: 0 },
        { slug: 'api', title: 'API Reference', section: 'Reference', order: 10 },
      ],
      { routeBase: '/docs', groupBy: 'section', groupOrder: 'min-order' }
    )
    assert.equal(groups.length, 2)
    assert.equal(groups[0]?.label, 'Getting Started')
    assert.deepEqual(
      groups[0]?.items.map((i) => i.slug),
      ['quickstart', 'install']
    )
    assert.equal(categorySlug('Getting Started'), 'getting-started')
    assert.equal(findCategorySlugClash(groups), null)

    const { prev, next } = siblingsOf(groups, 'install')
    assert.equal(prev?.slug, 'quickstart')
    assert.equal(next?.slug, 'api')
  })

  it('builds static search index respecting draft & future-date gates', () => {
    const now = new Date('2026-12-11T12:00:00Z')
    const sources = {
      docs: [
        { slug: 'intro', title: 'Introduction', permalink: '/docs/intro', body: 'Open source content kit' },
        { slug: 'secret', title: 'Secret Draft', permalink: '/docs/secret', draft: true, body: 'Open source' },
        { slug: 'future', title: 'Future Release', permalink: '/docs/future', date: '2027-01-01', body: 'Open source' },
      ],
    }
    const config = { order: ['docs'] as const, labels: { docs: 'Documentation' }, now }
    const index = buildIndex(sources, config)
    assert.equal(index.length, 1)
    assert.equal(countEligible(sources, { order: ['docs'], now }), 1)

    const matches = searchDocs(index, 'open source')
    assert.equal(matches.length, 1)
    const grouped = groupMatches(matches, { order: ['docs'], labels: { docs: 'Documentation' } })
    assert.equal(grouped[0]?.groupLabel, 'Documentation')
  })

  it('generates /llms.txt and /llms-full.txt cleanly', () => {
    const docs = [
      {
        collection: 'docs',
        title: 'Quickstart',
        description: 'Get started in 2 minutes.',
        permalink: '/docs/quickstart',
        body: '# Quickstart\n\nInstall `@archwayai/cms-core`.',
      },
    ]
    const site = { name: 'Archway', description: 'Open-source Growth OS', url: 'https://archwayai.com' }
    const indexTxt = buildLlmsIndex(docs, site, {
      order: ['docs'],
      headings: { docs: 'Documentation' },
      twinHref: (p) => `/md${p}`,
    })
    assert.ok(indexTxt.includes('# Archway'))
    assert.ok(indexTxt.includes('## Documentation'))
    assert.ok(indexTxt.includes('/md/docs/quickstart'))

    const fullTxt = buildLlmsFull(docs, site)
    assert.ok(fullTxt.includes('Install `@archwayai/cms-core`'))
  })

  it('emits vendor-neutral tree truncation warning and lints broken internal links', () => {
    assert.equal(treeSizeWarning(TREE_SOFT_WARN_ENTRIES - 1), null)
    const warn = treeSizeWarning(TREE_SOFT_WARN_ENTRIES)
    assert.ok(warn && warn.includes('external search or index provider'))
    assert.equal(/https?:\/\//i.test(warn), false)

    const links = extractInternalLinks('Read [Intro](/blog/intro) and [Broken](/blog/missing).')
    assert.deepEqual(
      links.map((l) => l.slug),
      ['intro', 'missing']
    )

    const broken = brokenInternalLinks(
      'Read [Intro](/blog/intro) and [Missing](/blog/missing).',
      new Set(['post-1', 'intro'])
    )
    assert.deepEqual(broken, ['missing'])

    const now = new Date('2026-12-11T12:00:00Z')
    assert.equal(getStudioStatus({ draft: true, date: '2026-12-01' }, now), 'draft')
    assert.equal(getStudioStatus({ draft: false, date: '2027-01-01' }, now), 'scheduled')
    assert.equal(getStudioStatus({ draft: false, date: '2026-12-01' }, now), 'published')
  })

  it('keeps @vercel/blob and @vercel/oidc strictly optional peers (not hard runtime dependencies)', () => {
    const pkg = JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../packages/cms-core/package.json'), 'utf8')
    )
    assert.equal(pkg.dependencies['@vercel/blob'], undefined)
    assert.equal(pkg.dependencies['@vercel/oidc'], undefined)
    assert.equal(pkg.peerDependenciesMeta['@vercel/blob']?.optional, true)
    assert.equal(pkg.peerDependenciesMeta['@vercel/oidc']?.optional, true)
  })
})
