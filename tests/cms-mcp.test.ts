import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, it } from 'node:test'
import {
  CmsMcpServer,
  buildContextFromEnv,
  createCmsTools,
  isToolResultFailure,
  loadContentTypesFromFile,
  runCli,
  type CmsToolContext,
} from '../packages/cms-mcp/src/index.ts'
import { BUILTIN_CONTENT_TYPES, validateContentTypes } from '../packages/cms-core/src/lib/content-types.ts'

function createFixtureWorkspace() {
  const root = mkdtempSync(join(tmpdir(), 'archway-cms-mcp-test-'))
  const contentRoot = join(root, 'content')
  mkdirSync(join(contentRoot, 'blog'), { recursive: true })
  mkdirSync(join(contentRoot, 'pages'), { recursive: true })
  mkdirSync(join(contentRoot, 'docs'), { recursive: true })

  writeFileSync(
    join(contentRoot, 'blog', 'published-guide.mdx'),
    `---
title: "Shipping Open Source Content"
description: "A practical guide to Git-native MDX pipelines with deterministic publish gates and answer-engine indexing."
date: "2026-12-01"
author: "Archway Team"
category: "engineering"
tags:
  - mdx
  - cms
  - open-source
draft: false
workflow:
  tool: "archway-cms-mcp"
  workflowId: "seed"
  runId: "run_seed_1"
  contentKey: "guide-published"
  ingestKey: "archway-cms-mcp:seed:run_seed_1"
  receivedAt: "2026-12-01T00:00:00.000Z"
---

# Shipping Open Source Content

Git-native MDX pipelines keep your editorial source of truth in version control.
`
  )

  writeFileSync(
    join(contentRoot, 'blog', 'scheduled-post.mdx'),
    `---
title: "Upcoming Launch Announcement"
description: "Details about the next release milestone scheduled for the start of the year with zero downtime migration steps."
date: "2027-01-15"
author: "Archway Team"
category: "product"
tags:
  - release
  - roadmap
  - announcement
draft: false
---

Scheduled launch details.
`
  )

  writeFileSync(
    join(contentRoot, 'blog', 'work-in-progress.mdx'),
    `---
title: "Draft Architecture Notes"
description: "Early draft notes covering lossless block round-tripping and agent approval cards."
date: "2026-12-10"
author: "Archway Team"
category: "guides"
tags:
  - drafts
  - architecture
  - mcp
draft: true
workflow:
  tool: "archway-cms-mcp"
  workflowId: "mcp-draft"
  runId: "run_draft_1"
  contentKey: "draft-arch-notes"
  agent: "content-agent"
  ingestKey: "archway-cms-mcp:mcp-draft:run_draft_1"
  receivedAt: "2026-12-10T00:00:00.000Z"
---

Initial draft body for testing updates.
`
  )

  writeFileSync(
    join(contentRoot, 'pages', 'about.mdx'),
    `---
title: "About Archway"
description: "Modular Apache-2.0 building blocks for modern content sites."
draft: false
navLabel: "About"
showInNavigation: true
order: 1
---

We build open-source tools.
`
  )

  writeFileSync(
    join(contentRoot, 'docs', 'quickstart.mdx'),
    `---
title: "Quickstart"
description: "Install and verify the content core in under two minutes."
draft: false
section: "Getting Started"
order: 1
---

Install \`@archwayai/cms-core\` and run \`pnpm verify\`.
`
  )

  writeFileSync(
    join(contentRoot, 'docs', 'api-reference.mdx'),
    `---
title: "API Reference"
description: "Complete reference for headless content primitives and MCP tools."
draft: false
section: "Reference"
order: 10
---

All subpaths export strict TypeScript declarations.
`
  )

  const typesFile = join(root, 'content-types.json')
  writeFileSync(
    typesFile,
    JSON.stringify(
      [
        ...BUILTIN_CONTENT_TYPES,
        {
          name: 'docs',
          label: 'Documentation',
          dir: 'docs',
          routeBase: '/docs',
          base: 'page',
          surfaces: { sitemap: true, llms: true },
          studio: { groupBy: 'section' },
        },
      ],
      null,
      2
    )
  )

  const fixedNow = () => new Date('2026-12-11T12:00:00.000Z')
  const makeCtx = (allowWrites = false): CmsToolContext => ({
    contentRoot,
    provider: 'local',
    contentTypes: loadContentTypesFromFile(typesFile),
    allowWrites,
    env: allowWrites ? { CMS_MCP_ALLOW_WRITES: '1' } : {},
    now: fixedNow,
  })

  return {
    root,
    contentRoot,
    typesFile,
    fixedNow,
    makeCtx,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

describe('@archwayai/cms-mcp', () => {
  it('supports all 9 read-only inspection, search, nav, llms, lint, and block tools', async () => {
    const fx = createFixtureWorkspace()
    try {
      const ctx = fx.makeCtx(false)
      const tools = createCmsTools()
      assert.equal(tools.size, 11)

      const run = async (name: string, args: Record<string, unknown>) => {
        const tool = tools.get(name)!
        const parsed = tool.validate(args)
        assert.equal(parsed.ok, true, `validation failed for ${name}: ${JSON.stringify(parsed)}`)
        return tool.execute((parsed as { ok: true; data: any }).data, ctx) as Promise<any>
      }

      // 1. list types
      const typesRes = await run('cms_list_types', {})
      assert.deepEqual(
        typesRes.contentTypes.map((t: any) => t.name),
        ['posts', 'pages', 'docs']
      )

      // 2. list documents with status & query filter
      const allPosts = await run('cms_list_documents', { collection: 'posts' })
      assert.equal(allPosts.total, 3)
      const draftsOnly = await run('cms_list_documents', { collection: 'posts', status: 'draft' })
      assert.equal(draftsOnly.total, 1)
      assert.equal(draftsOnly.documents[0].slug, 'work-in-progress')

      // 3. get document by slug, by contentKey, and not_found
      const bySlug = await run('cms_get_document', { collection: 'posts', slug: 'published-guide' })
      assert.equal(bySlug.status, 'published')
      assert.equal(bySlug.document.author, 'Archway Team')
      const byKey = await run('cms_get_document', { collection: 'posts', contentKey: 'draft-arch-notes' })
      assert.equal(byKey.status, 'draft')
      assert.equal(byKey.document.slug, 'work-in-progress')
      const missing = await run('cms_get_document', { collection: 'posts', slug: 'does-not-exist' })
      assert.equal(missing.status, 'not_found')
      assert.equal(isToolResultFailure(missing), true)

      // 4. search (published-only default vs includeDrafts)
      const pubSearch = await run('cms_search', { query: 'lossless block' })
      assert.equal(pubSearch.totalMatches, 0)
      const draftSearch = await run('cms_search', { query: 'lossless block', includeDrafts: true })
      assert.equal(draftSearch.totalMatches, 1)
      assert.equal(draftSearch.groups[0].matches[0].draft, true)
      assert.equal(draftSearch.groups[0].matches[0].status, 'draft')

      // 5. build docs nav
      const navRes = await run('cms_build_docs_nav', {
        collection: 'docs',
        groupOrder: 'min-order',
      })
      assert.equal(navRes.clash, null)
      assert.equal(navRes.totalItems, 2)
      assert.deepEqual(
        navRes.groups.map((g: any) => g.label),
        ['Getting Started', 'Reference']
      )
      assert.equal(navRes.groups[0].items[0].href, '/docs/quickstart')

      // 6. build llms.txt + llms-full.txt
      const llmsRes = await run('cms_build_llms_txt', {
        site: { name: 'Archway', description: 'Open-source Growth OS', url: 'https://archwayai.com/' },
        twinPrefix: '/md',
        includeFull: true,
      })
      // Excludes draft and future-dated scheduled post, includes published-guide + 2 docs
      assert.equal(llmsRes.documentCount, 3)
      assert.ok(llmsRes.llmsTxt.includes('# Archway'))
      assert.ok(llmsRes.llmsTxt.includes('https://archwayai.com/md/docs/quickstart'))
      assert.ok(!llmsRes.llmsTxt.includes('work-in-progress'))
      assert.ok(!llmsRes.llmsTxt.includes('scheduled-post'))
      assert.ok(llmsRes.llmsFullTxt.includes('Git-native MDX pipelines'))

      // 7. lint draft (broken link + scheduled link + over-long description + missing hero alt + slop)
      const lintBad = await run('cms_lint_draft', {
        collection: 'posts',
        title: 'Shipping Open Source Content',
        description: 'x'.repeat(165),
        body: 'See [broken](/blog/nope) and [future](/blog/scheduled-post). We will supercharge and elevate your stack.',
        heroImage: 'https://example.com/hero.png',
      })
      assert.equal(lintBad.ok, false)
      assert.equal(isToolResultFailure(lintBad), true)
      const codes = new Set(lintBad.findings.map((f: any) => f.code))
      assert.ok(codes.has('broken-link'))
      assert.ok(codes.has('links-scheduled'))
      assert.ok(codes.has('description-too-long-for-schema'))
      assert.ok(codes.has('hero-alt-missing'))
      assert.ok(codes.has('slop-filler-verb'))

      // 8 & 9. parse & serialize MDX blocks
      const parsed = await run('cms_parse_mdx_blocks', {
        mdx: '# Heading\n\n<Callout type="info" title="Hi">Hello **world**.</Callout>\n\n<CustomWidget x={1} />\n',
      })
      assert.equal(parsed.ok, true)
      assert.equal(parsed.blockCount, 3)
      assert.equal(parsed.rawMdxCount, 1)
      const serialized = await run('cms_serialize_mdx_blocks', { blocks: parsed.blocks })
      assert.equal(serialized.ok, true)
      assert.ok(serialized.mdx.includes('<CustomWidget x={1} />'))

      const invalidBlocks = await run('cms_parse_mdx_blocks', { mdx: '<Unclosed>' })
      assert.equal(invalidBlocks.ok, false)
      assert.equal(isToolResultFailure(invalidBlocks), true)
    } finally {
      fx.cleanup()
    }
  })

  it('enforces draft-only invariant, two-key Decision Card gate, and published-document refusal', async () => {
    const fx = createFixtureWorkspace()
    try {
      const tools = createCmsTools()
      const createTool = tools.get('cms_create_draft')!
      const updateTool = tools.get('cms_update_draft')!

      // 1. Passing draft: false is rejected at validation with a clear security message
      const draftAttempt = createTool.validate({
        collection: 'posts',
        contentKey: 'new-post',
        title: 'New Post',
        description: 'A clean description between 120 and 160 characters for our open-source content pipeline test.',
        body: '# Hello\n\nValid body.',
        author: 'Jane',
        draft: false,
      })
      assert.equal(draftAttempt.ok, false)
      assert.ok(
        !draftAttempt.ok && draftAttempt.issues.some((i) => i.includes('draft: agents cannot set draft'))
      )

      // 2. Hero without alt is rejected at validation
      const heroNoAlt = createTool.validate({
        collection: 'posts',
        contentKey: 'new-post',
        title: 'New Post',
        description: 'Valid description.',
        body: '# Hello',
        author: 'Jane',
        hero: { src: 'https://example.com/a.png' },
      })
      assert.equal(heroNoAlt.ok, false)
      assert.ok(!heroNoAlt.ok && heroNoAlt.issues.some((i) => i.includes('hero.alt')))

      const validCreateArgs = {
        collection: 'posts',
        contentKey: 'agent-draft-1',
        title: 'Agent-First Editorial Workflows',
        description:
          'How human-in-the-loop Decision Cards let teams review agent drafts without risking accidental publishes.',
        body: '# Agent-First Editorial Workflows\n\nRead our [guide](/blog/published-guide) for details.\n',
        author: 'Archway Team',
        tags: ['agents', 'editorial', 'cms'],
        runId: 'run_test_1',
      }
      const checked = createTool.validate(validCreateArgs)
      assert.equal(checked.ok, true)

      // 3. Without confirm=true -> returns proposal Decision Card with ZERO disk writes
      const proposal = (await createTool.execute(
        (checked as { ok: true; data: any }).data,
        fx.makeCtx(false)
      )) as any
      assert.equal(proposal.status, 'proposal_required')
      assert.equal(isToolResultFailure(proposal), false)
      assert.equal(proposal.decision_card.category, 'content')
      assert.equal(proposal.decision_card.impact.draft, true)
      assert.equal(proposal.decision_card.impact.publish, false)
      assert.equal(proposal.decision_card.preview.mdx_valid, true)

      const reader = tools.get('cms_get_document')!
      const notYet = (await reader.execute(
        { collection: 'posts', contentKey: 'agent-draft-1' },
        fx.makeCtx(false)
      )) as any
      assert.equal(notYet.status, 'not_found')

      // 4. With confirm=true but allowWrites=false -> writes_disabled (isError: true) and ZERO writes
      const withConfirm = createTool.validate({ ...validCreateArgs, confirm: true })
      assert.equal(withConfirm.ok, true)
      const disabled = (await createTool.execute(
        (withConfirm as { ok: true; data: any }).data,
        fx.makeCtx(false)
      )) as any
      assert.equal(disabled.status, 'writes_disabled')
      assert.equal(isToolResultFailure(disabled), true)

      // 5. With BOTH confirm=true AND allowWrites=true -> writes file with draft: true!
      const written = (await createTool.execute(
        (withConfirm as { ok: true; data: any }).data,
        fx.makeCtx(true)
      )) as any
      assert.equal(written.status, 'written')
      assert.equal(written.action, 'created')
      assert.equal(written.draft, true)
      assert.equal(written.slug, 'agent-first-editorial-workflows')

      const onDisk = readFileSync(
        join(fx.contentRoot, 'blog', 'agent-first-editorial-workflows.mdx'),
        'utf8'
      )
      assert.match(onDisk, /^draft:\s*true$/m)

      // 6. Update existing draft: preserves untouched fields and keeps draft: true
      const updateValid = updateTool.validate({
        collection: 'posts',
        contentKey: 'agent-draft-1',
        body: '# Updated Heading\n\nRefined draft body.',
        confirm: true,
      })
      assert.equal(updateValid.ok, true)
      const updated = (await updateTool.execute(
        (updateValid as { ok: true; data: any }).data,
        fx.makeCtx(true)
      )) as any
      assert.equal(updated.status, 'written')
      assert.equal(updated.action, 'updated')
      assert.equal(updated.draft, true)

      const fetched = (await reader.execute(
        { collection: 'posts', contentKey: 'agent-draft-1' },
        fx.makeCtx(true)
      )) as any
      assert.equal(fetched.document.title, 'Agent-First Editorial Workflows')
      assert.equal(fetched.document.draft, true)
      assert.ok(fetched.document.body.includes('Refined draft body.'))

      // 7. Refuses updating an already-published document BEFORE issuing a Decision Card
      const pubUpdate = updateTool.validate({
        collection: 'posts',
        contentKey: 'guide-published',
        body: 'Attempted overwrite of published doc.',
      })
      assert.equal(pubUpdate.ok, true)
      const conflict = (await updateTool.execute(
        (pubUpdate as { ok: true; data: any }).data,
        fx.makeCtx(true)
      )) as any
      assert.equal(conflict.status, 'published_conflict')
      assert.equal(isToolResultFailure(conflict), true)

      // 8. Refuses invalid MDX syntax BEFORE issuing a Decision Card
      const badMdx = createTool.validate({
        ...validCreateArgs,
        contentKey: 'bad-mdx-draft',
        body: '<Callout>Broken JSX without closing tag',
      })
      assert.equal(badMdx.ok, true)
      const mdxRes = (await createTool.execute(
        (badMdx as { ok: true; data: any }).data,
        fx.makeCtx(true)
      )) as any
      assert.equal(mdxRes.status, 'invalid_mdx')
      assert.equal(isToolResultFailure(mdxRes), true)
    } finally {
      fx.cleanup()
    }
  })

  it('refuses GitHub writes targeting the repository deploy branch', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/repos/acme/site')) {
        return new Response(JSON.stringify({ default_branch: 'main' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      throw new Error(`Unexpected GitHub call: ${url}`)
    }

    const ctx: CmsToolContext = {
      contentRoot: '/unused',
      provider: 'github',
      contentTypes: validateContentTypes(BUILTIN_CONTENT_TYPES),
      allowWrites: true,
      env: { CMS_MCP_ALLOW_WRITES: '1' },
      fetchImpl,
      github: {
        repo: 'acme/site',
        token: 'test_github_token',
        branch: 'main',
        basePath: 'content',
        apiBaseUrl: 'https://api.github.com',
        mode: 'direct',
        branchPrefix: 'content',
        deployBranch: '',
      },
    }

    const server = new CmsMcpServer({ ctx })
    const reply = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 99,
      method: 'tools/call',
      params: {
        name: 'cms_create_draft',
        arguments: {
          collection: 'posts',
          contentKey: 'deploy-test',
          title: 'Deploy Branch Refusal Test',
          description: 'Must never write to the deploy branch.',
          body: '# Hello',
          author: 'Archway',
          confirm: true,
        },
      },
    })) as any

    assert.equal(reply.result.isError, true)
    const parsed = JSON.parse(reply.result.content[0].text)
    assert.match(parsed.error, /must not equal the deploy branch/i)
    assert.equal(parsed.code, 'UNSUPPORTED_CONFIGURATION')
  })

  it('rejects visibility:"internal" content types fail-closed from types file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'archway-cms-types-test-'))
    try {
      const badFile = join(dir, 'types.json')
      writeFileSync(
        badFile,
        JSON.stringify([
          ...BUILTIN_CONTENT_TYPES,
          {
            name: 'runbooks',
            label: 'Runbooks',
            dir: 'runbooks',
            routeBase: '/runbooks',
            base: 'page',
            visibility: 'internal',
          },
        ])
      )
      assert.throws(() => loadContentTypesFromFile(badFile), /visibility:"internal"/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('speaks strict JSON-RPC 2.0 MCP over stdio (initialize, notifications, tools, resources, errors)', async () => {
    const fx = createFixtureWorkspace()
    try {
      const server = new CmsMcpServer({ ctx: fx.makeCtx(false) })
      const input = new PassThrough()
      const output = new PassThrough()
      const chunks: string[] = []
      output.on('data', (c) => chunks.push(String(c)))

      const done = server.serveStdio(input, output)
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })}\n`)
      // Valid notification — must emit NO response
      input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })}\n`)
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' })}\n`)
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'resources/list' })}\n`)
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri: 'archway://cms/components' } })}\n`)
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'cms_list_types', arguments: {} } })}\n`)
      // Malformed ID-less request must return -32600 (NOT be dropped as notification)
      input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 123 })}\n`)
      // Invalid JSON must return -32700
      input.write('{bad-json\n')
      // Unknown method must return -32601
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'unknown/method' })}\n`)
      input.end()
      await done

      const replies = chunks
        .join('')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))

      assert.equal(replies.length, 9)
      assert.equal(replies[0].id, 1)
      assert.equal(replies[0].result.protocolVersion, '2025-03-26')
      assert.equal(replies[0].result.serverInfo.name, '@archwayai/cms-mcp')
      assert.deepEqual(replies[1], { jsonrpc: '2.0', id: 2, result: {} })
      assert.equal(replies[2].result.tools.length, 11)
      assert.equal(replies[3].result.resources.length, 2)
      assert.ok(JSON.parse(replies[4].result.contents[0].text).some((c: any) => c.name === 'Callout'))
      assert.equal(replies[5].result.structuredContent.contentTypes.length, 3)
      assert.equal(replies[6].error.code, -32600)
      assert.equal(replies[7].error.code, -32700)
      assert.equal(replies[8].error.code, -32601)
    } finally {
      fx.cleanup()
    }
  })

  it('runs archway-cms CLI subcommands with consistent JSON output and exit codes', async () => {
    const fx = createFixtureWorkspace()
    try {
      const execCli = async (argv: string[], env: Record<string, string | undefined> = {}) => {
        const stdout = new PassThrough()
        const stderr = new PassThrough()
        const outChunks: string[] = []
        const errChunks: string[] = []
        stdout.on('data', (c) => outChunks.push(String(c)))
        stderr.on('data', (c) => errChunks.push(String(c)))
        const code = await runCli(argv, {
          stdin: new PassThrough(),
          stdout,
          stderr,
          env,
          cwd: fx.root,
          now: fx.fixedNow,
        })
        return { code, stdout: outChunks.join(''), stderr: errChunks.join('') }
      }

      const ver = await execCli(['--version'])
      assert.equal(ver.code, 0)
      assert.equal(ver.stdout.trim(), '1.0.2')

      const types = await execCli([
        'types',
        '--content-root',
        fx.contentRoot,
        '--types-file',
        fx.typesFile,
      ])
      assert.equal(types.code, 0)
      assert.equal(JSON.parse(types.stdout).contentTypes.length, 3)

      const lintFail = await execCli([
        'lint',
        '--content-root',
        fx.contentRoot,
        '--title',
        'Test',
        '--description',
        'Short',
        '--body',
        'Broken link [here](/blog/missing-post).',
      ])
      assert.equal(lintFail.code, 1)
      assert.equal(JSON.parse(lintFail.stdout).ok, false)

      const blocks = await execCli([
        'blocks',
        'parse',
        '--mdx',
        '# Hello\n\nParagraph.\n',
      ])
      assert.equal(blocks.code, 0)
      assert.equal(JSON.parse(blocks.stdout).blockCount, 2)

      // Draft create via CLI: proposal -> exit 0; --confirm without env -> exit 1; --confirm + env -> exit 0
      const draftPayload = JSON.stringify({
        collection: 'posts',
        contentKey: 'cli-draft-1',
        title: 'CLI Created Draft',
        description:
          'Testing end-to-end CLI draft creation with two-key Decision Card verification.',
        body: '# CLI Created Draft\n\nBody text.',
        author: 'CLI Tester',
      })

      const prop = await execCli([
        'draft',
        'create',
        '--content-root',
        fx.contentRoot,
        '--input-json',
        draftPayload,
      ])
      assert.equal(prop.code, 0)
      assert.equal(JSON.parse(prop.stdout).status, 'proposal_required')

      const blocked = await execCli([
        'draft',
        'create',
        '--content-root',
        fx.contentRoot,
        '--input-json',
        draftPayload,
        '--confirm',
      ])
      assert.equal(blocked.code, 1)
      assert.equal(JSON.parse(blocked.stdout).status, 'writes_disabled')

      const created = await execCli(
        [
          'draft',
          'create',
          '--content-root',
          fx.contentRoot,
          '--input-json',
          draftPayload,
          '--confirm',
        ],
        { CMS_MCP_ALLOW_WRITES: '1' }
      )
      assert.equal(created.code, 0)
      const createdJson = JSON.parse(created.stdout)
      assert.equal(createdJson.status, 'written')
      assert.equal(createdJson.draft, true)

      // Context helper defaults
      const defaultCtx = buildContextFromEnv({}, { cwd: fx.root })
      assert.equal(defaultCtx.provider, 'local')
      assert.equal(defaultCtx.allowWrites, false)
    } finally {
      fx.cleanup()
    }
  })

  it('handles --no-corpus lint without false broken-link errors, paired empty destinations, merged hero.alt enforcement, and custom-env GitHub config', async () => {
    const fx = createFixtureWorkspace()
    try {
      const tools = createCmsTools()

      // 1. checkCorpus: false must NOT report /blog/* links as broken
      const lintTool = tools.get('cms_lint_draft')!
      const lintChecked = lintTool.validate({
        collection: 'posts',
        title: 'Offline Lint Check',
        description:
          'A clean description between 120 and 160 characters verifying that disabling corpus checks does not flag internal links as broken.',
        body: 'Read [any post](/blog/not-in-empty-set) for details.',
        checkCorpus: false,
      })
      assert.equal(lintChecked.ok, true)
      const lintRes = (await lintTool.execute(
        (lintChecked as { ok: true; data: any }).data,
        fx.makeCtx(false)
      )) as any
      assert.equal(lintRes.ok, true)
      assert.equal(
        lintRes.findings.some((f: any) => f.code === 'broken-link'),
        false
      )

      // 2. Parse -> serialize interoperability for empty link, image, linked-image, and video destinations
      const parseTool = tools.get('cms_parse_mdx_blocks')!
      const serTool = tools.get('cms_serialize_mdx_blocks')!
      for (const sample of [
        '[text]()\n',
        '![alt]()\n',
        '[![alt](https://example.com/a.png)]()\n',
        '<VideoEmbed />\n',
      ]) {
        const parsed = (await parseTool.execute({ mdx: sample }, fx.makeCtx(false))) as any
        assert.equal(parsed.ok, true)
        const validSer = serTool.validate({ blocks: parsed.blocks })
        assert.equal(
          validSer.ok,
          true,
          `cms_serialize_mdx_blocks rejected parsed blocks for ${JSON.stringify(sample)}: ${JSON.stringify(validSer)}`
        )
        const serialized = (await serTool.execute(
          (validSer as { ok: true; data: any }).data,
          fx.makeCtx(false)
        )) as any
        assert.equal(serialized.ok, true)
      }

      // 3. Body-only cms_update_draft refuses inheriting a pre-existing hero missing hero.alt
      writeFileSync(
        join(fx.contentRoot, 'blog', 'hero-missing-alt.mdx'),
        `---
