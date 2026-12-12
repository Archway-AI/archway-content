import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  parseMdxToBlocks,
  blocksToMdx,
  validateMdx,
  MODELED_COMPONENTS,
  componentPropsAreSupported,
} from '../packages/mdx-blocks/src/index.ts'

function rt(mdx: string): string {
  return blocksToMdx(parseMdxToBlocks(mdx))
}

describe('@archwayai/mdx-blocks', () => {
  it('validates clean and broken MDX syntax cleanly', () => {
    assert.deepEqual(validateMdx('# Hello\n\n<Callout type="info">Fine.</Callout>\n'), { ok: true })
    const bad = validateMdx('<Callout type="info">Unclosed tag\n')
    assert.equal(bad.ok, false)
    assert.ok(Array.isArray(bad.errors) && bad.errors.length > 0)
  })

  it('round-trips standard prose semantically (heading, paragraph, lists, quote, code, divider)', () => {
    const mdx =
      '# Title\n\nA **bold** and _em_ and `code` and [link](https://example.com).\n\n- one\n- two\n\n1. first\n2. second\n\n> quote\n\n---\n\n```ts\nconst x = 1\n```\n'
    const out = rt(mdx)
    assert.match(out, /^# Title/m)
    assert.match(out, /\*\*bold\*\*/)
    assert.match(out, /\[link\]\(https:\/\/example\.com\)/)
    assert.match(out, /^- one\n- two$/m)
    assert.match(out, /^1\. first\n2\. second$/m)
    assert.match(out, /^> quote$/m)
    assert.ok(out.includes('\n---\n'))
    assert.ok(!out.includes('***'))
    assert.match(out, /```ts\nconst x = 1\n```/)
    assert.equal(rt(out), out)
  })

  it('preserves unknown JSX components, tables, task lists, expressions, code meta, and titled links byte-exact as rawMdx', () => {
    const cases: Array<[string, string]> = [
      [
        'unknown JSX component',
        '<NumberedSteps>\n  <Step number={1}>Do</Step>\n</NumberedSteps>',
      ],
      ['code fence with meta', '```ts {2,4-6}\na\nb\n```'],
      ['GFM task list', '- [x] Done task\n- [ ] Todo task'],
      ['GFM table', '| A | B |\n| - | - |\n| 1 | 2 |'],
      ['inline expression', 'Hello {world} there.'],
      ['titled link', 'See [docs](https://example.com "Read the docs") today.'],
      ['TLDRBox list body', '<TLDRBox>\n\n- a\n- b\n\n</TLDRBox>'],
    ]

    for (const [label, snippet] of cases) {
      const blocks = parseMdxToBlocks(`${snippet}\n`)
      assert.deepEqual(blocks, [{ kind: 'rawMdx', text: snippet }], `failed for ${label}`)
      assert.equal(blocksToMdx(blocks), `${snippet}\n`, `round-trip failed for ${label}`)
    }
  })

  it('models standalone images and clickable linked images losslessly with title/href preservation', () => {
    const plain = '![Alt text](https://example.com/img.png "My Title")\n'
    const plainBlocks = parseMdxToBlocks(plain)
    assert.equal(plainBlocks.length, 1)
    assert.equal(plainBlocks[0]?.kind, 'image')
    assert.equal(plainBlocks[0]?.kind === 'image' ? plainBlocks[0].title : undefined, 'My Title')
    assert.ok(rt(plain).includes('"My Title"'))

    const linked = '[![alt](https://example.com/a.png "T")](https://example.com/p)\n'
    const linkedBlocks = parseMdxToBlocks(linked)
    assert.equal(linkedBlocks.length, 1)
    assert.equal(linkedBlocks[0]?.kind, 'image')
    if (linkedBlocks[0]?.kind === 'image') {
      assert.equal(linkedBlocks[0].src, 'https://example.com/a.png')
      assert.equal(linkedBlocks[0].alt, 'alt')
      assert.equal(linkedBlocks[0].title, 'T')
      assert.equal(linkedBlocks[0].href, 'https://example.com/p')
    }
    const out = rt(linked)
    assert.ok(out.includes('"T"') && out.includes('](https://example.com/p)'))
    assert.equal(rt(out), out)

    // Clearing href reverts to a plain image
    if (linkedBlocks[0]?.kind === 'image') {
      delete linkedBlocks[0].href
    }
    const unlinked = blocksToMdx(linkedBlocks)
    assert.match(unlinked, /^!\[alt\]\(https:\/\/example\.com\/a\.png "T"\)/m)
    assert.ok(!/\]\(.*\)\]\(/.test(unlinked))
  })

  it('models Callout, PullQuote, Figure, and VideoEmbed and falls back cleanly on unsupported props/children', () => {
    assert.deepEqual([...MODELED_COMPONENTS].sort(), ['Callout', 'Figure', 'PullQuote', 'VideoEmbed'])

    const calloutMdx = '<Callout type="warning" title="Heads up">Be **careful** here.</Callout>\n'
    const calloutBlocks = parseMdxToBlocks(calloutMdx)
    assert.equal(calloutBlocks[0]?.kind, 'callout')
    if (calloutBlocks[0]?.kind === 'callout') {
      assert.equal(calloutBlocks[0].calloutType, 'warning')
      assert.equal(calloutBlocks[0].title, 'Heads up')
    }
    assert.match(blocksToMdx(calloutBlocks), /<Callout type="warning" title="Heads up">/)

    const pullMdx = '<PullQuote author="Ada">Great design removes friction.</PullQuote>\n'
    const pullBlocks = parseMdxToBlocks(pullMdx)
    assert.equal(pullBlocks[0]?.kind, 'pullquote')
    if (pullBlocks[0]?.kind === 'pullquote') {
      assert.equal(pullBlocks[0].author, 'Ada')
    }
    assert.match(blocksToMdx(pullBlocks), /<PullQuote author="Ada">/)

    const figMdx =
      '<Figure src="https://example.com/a.jpg" alt="A" width={1200} height={675} caption="Cap" />\n'
    const figBlocks = parseMdxToBlocks(figMdx)
    assert.equal(figBlocks[0]?.kind, 'figure')
    if (figBlocks[0]?.kind === 'figure') {
      assert.equal(figBlocks[0].width, '1200')
      assert.equal(figBlocks[0].height, '675')
      assert.equal(figBlocks[0].caption, 'Cap')
    }
    assert.match(blocksToMdx(figBlocks), /width=\{1200\}/)

    const videoMdx = '<VideoEmbed url="https://youtu.be/dQw4w9WgXcQ" />\n'
    const videoBlocks = parseMdxToBlocks(videoMdx)
    assert.equal(videoBlocks[0]?.kind, 'video')
    assert.equal(rt(videoMdx), videoMdx)

    // Unsupported props, dynamic expressions, wrong value shapes, or children fall back byte-exact
    const rawFallbacks = [
      '<Figure src="https://example.com/a.jpg" alt="A" priority />',
      '<VideoEmbed url="https://youtu.be/dQw4w9WgXcQ" title="Watch" />',
      '<Callout tone="urgent">Read this.</Callout>',
      '<PullQuote author={42}>Words.</PullQuote>',
      '<Figure src={hero.src} alt="A" />',
      '<Figure src="/image.jpg" alt="A">fallback text</Figure>',
      '<Callout>\n\nPara one.\n\nPara two.\n\n</Callout>',
      '<Callout>See [docs](https://example.com "Read docs").</Callout>',
    ]
    for (const raw of rawFallbacks) {
      const blocks = parseMdxToBlocks(`${raw}\n`)
      assert.deepEqual(blocks, [{ kind: 'rawMdx', text: raw }], `expected rawMdx for ${raw}`)
      assert.equal(blocksToMdx(blocks), `${raw}\n`)
    }
  })

  it('is idempotent on mixed documents and empty input', () => {
    assert.deepEqual(parseMdxToBlocks('   \n\n'), [])
    assert.equal(blocksToMdx([]), '\n')

    const mixed = `# Overview

Intro with **bold** and \`inline\`.

<Callout type="info" title="Note">Important detail.</Callout>

<CustomTable data={items} />

- item one
- item two
`
    const first = rt(mixed)
    const second = rt(first)
    assert.equal(second, first)
  })

  it('preserves loose lists, adjacent same-kind lists, soft newlines, mixed-format links, escaped JS strings, and empty Callout type via rawMdx', () => {
    const rawCases: Array<[string, string]> = [
      ['loose list (spread)', '- one\n\n- two'],
      ['soft newline between formatted spans', '**one**\n**two**'],
      ['mixed formatting inside link', 'See [one **two** three](https://example.com) now.'],
      ['escaped JS string literal prop', "<PullQuote author={'\\u0041da'}>Quote.</PullQuote>"],
      ['explicitly empty Callout type', '<Callout type="">Text</Callout>'],
    ]
    for (const [label, snippet] of rawCases) {
      const blocks = parseMdxToBlocks(`${snippet}\n`)
      assert.deepEqual(blocks, [{ kind: 'rawMdx', text: snippet }], `expected rawMdx for ${label}`)
      assert.equal(blocksToMdx(blocks), `${snippet}\n`, `round-trip failed for ${label}`)
      assert.equal(rt(rt(`${snippet}\n`)), rt(`${snippet}\n`), `not idempotent for ${label}`)
    }

    // Adjacent separate lists of the same kind must NOT merge into one list
    const sepLists = '- one\n\n* two\n'
    const sepBlocks = parseMdxToBlocks(sepLists)
    assert.deepEqual(sepBlocks, [
      { kind: 'rawMdx', text: '- one' },
      { kind: 'rawMdx', text: '* two' },
    ])
    assert.equal(blocksToMdx(sepBlocks), sepLists)
  })

  it('preserves bold/italic wrappers around inline code and empty link/image destinations', () => {
    const boldCode = 'Use **`code`** and *`ital`* here.\n'
    const outBoldCode = rt(boldCode)
    assert.match(outBoldCode, /\*\*`code`\*\*/)
    assert.match(outBoldCode, /[*_]`ital`[*_]/)
    assert.equal(rt(outBoldCode), outBoldCode)

    const emptyLink = 'Click [here]() today.\n'
    const outEmptyLink = rt(emptyLink)
    assert.match(outEmptyLink, /\[here\]\(\)/)
    assert.equal(rt(outEmptyLink), outEmptyLink)

    const emptyLinkedImg = '[![alt](https://example.com/a.png)]()\n'
    const outEmptyLinkedImg = rt(emptyLinkedImg)
    assert.match(outEmptyLinkedImg, /\[!\[alt\]\(https:\/\/example\.com\/a\.png\)\]\(\)/)
    assert.equal(rt(outEmptyLinkedImg), outEmptyLinkedImg)
  })

  it('guards against __proto__ props, duplicate props, unsafe integer literals, and prototype keys', () => {
    assert.equal(componentPropsAreSupported('toString', {}), false)
    assert.equal(componentPropsAreSupported('Callout', { toString: 'x' }), false)

    const guardCases: Array<[string, string]> = [
      ['__proto__ prop', '<Callout __proto__="x">Hi</Callout>'],
      ['duplicate JSX props', '<Callout type="info" type="warning">Hi</Callout>'],
      ['unsafe integer width', '<Figure src="/a.png" alt="a" width={999999999999999999999} />'],
      ['> MAX_SAFE_INTEGER width', '<Figure src="/a.png" alt="a" width={9007199254740993} />'],
    ]
    for (const [label, snippet] of guardCases) {
      const blocks = parseMdxToBlocks(`${snippet}\n`)
      assert.deepEqual(blocks, [{ kind: 'rawMdx', text: snippet }], `expected rawMdx for ${label}`)
      assert.equal(blocksToMdx(blocks), `${snippet}\n`)
    }
  })
})
