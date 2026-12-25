import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  EDITORIAL_DEFAULT_SECTION_ID,
  EDITORIAL_SECTION_COMPONENT_TYPE,
  PAGE_DOCUMENT_SCHEMA_VERSION,
  applyLocksToPageAst,
  blocksToMdx,
  editorialBlockSignifierAttributes,
  editorialSectionSignifierAttributes,
  mergeNodeLockPolicies,
  pageAstToVBlocks,
  parseMdxToBlocks,
  projectPageAstToVBlocks,
  vBlocksToPageAst,
  validateMdx,
  type ArchwayPageBlock,
  type ArchwayPageDocumentV1,
  type VBlock,
} from '../src/index.ts'

describe('@archwayai/mdx-blocks Block AST editorial adapter', () => {
  it('projects all 13 VBlock kinds to archway-page-block/1 and round-trips MDX losslessly including rawMdx', () => {
    const mdx = [
      '# Architecture Guide',
      '',
      'A **bold**, *italic*, `code`, and [linked](https://example.com/docs) paragraph.',
      '',
      '- First bullet',
      '- Second bullet',
      '',
      '1. Step one',
      '2. Step two',
      '',
      '> Quoted insight from **engineering**.',
      '',
      '```ts',
      'export const answer = 42',
      '```',
      '',
      '[![Hero Diagram](https://example.com/hero.png "Diagram Title")](https://example.com/view)',
      '',
      '---',
      '',
      '<Callout type="warning" title="Heads up">Check **locks** before patching.</Callout>',
      '',
      '<PullQuote author="Ada Lovelace">Simplicity scales better than cleverness.</PullQuote>',
      '',
      '<Figure src="https://example.com/arch.png" alt="System map" width={1200} height={630} caption="Editorial flow" />',
      '',
      '<VideoEmbed url="https://youtu.be/dQw4w9WgXcQ" />',
      '',
      '<TLDRBox>',
      '',
      '- Raw JSX stays byte-exact',
      '- Tables too',
      '',
      '</TLDRBox>',
      '',
      '| Col A | Col B |',
      '| ----- | ----- |',
      '| 1     | 2     |',
      '',
    ].join('\n')

    const parsed = parseMdxToBlocks(mdx)
    const canonicalMdx = blocksToMdx(parsed)

    const ast = vBlocksToPageAst(parsed, {
      pageKey: 'architecture_guide',
      slug: '/docs/architecture-guide',
      title: 'Architecture Guide',
      description: 'End-to-end editorial AST round-trip test.',
      sectionLocks: {
        [EDITORIAL_DEFAULT_SECTION_ID]: { mode: 'style_locked', reason: 'Brand layout locked' },
      },
      blockLocks: {
        blk_heading_001: { mode: 'copy_only', editableProps: ['text'], reason: 'Keep H1 tag' },
      },
    })

    assert.equal(ast.schemaVersion, PAGE_DOCUMENT_SCHEMA_VERSION)
    assert.equal(ast.pageKind, 'editorial')
    assert.equal(ast.pageKey, 'architecture_guide')
    assert.equal(ast.slug, '/docs/architecture-guide')
    assert.equal(ast.seo.title, 'Architecture Guide')
    assert.equal(ast.seo.description, 'End-to-end editorial AST round-trip test.')
    assert.equal(ast.sections.length, 1)

    const sec = ast.sections[0]!
    assert.equal(sec.sectionId, EDITORIAL_DEFAULT_SECTION_ID)
    assert.equal(sec.role, 'editorial')
    assert.equal(sec.slot, 'main')
    assert.equal(sec.componentType, EDITORIAL_SECTION_COMPONENT_TYPE)
    assert.equal(sec.lock?.mode, 'style_locked')

    const blocks = sec.blocks ?? []
    assert.equal(blocks.length, parsed.length)

    // Verify all 12 versioned component types + semantic roles + lossless mdxBody
    const componentTypes = new Set(blocks.map((b) => b.componentType))
    for (const expectedType of [
      'archway.mdx_heading@1',
      'archway.mdx_paragraph@1',
      'archway.mdx_list_item@1',
      'archway.mdx_quote@1',
      'archway.mdx_code@1',
      'archway.mdx_image@1',
      'archway.mdx_divider@1',
      'archway.mdx_callout@1',
      'archway.mdx_pullquote@1',
      'archway.mdx_figure@1',
      'archway.mdx_video@1',
      'archway.mdx_raw@1',
    ]) {
      assert.equal(componentTypes.has(expectedType), true, `missing ${expectedType}`)
    }

    assert.equal(blocks[0]?.blockId, 'blk_heading_001')
    assert.equal(blocks[0]?.lock?.mode, 'copy_only')
    assert.deepEqual(blocks[0]?.lock?.editableProps, ['text'])

    const quoteBlock = blocks.find((b) => b.componentType === 'archway.mdx_quote@1')
    assert.equal(quoteBlock?.role, 'social_proof')
    const pullquoteBlock = blocks.find((b) => b.componentType === 'archway.mdx_pullquote@1')
    assert.equal(pullquoteBlock?.role, 'social_proof')
    const rawBlocks = blocks.filter((b) => b.componentType === 'archway.mdx_raw@1')
    assert.equal(rawBlocks.length, 2)
    assert.equal(rawBlocks[0]?.role, 'custom')
    assert.equal(rawBlocks[1]?.role, 'custom')

    for (const blk of blocks) {
      if (blk.componentType === 'archway.mdx_raw@1') {
        assert.equal(Object.hasOwn(blk, 'mdxBody'), false)
        assert.equal(blk.mdxBody, undefined)
        assert.equal(typeof blk.props.text, 'string')
      } else {
        assert.equal(blk.mdxBody?.length, 1)
      }
    }

    // Round-trip back to VBlock[] and MDX
    const roundTrippedBlocks = pageAstToVBlocks(ast)
    assert.deepEqual(roundTrippedBlocks, parsed)
    assert.equal(blocksToMdx(roundTrippedBlocks), canonicalMdx)
  })

  it('reflects surgical prop edits while preserving untouched inline formatting and rawMdx verbatim', () => {
    const mdx = [
      '# Original Title',
      '',
      '<Callout type="info" title="Old Title">Keep **bold** formatting intact.</Callout>',
      '',
      '<Figure src="https://example.com/a.png" alt="Old alt" width={800} height={400} caption="Old cap" />',
      '',
      '<PullQuote author="Old Author">Keep *italic* quote.</PullQuote>',
      '',
      '<CustomWidget count={3} />',
      '',
    ].join('\n')

    const ast = vBlocksToPageAst(parseMdxToBlocks(mdx), {
      pageKey: 'surgical_test',
      slug: '/surgical-test',
      title: 'Surgical Test',
    })

    const blocks = ast.sections[0]!.blocks!
    const patchedDoc: ArchwayPageDocumentV1 = {
      ...ast,
      sections: [
        {
          ...ast.sections[0]!,
          blocks: blocks.map((blk) => {
            if (blk.componentType === 'archway.mdx_heading@1') {
              return { ...blk, props: { ...blk.props, level: 2, text: 'Updated Heading' } }
            }
            if (blk.componentType === 'archway.mdx_callout@1') {
              // Only update title; text stays unchanged so inline **bold** must survive losslessly.
              return { ...blk, props: { ...blk.props, title: 'New Title' } }
            }
            if (blk.componentType === 'archway.mdx_figure@1') {
              return { ...blk, props: { ...blk.props, alt: 'Updated alt', caption: 'New cap' } }
            }
            if (blk.componentType === 'archway.mdx_pullquote@1') {
              return { ...blk, props: { ...blk.props, author: 'Grace Hopper' } }
            }
            return blk
          }),
        },
      ],
    }

    const outMdx = blocksToMdx(pageAstToVBlocks(patchedDoc))
    assert.match(outMdx, /^## Updated Heading$/m)
    assert.match(outMdx, /<Callout type="info" title="New Title">/)
    assert.match(outMdx, /Keep \*\*bold\*\* formatting intact\./)
    assert.match(outMdx, /alt="Updated alt"/)
    assert.match(outMdx, /caption="New cap"/)
    assert.match(outMdx, /<PullQuote author="Grace Hopper">/)
    assert.match(outMdx, /Keep \*italic\* quote\.|Keep _italic_ quote\./)
    assert.ok(outMdx.includes('<CustomWidget count={3} />'))
  })

  it('reconstructs inserted blocks without mdxBody and empty editorial documents cleanly', () => {
    const emptyAst = vBlocksToPageAst([], {
      pageKey: 'empty_doc',
      slug: '/empty',
      title: 'Empty',
    })
    assert.equal(emptyAst.sections.length, 1)
    assert.deepEqual(pageAstToVBlocks(emptyAst), [])

    const insertedBlocks: ArchwayPageBlock[] = [
      {
        blockId: 'blk_ins_001',
        role: 'editorial',
        componentType: 'archway.mdx_paragraph@1',
        props: { text: 'Line one\nLine two' },
      },
      {
        blockId: 'blk_ins_002',
        role: 'editorial',
        componentType: 'archway.mdx_list_item@1',
        variant: 'numbered',
        props: { ordered: true, text: 'First step' },
      },
      {
        blockId: 'blk_ins_003',
        role: 'editorial',
        componentType: 'archway.mdx_callout@1',
        variant: 'success',
        props: { calloutType: 'success', title: 'Done', text: 'All checks green.' },
      },
      {
        blockId: 'blk_ins_004',
        role: 'editorial',
        componentType: 'archway.mdx_video@1',
        props: { url: 'https://youtu.be/abc123' },
      },
    ]

    const docWithInserted: ArchwayPageDocumentV1 = {
      ...emptyAst,
      sections: [{ ...emptyAst.sections[0]!, blocks: insertedBlocks }],
    }
    const vblocks: VBlock[] = pageAstToVBlocks(docWithInserted)
    assert.equal(vblocks.length, 4)
    assert.equal(vblocks[0]?.kind, 'paragraph')
    assert.equal(vblocks[1]?.kind, 'numberedItem')
    assert.equal(vblocks[2]?.kind, 'callout')
    assert.equal(vblocks[3]?.kind, 'video')
    const rendered = blocksToMdx(vblocks)
    assert.match(rendered, /1\. First step/)
    assert.match(rendered, /<Callout type="success" title="Done">/)
    assert.match(rendered, /<VideoEmbed url="https:\/\/youtu\.be\/abc123" \/>/)
  })

  it('emits HTML-escaped data-archway-* signifier attributes matching @archwayai/block-ast', () => {
    const ast = vBlocksToPageAst(parseMdxToBlocks('# Title\n'), {
      pageKey: 'page"a&<b\'>\u0000',
      slug: '/test',
      title: 'Title',
      sectionLocks: {
        [EDITORIAL_DEFAULT_SECTION_ID]: { mode: 'copy_only' },
      },
      blockLocks: {
        blk_heading_001: { mode: 'locked' },
      },
    })

    const secAttrs = editorialSectionSignifierAttributes(ast, ast.sections[0]!, 7)
    assert.deepEqual(secAttrs, {
      'data-archway-page': 'page&quot;a&amp;&lt;b&#39;&gt;',
      'data-archway-page-rev': '7',
      'data-archway-section': 'sec_editorial_01',
      'data-archway-role': 'editorial',
      'data-archway-component': 'archway.mdx_section@1',
      'data-archway-variant': 'prose',
      'data-archway-lock': 'copy_only',
    })

    const blkAttrs = editorialBlockSignifierAttributes(ast.sections[0]!.blocks![0]!)
    assert.deepEqual(blkAttrs, {
      'data-archway-block': 'blk_heading_001',
      'data-archway-role': 'editorial',
      'data-archway-component': 'archway.mdx_heading@1',
      'data-archway-slot': 'editorial',
      'data-archway-lock': 'locked',
    })

    const customSlotAttrs = editorialBlockSignifierAttributes(
      ast.sections[0]!.blocks![0]!,
      'hero"slot'
    )
    assert.equal(customSlotAttrs['data-archway-slot'], 'hero&quot;slot')

    assert.throws(
      () => editorialSectionSignifierAttributes(ast, ast.sections[0]!, -1),
      RangeError
    )
  })

  it('omits mdxBody for rawMdx blocks (wire parity with @archwayai/block-ast) while round-tripping verbatim from props.text', () => {
    const mdx = '<CustomHero mode="pro" />\n\n| A | B |\n| - | - |\n| 1 | 2 |\n'
    const parsed = parseMdxToBlocks(mdx)
    assert.equal(parsed.every((b) => b.kind === 'rawMdx'), true)

    const ast = vBlocksToPageAst(parsed, {
      pageKey: 'raw_parity',
      slug: '/raw-parity',
      title: 'Raw Parity',
    })
    const blocks = ast.sections[0]!.blocks!
    assert.equal(blocks.length, 2)
    for (const blk of blocks) {
      assert.equal(blk.componentType, 'archway.mdx_raw@1')
      assert.equal('mdxBody' in blk, false)
      assert.equal(blk.mdxBody, undefined)
    }
    assert.equal(JSON.stringify(ast).includes('"kind":"rawMdx"'), false)

    const projected = projectPageAstToVBlocks(ast)
    assert.deepEqual(projected.errors, [])
    assert.deepEqual(projected.warnings, [])
    assert.deepEqual(projected.blocks, parsed)
    assert.equal(blocksToMdx(projected.blocks), blocksToMdx(parsed))
  })

  it('serializes all advertised editorial JSX components and fails closed on unrepresentable MDX constructs', () => {
    const advertisedDoc: ArchwayPageDocumentV1 = {
      schemaVersion: PAGE_DOCUMENT_SCHEMA_VERSION,
      pageKey: 'advertised_components',
      slug: '/advertised',
      pageKind: 'editorial',
      seo: { title: 'Advertised' },
      sections: [
        {
          sectionId: EDITORIAL_DEFAULT_SECTION_ID,
          role: 'editorial',
          slot: 'main',
          componentType: EDITORIAL_SECTION_COMPONENT_TYPE,
          props: { title: 'Advertised' },
          blocks: [
            {
              blockId: 'blk_tldr_001',
              role: 'editorial',
              componentType: 'archway.mdx_tldr_box@1',
              props: { text: '- Point one\n- Point two' },
            },
            {
              blockId: 'blk_faq_002',
              role: 'faq',
              componentType: 'archway.mdx_faq@1',
              props: { question: 'Why "strict" checks?', text: 'Because silent drops corrupt docs.' },
            },
            {
              blockId: 'blk_steps_003',
              role: 'editorial',
              componentType: 'archway.mdx_numbered_steps@1',
              props: { title: 'Install', text: '  <Step number={1}>Run pnpm install</Step>' },
            },
            {
              blockId: 'blk_qa_004',
              role: 'editorial',
              componentType: 'archway.mdx_quick_answer@1',
              props: { text: 'Use surgical patches.' },
            },
            {
              blockId: 'blk_policy_005',
              role: 'editorial',
              componentType: 'archway.mdx_policy_summary@1',
              props: { text: 'Drafts are always human-approved.' },
            },
            {
              blockId: 'blk_diag_006',
              role: 'editorial',
              componentType: 'archway.mdx_diagnostic@1',
              props: { title: '1. Check config', open: true, text: 'Verify schemaVersion.' },
            },
          ],
        },
      ],
    }

    const projected = projectPageAstToVBlocks(advertisedDoc)
    assert.deepEqual(projected.errors, [])
    assert.deepEqual(projected.warnings, [])
    const rendered = blocksToMdx(projected.blocks)
    assert.equal(validateMdx(rendered).ok, true)
    assert.ok(rendered.includes('<TLDRBox>\n- Point one\n- Point two\n</TLDRBox>'))
    assert.ok(
      rendered.includes(
        '<FAQ question="Why &quot;strict&quot; checks?">Because silent drops corrupt docs.</FAQ>'
      )
    )
    assert.ok(rendered.includes('<NumberedSteps title="Install">'))
    assert.ok(rendered.includes('<QuickAnswer>Use surgical patches.</QuickAnswer>'))
    assert.ok(rendered.includes('<PolicySummary>Drafts are always human-approved.</PolicySummary>'))
    assert.ok(rendered.includes('<Diagnostic title="1. Check config" open>Verify schemaVersion.</Diagnostic>'))

    // Negative cases: multi-block mdxBody, unknown componentType, non-editorial section props,
    // conditional showIf, showOn !== "all", variants[], and missing FAQ question all fail closed.
    const unrepresentableDoc: ArchwayPageDocumentV1 = {
      schemaVersion: PAGE_DOCUMENT_SCHEMA_VERSION,
      pageKey: 'unrepresentable',
      slug: '/unrepresentable',
      pageKind: 'editorial',
      seo: { title: 'Unrepresentable' },
      sections: [
        {
          sectionId: 'sec_hero_01',
          role: 'hero',
          slot: 'above_fold',
          componentType: 'archway.hero_banner@1',
          props: { headline: 'Dropped headline', ctaHref: '/buy' },
          showIf: { field: 'viewer.plan', op: 'eq', value: 'pro' },
          showOn: 'desktop',
          variants: [{ variantKey: 'var_b', propsPatch: { headline: 'Variant B' } }],
          blocks: [
            {
              blockId: 'blk_multi_001',
              role: 'editorial',
              componentType: 'archway.mdx_paragraph@1',
              props: { text: 'Ignored' },
              mdxBody: [
                { kind: 'paragraph', inline: [{ text: 'One' }] },
                { kind: 'paragraph', inline: [{ text: 'Two' }] },
              ],
            },
            {
              blockId: 'blk_unknown_002',
              role: 'custom',
              componentType: 'acme.custom_card@1',
              props: { text: 'Should not become plain paragraph' },
            },
            {
              blockId: 'blk_cond_003',
              role: 'editorial',
              componentType: 'archway.mdx_paragraph@1',
              props: { text: 'Mobile only' },
              showIf: { field: 'viewer.country', op: 'eq', value: 'US' },
              showOn: 'mobile',
            },
            {
              blockId: 'blk_bad_faq_004',
              role: 'faq',
              componentType: 'archway.mdx_faq@1',
              props: { text: 'Missing question attr' },
            },
          ],
        },
      ],
    }

    const badProj = projectPageAstToVBlocks(unrepresentableDoc)
    assert.equal(badProj.errors.every((e) => e.code === 'unrepresentable_in_mdx'), true)
    const errorPaths = new Set(badProj.errors.map((e) => e.path))
    assert.equal(errorPaths.has('page.sections[0].showIf'), true)
    assert.equal(errorPaths.has('page.sections[0].showOn'), true)
    assert.equal(errorPaths.has('page.sections[0].variants'), true)
    assert.equal(errorPaths.has('page.sections[0].props'), true)
    assert.equal(errorPaths.has('page.sections[0].blocks[0].mdxBody'), true)
    assert.equal(errorPaths.has('page.sections[0].blocks[1].componentType'), true)
    assert.equal(errorPaths.has('page.sections[0].blocks[2].showIf'), true)
    assert.equal(errorPaths.has('page.sections[0].blocks[2].showOn'), true)
    assert.equal(errorPaths.has('page.sections[0].blocks[3].props.question'), true)
    // Unknown component and multi-block mdxBody are never silently turned into paragraphs
    assert.equal(
      badProj.blocks.some(
        (b) => b.kind === 'paragraph' && b.inline.some((s) => s.text.includes('Should not become'))
      ),
      false
    )
  })

  it('emits inline_formatting_flattened warning when plain-text edit strips formatted inline spans', () => {
    const ast = vBlocksToPageAst(
      parseMdxToBlocks('Keep **bold** and [linked](https://example.com) spans.\n\nPlain paragraph.\n'),
      { pageKey: 'inline_warn', slug: '/inline-warn', title: 'Inline Warn' }
    )
    // Editing formatted block text triggers warning; editing plain-only block does not
    const edited: ArchwayPageDocumentV1 = {
      ...ast,
      sections: [
        {
          ...ast.sections[0]!,
          blocks: ast.sections[0]!.blocks!.map((blk, i) =>
            i === 0
              ? { ...blk, props: { ...blk.props, text: 'Rewritten as plain text.' } }
              : { ...blk, props: { ...blk.props, text: 'Updated plain paragraph.' } }
          ),
        },
      ],
    }

    const res = projectPageAstToVBlocks(edited)
    assert.deepEqual(res.errors, [])
    assert.equal(res.warnings.length, 1)
    assert.equal(res.warnings[0]?.code, 'inline_formatting_flattened')
    assert.deepEqual(res.warnings[0]?.nodeIds, [EDITORIAL_DEFAULT_SECTION_ID, 'blk_paragraph_001'])
  })

  it('rejects non-digit or injected Figure width/height so blocksToMdx never emits injected JSX expressions', () => {
    for (const badDim of [
      '1200} onClick={alert(1)',
      '{1200}',
      '0',
      '0120',
      '-50',
      '1200px',
      '100000',
    ]) {
      const doc: ArchwayPageDocumentV1 = {
        schemaVersion: PAGE_DOCUMENT_SCHEMA_VERSION,
        pageKey: 'bad_figure',
        slug: '/bad-figure',
        pageKind: 'editorial',
        seo: { title: 'Bad Figure' },
        sections: [
          {
            sectionId: EDITORIAL_DEFAULT_SECTION_ID,
            role: 'editorial',
            slot: 'main',
            componentType: EDITORIAL_SECTION_COMPONENT_TYPE,
            props: {},
            blocks: [
              {
                blockId: 'blk_figure_001',
                role: 'editorial',
                componentType: 'archway.mdx_figure@1',
                props: {
                  src: 'https://example.com/pic.png',
                  alt: 'Safe alt',
                  width: badDim,
                  height: '630',
                },
              },
            ],
          },
        ],
      }
      const res = projectPageAstToVBlocks(doc)
      assert.equal(res.blocks.length, 0, `expected figure with width=${badDim} to be rejected`)
      assert.equal(res.errors.some((e) => e.code === 'unrepresentable_in_mdx'), true)

      // Even direct blocksToMdx never emits an expression for non-1..5 positive digits
      const direct = blocksToMdx([
        {
          kind: 'figure',
          src: 'https://example.com/pic.png',
          alt: 'Safe alt',
          caption: '',
          width: badDim,
          height: '630',
        },
      ])
      assert.equal(direct.includes(`width={${badDim}}`), false)
    }
  })

  it('enforces monotonic lock merges and fail-closed unknown_lock_target checks', () => {
    const mergedStrict = mergeNodeLockPolicies(
      { mode: 'locked', reason: 'Legal' },
      { mode: 'unlocked', reason: 'Attempted weaken' }
    )
    assert.equal(mergedStrict?.mode, 'locked')

    const mergedIntersect = mergeNodeLockPolicies(
      { mode: 'copy_only', editableProps: ['title', 'text', 'caption'] },
      { mode: 'copy_only', editableProps: ['text', 'alt'] }
    )
    assert.equal(mergedIntersect?.mode, 'copy_only')
    assert.deepEqual(mergedIntersect?.editableProps, ['text'])

    const mergedDisjoint = mergeNodeLockPolicies(
      { mode: 'copy_only', editableProps: ['title'] },
      { mode: 'copy_only', editableProps: ['text'] }
    )
    assert.deepEqual(mergedDisjoint?.editableProps, [])

    const ast = vBlocksToPageAst(parseMdxToBlocks('# Title\n'), {
      pageKey: 'lock_target_test',
      slug: '/lock-target',
      title: 'Lock Target',
    })
    const unknownLock = applyLocksToPageAst(ast, {
      sectionLocks: { sec_missing: { mode: 'locked' } },
      blockLocks: { blk_missing: { mode: 'copy_only' } },
    })
    assert.equal(unknownLock.ok, false)
    if (!unknownLock.ok) {
      assert.equal(unknownLock.error, 'unknown_lock_target')
      assert.deepEqual(unknownLock.unknownSectionIds, ['sec_missing'])
      assert.deepEqual(unknownLock.unknownBlockIds, ['blk_missing'])
    }

    assert.throws(
      () =>
        vBlocksToPageAst(parseMdxToBlocks('# Title\n'), {
          pageKey: 'bad_lock',
          slug: '/bad-lock',
          title: 'Bad Lock',
          blockLocks: { blk_nonexistent_999: { mode: 'locked' } },
        }),
      /unknown_lock_target/
    )

    // Section-level raw/code lock merge MUST NOT widen copy_only (without editableProps) -> editableProps: ["text"]
    const rawSectionDoc: ArchwayPageDocumentV1 = {
      schemaVersion: PAGE_DOCUMENT_SCHEMA_VERSION,
      pageKey: 'raw_section_lock',
      slug: '/raw-section-lock',
      pageKind: 'editorial',
      seo: { title: 'Raw Section Lock' },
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
    const mergedRawSec = applyLocksToPageAst(rawSectionDoc, {
      sectionLocks: { sec_raw_01: { mode: 'copy_only', editableProps: ['text'] } },
    })
    assert.equal(mergedRawSec.ok, true)
    if (mergedRawSec.ok) {
      assert.deepEqual(mergedRawSec.document.sections[0]?.lock?.editableProps, [])
    }
  })

  it('rejects unsupported block props, invalid prop types/ranges, unrepresentable metadata, and JSX tag breakouts', () => {
    const badNodesDoc: ArchwayPageDocumentV1 = {
      schemaVersion: PAGE_DOCUMENT_SCHEMA_VERSION,
      pageKey: 'strict_projection',
      slug: '/strict-projection',
      pageKind: 'editorial',
      seo: { title: 'Strict Projection' },
      themeOverride: { bg: '#ffffff' },
      sections: [
        {
          sectionId: EDITORIAL_DEFAULT_SECTION_ID,
          role: 'editorial',
          slot: 'main',
          componentType: EDITORIAL_SECTION_COMPONENT_TYPE,
          variant: 'narrow',
          styleOverrides: { bg: '#ffffff' },
          universalRef: { sharedId: 'mod_1', versionId: 'v1' },
          props: { title: 'Strict', heading: 'Unsupported section prop' },
          blocks: [
            {
              blockId: 'blk_para_bad_key',
              role: 'editorial',
              componentType: 'archway.mdx_paragraph@1',
              props: { body: 'Dropped copy' },
            },
            {
              blockId: 'blk_para_bad_type',
              role: 'editorial',
              componentType: 'archway.mdx_paragraph@1',
              props: { text: 42 },
            },
            {
              blockId: 'blk_heading_bad_level',
              role: 'editorial',
              componentType: 'archway.mdx_heading@1',
              props: { level: 9, text: 'Out of range' },
            },
            {
              blockId: 'blk_callout_mismatch',
              role: 'editorial',
              componentType: 'archway.mdx_callout@1',
              variant: 'warning',
              props: { calloutType: 'info', title: 'T', text: 'Mismatch' },
            },
            {
              blockId: 'blk_list_mismatch',
              role: 'editorial',
              componentType: 'archway.mdx_list_item@1',
              variant: 'numbered',
              props: { ordered: false, text: 'Mismatch' },
            },
            {
              blockId: 'blk_offer_ref',
              role: 'editorial',
              componentType: 'archway.mdx_paragraph@1',
              offerSlotKey: 'hero_slot',
              universalRef: { sharedId: 'mod_2', versionId: 'v1' },
              props: { text: 'Has unrepresentable metadata' },
            },
            {
              blockId: 'blk_faq_breakout',
              role: 'faq',
              componentType: 'archway.mdx_faq@1',
              props: {
                question: 'Safe?',
                text: '</FAQ>\n\n<Injected />\n\n<FAQ question="x">y',
              },
            },
            {
              blockId: 'blk_faq_multiroot',
              role: 'faq',
              componentType: 'archway.mdx_faq@1',
              props: {
                text: '<FAQ question="a">1</FAQ>\n\n<Injected />\n\n<FAQ question="b">2</FAQ>',
              },
            },
          ],
        },
      ],
    }

    const res = projectPageAstToVBlocks(badNodesDoc)
    assert.equal(res.errors.every((e) => e.code === 'unrepresentable_in_mdx'), true)
    const paths = new Set(res.errors.map((e) => e.path))
    assert.equal(paths.has('page.themeOverride'), true)
    assert.equal(paths.has('page.sections[0].styleOverrides'), true)
    assert.equal(paths.has('page.sections[0].universalRef'), true)
    assert.equal(paths.has('page.sections[0].variant'), true)
    assert.equal(paths.has('page.sections[0].props'), true)
    assert.equal(paths.has('page.sections[0].blocks[0].props'), true)
    assert.equal(paths.has('page.sections[0].blocks[1].props.text'), true)
    assert.equal(paths.has('page.sections[0].blocks[2].props.level'), true)
    assert.equal(paths.has('page.sections[0].blocks[3].variant'), true)
    assert.equal(paths.has('page.sections[0].blocks[4].variant'), true)
    assert.equal(paths.has('page.sections[0].blocks[5].universalRef'), true)
    assert.equal(paths.has('page.sections[0].blocks[5].offerSlotKey'), true)
    assert.equal(paths.has('page.sections[0].blocks[6].props.text'), true)
    assert.equal(paths.has('page.sections[0].blocks[7].props.question'), true)
  })
})
