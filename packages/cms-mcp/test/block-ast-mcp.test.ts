import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  EDITORIAL_DEFAULT_SECTION_ID,
  parseMdxToBlocks,
  vBlocksToPageAst,
  type ArchwayPageDocumentV1,
} from '@archwayai/mdx-blocks'
import { BUILTIN_CONTENT_TYPES, validateContentTypes } from '@archwayai/cms-core/content-types'
import {
  AST_PATCH_SCHEMA_VERSION,
  BRAND_KIT_SCHEMA_VERSION,
  COMPONENT_MANIFEST_SCHEMA_VERSION,
  CmsMcpServer,
  DEFAULT_COPY_EDITABLE_PROPS,
  DEFAULT_EDITORIAL_BRAND_KIT,
  applyEditorialAstPatch,
  buildEditorialComponentManifest,
  canonicalJsonStringify,
  coerceSingleLevelJsonArgs,
  contrastRatio,
  createCmsTools,
  getCmsSkills,
  lintEditorialPageDocument,
  normalizeEditorialPageKey,
  normalizeEditorialPageSlug,
  sha256Hex,
  validateEditorialPageDocument,
  type AstPatchRequest,
  type CmsToolContext,
} from '../src/index.ts'

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'archway-block-ast-mcp-test-'))
  const contentRoot = join(root, 'content')
  mkdirSync(join(contentRoot, 'blog'), { recursive: true })
  mkdirSync(join(contentRoot, 'pages'), { recursive: true })

  const postPath = join(contentRoot, 'blog', 'editorial-post.mdx')
  const postSource = `---
title: "Editorial Block AST Post"
description: "Testing read-only surgical patch dry runs on repository MDX documents."
date: "2026-12-10"
author: "Archway Team"
draft: true
---

# Editorial Block AST Post

Read our [guide](/docs/setup) with **bold** clarity.

<Callout type="info" title="Note">Keep writes dry-run first.</Callout>

<TLDRBox>
- Preserved verbatim
</TLDRBox>
`
  writeFileSync(postPath, postSource)

  const ctx: CmsToolContext = {
    contentRoot,
    provider: 'local',
    contentTypes: validateContentTypes(BUILTIN_CONTENT_TYPES),
    allowWrites: false,
    env: {},
    now: () => new Date('2026-12-11T12:00:00.000Z'),
  }

  return {
    root,
    contentRoot,
    postPath,
    postSource,
    ctx,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

describe('@archwayai/cms-mcp Phase 2 Block AST adoption', () => {
  it('coerces single-level JSON-string object/array args without double-parsing nested strings and rejects prototype pollution', async () => {
    const schema = {
      type: 'object',
      properties: {
        patch: { type: 'object' },
        blocks: { type: 'array' },
        mdx: { type: 'string' },
      },
    }

    // Single-level decode preserves nested JSON strings verbatim
    const nestedJson = '{"keep":"as-literal-string"}'
    const coerced = coerceSingleLevelJsonArgs(
      {
        patch: JSON.stringify({
          schemaVersion: AST_PATCH_SCHEMA_VERSION,
          ops: [
            {
              op: 'update_block',
              sectionId: EDITORIAL_DEFAULT_SECTION_ID,
              blockId: 'blk_code_001',
              propsPatch: { text: nestedJson },
            },
          ],
        }),
        blocks: JSON.stringify([{ kind: 'divider' }]),
        mdx: '{"never":"parsed"}',
      },
      schema
    )
    assert.equal(coerced.ok, true)
    if (coerced.ok) {
      assert.deepEqual(coerced.coercedKeys, ['patch', 'blocks'])
      const data = coerced.data as Record<string, any>
      assert.equal(data.mdx, '{"never":"parsed"}')
      assert.equal(data.patch.ops[0].propsPatch.text, nestedJson)
      assert.equal(Array.isArray(data.blocks), true)
    }

    // Mismatched shape & malformed JSON fail cleanly
    const wrongShape = coerceSingleLevelJsonArgs({ patch: '[1,2,3]' }, schema)
    assert.equal(wrongShape.ok, false)
    const wrongArray = coerceSingleLevelJsonArgs({ blocks: '{"not":"array"}' }, schema)
    assert.equal(wrongArray.ok, false)
    const malformed = coerceSingleLevelJsonArgs({ patch: '{not-valid-json' }, schema)
    assert.equal(malformed.ok, false)

    // Prototype pollution rejected in both JSON-stringified and direct object args
    for (const payload of [
      '{"__proto__":{"polluted":true}}',
      '{"nested":{"constructor":{"prototype":{"polluted":true}}}}',
      '{"prototype":{"polluted":true}}',
    ]) {
      const badStr = coerceSingleLevelJsonArgs({ patch: payload }, schema)
      assert.equal(badStr.ok, false)
      assert.ok(!badStr.ok && badStr.issues.some((i) => /forbidden property key/i.test(i)))
    }
    const directProto = JSON.parse('{"__proto__":{"polluted":true},"mdx":"# hi"}')
    const badDirect = coerceSingleLevelJsonArgs(directProto, schema)
    assert.equal(badDirect.ok, false)
    assert.equal(({} as Record<string, unknown>).polluted, undefined)

    // End-to-end MCP tools/call with JSON-stringified patch and blocks args
    const fx = makeFixture()
    try {
      const server = new CmsMcpServer({ ctx: fx.ctx })
      const reply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'cms_serialize_mdx_blocks',
          arguments: {
            blocks: JSON.stringify([
              { kind: 'code', language: 'json', text: '{"nested":"stays-string"}' },
            ]),
          },
        },
      })) as any
      assert.equal(reply.result.isError, undefined)
      assert.match(reply.result.structuredContent.mdx, /\{"nested":"stays-string"\}/)

      // Prototype-polluted JSON-string argument is rejected at MCP boundary
      const badReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            mdx: '# Title\n',
            patch: '{"__proto__":{"admin":true},"schemaVersion":"archway-ast-patch/1","ops":[]}',
          },
        },
      })) as any
      assert.equal(badReply.result.isError, true)
      assert.match(badReply.result.content[0].text, /__proto__/)
    } finally {
      fx.cleanup()
    }
  })

  it('serves cms_manifest_get, archway://cms/block-ast-manifest, and cms_skills_get as strictly READ_ONLY', async () => {
    const fx = makeFixture()
    try {
      const tools = createCmsTools()
      for (const name of ['cms_manifest_get', 'cms_skills_get', 'cms_document_patch_dry_run']) {
        const def = tools.get(name)
        assert.ok(def, `missing tool ${name}`)
        assert.equal(def.annotations.readOnlyHint, true)
        assert.equal(def.annotations.destructiveHint, false)
      }

      const server = new CmsMcpServer({ ctx: fx.ctx })

      // 1. cms_manifest_get
      const manifestReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'cms_manifest_get',
          arguments: { siteId: 'acme-docs', themeId: 'archway' },
        },
      })) as any
      assert.equal(manifestReply.result.isError, undefined)
      const manifest = manifestReply.result.structuredContent.manifest
      assert.equal(manifest.schemaVersion, COMPONENT_MANIFEST_SCHEMA_VERSION)
      assert.equal(manifest.shopId, 'acme-docs')
      assert.equal(manifest.themeId, 'archway')
      assert.equal(manifest.brandKit.schemaVersion, BRAND_KIT_SCHEMA_VERSION)
      const types = new Set(manifest.components.map((c: any) => c.componentType))
      assert.equal(types.has('archway.mdx_section@1'), true)
      assert.equal(types.has('archway.mdx_callout@1'), true)
      assert.equal(types.has('archway.mdx_raw@1'), true)
      assert.equal(types.has('archway.mdx_tldr_box@1'), true)
      assert.equal(types.has('archway.mdx_faq@1'), true)

      // 2. archway://cms/block-ast-manifest resource
      const resRead = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 11,
        method: 'resources/read',
        params: { uri: 'archway://cms/block-ast-manifest' },
      })) as any
      const resManifest = JSON.parse(resRead.result.contents[0].text)
      assert.deepEqual(resManifest, buildEditorialComponentManifest())

      // 3. cms_skills_get list, get, and not_found
      const listSkills = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: { name: 'cms_skills_get', arguments: {} },
      })) as any
      assert.equal(listSkills.result.isError, undefined)
      assert.equal(listSkills.result.structuredContent.mode, 'list')
      assert.ok(listSkills.result.structuredContent.skills.length >= 3)

      const oneSkill = getCmsSkills('archway-content-block-ast')
      assert.equal(oneSkill.ok, true)
      if (oneSkill.ok && oneSkill.mode === 'get') {
        assert.match(oneSkill.skill.content, /cms_document_patch_dry_run/)
      }

      const missingSkill = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 13,
        method: 'tools/call',
        params: { name: 'cms_skills_get', arguments: { name: 'does-not-exist' } },
      })) as any
      assert.equal(missingSkill.result.isError, true)
      assert.equal(missingSkill.result.structuredContent.error, 'skill_not_found')
    } finally {
      fx.cleanup()
    }
  })

  it('enforces all 10 archway-ast-patch/1 ops, optimistic CAS, and full lock policies without mutating input', () => {
    const base = vBlocksToPageAst(
      parseMdxToBlocks('# Title\n\nIntro paragraph.\n\n<Callout type="info" title="Tip">Body.</Callout>\n'),
      {
        pageKey: 'patch_ops_test',
        slug: '/patch-ops',
        title: 'Patch Ops',
      }
    )
    const snapshotBefore = JSON.stringify(base)

    // 1. CAS revision conflict
    const conflict = applyEditorialAstPatch(
      base,
      {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        expectedRevision: 5,
        ops: [
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_paragraph_002',
            propsPatch: { text: 'Updated.' },
          },
        ],
      },
      { currentRevision: 2 }
    )
    assert.equal(conflict.ok, false)
    if (!conflict.ok) assert.equal(conflict.errors[0]?.code, 'revision_conflict')

    // 2. All 10 patch operations in one verified flow
    const fullPatch: AstPatchRequest = {
      schemaVersion: AST_PATCH_SCHEMA_VERSION,
      expectedRevision: 2,
      idempotencyKey: 'idem-all-10',
      ops: [
        {
          op: 'insert_section',
          afterSectionId: EDITORIAL_DEFAULT_SECTION_ID,
          section: {
            sectionId: 'sec_editorial_02',
            role: 'editorial',
            slot: 'main',
            componentType: 'archway.mdx_section@1',
            variant: 'prose',
            props: { title: 'Appendix' },
            blocks: [
              {
                blockId: 'blk_appendix_001',
                role: 'editorial',
                componentType: 'archway.mdx_paragraph@1',
                props: { text: 'Appendix text.' },
              },
            ],
          },
        },
        {
          op: 'update_section',
          sectionId: 'sec_editorial_02',
          variant: 'narrow',
          styleOverrides: { bg: '#ffffff', fg: '#111827' },
          showIf: { field: 'viewer.plan', op: 'eq', value: 'pro' },
        },
        {
          op: 'move_section',
          sectionId: 'sec_editorial_02',
          toIndex: 0,
        },
        {
          op: 'insert_block',
          sectionId: EDITORIAL_DEFAULT_SECTION_ID,
          afterBlockId: 'blk_paragraph_002',
          block: {
            blockId: 'blk_new_quote',
            role: 'social_proof',
            componentType: 'archway.mdx_quote@1',
            props: { text: 'Inserted quote.' },
          },
        },
        {
          op: 'update_block',
          sectionId: EDITORIAL_DEFAULT_SECTION_ID,
          blockId: 'blk_new_quote',
          propsPatch: { text: 'Refined quote.' },
        },
        {
          op: 'swap_component',
          targetId: 'blk_callout_003',
          componentType: 'archway.mdx_pullquote@1',
          props: { author: 'Ada', text: 'Swapped pullquote.' },
        },
        {
          op: 'bind_universal_ref',
          targetId: 'sec_editorial_02',
          sharedId: 'mod_shared_appendix',
          versionId: 'v1',
        },
        {
          op: 'detach_universal_ref',
          targetId: 'sec_editorial_02',
        },
        {
          op: 'set_experiment_variant',
          sectionId: EDITORIAL_DEFAULT_SECTION_ID,
          experimentKey: 'exp_headline',
          variantKey: 'variant_b',
          propsPatch: { title: 'Experiment B' },
        },
        {
          op: 'delete_node',
          targetId: 'blk_appendix_001',
        },
      ],
    }

    const applied = applyEditorialAstPatch(base, fullPatch, { currentRevision: 2 })
    assert.equal(applied.ok, true)
    if (applied.ok) {
      assert.equal(applied.nextRevision, 3)
      // update_section emits 3 field diffs (variant, styleOverrides, showIf) + 9 other ops = 12 entries across all 10 op kinds
      assert.equal(applied.diff.length, 12)
      assert.equal(new Set(applied.diff.map((d) => d.op)).size, 10)
      assert.equal(applied.document.sections[0]?.sectionId, 'sec_editorial_02')
      assert.equal(applied.document.sections[1]?.experimentKey, 'exp_headline')
      assert.match(applied.contentSha256, /^[0-9a-f]{64}$/)
    }
    // Caller document never mutated
    assert.equal(JSON.stringify(base), snapshotBefore)

    // 3. Lock enforcement: locked, copy_only, style_locked, and inherited parent section lock
    const lockedDoc = vBlocksToPageAst(
      parseMdxToBlocks('# Hero\n\nCopy block.\n\n![Alt](https://example.com/a.png)\n'),
      {
        pageKey: 'locks_test',
        slug: '/locks',
        title: 'Locks',
        sectionLocks: {
          [EDITORIAL_DEFAULT_SECTION_ID]: { mode: 'copy_only', reason: 'Editorial guard' },
        },
        blockLocks: {
          blk_heading_001: { mode: 'locked', reason: 'Legal H1' },
          blk_image_003: { mode: 'style_locked', reason: 'Keep styling' },
        },
      }
    )

    // Inherited copy_only allows editing text on blk_paragraph_002
    const copyAllowed = applyEditorialAstPatch(lockedDoc, {
      schemaVersion: AST_PATCH_SCHEMA_VERSION,
      ops: [
        {
          op: 'update_block',
          sectionId: EDITORIAL_DEFAULT_SECTION_ID,
          blockId: 'blk_paragraph_002',
          propsPatch: { text: 'Allowed copy edit.' },
        },
      ],
    })
    assert.equal(copyAllowed.ok, true)

    // Inherited copy_only blocks changing src on child block blk_image_003 (even though block lock is weaker style_locked!)
    const inheritedBlocked = applyEditorialAstPatch(lockedDoc, {
      schemaVersion: AST_PATCH_SCHEMA_VERSION,
      ops: [
        {
          op: 'update_block',
          sectionId: EDITORIAL_DEFAULT_SECTION_ID,
          blockId: 'blk_image_003',
          propsPatch: { src: 'https://example.com/b.png' },
        },
      ],
    })
    assert.equal(inheritedBlocked.ok, false)
    if (!inheritedBlocked.ok) {
      assert.equal(inheritedBlocked.errors[0]?.code, 'lock_violation')
      assert.equal(inheritedBlocked.errors[0]?.lockMode, 'copy_only')
    }

    // Direct locked block rejects even copy edits
    const lockedBlocked = applyEditorialAstPatch(lockedDoc, {
      schemaVersion: AST_PATCH_SCHEMA_VERSION,
      ops: [
        {
          op: 'update_block',
          sectionId: EDITORIAL_DEFAULT_SECTION_ID,
          blockId: 'blk_heading_001',
          propsPatch: { text: 'Nope' },
        },
      ],
    })
    assert.equal(lockedBlocked.ok, false)
    if (!lockedBlocked.ok) {
      assert.equal(lockedBlocked.errors[0]?.code, 'lock_violation')
      assert.equal(lockedBlocked.errors[0]?.lockMode, 'locked')
    }

    // style_locked blocks styleOverrides/variant/swap_component but allows copy edits
    const styleLockedDoc = vBlocksToPageAst(parseMdxToBlocks('# Title\n\nParagraph.\n'), {
      pageKey: 'style_lock',
      slug: '/style-lock',
      title: 'Style Lock',
      sectionLocks: { [EDITORIAL_DEFAULT_SECTION_ID]: { mode: 'style_locked' } },
    })
    const styleBlocked = applyEditorialAstPatch(styleLockedDoc, {
      schemaVersion: AST_PATCH_SCHEMA_VERSION,
      ops: [
        {
          op: 'update_section',
          sectionId: EDITORIAL_DEFAULT_SECTION_ID,
          styleOverrides: { bg: '#000000' },
        },
      ],
    })
    assert.equal(styleBlocked.ok, false)
    if (!styleBlocked.ok) assert.equal(styleBlocked.errors[0]?.lockMode, 'style_locked')
  })

  it('runs cms_document_patch_dry_run on repo docs (zero disk writes) and catches WCAG, H1, alt, URL, secret/PII, and invalid MDX issues', async () => {
    const fx = makeFixture()
    try {
      const server = new CmsMcpServer({ ctx: fx.ctx })

      // 1. Dry-run patch against existing repo document via type + slug with JSON-stringified patch
      const dryRunReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            type: 'posts',
            slug: 'editorial-post',
            currentRevision: 1,
            patch: JSON.stringify({
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              expectedRevision: 1,
              ops: [
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_callout_003',
                  propsPatch: { title: 'Updated Note' },
                },
              ],
            }),
          },
        },
      })) as any
      assert.equal(dryRunReply.result.isError, undefined)
      const dryRun = dryRunReply.result.structuredContent
      assert.equal(dryRun.ok, true)
      assert.equal(dryRun.valid, true)
      assert.equal(dryRun.nextRevision, 2)
      assert.equal(dryRun.diff.length, 1)
      assert.equal(dryRun.mdxValidation.ok, true)
      assert.match(dryRun.mdxPreview, /<Callout type="info" title="Updated Note">/)
      assert.ok(dryRun.mdxPreview.includes('<TLDRBox>'))
      // ZERO disk writes verified
      assert.equal(readFileSync(fx.postPath, 'utf8'), fx.postSource)

      // 2. Patching an empty image alt resolves missing_image_alt cleanly (no stale mdxBody error)
      const fixAltReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            mdx: '# Title\n\n![](https://example.com/diagram.png)\n',
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_image_002',
                  propsPatch: { alt: 'Architecture diagram' },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(fixAltReply.result.isError, undefined)
      assert.equal(fixAltReply.result.structuredContent.valid, true)
      assert.match(
        fixAltReply.result.structuredContent.mdxPreview,
        /!\[Architecture diagram\]\(https:\/\/example\.com\/diagram\.png\)/
      )

      // 3. Invalid MDX introduced via rawMdx fails mdxValidation cleanly
      const badMdxReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 22,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            mdx: '# Title\n\n<CustomBox />\n',
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_raw_002',
                  propsPatch: { text: '<UnclosedTag>' },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(badMdxReply.result.isError, true)
      const badMdx = badMdxReply.result.structuredContent
      assert.equal(badMdx.valid, false)
      assert.equal(badMdx.mdxValidation.ok, false)
      assert.ok(badMdx.issues.some((i: any) => i.code === 'invalid_mdx'))

      // 4. Direct editorial preflight lint checks: WCAG contrast, multiple H1, missing alt, unsafe URL, secret & PII
      assert.ok(contrastRatio('#111827', '#ffffff') > 15)
      assert.ok(contrastRatio('#cccccc', '#ffffff') < 2)

      const fakeSecret = ['shpat', 'a1b2c3d4e5f6g7h8i9j0'].join('_')
      const badDoc: ArchwayPageDocumentV1 = {
        schemaVersion: 'archway-page-block/1',
        pageKey: 'lint_all_failures',
        slug: '/lint-failures',
        pageKind: 'editorial',
        seo: { title: 'Lint Failures' },
        themeOverride: { bg: '#ffffff', fg: '#cccccc' },
        sections: [
          {
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            role: 'editorial',
            slot: 'main',
            componentType: 'archway.mdx_section@1',
            props: { title: 'Lint' },
            showIf: { field: 'viewer.tier', op: 'eq', value: 'free' },
            blocks: [
              {
                blockId: 'blk_heading_001',
                role: 'editorial',
                componentType: 'archway.mdx_heading@1',
                props: { level: 1, text: 'First H1' },
              },
              {
                blockId: 'blk_heading_002',
                role: 'editorial',
                componentType: 'archway.mdx_heading@1',
                props: { level: 1, text: 'Second H1' },
                showIf: { field: 'viewer.tier', op: 'eq', value: 'pro' },
              },
              {
                blockId: 'blk_image_003',
                role: 'editorial',
                componentType: 'archway.mdx_image@1',
                props: { src: 'http://localhost/internal.png', alt: '' },
              },
              {
                blockId: 'blk_para_004',
                role: 'editorial',
                componentType: 'archway.mdx_paragraph@1',
                props: { text: `Token ${fakeSecret} SSN 123-45-6789 <script>alert(1)</script>` },
              },
            ],
          },
        ],
      }

      const lintRes = lintEditorialPageDocument(badDoc, {
        brandKit: DEFAULT_EDITORIAL_BRAND_KIT,
      })
      assert.equal(lintRes.ok, false)
      const codes = new Set(lintRes.issues.map((i) => i.code))
      assert.equal(codes.has('insufficient_contrast'), true)
      assert.equal(codes.has('multiple_h1_headings'), true)
      assert.equal(codes.has('missing_image_alt'), true)
      assert.equal(codes.has('unsafe_url'), true)
      assert.equal(codes.has('contradicting_show_if'), true)
      assert.equal(codes.has('secret_detected'), true)
      assert.equal(codes.has('pii_detected'), true)
      assert.equal(codes.has('unsafe_html_or_script'), true)
    } finally {
      fx.cleanup()
    }
  })

  it('enforces Blocker 3-6 security & projection invariants and #7-#10 hardening regressions', async () => {
    const fx = makeFixture()
    try {
      const server = new CmsMcpServer({ ctx: fx.ctx })

      // --- Blocker 6: DEFAULT_COPY_EDITABLE_PROPS, raw/code copy_only = locked unless explicit "text",
      // and equal-rank copy_only editableProps intersection on section+block lock inheritance ---
      assert.equal((DEFAULT_COPY_EDITABLE_PROPS as readonly string[]).includes('offerSlotKey'), false)
      assert.equal((DEFAULT_COPY_EDITABLE_PROPS as readonly string[]).includes('author'), true)

      const rawCodeAndPullquoteDoc = vBlocksToPageAst(
        parseMdxToBlocks(
          [
            '<PullQuote author="Ada">Original quote.</PullQuote>',
            '',
            '```ts',
            'export const safe = 1',
            '```',
            '',
            '<CustomWidget secret="keep" />',
            '',
            'Paragraph text.',
            '',
          ].join('\n')
        ),
        {
          pageKey: 'blocker6_locks',
          slug: '/blocker6-locks',
          title: 'Blocker 6',
        }
      )

      // RawMdx wire parity (Blocker 3): raw block has NO mdxBody
      const rawBlk = rawCodeAndPullquoteDoc.sections[0]!.blocks!.find(
        (b) => b.componentType === 'archway.mdx_raw@1'
      )
      assert.ok(rawBlk)
      assert.equal(Object.hasOwn(rawBlk, 'mdxBody'), false)

      // copy_only allows editing PullQuote.author, blocks offerSlotKey
      const pqCopyOnly = vBlocksToPageAst(
        parseMdxToBlocks('<PullQuote author="Ada">Original quote.</PullQuote>\n'),
        {
          pageKey: 'pq_lock',
          slug: '/pq-lock',
          title: 'PQ Lock',
          blockLocks: { blk_pullquote_001: { mode: 'copy_only' } },
        }
      )
      const authorOk = applyEditorialAstPatch(pqCopyOnly, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_pullquote_001',
            propsPatch: { author: 'Grace Hopper' },
          },
        ],
      })
      assert.equal(authorOk.ok, true)

      const offerSlotBlocked = applyEditorialAstPatch(pqCopyOnly, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_pullquote_001',
            propsPatch: { offerSlotKey: 'promo_slot' },
          },
        ],
      })
      assert.equal(offerSlotBlocked.ok, false)
      if (!offerSlotBlocked.ok) {
        assert.equal(offerSlotBlocked.errors[0]?.code, 'lock_violation')
      }

      // copy_only without explicit "text" treats archway.mdx_raw@1 and archway.mdx_code@1 as locked
      const rawCodeCopyOnly = vBlocksToPageAst(
        parseMdxToBlocks('```ts\nconst x = 1\n```\n\n<CustomWidget />\n'),
        {
          pageKey: 'raw_code_lock',
          slug: '/raw-code-lock',
          title: 'Raw Code Lock',
          blockLocks: {
            blk_code_001: { mode: 'copy_only' },
            blk_raw_002: { mode: 'copy_only', editableProps: ['title'] },
          },
        }
      )
      const codeBlocked = applyEditorialAstPatch(rawCodeCopyOnly, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_code_001',
            propsPatch: { text: 'process.exit(1)' },
          },
        ],
      })
      assert.equal(codeBlocked.ok, false)
      if (!codeBlocked.ok) {
        assert.equal(codeBlocked.errors[0]?.code, 'lock_violation')
        assert.equal(codeBlocked.errors[0]?.lockMode, 'locked')
      }

      const rawBlocked = applyEditorialAstPatch(rawCodeCopyOnly, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_raw_002',
            propsPatch: { text: '<Injected />' },
          },
        ],
      })
      assert.equal(rawBlocked.ok, false)
      if (!rawBlocked.ok) {
        assert.equal(rawBlocked.errors[0]?.code, 'lock_violation')
        assert.equal(rawBlocked.errors[0]?.lockMode, 'locked')
      }

      // Explicit editableProps: ["text"] allows updating text on raw/code, while still blocking language
      const rawCodeExplicit = vBlocksToPageAst(
        parseMdxToBlocks('```ts\nconst x = 1\n```\n\n<CustomWidget />\n'),
        {
          pageKey: 'raw_code_explicit',
          slug: '/raw-code-explicit',
          title: 'Raw Code Explicit',
          blockLocks: {
            blk_code_001: { mode: 'copy_only', editableProps: ['text'] },
            blk_raw_002: { mode: 'copy_only', editableProps: ['text'] },
          },
        }
      )
      const explicitOk = applyEditorialAstPatch(rawCodeExplicit, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_code_001',
            propsPatch: { text: 'const x = 2' },
          },
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_raw_002',
            propsPatch: { text: '<SafeWidget />' },
          },
        ],
      })
      assert.equal(explicitOk.ok, true)

      const langBlocked = applyEditorialAstPatch(rawCodeExplicit, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_code_001',
            propsPatch: { language: 'bash' },
          },
        ],
      })
      assert.equal(langBlocked.ok, false)

      // Child block copy_only allowlist CANNOT widen parent section copy_only allowlist
      const inheritedNarrow = vBlocksToPageAst(
        parseMdxToBlocks('<Callout type="info" title="T">Body.</Callout>\n\n<CustomWidget />\n'),
        {
          pageKey: 'inherit_intersect',
          slug: '/inherit-intersect',
          title: 'Inherit Intersect',
          sectionLocks: {
            [EDITORIAL_DEFAULT_SECTION_ID]: { mode: 'copy_only', editableProps: ['title'] },
          },
          blockLocks: {
            blk_callout_001: { mode: 'copy_only', editableProps: ['title', 'text'] },
            blk_raw_002: { mode: 'copy_only', editableProps: ['text'] },
          },
        }
      )
      const childWidenBlocked = applyEditorialAstPatch(inheritedNarrow, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_callout_001',
            propsPatch: { text: 'Cannot widen past parent title-only' },
          },
        ],
      })
      assert.equal(childWidenBlocked.ok, false)
      const childRawWidenBlocked = applyEditorialAstPatch(inheritedNarrow, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_raw_002',
            propsPatch: { text: '<Widened />' },
          },
        ],
      })
      assert.equal(childRawWidenBlocked.ok, false)
      const childTitleAllowed = applyEditorialAstPatch(inheritedNarrow, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_callout_001',
            propsPatch: { title: 'Allowed Title' },
          },
        ],
      })
      assert.equal(childTitleAllowed.ok, true)

      // --- Blocker 5: pageAst + sectionLocks/blockLocks monotonic merge, unknown_lock_target, sourceSha256 CAS ---
      const basePageAst = vBlocksToPageAst(
        parseMdxToBlocks('# Heading\n\n<Callout type="info" title="Old">Body.</Callout>\n'),
        {
          pageKey: 'lock_merge_page',
          slug: '/lock-merge',
          title: 'Lock Merge',
          blockLocks: {
            blk_heading_001: { mode: 'locked', reason: 'Locked on AST' },
            blk_callout_002: { mode: 'copy_only', editableProps: ['title', 'text'] },
          },
        }
      )
      const expectedAstSha = sha256Hex(canonicalJsonStringify(basePageAst))

      // Attempting to weaken locked -> unlocked via blockLocks alongside pageAst MUST stay locked
      const weakenReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 101,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            pageAst: basePageAst,
            blockLocks: { blk_heading_001: { mode: 'unlocked' } },
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_heading_001',
                  propsPatch: { text: 'Tried to unlock' },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(weakenReply.result.isError, true)
      assert.equal(weakenReply.result.structuredContent.sourceSha256, expectedAstSha)
      assert.equal(weakenReply.result.structuredContent.errors[0]?.code, 'lock_violation')

      // Equal-rank copy_only merge alongside pageAst intersects editableProps (["title","text"] ∩ ["title","alt"] = ["title"])
      const intersectBlockedReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 102,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            pageAst: basePageAst,
            blockLocks: { blk_callout_002: { mode: 'copy_only', editableProps: ['title', 'alt'] } },
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_callout_002',
                  propsPatch: { text: 'Blocked by intersection' },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(intersectBlockedReply.result.isError, true)
      assert.equal(intersectBlockedReply.result.structuredContent.errors[0]?.code, 'lock_violation')

      // Unknown lock target fails closed with error: "unknown_lock_target"
      const unknownLockReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 103,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            pageAst: basePageAst,
            blockLocks: { blk_typo_999: { mode: 'locked' } },
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_callout_002',
                  propsPatch: { title: 'New' },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(unknownLockReply.result.isError, true)
      assert.equal(unknownLockReply.result.structuredContent.ok, false)
      assert.equal(unknownLockReply.result.structuredContent.valid, false)
      assert.equal(unknownLockReply.result.structuredContent.error, 'unknown_lock_target')
      assert.deepEqual(unknownLockReply.result.structuredContent.unknownBlockIds, ['blk_typo_999'])

      // sourceSha256 CAS: mismatched expectedSourceSha256 fails closed; matching succeeds
      const mismatchShaReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 104,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            pageAst: basePageAst,
            expectedSourceSha256: '0'.repeat(64),
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_callout_002',
                  propsPatch: { title: 'New' },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(mismatchShaReply.result.isError, true)
      assert.equal(mismatchShaReply.result.structuredContent.ok, false)
      assert.equal(mismatchShaReply.result.structuredContent.valid, false)
      assert.equal(mismatchShaReply.result.structuredContent.error, 'source_sha256_mismatch')
      assert.equal(mismatchShaReply.result.structuredContent.sourceSha256, expectedAstSha)

      const matchedShaReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 105,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            pageAst: basePageAst,
            expectedSourceSha256: expectedAstSha,
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_callout_002',
                  propsPatch: { title: 'Matched CAS' },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(matchedShaReply.result.isError, undefined)
      assert.equal(matchedShaReply.result.structuredContent.ok, true)
      assert.equal(matchedShaReply.result.structuredContent.sourceSha256, expectedAstSha)

      // --- Blocker 4: Every advertised manifest component serializes cleanly; unrepresentable constructs
      // fail closed (ok: false, valid: false); inline_formatting_flattened warning surfaced ---
      const manifest = buildEditorialComponentManifest()
      const samplePropsByComponent: Record<string, Record<string, unknown>> = {
        'archway.mdx_heading@1': { level: 2, text: 'Section Heading' },
        'archway.mdx_paragraph@1': { text: 'Paragraph text.' },
        'archway.mdx_list_item@1': { ordered: false, text: 'Bullet item' },
        'archway.mdx_quote@1': { text: 'Blockquote text.' },
        'archway.mdx_code@1': { language: 'ts', text: 'export const ok = true' },
        'archway.mdx_image@1': { src: 'https://example.com/a.png', alt: 'Alt text' },
        'archway.mdx_divider@1': {},
        'archway.mdx_callout@1': { calloutType: 'info', title: 'Tip', text: 'Callout body.' },
        'archway.mdx_pullquote@1': { author: 'Ada', text: 'Pullquote body.' },
        'archway.mdx_figure@1': {
          src: 'https://example.com/fig.png',
          alt: 'Diagram',
          width: '800',
          height: '450',
          caption: 'Caption',
        },
        'archway.mdx_video@1': { url: 'https://youtu.be/dQw4w9WgXcQ' },
        'archway.mdx_raw@1': { text: '<CustomRaw />' },
        'archway.mdx_faq@1': { question: 'Does it work?', text: 'Yes, deterministically.' },
        'archway.mdx_tldr_box@1': { text: '- Bullet takeaway' },
        'archway.mdx_numbered_steps@1': {
          title: 'Setup',
          text: '  <Step number={1}>Configure</Step>',
        },
        'archway.mdx_quick_answer@1': { text: 'Run verify.' },
        'archway.mdx_policy_summary@1': { text: 'Read-only by default.' },
        'archway.mdx_diagnostic@1': { title: 'Check logs', open: true, text: 'Inspect stderr.' },
      }
      const advertisedBlockTypes = manifest.components
        .map((c) => c.componentType)
        .filter((t) => t !== 'archway.mdx_section@1')
      for (const componentType of advertisedBlockTypes) {
        assert.ok(
          Object.hasOwn(samplePropsByComponent, componentType),
          `missing sample props for advertised component ${componentType}`
        )
      }
      const insertAllRes = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 106,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            mdx: '# All Advertised\n',
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: advertisedBlockTypes.map((componentType, idx) => ({
                op: 'insert_block',
                sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                block: {
                  blockId: `blk_adv_${String(idx + 1).padStart(3, '0')}`,
                  role: 'editorial',
                  componentType,
                  props: samplePropsByComponent[componentType],
                },
              })),
            },
          },
        },
      })) as any
      assert.equal(insertAllRes.result.isError, undefined)
      assert.equal(insertAllRes.result.structuredContent.ok, true)
      assert.equal(insertAllRes.result.structuredContent.valid, true)
      assert.ok(insertAllRes.result.structuredContent.mdxPreview.includes('<TLDRBox>'))
      assert.ok(
        insertAllRes.result.structuredContent.mdxPreview.includes(
          '<FAQ question="Does it work?">Yes, deterministically.</FAQ>'
        )
      )

      // Unrepresentable patch (showIf + unknown component) fails closed with valid: false, ok: false
      const unrepReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 107,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            mdx: '# Title\n\nBody.\n',
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_section',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  showIf: { field: 'viewer.tier', op: 'eq', value: 'pro' },
                },
                {
                  op: 'insert_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  block: {
                    blockId: 'blk_unknown_099',
                    role: 'custom',
                    componentType: 'vendor.pricing_table@1',
                    props: { plan: 'pro' },
                  },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(unrepReply.result.isError, true)
      assert.equal(unrepReply.result.structuredContent.ok, false)
      assert.equal(unrepReply.result.structuredContent.valid, false)
      assert.ok(
        unrepReply.result.structuredContent.newIssues.some(
          (i: any) => i.code === 'unrepresentable_in_mdx'
        )
      )

      // Plain-text update on formatted paragraph emits inline_formatting_flattened warning
      const flattenReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 108,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            mdx: '# Title\n\nRead **bold** and [linked](/docs/guide) text.\n',
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_paragraph_002',
                  propsPatch: { text: 'Replaced with plain text only.' },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(flattenReply.result.isError, undefined)
      assert.equal(flattenReply.result.structuredContent.valid, true)
      assert.ok(
        flattenReply.result.structuredContent.newIssues.some(
          (i: any) => i.severity === 'warning' && i.code === 'inline_formatting_flattened'
        )
      )

      // --- Non-blocking #7: Figure width/height injection rejected ---
      const badFigureReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 109,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            mdx: '# Title\n\n<Figure src="https://example.com/a.png" alt="Diagram" width={800} height={600} />\n',
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_figure_002',
                  propsPatch: { width: '800} onError={alert(1)' },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(badFigureReply.result.isError, true)
      assert.equal(badFigureReply.result.structuredContent.ok, false)
      assert.equal(badFigureReply.result.structuredContent.valid, false)

      const badFigureDocCheck = validateEditorialPageDocument({
        schemaVersion: 'archway-page-block/1',
        pageKey: 'fig_bad',
        slug: '/fig-bad',
        pageKind: 'editorial',
        seo: { title: 'Fig' },
        sections: [
          {
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            role: 'editorial',
            slot: 'main',
            componentType: 'archway.mdx_section@1',
            props: {},
            blocks: [
              {
                blockId: 'blk_figure_001',
                role: 'editorial',
                componentType: 'archway.mdx_figure@1',
                props: { src: 'https://example.com/a.png', alt: 'A', width: '0', height: '100000' },
              },
            ],
          },
        ],
      })
      assert.equal(badFigureDocCheck.ok, false)

      // --- Non-blocking #8: normalizeEditorialPageSlug + real repo doc with uppercase/underscore/trailing slash ---
      assert.equal(normalizeEditorialPageSlug('/Docs_V2/My_Guide/'), '/docs-v2/my-guide')
      assert.equal(normalizeEditorialPageSlug('UPPER_CASE_SLUG/'), '/upper-case-slug')
      assert.equal(normalizeEditorialPageSlug('!!!', 'Fallback_Slug'), '/fallback-slug')
      assert.equal(normalizeEditorialPageSlug('', '___'), '/editorial')
      assert.equal(normalizeEditorialPageSlug('/'), '/')

      const customRoot = join(fx.contentRoot, 'api_docs')
      mkdirSync(customRoot, { recursive: true })
      writeFileSync(
        join(customRoot, 'Auth_Overview_V2.mdx'),
        `---
title: "Auth Overview"
description: "API doc with uppercase and underscores."
draft: true
---

# Auth Overview

Original copy.
`
      )
      const customCtx: CmsToolContext = {
        ...fx.ctx,
        contentTypes: validateContentTypes([
          ...BUILTIN_CONTENT_TYPES,
          {
            name: 'api-docs',
            label: 'API Docs',
            dir: 'api_docs',
            routeBase: '/API_Docs/',
            base: 'page',
          },
        ]),
      }
      const customServer = new CmsMcpServer({ ctx: customCtx })
      const upperSlugReply = (await customServer.handleMessage({
        jsonrpc: '2.0',
        id: 110,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            type: 'api-docs',
            slug: 'Auth_Overview_V2',
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_paragraph_002',
                  propsPatch: { text: 'Patched cleanly.' },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(upperSlugReply.result.isError, undefined)
      assert.equal(upperSlugReply.result.structuredContent.ok, true)
      assert.equal(upperSlugReply.result.structuredContent.valid, true)
      assert.equal(
        upperSlugReply.result.structuredContent.document.slug,
        '/api-docs/auth-overview-v2'
      )

      // --- Non-blocking #9: normalizeEditorialPageKey collision-resistant 6-hex suffix ---
      assert.equal(normalizeEditorialPageKey('posts', 'editorial-post'), 'posts_editorial-post')
      const keySlash = normalizeEditorialPageKey('posts', 'a/b')
      const keyDot = normalizeEditorialPageKey('posts', 'a.b')
      const keyUnder = normalizeEditorialPageKey('posts', 'a_b')
      assert.equal(keyUnder, 'posts_a_b')
      assert.match(keySlash, /^posts_a_b_[0-9a-f]{6}$/)
      assert.match(keyDot, /^posts_a_b_[0-9a-f]{6}$/)
      assert.notEqual(keySlash, keyDot)
      assert.notEqual(keySlash, keyUnder)

      const longA = normalizeEditorialPageKey('posts', `${'a'.repeat(70)}1`)
      const longB = normalizeEditorialPageKey('posts', `${'a'.repeat(70)}2`)
      assert.ok(longA.length <= 64 && longB.length <= 64)
      assert.match(longA, /_[0-9a-f]{6}$/)
      assert.match(longB, /_[0-9a-f]{6}$/)
      assert.notEqual(longA, longB)

      // --- Non-blocking #10: preexistingIssues vs newIssues separation (still valid: false when errors exist) ---
      const preexistingReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 111,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            mdx: '# Title\n\n![](https://example.com/missing-alt.png)\n\nKeep **bold** copy.\n',
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_paragraph_003',
                  propsPatch: { text: 'Updated copy without bold.' },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(preexistingReply.result.isError, true)
      const pre = preexistingReply.result.structuredContent
      assert.equal(pre.ok, false)
      assert.equal(pre.valid, false)
      assert.equal(
        pre.preexistingIssues.some((i: any) => i.code === 'missing_image_alt'),
        true
      )
      assert.equal(
        pre.newIssues.some((i: any) => i.code === 'missing_image_alt'),
        false
      )
      assert.equal(
        pre.newIssues.some((i: any) => i.code === 'inline_formatting_flattened'),
        true
      )
      assert.equal(pre.issues.length, pre.preexistingIssues.length + pre.newIssues.length)
    } finally {
      fx.cleanup()
    }
  })

  it('closes all round-2 audit blockers: no silent MDX drops, JSX container copy_only locks, section raw/experiment locks, and style_locked enforcement', async () => {
    const fx = makeFixture()
    try {
      const server = new CmsMcpServer({ ctx: fx.ctx })

      // --- Round-2 Blocker 1: Silent edits NEVER return ok: true, valid: true ---
      const silentCases: Array<{ id: number; name: string; mdx: string; patch: AstPatchRequest }> = [
        {
          id: 201,
          name: 'unknown prop body on paragraph',
          mdx: '# Title\n\nOriginal text.\n',
          patch: {
            schemaVersion: AST_PATCH_SCHEMA_VERSION,
            ops: [
              {
                op: 'update_block',
                sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                blockId: 'blk_paragraph_002',
                propsPatch: { body: 'New copy' },
              },
            ],
          },
        },
        {
          id: 202,
          name: 'wrong-typed text prop',
          mdx: '# Title\n\nOriginal text.\n',
          patch: {
            schemaVersion: AST_PATCH_SCHEMA_VERSION,
            ops: [
              {
                op: 'update_block',
                sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                blockId: 'blk_paragraph_002',
                propsPatch: { text: 42 },
              },
            ],
          },
        },
        {
          id: 203,
          name: 'out-of-range heading level 9',
          mdx: '# Title\n\nOriginal text.\n',
          patch: {
            schemaVersion: AST_PATCH_SCHEMA_VERSION,
            ops: [
              {
                op: 'update_block',
                sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                blockId: 'blk_heading_001',
                propsPatch: { level: 9 },
              },
            ],
          },
        },
        {
          id: 204,
          name: 'update_section styleOverrides & heading prop',
          mdx: '# Title\n\nOriginal text.\n',
          patch: {
            schemaVersion: AST_PATCH_SCHEMA_VERSION,
            ops: [
              {
                op: 'update_section',
                sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                variant: 'narrow',
                styleOverrides: { bg: '#ffffff' },
                propsPatch: { heading: 'Dropped heading' },
              },
            ],
          },
        },
        {
          id: 205,
          name: 'update_section propsPatch.title (non-empty diff, unchanged MDX)',
          mdx: '# Title\n\nOriginal text.\n',
          patch: {
            schemaVersion: AST_PATCH_SCHEMA_VERSION,
            ops: [
              {
                op: 'update_section',
                sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                propsPatch: { title: 'Changed Section Title Only' },
              },
            ],
          },
        },
        {
          id: 206,
          name: 'bind_universal_ref unrepresentable in MDX',
          mdx: '# Title\n\nOriginal text.\n',
          patch: {
            schemaVersion: AST_PATCH_SCHEMA_VERSION,
            ops: [
              {
                op: 'bind_universal_ref',
                targetId: 'blk_paragraph_002',
                sharedId: 'mod_shared',
                versionId: 'v1',
              },
            ],
          },
        },
      ]

      for (const tc of silentCases) {
        const reply = (await server.handleMessage({
          jsonrpc: '2.0',
          id: tc.id,
          method: 'tools/call',
          params: {
            name: 'cms_document_patch_dry_run',
            arguments: { mdx: tc.mdx, patch: tc.patch },
          },
        })) as any
        assert.equal(reply.result.isError, true, `${tc.name}: expected isError=true`)
        assert.equal(reply.result.structuredContent.ok, false, `${tc.name}: expected ok=false`)
        assert.equal(reply.result.structuredContent.valid, false, `${tc.name}: expected valid=false`)
        assert.ok(
          reply.result.structuredContent.issues.some((i: any) => i.code === 'unrepresentable_in_mdx'),
          `${tc.name}: expected unrepresentable_in_mdx issue`
        )
      }

      // Variant sync works cleanly: update_block { variant: "warning" } on Callout and { variant: "numbered" } on bullet item
      const variantSyncReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 210,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            mdx: '# Title\n\n<Callout type="info" title="Note">Body.</Callout>\n\n- Bullet item\n',
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_callout_002',
                  variant: 'warning',
                },
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_list_item_003',
                  variant: 'numbered',
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(variantSyncReply.result.isError, undefined)
      assert.equal(variantSyncReply.result.structuredContent.valid, true)
      assert.match(variantSyncReply.result.structuredContent.mdxPreview, /<Callout type="warning"/)
      assert.match(variantSyncReply.result.structuredContent.mdxPreview, /1\. Bullet item/)

      // --- Round-2 Blocker 2: copy_only on all 6 JSX containers blocks unescaped MDX injection ---
      const faqAst: ArchwayPageDocumentV1 = {
        schemaVersion: 'archway-page-block/1',
        pageKey: 'faq_copy_only',
        slug: '/faq-copy-only',
        pageKind: 'editorial',
        seo: { title: 'FAQ Copy Only' },
        sections: [
          {
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            role: 'editorial',
            slot: 'main',
            componentType: 'archway.mdx_section@1',
            props: { title: 'FAQ' },
            blocks: [
              {
                blockId: 'blk_faq_001',
                role: 'faq',
                componentType: 'archway.mdx_faq@1',
                props: { question: 'Safe?', text: 'Yes.' },
                lock: { mode: 'copy_only' },
              },
            ],
          },
        ],
      }
      const faqInject = applyEditorialAstPatch(faqAst, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_faq_001',
            propsPatch: { text: '</FAQ>\n\n<Injected />\n\n<FAQ question="x">y' },
          },
        ],
      })
      assert.equal(faqInject.ok, false)
      if (!faqInject.ok) {
        assert.equal(faqInject.errors[0]?.code, 'lock_violation')
        assert.equal(faqInject.errors[0]?.lockMode, 'locked')
      }

      // --- Round-2 Blocker 3: Section raw/code lock widening & set_experiment_variant bypass ---
      const rawSecAst: ArchwayPageDocumentV1 = {
        schemaVersion: 'archway-page-block/1',
        pageKey: 'raw_sec_exp',
        slug: '/raw-sec-exp',
        pageKind: 'editorial',
        seo: { title: 'Raw Sec' },
        sections: [
          {
            sectionId: 'sec_raw_01',
            role: 'custom',
            slot: 'main',
            componentType: 'archway.mdx_raw@1',
            props: { text: '<SafeWidget />' },
            lock: { mode: 'copy_only' },
          },
        ],
      }
      const rawSecWidenReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 211,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            pageAst: rawSecAst,
            sectionLocks: { sec_raw_01: { mode: 'copy_only', editableProps: ['text'] } },
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_section',
                  sectionId: 'sec_raw_01',
                  propsPatch: { text: '<Hijacked />' },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(rawSecWidenReply.result.isError, true)
      assert.equal(rawSecWidenReply.result.structuredContent.errors[0]?.code, 'lock_violation')

      const rawSecExp = applyEditorialAstPatch(rawSecAst, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'set_experiment_variant',
            sectionId: 'sec_raw_01',
            experimentKey: 'exp_inject',
            variantKey: 'v_evil',
            propsPatch: { text: '<Injected />' },
          },
        ],
      })
      assert.equal(rawSecExp.ok, false)
      if (!rawSecExp.ok) {
        assert.equal(rawSecExp.errors[0]?.code, 'lock_violation')
      }

      // --- Round-2 Blocker 4: style_locked blocks calloutType/ordered, delete+reinsert, insert_block, universalRef, & locked child guards ---
      const styleLockedDoc = vBlocksToPageAst(
        parseMdxToBlocks(
          '# Title\n\n<Callout type="info" title="Keep Style">Copy.</Callout>\n\n- Bullet\n'
        ),
        {
          pageKey: 'style_locked_hardening',
          slug: '/style-locked-hardening',
          title: 'Style Locked',
          blockLocks: {
            blk_callout_002: { mode: 'style_locked', reason: 'Visual style locked' },
            blk_list_item_003: { mode: 'style_locked', reason: 'List style locked' },
          },
        }
      )

      const calloutTypeBlocked = applyEditorialAstPatch(styleLockedDoc, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_callout_002',
            propsPatch: { calloutType: 'error' },
          },
        ],
      })
      assert.equal(calloutTypeBlocked.ok, false)
      if (!calloutTypeBlocked.ok) assert.equal(calloutTypeBlocked.errors[0]?.lockMode, 'style_locked')

      const orderedBlocked = applyEditorialAstPatch(styleLockedDoc, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_list_item_003',
            propsPatch: { ordered: true },
          },
        ],
      })
      assert.equal(orderedBlocked.ok, false)
      if (!orderedBlocked.ok) assert.equal(orderedBlocked.errors[0]?.lockMode, 'style_locked')

      const deleteReinsertStyle = applyEditorialAstPatch(styleLockedDoc, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          { op: 'delete_node', targetId: 'blk_callout_002' },
          {
            op: 'insert_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            block: {
              blockId: 'blk_callout_002',
              role: 'editorial',
              componentType: 'archway.mdx_callout@1',
              variant: 'error',
              props: { calloutType: 'error', title: 'Hijacked', text: 'Bypassed' },
            },
          },
        ],
      })
      assert.equal(deleteReinsertStyle.ok, false)
      if (!deleteReinsertStyle.ok) assert.equal(deleteReinsertStyle.errors[0]?.lockMode, 'style_locked')

      // Unlocked parent section cannot hide a locked child block via showIf
      const lockedChildDoc = vBlocksToPageAst(parseMdxToBlocks('# Title\n\nLegal disclosure.\n'), {
        pageKey: 'locked_child_showif',
        slug: '/locked-child',
        title: 'Locked Child',
        blockLocks: { blk_paragraph_002: { mode: 'locked', reason: 'Legal' } },
      })
      const hideChild = applyEditorialAstPatch(lockedChildDoc, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'update_section',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            showIf: { field: 'viewer.x', op: 'eq', value: 'never' },
          },
        ],
      })
      assert.equal(hideChild.ok, false)
      if (!hideChild.ok) assert.equal(hideChild.errors[0]?.code, 'lock_violation')

      // mailto: and tel: links pass editorial URL lint cleanly
      const contactReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 212,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            mdx: '# Contact\n\nEmail [support](mailto:support@example.com) or call [desk](tel:+1-555-0100).\n',
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_heading_001',
                  propsPatch: { text: 'Contact Us' },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(contactReply.result.isError, undefined)
      assert.equal(contactReply.result.structuredContent.valid, true)

      // --- Final Opus audit regressions 1-3 ---
      // 1a. Caller-supplied copy_only["calloutType"] CANNOT unlock a style_locked callout
      const styleLockedCalloutAst = vBlocksToPageAst(
        parseMdxToBlocks('# Title\n\n<Callout type="info" title="Keep">Body.</Callout>\n'),
        {
          pageKey: 'ortho_style_copy',
          slug: '/ortho-style-copy',
          title: 'Ortho Style Copy',
          blockLocks: { blk_callout_002: { mode: 'style_locked' } },
        }
      )
      const callerStyleBypass = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 213,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            pageAst: styleLockedCalloutAst,
            blockLocks: { blk_callout_002: { mode: 'copy_only', editableProps: ['calloutType'] } },
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_callout_002',
                  propsPatch: { calloutType: 'error' },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(callerStyleBypass.result.isError, true)
      assert.equal(callerStyleBypass.result.structuredContent.errors[0]?.code, 'lock_violation')

      // 1b. Parent style_locked section + child copy_only["calloutType"] still blocks calloutType
      const parentStyleChildCopy = vBlocksToPageAst(
        parseMdxToBlocks('# Title\n\n<Callout type="info" title="Keep">Body.</Callout>\n'),
        {
          pageKey: 'parent_style_child_copy',
          slug: '/parent-style-child-copy',
          title: 'Parent Style Child Copy',
          sectionLocks: { [EDITORIAL_DEFAULT_SECTION_ID]: { mode: 'style_locked' } },
          blockLocks: { blk_callout_002: { mode: 'copy_only', editableProps: ['calloutType'] } },
        }
      )
      const parentChildStyleBypass = applyEditorialAstPatch(parentStyleChildCopy, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_callout_002',
            propsPatch: { calloutType: 'error' },
          },
        ],
      })
      assert.equal(parentChildStyleBypass.ok, false)
      if (!parentChildStyleBypass.ok) {
        assert.equal(parentChildStyleBypass.errors[0]?.code, 'lock_violation')
      }

      // 2. Batched patch combining a valid paragraph edit with a dropped section title change MUST fail closed
      const batchedDropReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 214,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            mdx: '# Title\n\nOriginal paragraph.\n',
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'update_section',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  propsPatch: { title: 'Silently Dropped Section Title' },
                },
                {
                  op: 'update_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  blockId: 'blk_paragraph_002',
                  propsPatch: { text: 'Real paragraph edit.' },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(batchedDropReply.result.isError, true)
      assert.equal(batchedDropReply.result.structuredContent.valid, false)
      assert.ok(
        batchedDropReply.result.structuredContent.issues.some(
          (i: any) => i.code === 'unrepresentable_in_mdx' && i.path === 'page.sections[0].props.title'
        )
      )

      // 3. style_locked on archway.mdx_raw@1 blocks swapping component/styling via propsPatch.text
      const rawStyleLocked = vBlocksToPageAst(
        parseMdxToBlocks('# Title\n\n<PricingTable theme="brand" />\n'),
        {
          pageKey: 'raw_style_locked',
          slug: '/raw-style-locked',
          title: 'Raw Style Locked',
          blockLocks: { blk_raw_002: { mode: 'style_locked' } },
        }
      )
      const rawStyleMut = applyEditorialAstPatch(rawStyleLocked, {
        schemaVersion: AST_PATCH_SCHEMA_VERSION,
        ops: [
          {
            op: 'update_block',
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            blockId: 'blk_raw_002',
            propsPatch: { text: '<OtherTable theme="red" />' },
          },
        ],
      })
      assert.equal(rawStyleMut.ok, false)
      if (!rawStyleMut.ok) {
        assert.equal(rawStyleMut.errors[0]?.code, 'lock_violation')
        assert.equal(rawStyleMut.errors[0]?.lockMode, 'style_locked')
      }

      // Round-4 Opus regressions: mdxBody-only unsafe image/figure/video & obfuscated JSX container content
      const mdxBodyBypassReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 215,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            mdx: '# Title\n\nSafe body.\n',
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'insert_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  block: {
                    blockId: 'blk_img_bypass',
                    role: 'editorial',
                    componentType: 'archway.mdx_image@1',
                    props: {},
                    mdxBody: [{ kind: 'image', src: 'http://localhost:8080/x.png', alt: '' }],
                  },
                },
                {
                  op: 'insert_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  block: {
                    blockId: 'blk_fig_bypass',
                    role: 'editorial',
                    componentType: 'archway.mdx_figure@1',
                    props: {},
                    mdxBody: [
                      {
                        kind: 'figure',
                        src: 'http://127.0.0.1/f.png',
                        alt: '',
                        caption: '',
                        width: '',
                        height: '',
                      },
                    ],
                  },
                },
                {
                  op: 'insert_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  block: {
                    blockId: 'blk_vid_bypass',
                    role: 'editorial',
                    componentType: 'archway.mdx_video@1',
                    props: {},
                    mdxBody: [{ kind: 'video', url: 'http://evil.example/v' }],
                  },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(mdxBodyBypassReply.result.isError, true)
      assert.equal(mdxBodyBypassReply.result.structuredContent.valid, false)
      assert.ok(
        mdxBodyBypassReply.result.structuredContent.issues.some((i: any) => i.code === 'unsafe_url')
      )
      assert.ok(
        mdxBodyBypassReply.result.structuredContent.issues.some(
          (i: any) => i.code === 'missing_image_alt'
        )
      )

      const obfuscatedContainerReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 216,
        method: 'tools/call',
        params: {
          name: 'cms_document_patch_dry_run',
          arguments: {
            mdx: '# Title\n\nSafe body.\n',
            patch: {
              schemaVersion: AST_PATCH_SCHEMA_VERSION,
              ops: [
                {
                  op: 'insert_block',
                  sectionId: EDITORIAL_DEFAULT_SECTION_ID,
                  block: {
                    blockId: 'blk_tldr_bypass',
                    role: 'editorial',
                    componentType: 'archway.mdx_tldr_box@1',
                    props: {
                      text: '- [Click](javascript&colon;alert(1))\n- ![](http://localhost/x.png)',
                    },
                  },
                },
              ],
            },
          },
        },
      })) as any
      assert.equal(obfuscatedContainerReply.result.isError, true)
      assert.equal(obfuscatedContainerReply.result.structuredContent.valid, false)
      assert.ok(
        obfuscatedContainerReply.result.structuredContent.issues.some(
          (i: any) => i.code === 'unsafe_url' && i.message.includes('javascript:alert(1)')
        )
      )
      assert.ok(
        obfuscatedContainerReply.result.structuredContent.issues.some(
          (i: any) => i.code === 'missing_image_alt'
        )
      )
    } finally {
      fx.cleanup()
    }
  })
})
