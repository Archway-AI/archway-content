import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkMdx from 'remark-mdx'
import type { Root, RootContent } from 'mdast'
import type { Heading, Paragraph, List, ListItem, Blockquote, Code, Image } from 'mdast'
import type { MdxJsxFlowElement, MdxJsxTextElement } from 'mdast-util-mdx-jsx'
import type { MdxValidation, VBlock, VInline } from './types.ts'
import {
  isLosslessNode,
  inlineToVInline,
  linkWrappedImage,
  componentPropsAreSupported,
  MODELED_COMPONENTS,
  staticProps,
  tryInlineToVInline,
} from './mapping.ts'

// ---------------------------------------------------------------------------
// Processor (created once, frozen on first parse)
// ---------------------------------------------------------------------------

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkMdx)

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Validate MDX syntax (remark-parse + remark-gfm + remark-mdx).
 * Returns `{ ok: true }` on valid syntax or `{ ok: false, errors }` with the parser diagnostic.
 */
export function validateMdx(mdx: string): MdxValidation {
  try {
    processor.parse(mdx)
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, errors: [message] }
  }
}

export interface MdxSemanticUrlFinding {
  readonly kind: 'link' | 'image' | 'definition' | 'jsx_attr'
  readonly url: string
  readonly attr?: string
  readonly component?: string
}

export interface MdxSemanticMissingAltFinding {
  readonly kind: 'image' | 'jsx_element'
  readonly src?: string
  readonly component?: string
}

export interface MdxSemanticAudit {
  readonly urls: readonly MdxSemanticUrlFinding[]
  readonly missingAlts: readonly MdxSemanticMissingAltFinding[]
  readonly h1Count: number
}

const JSX_URL_ATTR_NAMES = new Set(['href', 'src', 'url', 'poster', 'action', 'formAction'])
const JSX_ALT_REQUIRED_COMPONENTS = new Set(['img', 'Image', 'Figure'])

function readStaticJsxAttrString(attr: unknown): string | undefined {
  if (!attr || typeof attr !== 'object') return undefined
  const rec = attr as Record<string, unknown>
  if (rec.type !== 'mdxJsxAttribute') return undefined
  if (typeof rec.value === 'string') return rec.value
  if (rec.value && typeof rec.value === 'object') {
    const expr = rec.value as Record<string, unknown>
    if (expr.type === 'mdxJsxAttributeValueExpression' && typeof expr.value === 'string') {
      const trimmed = expr.value.trim()
      if (
        (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'"))
      ) {
        return trimmed.slice(1, -1)
      }
    }
  }
  return undefined
}

/**
 * Walk the parsed mdast + MDX JSX tree (after remark decodes Markdown character references)
 * to collect every rendered URL, missing image/Figure alt text, and `<h1>` count across
 * standard blocks, raw MDX, and JSX container children.
 */
export function inspectMdxSemantics(mdx: string): MdxSemanticAudit {
  const urls: MdxSemanticUrlFinding[] = []
  const missingAlts: MdxSemanticMissingAltFinding[] = []
  let h1Count = 0

  let tree: Root
  try {
    tree = processor.parse(mdx) as Root
  } catch {
    return { urls, missingAlts, h1Count }
  }

  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    const rec = node as Record<string, unknown>
    const type = rec.type

    if (type === 'heading' && rec.depth === 1) {
      h1Count += 1
    } else if (type === 'link' && typeof rec.url === 'string') {
      urls.push({ kind: 'link', url: rec.url })
    } else if (type === 'definition' && typeof rec.url === 'string') {
      urls.push({ kind: 'definition', url: rec.url })
    } else if (type === 'image') {
      if (typeof rec.url === 'string') {
        urls.push({ kind: 'image', url: rec.url })
      }
      if (typeof rec.alt !== 'string' || rec.alt.trim().length === 0) {
        missingAlts.push({
          kind: 'image',
          ...(typeof rec.url === 'string' ? { src: rec.url } : {}),
        })
      }
    } else if (type === 'mdxJsxFlowElement' || type === 'mdxJsxTextElement') {
      const name = typeof rec.name === 'string' ? rec.name : ''
      if (name === 'h1') {
        h1Count += 1
      }
      const attrs = Array.isArray(rec.attributes) ? rec.attributes : []
      let altValue: string | undefined
      let hasDynamicAlt = false
      let srcValue: string | undefined
      for (const attr of attrs) {
        if (!attr || typeof attr !== 'object') continue
        const aRec = attr as Record<string, unknown>
        if (aRec.type !== 'mdxJsxAttribute' || typeof aRec.name !== 'string') continue
        const val = readStaticJsxAttrString(aRec)
        if (aRec.name === 'alt') {
          if (val !== undefined) altValue = val
          else if (aRec.value !== null && aRec.value !== undefined) hasDynamicAlt = true
        }
        if (aRec.name === 'src' && val !== undefined) srcValue = val
        if (JSX_URL_ATTR_NAMES.has(aRec.name) && val !== undefined) {
          urls.push({
            kind: 'jsx_attr',
            url: val,
            attr: aRec.name,
            ...(name ? { component: name } : {}),
          })
        }
      }
      if (
        JSX_ALT_REQUIRED_COMPONENTS.has(name) &&
        !hasDynamicAlt &&
        (altValue === undefined || altValue.trim().length === 0)
      ) {
        missingAlts.push({
          kind: 'jsx_element',
          component: name,
          ...(srcValue !== undefined ? { src: srcValue } : {}),
        })
      }
    }

    if (Array.isArray(rec.children)) {
      for (const child of rec.children) walk(child)
    }
  }

  walk(tree)
  return { urls, missingAlts, h1Count }
}

