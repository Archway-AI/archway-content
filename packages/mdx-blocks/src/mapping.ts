import type {
  RootContent,
  PhrasingContent,
  Heading,
  Paragraph,
  List,
  ListItem,
  Blockquote,
  Code,
  Image,
  Strong,
  Emphasis,
  InlineCode,
  Link,
  Break,
  Text,
} from 'mdast'
import type {
  MdxJsxFlowElement,
  MdxJsxAttribute,
  MdxJsxExpressionAttribute,
  MdxJsxAttributeValueExpression,
} from 'mdast-util-mdx-jsx'
import type { VInline } from './types.ts'

// ---------------------------------------------------------------------------
// Supported inline node types — nodes that map losslessly to VInline
// ---------------------------------------------------------------------------

export const SUPPORTED_INLINE = new Set([
  'text',
  'strong',
  'emphasis',
  'inlineCode',
  'link',
  'break',
])

// ---------------------------------------------------------------------------
// Lossless predicate
// ---------------------------------------------------------------------------

function inlineAreSupported(nodes: PhrasingContent[]): boolean {
  return tryInlineToVInline(nodes) !== null
}

/**
 * Detect a paragraph whose sole child is a link wrapping a single image —
 * the mdast shape of a clickable image `[![alt](src)](href)`. Returns the
 * `{ image, href }` pair, or null. A link with a title is excluded so it
 * round-trips byte-exact as rawMdx instead (the image VBlock has no link-title
 * slot). Shared by `isLosslessNode` and `nodeToVBlocks` so both agree.
 */
export function linkWrappedImage(p: Paragraph): { image: Image; href: string } | null {
  if (p.children.length !== 1 || p.children[0].type !== 'link') return null
  const link = p.children[0] as Link
  if (link.title != null && link.title !== '') return null
  if (link.children.length !== 1 || link.children[0].type !== 'image') return null
  return { image: link.children[0] as Image, href: link.url }
}

/**
 * Returns true if the node can be losslessly modeled as a VBlock.
 * Everything else must be source-sliced into a rawMdx block.
 */
export function isLosslessNode(node: RootContent): boolean {
  switch (node.type) {
    case 'thematicBreak':
      return true

    case 'code': {
      const c = node as Code
      // meta present → non-standard (e.g. `{2,4-6}`) → raw
      return !c.meta
    }

    case 'heading': {
      const h = node as Heading
      return inlineAreSupported(h.children)
    }

    case 'paragraph': {
      const p = node as Paragraph
      // Special case: a paragraph whose only child is an image node is
      // treated as a lossless image block (remark always wraps images in paras)
      if (p.children.length === 1 && p.children[0].type === 'image') return true
      // Clickable image `[![alt](src)](href)` → lossless image block with href.
      if (linkWrappedImage(p)) return true
      return inlineAreSupported(p.children)
    }

    case 'blockquote': {
      const bq = node as Blockquote
      // Must be exactly one paragraph child with supported inline
      if (bq.children.length !== 1) return false
      const child = bq.children[0]
      if (child.type !== 'paragraph') return false
      return inlineAreSupported((child as Paragraph).children)
    }

    case 'list': {
      const list = node as List
      // Reject loose lists (spread: true) — serializer emits tight lists only
      if (list.spread) return false
      // Reject if ordered and starts at something other than 1
      if (list.ordered && list.start != null && list.start !== 1) return false
      for (const item of list.children) {
        const li = item as ListItem
        // Reject loose items and task-list items
        if (li.spread) return false
        if (li.checked != null) return false
        // Each item must have exactly one paragraph child with supported inline
        if (li.children.length !== 1) return false
        const child = li.children[0]
        if (child.type !== 'paragraph') return false
        if (!inlineAreSupported((child as Paragraph).children)) return false
      }
      return true
    }

    default:
      return (node as { type: string }).type === 'image'
  }
}

// ---------------------------------------------------------------------------
// Inline mapper: mdast phrasing content → VInline[]
// ---------------------------------------------------------------------------

/**
 * Fallibly map phrasing content children to VInline[]. Any unmodeled descendant
 * (including a titled link) rejects the whole inline tree so callers can retain
 * the original source as rawMdx.
 */