title: "Legacy Draft With Missing Alt"
description: "Pre-existing draft missing hero alt text."
date: "2026-12-10"
author: "Archway Team"
draft: true
hero:
  src: "https://example.com/no-alt.png"
workflow:
  tool: "archway-cms-mcp"
  workflowId: "mcp-draft"
  runId: "run_legacy_1"
  contentKey: "legacy-missing-alt"
  ingestKey: "archway-cms-mcp:mcp-draft:run_legacy_1"
  receivedAt: "2026-12-10T00:00:00.000Z"
---

Body before update.
`
      )
      const updateTool = tools.get('cms_update_draft')!
      const bodyOnly = updateTool.validate({
        collection: 'posts',
        contentKey: 'legacy-missing-alt',
        body: 'Updated body without fixing hero alt.',
      })
      assert.equal(bodyOnly.ok, true)
      const heroBlocked = (await updateTool.execute(
        (bodyOnly as { ok: true; data: any }).data,
        fx.makeCtx(true)
      )) as any
      assert.equal(heroBlocked.status, 'validation_error')
      assert.match(heroBlocked.message, /hero\.alt/i)
      assert.equal(isToolResultFailure(heroBlocked), true)

      // 4. buildContextFromEnv / runCli resolves GitHub repo, branch, and token strictly from supplied env
      const seenUrls: string[] = []
      const seenAuth: string[] = []
      const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input)
        seenUrls.push(url)
        const headers = new Headers(init?.headers)
        seenAuth.push(headers.get('authorization') ?? '')
        if (url === 'https://gh.custom.test/repos/custom-org/custom-repo') {
          return new Response(JSON.stringify({ default_branch: 'main' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.includes('/git/trees/')) {
          return new Response(JSON.stringify({ tree: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 })
      }

      const customEnv = {
        CONTENT_WRITER_PROVIDER: 'github',
        GITHUB_CONTENT_REPO: 'custom-org/custom-repo',
        GITHUB_CONTENT_TOKEN: 'supplied_env_token',
        GITHUB_CONTENT_BRANCH: 'content-custom',
        GITHUB_CONTENT_API_BASE_URL: 'https://gh.custom.test',
      }
      const ghCtx = buildContextFromEnv(customEnv, { cwd: fx.root, fetchImpl: mockFetch })
      assert.equal(ghCtx.provider, 'github')
      assert.equal(ghCtx.github?.repo, 'custom-org/custom-repo')
      assert.equal(ghCtx.github?.branch, 'content-custom')
      assert.equal(ghCtx.github?.token, 'supplied_env_token')

      const listTool = tools.get('cms_list_documents')!
      const ghList = (await listTool.execute({ collection: 'posts' }, ghCtx)) as any
      assert.equal(ghList.total, 0)
      assert.ok(seenUrls.some((u) => u.startsWith('https://gh.custom.test/repos/custom-org/custom-repo')))
      assert.ok(seenAuth.every((a) => a === 'Bearer supplied_env_token'))
    } finally {
      fx.cleanup()
    }
  })

  it('blocks CLI confirm-in-JSON bypass, __proto__ pollution, dir traversal, empty env regressions, and MCP edge cases', async () => {
    const fx = createFixtureWorkspace()
    try {
      const execCli = async (argv: string[], env: Record<string, string | undefined> = {}) => {
        const stdout = new PassThrough()
        const stderr = new PassThrough()
        const outChunks: string[] = []
        const errChunks: string[] = []
        stdout.on('data', (c) => outChunks.push(String(c)))
        stderr.on('data', (c) => errChunks.push(String(c)))
        const code = await runCli(argv, {
          stdin: new PassThrough(),
          stdout,
          stderr,
          env,
          cwd: fx.root,
          now: fx.fixedNow,
        })
        return { code, stdout: outChunks.join(''), stderr: errChunks.join('') }
      }

      // 1. Untrusted JSON containing `"confirm": true` WITHOUT `--confirm` must NOT write
      const confirmInJson = JSON.stringify({
        collection: 'posts',
        contentKey: 'bypass-attempt-1',
        title: 'Must Not Write',
        description: 'Untrusted JSON payload attempting to bypass the CLI --confirm flag.',
        body: '# Nope',
        author: 'Agent',
        confirm: true,
      })
      const preview = await execCli(
        ['draft', 'create', '--content-root', fx.contentRoot, '--input-json', confirmInJson],
        { CMS_MCP_ALLOW_WRITES: '1' }
      )
      assert.equal(preview.code, 0)
      assert.equal(JSON.parse(preview.stdout).status, 'proposal_required')

      // 2. `"__proto__"` key in JSON must be rejected (exit 2) without mutating prototype
      const protoPayload =
        '{"__proto__":{"confirm":true,"draft":false},"collection":"posts","contentKey":"proto-1","title":"Proto","description":"Desc","body":"# Hi","author":"A"}'
      const protoRes = await execCli(
        ['draft', 'create', '--content-root', fx.contentRoot, '--input-json', protoPayload],
        { CMS_MCP_ALLOW_WRITES: '1' }
      )
      assert.equal(protoRes.code, 2)
      assert.match(protoRes.stderr, /__proto__/)

      // 3. Malformed JSON in draft create exits 2
      const badJsonRes = await execCli([
        'draft',
        'create',
        '--content-root',
        fx.contentRoot,
        '--input-json',
        '{broken',
      ])
      assert.equal(badJsonRes.code, 2)

      // 4. Path traversal via `dir` in types file is rejected fail-closed
      for (const badDir of ['../../outside', '/etc', 'a\\b', 'docs/../secret']) {
        const badTypesPath = join(fx.root, 'bad-types.json')
        writeFileSync(
          badTypesPath,
          JSON.stringify([
            ...BUILTIN_CONTENT_TYPES,
            { name: 'evil', label: 'Evil', dir: badDir, routeBase: '/evil', base: 'page' },
          ])
        )
        assert.throws(() => loadContentTypesFromFile(badTypesPath), /dir/i)
      }

      // 5. Empty env vars fall back cleanly; explicit empty GITHUB_CONTENT_BASE_PATH stays ''
      const emptyEnvCtx = buildContextFromEnv(
        { CMS_CONTENT_ROOT: '', CONTENT_WRITER_PROVIDER: '' },
        { cwd: fx.root }
      )
      assert.equal(emptyEnvCtx.contentRoot, join(fx.root, 'content'))
      assert.equal(emptyEnvCtx.provider, 'local')

      const ghRootBase = buildContextFromEnv(
        {
          CONTENT_WRITER_PROVIDER: 'github',
          GITHUB_CONTENT_REPO: 'acme/site',
          GITHUB_CONTENT_TOKEN: 'test_token',
          GITHUB_CONTENT_BASE_PATH: '',
        },
        { cwd: fx.root }
      )
      assert.equal(ghRootBase.github?.basePath, '')

      // 6. MCP edge cases: arguments: null, malformed notification params, id: null, resource -32002
      const server = new CmsMcpServer({ ctx: fx.makeCtx(false) })
      const nullArgs = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'cms_list_types', arguments: null },
      })) as any
      assert.equal(nullArgs.result.isError, true)

      const badNotif = (await server.handleMessage({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
        params: 123,
      })) as any
      assert.equal(badNotif.error.code, -32600)

      const nullId = (await server.handleMessage({
        jsonrpc: '2.0',
        id: null,
        method: 'ping',
      })) as any
      assert.equal(nullId.error.code, -32600)

      const missingRes = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 11,
        method: 'resources/read',
        params: { uri: 'archway://cms/does-not-exist' },
      })) as any
      assert.equal(missingRes.error.code, -32002)
    } finally {
      fx.cleanup()
    }
  })
})
