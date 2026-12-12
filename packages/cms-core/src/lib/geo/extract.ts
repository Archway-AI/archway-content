import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkMdx from 'remark-mdx'
import type { Root, RootContent, Paragraph } from 'mdast'
import type {
  MdxJsxFlowElement,
  MdxJsxTextElement,
  MdxJsxAttribute,
  MdxJsxExpressionAttribute,
} from 'mdast-util-mdx-jsx'
import type { GeoDescriptors, HowToDescriptor, FaqDescriptor } from './types.ts'

// ---------------------------------------------------------------------------
// Processor — built exactly like lib/blocknote-mdx/parse.ts
// ---------------------------------------------------------------------------

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkMdx)

/**
 * Any node that carries a `name` (the MDX JSX flow/text element shape) plus the
 * `children`/`attributes` arrays we read from. Used so we can treat the flow and
 * inline JSX forms uniformly without `any`.
 */
type JsxElement = MdxJsxFlowElement | MdxJsxTextElement

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Parse a raw MDX string and extract a headless GEO descriptor:
 *  - `howTos`  from `<NumberedSteps>` (steps from child `<Step>` elements)
 *  - `faqs`    from `<FAQ question="…">…</FAQ>`
 *  - `hasTldr` true when a `<TLDRBox>` is present
 *
 * Pure and headless: no React / BlockNote / Next imports. Returns the empty
 * descriptor for content with none of the recognized components.
 */
export function extractGeoSchema(mdx: string): GeoDescriptors {
  const tree = parse(mdx)

  const howTos: HowToDescriptor[] = []
  const faqs: FaqDescriptor[] = []
  let hasTldr = false

  let lastHeading: string | undefined

  for (const node of tree.children) {
    if (node.type === 'heading') {
      lastHeading = nodeToPlainText(node) || undefined
      continue
    }

    // Collect the JSX elements to dispatch on for this top-level node:
    //  - a flow element directly
    //  - any inline JSX elements inside a paragraph (e.g. <FAQ>…</FAQ> on one line)
    //  - a top-level inline JSX element
    const elements = collectDispatchElements(node)
    for (const el of elements) {
      dispatch(el, { howTos, faqs, setTldr: () => (hasTldr = true), lastHeading })
    }
  }

  return { howTos, faqs, hasTldr }
}

// ---------------------------------------------------------------------------
// Parsing (with lenient recovery)
// ---------------------------------------------------------------------------

/**
 * Parse MDX into an mdast tree. Mirrors blocknote-mdx's `processor.parse(mdx)`.
 *
 * Same-line JSX content with an internal blank line (e.g.
 * `<Step number={1}>### Heading\n\nbody</Step>`) makes micromark-mdx throw,
 * because the tag is read as an inline element that a blank line closes
 * prematurely. Since this extractor only needs text content (not byte-exact
 * round-tripping), we retry once with a normalization that moves same-line
 * content to its own block, then fall back to an empty tree if it still throws.
 */
function parse(mdx: string): Root {
  try {
    return processor.parse(mdx) as Root
  } catch {
    try {
      return processor.parse(normalizeJsxBlocks(mdx)) as Root
    } catch (error) {
      // Graceful degradation: MDX that still fails to parse here also fails the
      // public MDX render, so returning an empty tree (→ empty GEO descriptor)
      // avoids breaking the Velite build for one bad document. The warning below
      // surfaces the otherwise-silent skip at build time so it isn't invisible.
      console.warn(
        '[geo] extractGeoSchema: MDX failed to parse; skipping GEO extraction for this document',
        error
      )
      return { type: 'root', children: [] }
    }
  }
}

/**
 * Push content that sits on the same line as a JSX open/close tag onto its own
 * block, separated by blank lines, so micromark-mdx parses it as block content.
 */