/**
 * Parse MDX source text into a list of VBlocks.
 *
 * Modeled nodes (lossless) become typed VBlocks.
 * Everything else is captured byte-exact via source-offset slicing into a rawMdx block.
 */
export function parseMdxToBlocks(mdx: string): VBlock[] {
  const tree = processor.parse(mdx) as Root

  // Guard: if any top-level node lacks position info, fall back to whole-doc rawMdx
  const hasAllPositions = tree.children.every(
    (n) => n.position?.start?.offset != null && n.position?.end?.offset != null
  )
  if (!hasAllPositions || tree.children.length === 0) {
    const trimmed = mdx.replace(/\s+$/, '')
    if (trimmed === '') return []
    return [{ kind: 'rawMdx', text: trimmed }]
  }

  const blocks: VBlock[] = []

  const isSameKindList = (a: RootContent | undefined, b: RootContent | undefined): boolean =>
    a?.type === 'list' &&
    b?.type === 'list' &&
    Boolean((a as List).ordered) === Boolean((b as List).ordered)

  for (let i = 0; i < tree.children.length; i++) {
    const node = tree.children[i]
    const start = node.position!.start.offset!
    const end = node.position!.end.offset!
    const sourceSlice = mdx.slice(start, end)

    // Adjacent separate lists of the same kind (e.g. `- one\n\n* two`) would be coalesced
    // into a single list by blocksToMdx; preserve both byte-exact as rawMdx.
    if (
      node.type === 'list' &&
      (isSameKindList(tree.children[i - 1], node) || isSameKindList(node, tree.children[i + 1]))
    ) {
      blocks.push({ kind: 'rawMdx', text: sourceSlice })
      continue
    }

    // Handle MDX JSX flow elements (block components)
    if (node.type === 'mdxJsxFlowElement') {
      const jsx = node as unknown as MdxJsxFlowElement
      const name = jsx.name ?? ''
      if (MODELED_COMPONENTS.has(name)) {
        const props = staticProps(jsx)
        if (props !== null && componentPropsAreSupported(name, props)) {
          const componentBlock = tryMapFlowComponent(name, props, jsx)
          if (componentBlock !== null) {
            blocks.push(componentBlock)
            continue
          }
        }
      }
      // Fall through: unknown or non-static or unmapped body → rawMdx
      blocks.push({ kind: 'rawMdx', text: sourceSlice })
      continue
    }

    // Handle paragraph whose sole child is a mdxJsxTextElement for a modeled component.
    // This happens when the component tag + content are on one line without blank lines:
    //   <Callout type="warning">Be careful.</Callout>
    if (node.type === 'paragraph') {
      const para = node as Paragraph
      if (para.children.length === 1 && para.children[0].type === 'mdxJsxTextElement') {
        const textJsx = para.children[0] as unknown as MdxJsxTextElement
        const name = textJsx.name ?? ''
        if (MODELED_COMPONENTS.has(name)) {
          // staticProps works the same on MdxJsxTextElement (same attribute structure)
          const fakeFlow = textJsx as unknown as MdxJsxFlowElement
          const props = staticProps(fakeFlow)
          if (props !== null && componentPropsAreSupported(name, props)) {
            const componentBlock = tryMapInlineComponent(name, props, textJsx)
            if (componentBlock !== null) {
              blocks.push(componentBlock)
              continue
            }
          }
          // Props non-static → rawMdx
          blocks.push({ kind: 'rawMdx', text: sourceSlice })
          continue
        }
      }
    }

    if (isLosslessNode(node)) {
      const mapped = nodeToVBlocks(node)
      blocks.push(...mapped)
    } else {
      // Source-slice rawMdx — byte-exact
      blocks.push({ kind: 'rawMdx', text: sourceSlice })
    }
  }

  return blocks
}