export function tryInlineToVInline(
  nodes: PhrasingContent[],
  inherited: Omit<VInline, 'text'> = {}
): VInline[] | null {
  const result: VInline[] = []

  for (const node of nodes) {
    switch (node.type) {
      case 'text': {
        const t = node as Text
        // A bare soft newline between formatted spans (e.g. `**one**\n**two**`)
        // would collide with the `'\n'` hard-break representation in `vInlineToMdast`.
        // Fall back to rawMdx so soft line endings never turn into `<br/>`.
        if (t.value === '\n') return null
        if (t.value !== '') {
          result.push({ text: t.value, ...inherited })
        }
        break
      }
      case 'break': {
        result.push({ text: '\n', ...inherited })
        break
      }
      case 'inlineCode': {
        const ic = node as InlineCode
        result.push({ text: ic.value, ...inherited, code: true })
        break
      }
      case 'strong': {
        const s = node as Strong
        const children = tryInlineToVInline(s.children as PhrasingContent[], {
          ...inherited,
          bold: true,
        })
        if (children === null) return null
        result.push(...children)
        break
      }
      case 'emphasis': {
        const e = node as Emphasis
        const children = tryInlineToVInline(e.children as PhrasingContent[], {
          ...inherited,
          italic: true,
        })
        if (children === null) return null
        result.push(...children)
        break
      }
      case 'link': {
        const l = node as Link
        if (inherited.href !== undefined) return null
        if (l.title != null && l.title !== '') return null
        const children = tryInlineToVInline(l.children as PhrasingContent[], {
          ...inherited,
          href: l.url,
        })
        // A flat VInline array cannot keep multi-span labels or hard breaks inside
        // a single anchor without splitting links or dropping the wrapper.
        // Fall back to rawMdx unless the link maps to exactly one non-break inline span.
        if (children === null || children.length !== 1 || children[0].text === '\n') {
          return null
        }
        result.push(...children)
        break
      }
      default:
        return null
    }
  }

  return result
}

/** Map an inline tree already proven lossless by `isLosslessNode`. */
export function inlineToVInline(
  nodes: PhrasingContent[],
  inherited: Omit<VInline, 'text'> = {}
): VInline[] {
  const decoded = tryInlineToVInline(nodes, inherited)
  if (decoded === null) {
    throw new Error('Cannot model unsupported inline content losslessly.')
  }
  return decoded
}

// ---------------------------------------------------------------------------
// Inverse mapper: VInline[] → mdast phrasing content
// ---------------------------------------------------------------------------

type MdastPhrasingNode = PhrasingContent

/**
 * Map VInline[] back to mdast phrasing content nodes.
 * Produces a flat sequence of text/strong/emphasis/inlineCode/link nodes.
 */
export function vInlineToMdast(inlines: VInline[]): MdastPhrasingNode[] {
  const result: MdastPhrasingNode[] = []

  for (const v of inlines) {
    if (v.text === '\n') {
      const br: Break = { type: 'break' }
      result.push(
        v.href !== undefined ? ({ type: 'link', url: v.href, children: [br] } as Link) : br
      )
      continue
    }

    // Build the innermost text/code leaf, then wrap with italic/strong formatting
    let node: MdastPhrasingNode = v.code
      ? ({ type: 'inlineCode', value: v.text } as InlineCode)
      : ({ type: 'text', value: v.text } as Text)

    if (v.italic) {
      node = { type: 'emphasis', children: [node] } as Emphasis
    }
    if (v.bold) {
      node = { type: 'strong', children: [node] } as Strong
    }

    if (v.href !== undefined) {
      result.push({ type: 'link', url: v.href, children: [node] } as Link)
    } else {
      result.push(node)
    }
  }

  // Coalesce adjacent text nodes
  const coalesced: MdastPhrasingNode[] = []
  for (const n of result) {
    const prev = coalesced[coalesced.length - 1]
    if (n.type === 'text' && prev && prev.type === 'text') {
      ;(prev as Text).value += (n as Text).value
    } else {
      coalesced.push(n)
    }
  }

  return coalesced
}

// ---------------------------------------------------------------------------
// Modeled MDX component blocks
// ---------------------------------------------------------------------------

/** Component names modeled as structured VBlocks. */
export const MODELED_COMPONENTS = new Set(['Callout', 'PullQuote', 'Figure', 'VideoEmbed'])

