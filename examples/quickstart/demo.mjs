import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createContentApiService } from '@archwayai/cms-core/content-api'
import { lintDraft } from '@archwayai/cms-core/content-lint'
import { validateContentTypes } from '@archwayai/cms-core/content-types'
import { buildNav, siblingsOf } from '@archwayai/cms-core/docs-nav'
import { buildLlmsIndex } from '@archwayai/cms-core/llms'
import { buildIndex, searchDocs } from '@archwayai/cms-core/search'
import { blocksToMdx, parseMdxToBlocks, validateMdx } from '@archwayai/mdx-blocks'

const ROOT = import.meta.dirname
const contentRoot = resolve(ROOT, 'content')
const rawTypes = JSON.parse(readFileSync(resolve(ROOT, 'content-types.json'), 'utf8'))
const contentTypes = validateContentTypes(rawTypes)

// 1. Read Git-native MDX collections via @archwayai/cms-core
const api = createContentApiService({
  provider: 'local',
  contentRoot,
  contentTypes,
})

const docs = await api.listDocuments('docs')
const posts = await api.listDocuments('posts')
const docDetails = (
  await Promise.all(docs.map((d) => api.getDocumentBySlug('docs', d.slug)))
).filter((d) => d !== null)
const postDetails = (
  await Promise.all(posts.map((p) => api.getDocumentBySlug('posts', p.slug)))
).filter((p) => p !== null)

// 2. Build flat two-level docs sidebar navigation + prev/next siblings
const nav = buildNav(
  docDetails.map((d) => ({
    slug: d.slug,
    title: d.title,
    section: typeof d.fields.section === 'string' ? d.fields.section : undefined,
    order: d.order,
    draft: d.draft,
  })),
  { routeBase: '/docs', groupBy: 'section', groupOrder: 'min-order' }
)
const siblings = siblingsOf(nav, 'getting-started')

// 3. Build static search index and run a query
const searchIndex = buildIndex(
  {
    docs: docDetails.map((d) => ({
      slug: d.slug,
      title: d.title,
      description: d.description,
      draft: d.draft,
      permalink: `/docs/${d.slug}`,
      body: d.body,
    })),
    posts: postDetails.map((p) => ({
      slug: p.slug,
      title: p.title,
      description: p.description,
      draft: p.draft,
      date: p.date,
      permalink: `/blog/${p.slug}`,
      body: p.body,
    })),
  },
  { order: ['docs', 'posts'], labels: { docs: 'Docs', posts: 'Blog' } }
)
const hits = searchDocs(searchIndex, 'Decision Cards')

// 4. Generate /llms.txt index
const llmsTxt = buildLlmsIndex(
  [
    ...docDetails.map((d) => ({
      title: d.title,
      description: d.description,
      permalink: `/docs/${d.slug}`,
      collection: 'docs',
      body: d.body,
    })),
    ...postDetails.map((p) => ({
      title: p.title,
      description: p.description,
      permalink: `/blog/${p.slug}`,
      date: p.date,
      collection: 'posts',
      body: p.body,
    })),
  ],
  {
    name: 'Archway Quickstart',
    description: 'Minimal Apache-2.0 Git-native MDX site',
    url: 'https://example.com',
  },
  { order: ['docs', 'posts'], headings: { docs: 'Documentation', posts: 'Blog' } }
)

// 5. Lint a post against published paths + lossless MDX block round-trip
const publishedPaths = new Set([
  ...docDetails.map((d) => `/docs/${d.slug}`),
  ...postDetails.map((p) => `/blog/${p.slug}`),
  '/about',
])
const helloPost = postDetails[0]
const lint = lintDraft({
  body: helloPost.body,
  frontmatter: {
    title: helloPost.title,
    description: helloPost.description,
    tags: helloPost.tags,
  },
  publishedSlugs: new Set(postDetails.map((p) => p.slug)),
  publishedPaths,
  documentRoutePrefixes: ['/docs', '/blog'],
})

const blocks = parseMdxToBlocks(helloPost.body)
const roundTripped = blocksToMdx(blocks)
const mdxCheck = validateMdx(roundTripped)

console.log(
  JSON.stringify(
    {
      collections: contentTypes.map((t) => t.name),
      navGroups: nav.map((g) => ({ label: g.label, items: g.items.map((i) => i.href) })),
      nextAfterGettingStarted: siblings.next?.href ?? null,
      searchHitsForDecisionCards: hits.map((h) => h.doc.url),
      llmsLineCount: llmsTxt.trim().split('\n').length,
      lintOk: lint.ok,
      mdxBlocksCount: blocks.length,
      mdxValid: mdxCheck.ok,
    },
    null,
    2
  )
)