// ---------------------------------------------------------------------------
// Internal: map a component JSX node to a VBlock (or null → rawMdx)
// ---------------------------------------------------------------------------

function tryMapFlowComponent(
  name: string,
  props: Record<string, string | number | boolean>,
  jsx: MdxJsxFlowElement
): VBlock | null {
  switch (name) {
    case 'Callout':
    case 'PullQuote': {
      // Content model: empty OR exactly one paragraph with supported inline
      const children = jsx.children
      if (children.length === 0) {
        return buildCalloutOrPullquote(name, props, [])
      }
      if (children.length === 1 && children[0].type === 'paragraph') {
        const para = children[0] as Paragraph
        const inline = tryInlineToVInline(para.children)
        return inline === null ? null : buildCalloutOrPullquote(name, props, inline)
      }
      // Multi-paragraph or list body → not supported
      return null
    }

    case 'Figure':
    case 'VideoEmbed':
      return jsx.children.length === 0 ? buildLeafComponent(name, props) : null

    default:
      return null
  }
}

function tryMapInlineComponent(
  name: string,
  props: Record<string, string | number | boolean>,
  jsx: MdxJsxTextElement
): VBlock | null {
  switch (name) {
    case 'Callout':
    case 'PullQuote': {
      const children = jsx.children
      if (children.length === 0) {
        return buildCalloutOrPullquote(name, props, [])
      }
      const inline = tryInlineToVInline(children)
      return inline === null ? null : buildCalloutOrPullquote(name, props, inline)
    }

    case 'Figure':
    case 'VideoEmbed':
      return jsx.children.length === 0 ? buildLeafComponent(name, props) : null

    default:
      return null
  }
}

function buildCalloutOrPullquote(
  name: string,
  props: Record<string, string | number | boolean>,
  inline: VInline[]
): VBlock {
  if (name === 'Callout') {
    return {
      kind: 'callout',
      calloutType: String(props.type ?? 'info'),
      title: String(props.title ?? ''),
      inline,
    }
  }
  return { kind: 'pullquote', author: String(props.author ?? ''), inline }
}

function buildLeafComponent(
  name: string,
  props: Record<string, string | number | boolean>
): VBlock {
  if (name === 'Figure') {
    return {
      kind: 'figure',
      src: String(props.src ?? ''),
      alt: String(props.alt ?? ''),
      caption: String(props.caption ?? ''),
      width: String(props.width ?? ''),
      height: String(props.height ?? ''),
    }
  }
  return { kind: 'video', url: String(props.url ?? '') }
}

// ---------------------------------------------------------------------------
// Internal: map a single lossless mdast node to one or more VBlocks
// ---------------------------------------------------------------------------

function nodeToVBlocks(node: RootContent): VBlock[] {
  switch (node.type) {
    case 'thematicBreak':
      return [{ kind: 'divider' }]

    case 'code': {
      const c = node as Code
      return [{ kind: 'code', language: c.lang ?? '', text: c.value }]
    }

    case 'heading': {
      const h = node as Heading
      return [
        {
          kind: 'heading',
          level: h.depth as 1 | 2 | 3 | 4 | 5 | 6,
          inline: inlineToVInline(h.children),
        },
      ]
    }

    case 'paragraph': {
      const p = node as Paragraph
      // Special case: image-only paragraph → image block
      if (p.children.length === 1 && p.children[0].type === 'image') {
        const img = p.children[0] as Image
        return [
          {
            kind: 'image',
            src: img.url,
            alt: img.alt ?? '',
            ...(img.title != null ? { title: img.title } : {}),
          },
        ]
      }
      // Clickable image `[![alt](src)](href)` → image block with href.
      const linked = linkWrappedImage(p)
      if (linked) {
        const { image: img, href } = linked
        return [
          {
            kind: 'image',
            src: img.url,
            alt: img.alt ?? '',
            ...(img.title != null ? { title: img.title } : {}),
            href,
          },
        ]
      }
      return [{ kind: 'paragraph', inline: inlineToVInline(p.children) }]
    }

    case 'blockquote': {
      const bq = node as Blockquote
      const para = bq.children[0] as Paragraph
      return [{ kind: 'quote', inline: inlineToVInline(para.children) }]
    }

    case 'list': {
      const list = node as List
      const kind = list.ordered ? 'numberedItem' : ('bulletItem' as const)
      return list.children.map((item) => {
        const li = item as ListItem
        const para = li.children[0] as Paragraph
        return { kind, inline: inlineToVInline(para.children) } as VBlock
      })
    }

    default: {
      if ((node as { type: string }).type === 'image') {
        const img = node as unknown as Image
        return [
          {
            kind: 'image',
            src: img.url,
            alt: img.alt ?? '',
            ...(img.title != null ? { title: img.title } : {}),
          },
        ]
      }
      return []
    }
  }
}