const MODELED_COMPONENT_PROPS: Record<string, Readonly<Record<string, 'string' | 'number'>>> = {
  Callout: { type: 'string', title: 'string' },
  PullQuote: { author: 'string' },
  Figure: {
    src: 'string',
    alt: 'string',
    caption: 'string',
    width: 'number',
    height: 'number',
  },
  VideoEmbed: { url: 'string' },
}

/** True only when every authored prop has a matching VBlock field and value shape. */
export function componentPropsAreSupported(
  name: string,
  props: Record<string, string | number | boolean>
): boolean {
  if (!Object.hasOwn(MODELED_COMPONENT_PROPS, name)) return false
  const supported = MODELED_COMPONENT_PROPS[name]
  // An explicitly empty Callout `type=""` cannot round-trip idempotently because omitted
  // `type` defaults to `'info'` on parse; preserve `<Callout type="">` verbatim as rawMdx.
  if (name === 'Callout' && Object.hasOwn(props, 'type') && props.type === '') return false
  return Object.entries(props).every(
    ([prop, value]) => Object.hasOwn(supported, prop) && supported[prop] === typeof value
  )
}

// Literal-JS pattern for static prop expressions: optional whitespace wrapping one of:
//   integer, true/false, unescaped "double-quoted", or unescaped 'single-quoted'.
// Backslash-escaped string literals (e.g. `'\u0041da'`) are intentionally excluded so they
// fall back verbatim to rawMdx rather than losing JS escape decoding.
const LITERAL_RE = /^\s*(\d+|true|false|"[^"\\]*"|'[^'\\]*')\s*$/

// ---------------------------------------------------------------------------
// Static-prop extractor
// ---------------------------------------------------------------------------

/**
 * Attempt to extract all props from an mdxJsxFlowElement as a plain
 * `Record<string, string | number | boolean>`.
 *
 * Returns `null` if:
 *  - any attribute is a spread (`mdxJsxExpressionAttribute`)
 *  - any attribute value is a JS expression that isn't a literal
 *    (digits, true/false, single-/double-quoted string)
 *
 * Accepted forms:
 *  - boolean shorthand `<X foo />` → `true`
 *  - literal string  `foo="bar"`  → `"bar"`
 *  - literal numeric `foo={1200}` → `1200` (Number)
 *  - literal bool    `foo={true}` → `true`  (boolean)
 *  - quoted literal  `foo={"a"}`  → `"a"`   (string, unquoted)
 */
export function staticProps(
  node: MdxJsxFlowElement
): Record<string, string | number | boolean> | null {
  // Null-prototype map prevents `__proto__` props from silently mutating prototypes or dropping attributes.
  const result: Record<string, string | number | boolean> = Object.create(null)

  for (const attr of node.attributes) {
    // Spread attribute → non-static
    if ((attr as MdxJsxExpressionAttribute).type === 'mdxJsxExpressionAttribute') {
      return null
    }

    const a = attr as MdxJsxAttribute
    // Duplicate JSX props cannot be modeled without dropping one; fall back to rawMdx.
    if (Object.hasOwn(result, a.name)) {
      return null
    }

    if (a.value === null || a.value === undefined) {
      // Boolean shorthand <X foo />
      result[a.name] = true
      continue
    }

    if (typeof a.value === 'string') {
      // Literal string attribute foo="bar"
      result[a.name] = a.value
      continue
    }

    // Must be an MdxJsxAttributeValueExpression
    const expr = a.value as MdxJsxAttributeValueExpression
    const src = expr.value
    const m = LITERAL_RE.exec(src)
    if (!m) return null // non-literal expression → bail

    const raw = m[1]
    if (raw === 'true') {
      result[a.name] = true
    } else if (raw === 'false') {
      result[a.name] = false
    } else if (/^\d+$/.test(raw)) {
      const n = Number(raw)
      // Reject integers that lose precision or change formatting (e.g. > MAX_SAFE_INTEGER or leading zeros)
      if (!Number.isSafeInteger(n) || String(n) !== raw) return null
      result[a.name] = n
    } else {
      // quoted string: strip the surrounding quotes
      result[a.name] = raw.slice(1, -1)
    }
  }

  return result
}
