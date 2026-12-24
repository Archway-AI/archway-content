import { toMarkdown } from 'mdast-util-to-markdown'
import { gfmToMarkdown } from 'mdast-util-gfm'
import { mdxToMarkdown } from 'mdast-util-mdx'
import type {
  Root,
  RootContent,
  Heading,
  Paragraph,
  Blockquote,
  Code,
  Image,
  Link,
  ThematicBreak,
  List,
  ListItem,
} from 'mdast'
import type {
  MdxJsxFlowElement,
  MdxJsxAttribute,
  MdxJsxAttributeValueExpression,
} from 'mdast-util-mdx-jsx'
import type { VBlock, VInline } from './types.ts'
import { vInlineToMdast } from './mapping.ts'

// ---------------------------------------------------------------------------
// Serializer options (shared)
// ---------------------------------------------------------------------------

const TO_MARKDOWN_OPTS = {
  extensions: [gfmToMarkdown(), mdxToMarkdown()],
  bullet: '-' as const,
  fences: true,
  rule: '-' as const,
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Serialize a list of VBlocks back to MDX source.
 *
 * Modeled blocks are reconstructed as mdast and serialized via toMarkdown.
 * rawMdx blocks are emitted verbatim (never through toMarkdown).
 * Blocks are joined with blank lines, and the result ends with a single
 * trailing newline.
 */
export function blocksToMdx(blocks: VBlock[]): string {
  if (blocks.length === 0) return '\n'

  const segments: string[] = []
  let modeledBuffer: RootContent[] = []

  function flushModeled(): void {
    if (modeledBuffer.length === 0) return
    const root: Root = { type: 'root', children: modeledBuffer }
    const str = toMarkdown(root, TO_MARKDOWN_OPTS).replace(/\n$/, '')
    segments.push(str)
    modeledBuffer = []
  }

  let i = 0
  while (i < blocks.length) {
    const block = blocks[i]

    if (block.kind === 'rawMdx') {
      flushModeled()
      segments.push(block.text)
      i++
      continue
    }

    if (block.kind === 'bulletItem' || block.kind === 'numberedItem') {
      const ordered = block.kind === 'numberedItem'
      const items: ListItem[] = []
      while (i < blocks.length) {
        const cur = blocks[i]
        if (cur.kind !== 'bulletItem' && cur.kind !== 'numberedItem') break
        if ((cur.kind === 'numberedItem') !== ordered) break
        const para: Paragraph = {
          type: 'paragraph',
          children: vInlineToMdast(cur.inline),
        }
        const li: ListItem = { type: 'listItem', spread: false, children: [para] }
        items.push(li)
        i++
      }
      const list: List = { type: 'list', ordered, spread: false, children: items }
      modeledBuffer.push(list)
      continue
    }

    const node = vBlockToMdast(block)
    if (node) modeledBuffer.push(node)
    i++
  }

  flushModeled()

  return segments.join('\n\n') + '\n'
}

// ---------------------------------------------------------------------------
// Internal helpers for component block serialization
// ---------------------------------------------------------------------------

function strAttr(name: string, value: string): MdxJsxAttribute {
  return { type: 'mdxJsxAttribute', name, value }
}

function numericAttr(name: string, value: string): MdxJsxAttribute {
  if (/^[1-9]\d{0,4}$/.test(value)) {
    const expr: MdxJsxAttributeValueExpression = {
      type: 'mdxJsxAttributeValueExpression',
      value,
    }
    return { type: 'mdxJsxAttribute', name, value: expr }
  }
  return strAttr(name, value)
}

function jsxLeaf(name: string, attrs: MdxJsxAttribute[]): MdxJsxFlowElement {
  return {
    type: 'mdxJsxFlowElement',
    name,
    attributes: attrs,
    children: [],
  } as unknown as MdxJsxFlowElement
}

function jsxInline(name: string, attrs: MdxJsxAttribute[], inline: VInline[]): MdxJsxFlowElement {
  const para: Paragraph = { type: 'paragraph', children: vInlineToMdast(inline) }
  return {
    type: 'mdxJsxFlowElement',
    name,
    attributes: attrs,
    children: [para],
  } as unknown as MdxJsxFlowElement
}

// ---------------------------------------------------------------------------
// Internal: map a single (non-list, non-rawMdx) VBlock to an mdast node
// ---------------------------------------------------------------------------

function vBlockToMdast(block: VBlock): RootContent | null {
  switch (block.kind) {
    case 'divider':
      return { type: 'thematicBreak' } as ThematicBreak

    case 'image': {
      const image: Image = {
        type: 'image',
        url: block.src,
        alt: block.alt,
        title: block.title ?? null,
      }
      // Clickable image → wrap in a link inside a paragraph so mdast stays strictly valid
      // and serializes as `[![alt](src)](href)`. Check `!== undefined` so empty href `""`
      // still preserves the link wrapper.
      if (block.href !== undefined) {
        const link: Link = { type: 'link', url: block.href, title: null, children: [image] }
        return { type: 'paragraph', children: [link] } as Paragraph
      }
      return { type: 'paragraph', children: [image] } as Paragraph
    }

    case 'code':
      return {
        type: 'code',
        lang: block.language || null,
        meta: null,
        value: block.text,
      } as Code

    case 'heading':
      return {
        type: 'heading',
        depth: block.level,
        children: vInlineToMdast(block.inline),
      } as Heading

    case 'paragraph':
      return {
        type: 'paragraph',
        children: vInlineToMdast(block.inline),
      } as Paragraph

    case 'quote': {
      const para: Paragraph = {
        type: 'paragraph',
        children: vInlineToMdast(block.inline),
      }
      return {
        type: 'blockquote',
        children: [para],
      } as Blockquote
    }

    case 'callout': {
      const attrs: MdxJsxAttribute[] = []
      // Always emit `type` (even if empty string) so omitted vs explicit empty type stay distinct
      // and round-trip idempotently.
      attrs.push(strAttr('type', block.calloutType))
      if (block.title) attrs.push(strAttr('title', block.title))
      return jsxInline('Callout', attrs, block.inline) as unknown as RootContent
    }

    case 'pullquote': {
      const attrs: MdxJsxAttribute[] = []
      if (block.author) attrs.push(strAttr('author', block.author))
      return jsxInline('PullQuote', attrs, block.inline) as unknown as RootContent
    }

    case 'figure': {
      const attrs: MdxJsxAttribute[] = []
      if (block.src) attrs.push(strAttr('src', block.src))
      if (block.alt) attrs.push(strAttr('alt', block.alt))
      if (block.width) attrs.push(numericAttr('width', block.width))
      if (block.height) attrs.push(numericAttr('height', block.height))
      if (block.caption) attrs.push(strAttr('caption', block.caption))
      return jsxLeaf('Figure', attrs) as unknown as RootContent
    }

    case 'video': {
      const attrs: MdxJsxAttribute[] = []
      if (block.url) attrs.push(strAttr('url', block.url))
      return jsxLeaf('VideoEmbed', attrs) as unknown as RootContent
    }

    case 'rawMdx':
    case 'bulletItem':
    case 'numberedItem':
      return null

    default:
      return null
  }
}