function normalizeJsxBlocks(mdx: string): string {
  return (
    mdx
      // `<Tag ...>content` → `<Tag ...>\n\ncontent`
      .replace(/(<[A-Za-z][A-Za-z0-9]*(?:\s[^>]*?)?>)(?=[^\r\n])/g, '$1\n\n')
      // `content</Tag>` → `content\n\n</Tag>`
      .replace(/([^\r\n])(<\/[A-Za-z][A-Za-z0-9]*>)/g, '$1\n\n$2')
  )
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

interface Sink {
  howTos: HowToDescriptor[]
  faqs: FaqDescriptor[]
  setTldr: () => void
  lastHeading: string | undefined
}

/**
 * Gather the JSX elements to dispatch on for one top-level node.
 * Handles the flow form, the inline form (jsx inside a paragraph), and a
 * top-level inline JSX element.
 */
function collectDispatchElements(node: RootContent): JsxElement[] {
  if (node.type === 'mdxJsxFlowElement') {
    return [node as MdxJsxFlowElement]
  }
  if (node.type === 'mdxJsxTextElement') {
    return [node as unknown as MdxJsxTextElement]
  }
  if (node.type === 'paragraph') {
    const para = node as Paragraph
    return para.children
      .filter((c) => c.type === 'mdxJsxTextElement')
      .map((c) => c as unknown as MdxJsxTextElement)
  }
  return []
}

function dispatch(el: JsxElement, sink: Sink): void {
  const name = el.name ?? ''
  switch (name) {
    case 'NumberedSteps': {
      const stepNodes = childElements(el).filter((c) => (c.name ?? '') === 'Step')
      const steps = stepNodes.map((s) => ({ text: nodeToPlainText(s) }))
      if (steps.length > 0) {
        sink.howTos.push({
          name: staticAttr(el, 'title') ?? sink.lastHeading ?? undefined,
          steps,
        })
      }
      break
    }
    case 'FAQ': {
      const question = staticAttr(el, 'question')
      if (question !== undefined) {
        sink.faqs.push({
          question,
          answer: nodeToPlainText({ children: el.children }),
        })
      }
      break
    }
    case 'TLDRBox': {
      sink.setTldr()
      break
    }
    default:
      // Unknown component → ignore
      break
  }
}

/**
 * Return the child JSX elements of a JSX element, looking through paragraph
 * wrappers (a `<Step>` whose content is on the same line as its tag parses as
 * an inline `mdxJsxTextElement` inside a paragraph).
 */
function childElements(el: JsxElement): JsxElement[] {
  const result: JsxElement[] = []
  for (const child of el.children) {
    if (child.type === 'mdxJsxFlowElement' || child.type === 'mdxJsxTextElement') {
      result.push(child as unknown as JsxElement)
    } else if (child.type === 'paragraph') {
      for (const inner of (child as Paragraph).children) {
        if (inner.type === 'mdxJsxTextElement') {
          result.push(inner as unknown as JsxElement)
        }
      }
    }
  }
  return result
}

// ---------------------------------------------------------------------------
// Attribute reading — mirrors lib/blocknote-mdx/mapping.ts `staticProps`
// ---------------------------------------------------------------------------

/**
 * Read a string-literal JSX attribute from a JSX element. Returns `undefined`
 * if the attribute is missing, a spread, or a (non-string-literal) expression.
 */
function staticAttr(el: JsxElement, attrName: string): string | undefined {
  for (const attr of el.attributes) {
    if ((attr as MdxJsxExpressionAttribute).type === 'mdxJsxExpressionAttribute') {
      continue
    }
    const a = attr as MdxJsxAttribute
    if (a.name !== attrName) continue
    if (typeof a.value === 'string') {
      return a.value
    }
    // Expression / boolean-shorthand attribute → not a plain string literal
    return undefined
  }
  return undefined
}

// ---------------------------------------------------------------------------
// Plain-text flattening
// ---------------------------------------------------------------------------

/**
 * A minimal structural view of any mdast/mdx node we recurse over: it may carry
 * a literal `value` (text / inlineCode) and/or `children`.
 */
interface TextlikeNode {
  value?: unknown
  children?: unknown
}

/**
 * Recursively collect text content from a node and flatten it to a single
 * whitespace-collapsed line. `text` and `inlineCode` contribute their `value`;
 * every node with `children` is recursed into. Headings, paragraphs, lists,
 * inline code, etc. all flatten into space-joined prose.
 */
export function nodeToPlainText(node: TextlikeNode): string {
  const pieces: string[] = []
  collectText(node, pieces)
  return pieces.join(' ').replace(/\s+/g, ' ').trim()
}

function collectText(node: TextlikeNode, out: string[]): void {
  if (typeof node.value === 'string') {
    out.push(node.value)
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children as TextlikeNode[]) {
      collectText(child, out)
    }
  }
}
