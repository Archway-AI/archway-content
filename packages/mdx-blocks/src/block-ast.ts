// Bidirectional lossless VBlock[] <-> archway-page-block/1 editorial adapter and DOM signifier helpers.
// Zero extra runtime dependencies; platform-neutral (Node + browser).
import type { VBlock, VInline } from './types.ts'

export const PAGE_DOCUMENT_SCHEMA_VERSION = 'archway-page-block/1' as const

export const SEMANTIC_ROLES = [
  'hero',
  'announcement',
  'navigation',
  'value_props',
  'social_proof',
  'product_showcase',
  'offer_bundle',
  'quantity_breaks',
  'comparison',
  'editorial',
  'faq',
  'lead_capture',
  'trust_bar',
  'cta_banner',
  'footer',
  'custom',
] as const

export type SemanticRole = (typeof SEMANTIC_ROLES)[number]

export const NODE_LOCK_MODES = ['unlocked', 'copy_only', 'style_locked', 'locked'] as const
export type NodeLockMode = (typeof NODE_LOCK_MODES)[number]

export const NODE_LOCK_RANK: Readonly<Record<NodeLockMode, number>> = {
  unlocked: 0,
  style_locked: 1,
  copy_only: 2,
  locked: 3,
}

export const SHOW_ON_MODES = ['all', 'desktop', 'mobile'] as const
export type ShowOnMode = (typeof SHOW_ON_MODES)[number]

export const SHOW_IF_OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'exists', 'not_exists'] as const
export type ShowIfOp = (typeof SHOW_IF_OPS)[number]

export const PAGE_KINDS = [
  'landing_page',
  'pdp_enhancement',
  'collection_landing',
  'home',
  'editorial',
] as const
export type PageKind = (typeof PAGE_KINDS)[number]

export interface ShowIfPredicate {
  readonly field: string
  readonly op: ShowIfOp
  readonly value?: string | number | boolean | null
}

export interface NodeLockPolicy {
  readonly mode: NodeLockMode
  readonly editableProps?: readonly string[]
  readonly reason?: string
}

export interface UniversalRef {
  readonly sharedId: string
  readonly versionId: string
}

export interface ArchwayBrandKitColors {
  readonly bg: string
  readonly surface: string
  readonly fg: string
  readonly mutedFg: string
  readonly accent: string
  readonly accentFg: string
  readonly border: string
}

export interface PageStyleOverrides {
  readonly bg?: string
  readonly surface?: string
  readonly fg?: string
  readonly accent?: string
  readonly accentFg?: string
  readonly radiusCardPx?: number
}

export interface PageSectionVariant {
  readonly variantKey: string
  readonly showIf?: ShowIfPredicate
  readonly componentType?: string
  readonly propsPatch: Readonly<Record<string, unknown>>
}

export interface ArchwayPageBlock {
  readonly blockId: string
  readonly role: SemanticRole
  readonly componentType: string
  readonly variant?: string
  readonly props: Readonly<Record<string, unknown>>
  readonly showOn?: ShowOnMode
  readonly showIf?: ShowIfPredicate
  readonly offerSlotKey?: string
  readonly mdxBody?: readonly VBlock[]
  readonly universalRef?: UniversalRef
  readonly lock?: NodeLockPolicy
}

export interface ArchwayPageSection {
  readonly sectionId: string
  readonly role: SemanticRole
  readonly slot: string
  readonly componentType: string
  readonly variant?: string
  readonly props: Readonly<Record<string, unknown>>
  readonly styleOverrides?: PageStyleOverrides
  readonly showOn?: ShowOnMode
  readonly showIf?: ShowIfPredicate
  readonly experimentKey?: string
  readonly variants?: readonly PageSectionVariant[]
  readonly universalRef?: UniversalRef
  readonly blocks?: readonly ArchwayPageBlock[]
  readonly lock?: NodeLockPolicy
}

export interface ArchwayPageSeo {
  readonly title: string
  readonly description?: string
  readonly ogImageUrl?: string
  readonly noIndex?: boolean
}

export interface ArchwayPageDocumentV1 {
  readonly schemaVersion: typeof PAGE_DOCUMENT_SCHEMA_VERSION
  readonly pageKey: string
  readonly slug: string
  readonly pageKind: PageKind
  readonly seo: ArchwayPageSeo
  readonly themeOverride?: Partial<ArchwayBrandKitColors>
  readonly sections: readonly ArchwayPageSection[]
}

export interface PageSectionSignifierAttributes {
  readonly 'data-archway-page': string
  readonly 'data-archway-page-rev': string
  readonly 'data-archway-section': string
  readonly 'data-archway-role': string
  readonly 'data-archway-component': string
  readonly 'data-archway-variant': string
  readonly 'data-archway-lock': string
}

export interface PageBlockSignifierAttributes {
  readonly 'data-archway-block': string
  readonly 'data-archway-role': string
  readonly 'data-archway-component': string
  readonly 'data-archway-slot': string
  readonly 'data-archway-lock': string
}

export interface VBlocksToPageAstOptions {
  readonly pageKey: string
  readonly slug: string
  readonly title: string
  readonly description?: string
  readonly sectionLocks?: Readonly<Record<string, NodeLockPolicy>>
  readonly blockLocks?: Readonly<Record<string, NodeLockPolicy>>
}

export interface MergeNodeLockOptions {
  readonly defaultCopyEditableProps?: readonly string[]
  readonly treatCopyOnlyWithoutExplicitTextAsLocked?: boolean
}

export type ApplyLocksResult =
  | { readonly ok: true; readonly document: ArchwayPageDocumentV1 }
  | {
      readonly ok: false
      readonly error: 'unknown_lock_target'
      readonly unknownSectionIds: readonly string[]
      readonly unknownBlockIds: readonly string[]
      readonly message: string
    }

export type PageAstProjectionErrorCode = 'unrepresentable_in_mdx'
export type PageAstProjectionWarningCode = 'inline_formatting_flattened'

export interface PageAstProjectionIssue<Code extends string = string> {
  readonly code: Code
  readonly nodeIds: readonly string[]
  readonly path: string
  readonly message: string
}

export interface PageAstProjectionResult {
  readonly blocks: VBlock[]
  readonly errors: readonly PageAstProjectionIssue<PageAstProjectionErrorCode>[]
  readonly warnings: readonly PageAstProjectionIssue<PageAstProjectionWarningCode>[]
}

export const EDITORIAL_SECTION_COMPONENT_TYPE = 'archway.mdx_section@1' as const
export const EDITORIAL_DEFAULT_SECTION_ID = 'sec_editorial_01' as const

export const EDITORIAL_BLOCK_COMPONENT_TYPES = {
  heading: 'archway.mdx_heading@1',
  paragraph: 'archway.mdx_paragraph@1',
  bulletItem: 'archway.mdx_list_item@1',
  numberedItem: 'archway.mdx_list_item@1',
  quote: 'archway.mdx_quote@1',
  code: 'archway.mdx_code@1',
  image: 'archway.mdx_image@1',
  divider: 'archway.mdx_divider@1',
  callout: 'archway.mdx_callout@1',
  pullquote: 'archway.mdx_pullquote@1',
  figure: 'archway.mdx_figure@1',
  video: 'archway.mdx_video@1',
  rawMdx: 'archway.mdx_raw@1',
} as const satisfies Readonly<Record<VBlock['kind'], string>>

const KEY_SLUG_RE = /^[a-z][a-z0-9_-]{0,63}$/
const POSITIVE_FIGURE_DIMENSION_RE = /^[1-9]\d{0,4}$/
const BLOCK_LEVEL_BODY_RE = /^(?:[-*+]\s|\d+\.\s|#{1,6}\s|>\s|```|<)/

const BLOCK_ID_SLUG_BY_KIND: Readonly<Record<VBlock['kind'], string>> = {
  heading: 'heading',
  paragraph: 'paragraph',
  bulletItem: 'list_item',
  numberedItem: 'list_item',
  quote: 'quote',
  code: 'code',
  image: 'image',
  divider: 'divider',
  callout: 'callout',
  pullquote: 'pullquote',
  figure: 'figure',
  video: 'video',
  rawMdx: 'raw',
}

function cloneInline(inline: readonly VInline[]): VInline[] {
  return inline.map((span) => ({
    text: span.text,
    ...(span.bold !== undefined ? { bold: span.bold } : {}),
    ...(span.italic !== undefined ? { italic: span.italic } : {}),
    ...(span.code !== undefined ? { code: span.code } : {}),
    ...(span.href !== undefined ? { href: span.href } : {}),
  }))
}

function cloneVBlock(block: VBlock): VBlock {
  switch (block.kind) {
    case 'heading':
      return { kind: 'heading', level: block.level, inline: cloneInline(block.inline) }
    case 'paragraph':
      return { kind: 'paragraph', inline: cloneInline(block.inline) }
    case 'bulletItem':
      return { kind: 'bulletItem', inline: cloneInline(block.inline) }
    case 'numberedItem':
      return { kind: 'numberedItem', inline: cloneInline(block.inline) }
    case 'quote':
      return { kind: 'quote', inline: cloneInline(block.inline) }
    case 'code':
      return { kind: 'code', language: block.language, text: block.text }
    case 'image':
      return {
        kind: 'image',
        src: block.src,
        alt: block.alt,
        ...(block.title !== undefined ? { title: block.title } : {}),
        ...(block.href !== undefined ? { href: block.href } : {}),
      }
    case 'divider':
      return { kind: 'divider' }
    case 'callout':
      return {
        kind: 'callout',
        calloutType: block.calloutType,
        title: block.title,
        inline: cloneInline(block.inline),
      }
    case 'pullquote':
      return { kind: 'pullquote', author: block.author, inline: cloneInline(block.inline) }
    case 'figure':
      return {
        kind: 'figure',
        src: block.src,
        alt: block.alt,
        caption: block.caption,
        width: block.width,
        height: block.height,
      }
    case 'video':
      return { kind: 'video', url: block.url }
    case 'rawMdx':
      return { kind: 'rawMdx', text: block.text }
  }
}

function cloneLock(lock: NodeLockPolicy): NodeLockPolicy {
  return {
    mode: lock.mode,
    ...(lock.editableProps !== undefined ? { editableProps: [...lock.editableProps] } : {}),
    ...(lock.reason !== undefined ? { reason: lock.reason } : {}),
  }
}

function dedupeStrings(items: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return out
}

function combineReasons(a?: string, b?: string): string | undefined {
  if (a && b) {
    if (a === b) return a
    return `${a}; ${b}`.slice(0, 512)
  }
  return b ?? a
}

export const RAW_OR_CODE_COMPONENT_TYPES: ReadonlySet<string> = new Set([
  'archway.mdx_raw@1',
  'archway.mdx_code@1',
  'archway.mdx_tldr_box@1',
  'archway.mdx_faq@1',
  'archway.mdx_numbered_steps@1',
  'archway.mdx_quick_answer@1',
  'archway.mdx_policy_summary@1',
  'archway.mdx_diagnostic@1',
])

export function isRawOrCodeComponentType(componentType: unknown): boolean {
  return typeof componentType === 'string' && RAW_OR_CODE_COMPONENT_TYPES.has(componentType)
}

const STYLE_LOCKED_DISALLOWED_PROPS: ReadonlySet<string> = new Set(['calloutType', 'ordered'])

/**
 * Merges two node lock policies monotonically without dropping either `style_locked`
 * or `copy_only` restrictions (`locked` > orthogonal combination of `style_locked`/`copy_only` > `unlocked`).
 * On equal-rank `copy_only`, intersects `editableProps` so no lock can ever widen an existing or parent allowlist.
 */
export function mergeNodeLockPolicies(
  existing: NodeLockPolicy | undefined,
  incoming: NodeLockPolicy | undefined,
  options: MergeNodeLockOptions = {}
): NodeLockPolicy | undefined {
  if (!existing && !incoming) return undefined
  if (!existing) return cloneLock(incoming!)
  if (!incoming) return cloneLock(existing)

  const reason = combineReasons(existing.reason, incoming.reason)
  if (existing.mode === 'locked' || incoming.mode === 'locked') {
    return {
      mode: 'locked',
      ...(reason !== undefined ? { reason } : {}),
    }
  }

  // Orthogonal merge: if one side is style_locked and the other is copy_only, keep copy_only
  // while stripping style-mutating props (calloutType, ordered) and locking raw/code unless explicit text.
  if (
    (existing.mode === 'style_locked' && incoming.mode === 'copy_only') ||
    (existing.mode === 'copy_only' && incoming.mode === 'style_locked')
  ) {
    const copySide = existing.mode === 'copy_only' ? existing : incoming
    if (options.treatCopyOnlyWithoutExplicitTextAsLocked) {
      return {
        mode: 'copy_only',
        editableProps: [],
        ...(reason !== undefined ? { reason } : {}),
      }
    }
    const baseAllowed =
      copySide.editableProps !== undefined
        ? copySide.editableProps
        : (options.defaultCopyEditableProps ?? [])
    const filtered = dedupeStrings(baseAllowed.filter((k) => !STYLE_LOCKED_DISALLOWED_PROPS.has(k)))
    return {
      mode: 'copy_only',
      ...(copySide.editableProps !== undefined || options.defaultCopyEditableProps !== undefined
        ? { editableProps: filtered }
        : {}),
      ...(reason !== undefined ? { reason } : {}),
    }
  }

  const rankA = NODE_LOCK_RANK[existing.mode]
  const rankB = NODE_LOCK_RANK[incoming.mode]
  if (rankA > rankB) return cloneLock(existing)
  if (rankB > rankA) return cloneLock(incoming)

  if (existing.mode !== 'copy_only') {
    return {
      mode: existing.mode,
      ...(reason !== undefined ? { reason } : {}),
    }
  }

  const aProps = existing.editableProps
  const bProps = incoming.editableProps
  if (aProps === undefined && bProps === undefined) {
    return {
      mode: 'copy_only',
      ...(reason !== undefined ? { reason } : {}),
    }
  }
  if (aProps !== undefined && bProps !== undefined) {
    const bSet = new Set(bProps)
    return {
      mode: 'copy_only',
      editableProps: dedupeStrings(aProps.filter((k) => bSet.has(k))),
      ...(reason !== undefined ? { reason } : {}),
    }
  }

  const explicit = (aProps ?? bProps)!
  if (options.treatCopyOnlyWithoutExplicitTextAsLocked) {
    return {
      mode: 'copy_only',
      editableProps: [],
      ...(reason !== undefined ? { reason } : {}),
    }
  }
  if (options.defaultCopyEditableProps !== undefined) {
    const defaultSet = new Set(options.defaultCopyEditableProps)
    return {
      mode: 'copy_only',
      editableProps: dedupeStrings(explicit.filter((k) => defaultSet.has(k))),
      ...(reason !== undefined ? { reason } : {}),
    }
  }
  return {
    mode: 'copy_only',
    editableProps: dedupeStrings(explicit),
    ...(reason !== undefined ? { reason } : {}),
  }
}

/**
 * Merges `sectionLocks` and `blockLocks` onto an `archway-page-block/1` document
 * monotonically (strictest lock wins, intersecting `editableProps` on equal-rank `copy_only`).
 * Fails closed with `unknown_lock_target` if any lock key matches no section/block in `doc`.
 */
export function applyLocksToPageAst(
  doc: ArchwayPageDocumentV1,
  locks: {
    readonly sectionLocks?: Readonly<Record<string, NodeLockPolicy>>
    readonly blockLocks?: Readonly<Record<string, NodeLockPolicy>>
    readonly defaultCopyEditableProps?: readonly string[]
  }
): ApplyLocksResult {
  const { sectionLocks, blockLocks, defaultCopyEditableProps } = locks
  if (!sectionLocks && !blockLocks) {
    return { ok: true, document: doc }
  }

  const sectionIds = new Set<string>()
  const blockIds = new Set<string>()
  for (const sec of doc.sections) {
    sectionIds.add(sec.sectionId)
    for (const blk of sec.blocks ?? []) {
      blockIds.add(blk.blockId)
    }
  }

  const unknownSectionIds = sectionLocks
    ? Object.keys(sectionLocks).filter((id) => !sectionIds.has(id))
    : []
  const unknownBlockIds = blockLocks
    ? Object.keys(blockLocks).filter((id) => !blockIds.has(id))
    : []

  if (unknownSectionIds.length > 0 || unknownBlockIds.length > 0) {
    const parts: string[] = []
    if (unknownSectionIds.length > 0) {
      parts.push(`unknown sectionLocks: ${unknownSectionIds.join(', ')}`)
    }
    if (unknownBlockIds.length > 0) {
      parts.push(`unknown blockLocks: ${unknownBlockIds.join(', ')}`)
    }
    return {
      ok: false,
      error: 'unknown_lock_target',
      unknownSectionIds,
      unknownBlockIds,
      message: `Lock map references nonexistent target(s): ${parts.join('; ')}.`,
    }
  }

  const sections: ArchwayPageSection[] = doc.sections.map((sec) => {
    const incomingSecLock =
      sectionLocks && Object.prototype.hasOwnProperty.call(sectionLocks, sec.sectionId)
        ? sectionLocks[sec.sectionId]
        : undefined
    const mergedSecLock = mergeNodeLockPolicies(sec.lock, incomingSecLock, {
      defaultCopyEditableProps,
      treatCopyOnlyWithoutExplicitTextAsLocked: isRawOrCodeComponentType(sec.componentType),
    })

    const blocks = sec.blocks?.map((blk) => {
      const incomingBlkLock =
        blockLocks && Object.prototype.hasOwnProperty.call(blockLocks, blk.blockId)
          ? blockLocks[blk.blockId]
          : undefined
      const mergedBlkLock = mergeNodeLockPolicies(blk.lock, incomingBlkLock, {
        defaultCopyEditableProps,
        treatCopyOnlyWithoutExplicitTextAsLocked: isRawOrCodeComponentType(blk.componentType),
      })
      if (mergedBlkLock === undefined) {
        return blk
      }
      return { ...blk, lock: mergedBlkLock }
    })

    return {
      ...sec,
      ...(blocks !== undefined ? { blocks } : {}),
      ...(mergedSecLock !== undefined ? { lock: mergedSecLock } : {}),
    }
  })

  return {
    ok: true,
    document: {
      ...doc,
      sections,
    },
  }
}

function vInlineToPlainText(inline: readonly VInline[]): string {
  let out = ''
  for (const span of inline) out += span.text
  return out
}

function plainTextToVInline(text: string): VInline[] {
  if (text.length === 0) return []
  if (!text.includes('\n')) return [{ text }]
  const parts = text.split('\n')
  const out: VInline[] = []
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!
    if (part.length > 0) out.push({ text: part })
    if (i < parts.length - 1) out.push({ text: '\n' })
  }
  return out
}

function roleForVBlock(block: VBlock): SemanticRole {
  switch (block.kind) {
    case 'quote':
    case 'pullquote':
      return 'social_proof'
    case 'rawMdx':
      return 'custom'
    default:
      return 'editorial'
  }
}

function variantForVBlock(block: VBlock): string | undefined {
  switch (block.kind) {
    case 'bulletItem':
      return 'bullet'
    case 'numberedItem':
      return 'numbered'
    case 'callout':
      return KEY_SLUG_RE.test(block.calloutType) ? block.calloutType : 'default'
    default:
      return undefined
  }
}

function propsForVBlock(block: VBlock): Record<string, unknown> {
  switch (block.kind) {
    case 'heading':
      return { level: block.level, text: vInlineToPlainText(block.inline) }
    case 'paragraph':
    case 'quote':
      return { text: vInlineToPlainText(block.inline) }
    case 'bulletItem':
      return { ordered: false, text: vInlineToPlainText(block.inline) }
    case 'numberedItem':
      return { ordered: true, text: vInlineToPlainText(block.inline) }
    case 'code':
      return { language: block.language, text: block.text }
    case 'image':
      return {
        src: block.src,
        alt: block.alt,
        ...(block.title !== undefined ? { title: block.title } : {}),
        ...(block.href !== undefined ? { href: block.href } : {}),
      }
    case 'divider':
      return {}
    case 'callout':
      return {
        calloutType: block.calloutType,
        title: block.title,
        text: vInlineToPlainText(block.inline),
      }
    case 'pullquote':
      return { author: block.author, text: vInlineToPlainText(block.inline) }
    case 'figure':
      return {
        src: block.src,
        alt: block.alt,
        caption: block.caption,
        width: block.width,
        height: block.height,
      }
    case 'video':
      return { url: block.url }
    case 'rawMdx':
      return { text: block.text }
  }
}

function stableBlockId(block: VBlock, index: number): string {
  const slug = BLOCK_ID_SLUG_BY_KIND[block.kind]
  const seq = String(index + 1).padStart(3, '0')
  return `blk_${slug}_${seq}`
}

/**
 * Projects an ordered list of lossless `VBlock`s into an `archway-page-block/1`
 * editorial document with stable IDs, semantic roles, versioned component types,
 * lossless `mdxBody` (omitted for `rawMdx` for `@archwayai/block-ast` wire parity),
 * editable props, and optional fail-closed lock policies.
 */
export function vBlocksToPageAst(
  blocks: readonly VBlock[],
  options: VBlocksToPageAstOptions
): ArchwayPageDocumentV1 {
  const pageBlocks: ArchwayPageBlock[] = blocks.map((vblock, index) => {
    const blockId = stableBlockId(vblock, index)
    const variant = variantForVBlock(vblock)
    return {
      blockId,
      role: roleForVBlock(vblock),
      componentType: EDITORIAL_BLOCK_COMPONENT_TYPES[vblock.kind],
      ...(variant !== undefined ? { variant } : {}),
      props: propsForVBlock(vblock),
      ...(vblock.kind !== 'rawMdx' ? { mdxBody: [cloneVBlock(vblock)] } : {}),
    }
  })

  const section: ArchwayPageSection = {
    sectionId: EDITORIAL_DEFAULT_SECTION_ID,
    role: 'editorial',
    slot: 'main',
    componentType: EDITORIAL_SECTION_COMPONENT_TYPE,
    variant: 'prose',
    props: { title: options.title },
    blocks: pageBlocks,
  }

  const baseDoc: ArchwayPageDocumentV1 = {
    schemaVersion: PAGE_DOCUMENT_SCHEMA_VERSION,
    pageKey: options.pageKey,
    slug: options.slug,
    pageKind: 'editorial',
    seo: {
      title: options.title,
      ...(options.description !== undefined ? { description: options.description } : {}),
    },
    sections: [section],
  }

  if (options.sectionLocks !== undefined || options.blockLocks !== undefined) {
    const locked = applyLocksToPageAst(baseDoc, {
      sectionLocks: options.sectionLocks,
      blockLocks: options.blockLocks,
    })
    if (!locked.ok) {
      throw new RangeError(`${locked.error}: ${locked.message}`)
    }
    return locked.document
  }

  return baseDoc
}

function ownProp(obj: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined
}

function definedPropKeys(obj: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(obj).filter((key) => obj[key] !== undefined)
}

function clampHeadingLevel(raw: unknown, fallback: 1 | 2 | 3 | 4 | 5 | 6): 1 | 2 | 3 | 4 | 5 | 6 {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 6) {
    return raw as 1 | 2 | 3 | 4 | 5 | 6
  }
  return fallback
}

function hasFormattedInline(inline: readonly VInline[]): boolean {
  return inline.some(
    (span) =>
      span.bold === true || span.italic === true || span.code === true || span.href !== undefined
  )
}

function reconcileInline(
  props: Readonly<Record<string, unknown>>,
  original: readonly VInline[] | undefined,
  onFlattened?: () => void
): VInline[] {
  const rawText = ownProp(props, 'text')
  if (typeof rawText === 'string') {
    if (original !== undefined && rawText === vInlineToPlainText(original)) {
      return cloneInline(original)
    }
    if (original !== undefined && hasFormattedInline(original)) {
      onFlattened?.()
    }
    return plainTextToVInline(rawText)
  }
  return original !== undefined ? cloneInline(original) : []
}

function stringProp(
  props: Readonly<Record<string, unknown>>,
  key: string,
  fallback: string
): string {
  const val = ownProp(props, key)
  if (typeof val === 'string') return val
  if (typeof val === 'number' && Number.isFinite(val)) return String(val)
  return fallback
}

function optionalStringProp(
  props: Readonly<Record<string, unknown>>,
  key: string,
  fallback: string | undefined
): string | undefined {
  if (!Object.prototype.hasOwnProperty.call(props, key)) return fallback
  const val = props[key]
  if (val === null || val === undefined) return undefined
  return typeof val === 'string' ? val : fallback
}

function isValidFigureDimension(value: unknown): value is string {
  return typeof value === 'string' && (value === '' || POSITIVE_FIGURE_DIMENSION_RE.test(value))
}

function escapeJsxStringAttr(value: string): string {
  return stripControls(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function isWrappedInJsxTag(text: string, tagName: string): boolean {
  const trimmed = text.trim()
  const closeTag = `</${tagName}>`
  if (!trimmed.endsWith(closeTag)) return false
  if (!trimmed.startsWith(`<${tagName}`)) return false
  const nextChar = trimmed.charAt(tagName.length + 1)
  if (nextChar !== '>' && nextChar !== ' ' && nextChar !== '\t' && nextChar !== '\n') return false
  // Reject multi-root payloads like `<FAQ>a</FAQ>\n<Injected />\n<FAQ>b</FAQ>` or nested breakouts.
  const openTagEnd = trimmed.indexOf('>')
  if (openTagEnd === -1) return false
  const inner = trimmed.slice(openTagEnd + 1, trimmed.length - closeTag.length)
  if (hasClosingJsxTagBreakout(inner, tagName)) return false
  const reopenRe = new RegExp(`<${tagName}(?:[\\s>/]|$)`)
  if (reopenRe.test(inner)) return false
  return true
}

function hasClosingJsxTagBreakout(body: string, tagName: string): boolean {
  return new RegExp(`</\\s*${tagName}\\b`, 'i').test(body)
}

function formatJsxContainer(tagName: string, attrs: string, body: string): string {
  const trimmed = body.trim()
  if (trimmed.length === 0) {
    return `<${tagName}${attrs}></${tagName}>`
  }
  if (body.includes('\n') || BLOCK_LEVEL_BODY_RE.test(trimmed)) {
    return `<${tagName}${attrs}>\n${body}\n</${tagName}>`
  }
  return `<${tagName}${attrs}>${body}</${tagName}>`
}

function expectOptionalStringProp(
  props: Readonly<Record<string, unknown>>,
  key: string,
  nodeId: string,
  nodePath: string,
  nodeIds: readonly string[],
  errors: PageAstProjectionIssue<PageAstProjectionErrorCode>[],
  allowNull = false
): boolean {
  if (!Object.prototype.hasOwnProperty.call(props, key)) return true
  const val = props[key]
  if (val === undefined || (allowNull && val === null)) return true
  if (typeof val !== 'string') {
    errors.push({
      code: 'unrepresentable_in_mdx',
      nodeIds,
      path: `${nodePath}.props.${key}`,
      message: `Prop "${key}" on "${nodeId}" must be a string for MDX projection.`,
    })
    return false
  }
  return true
}

function expectDefaultOnlyVariant(
  variant: string | undefined,
  nodeId: string,
  componentType: string,
  nodePath: string,
  nodeIds: readonly string[],
  errors: PageAstProjectionIssue<PageAstProjectionErrorCode>[]
): boolean {
  if (variant === undefined || variant === 'default') return true
  errors.push({
    code: 'unrepresentable_in_mdx',
    nodeIds,
    path: `${nodePath}.variant`,
    message: `Variant "${variant}" on "${componentType}" ("${nodeId}") cannot be represented in plain MDX.`,
  })
  return false
}

function componentTypeMatchesVBlock(componentType: string, kind: VBlock['kind']): boolean {
  return EDITORIAL_BLOCK_COMPONENT_TYPES[kind] === componentType
}

function checkAllowedProps(
  props: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>,
  nodeId: string,
  componentType: string,
  nodePath: string,
  nodeIds: readonly string[],
  errors: PageAstProjectionIssue<PageAstProjectionErrorCode>[]
): boolean {
  const extra = definedPropKeys(props).filter((k) => !allowed.has(k))
  if (extra.length > 0) {
    errors.push({
      code: 'unrepresentable_in_mdx',
      nodeIds,
      path: `${nodePath}.props`,
      message: `Component "${componentType}" on "${nodeId}" carries unsupported prop(s) (${extra.join(', ')}) that plain MDX projection would drop.`,
    })
    return false
  }
  return true
}

const SERIALIZABLE_COMPONENT_ALLOWED_PROPS: Readonly<Record<string, ReadonlySet<string>>> = {
  'archway.mdx_heading@1': new Set(['level', 'text']),
  'archway.mdx_paragraph@1': new Set(['text']),
  'archway.mdx_list_item@1': new Set(['ordered', 'text']),
  'archway.mdx_quote@1': new Set(['text']),
  'archway.mdx_code@1': new Set(['language', 'text']),
  'archway.mdx_image@1': new Set(['src', 'alt', 'title', 'href']),
  'archway.mdx_divider@1': new Set(),
  'archway.mdx_callout@1': new Set(['calloutType', 'title', 'text']),
  'archway.mdx_pullquote@1': new Set(['author', 'text']),
  'archway.mdx_figure@1': new Set(['src', 'alt', 'caption', 'width', 'height']),
  'archway.mdx_video@1': new Set(['url']),
  'archway.mdx_raw@1': new Set(['text']),
  'archway.mdx_tldr_box@1': new Set(['text']),
  'archway.mdx_faq@1': new Set(['question', 'text', 'answer']),
  'archway.mdx_numbered_steps@1': new Set(['title', 'text']),
  'archway.mdx_quick_answer@1': new Set(['text']),
  'archway.mdx_policy_summary@1': new Set(['text']),
  'archway.mdx_diagnostic@1': new Set(['title', 'open', 'text']),
}

function projectNodeToVBlocks(
  node: {
    readonly componentType: string
    readonly variant?: string
    readonly props: Readonly<Record<string, unknown>>
    readonly mdxBody?: readonly VBlock[]
  },
  ctx: {
    readonly nodeId: string
    readonly nodeIds: readonly string[]
    readonly nodePath: string
    readonly isNonEditorialSection?: boolean
    readonly errors: PageAstProjectionIssue<PageAstProjectionErrorCode>[]
    readonly warnings: PageAstProjectionIssue<PageAstProjectionWarningCode>[]
  }
): VBlock[] {
  const { componentType, variant, props, mdxBody } = node
  const { nodeId, nodeIds, nodePath, errors, warnings } = ctx

  if (mdxBody && mdxBody.length > 1) {
    errors.push({
      code: 'unrepresentable_in_mdx',
      nodeIds,
      path: `${nodePath}.mdxBody`,
      message: `Node "${nodeId}" has multi-block mdxBody (${mdxBody.length} blocks) that cannot be losslessly projected into a single MDX block.`,
    })
    return []
  }

  if (Object.prototype.hasOwnProperty.call(SERIALIZABLE_COMPONENT_ALLOWED_PROPS, componentType)) {
    const allowed = SERIALIZABLE_COMPONENT_ALLOWED_PROPS[componentType]!
    if (!checkAllowedProps(props, allowed, nodeId, componentType, nodePath, nodeIds, errors)) {
      return []
    }
  }

  if (mdxBody && mdxBody.length === 1 && !componentTypeMatchesVBlock(componentType, mdxBody[0]!.kind)) {
    errors.push({
      code: 'unrepresentable_in_mdx',
      nodeIds,
      path: `${nodePath}.mdxBody`,
      message: `Node "${nodeId}" (${componentType}) carries mismatched mdxBody kind "${mdxBody[0]!.kind}" that plain MDX projection would discard.`,
    })
    return []
  }

  const orig =
    mdxBody && mdxBody.length === 1 && componentTypeMatchesVBlock(componentType, mdxBody[0]!.kind)
      ? mdxBody[0]!
      : undefined

  const warnFlattened = () => {
    warnings.push({
      code: 'inline_formatting_flattened',
      nodeIds,
      path: `${nodePath}.props.text`,
      message: `Plain-text update on "${nodeId}" flattened existing inline formatting (bold/italic/code/link).`,
    })
  }

  switch (componentType) {
    case 'archway.mdx_heading@1': {
      const base = orig?.kind === 'heading' ? orig : undefined
      let ok = expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)
      ok = expectOptionalStringProp(props, 'text', nodeId, nodePath, nodeIds, errors) && ok
      const rawLevel = ownProp(props, 'level')
      if (
        rawLevel !== undefined &&
        (typeof rawLevel !== 'number' || !Number.isInteger(rawLevel) || rawLevel < 1 || rawLevel > 6)
      ) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.level`,
          message: `Heading "${nodeId}" level must be an integer between 1 and 6.`,
        })
        ok = false
      }
      if (!ok) return []
      return [
        {
          kind: 'heading',
          level: clampHeadingLevel(rawLevel, base?.level ?? 2),
          inline: reconcileInline(props, base?.inline, warnFlattened),
        },
      ]
    }
    case 'archway.mdx_paragraph@1': {
      const base = orig?.kind === 'paragraph' ? orig : undefined
      let ok = expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)
      ok = expectOptionalStringProp(props, 'text', nodeId, nodePath, nodeIds, errors) && ok
      if (!ok) return []
      return [{ kind: 'paragraph', inline: reconcileInline(props, base?.inline, warnFlattened) }]
    }
    case 'archway.mdx_list_item@1': {
      const base =
        orig?.kind === 'bulletItem' || orig?.kind === 'numberedItem' ? orig : undefined
      let ok = expectOptionalStringProp(props, 'text', nodeId, nodePath, nodeIds, errors)
      const orderedRaw = ownProp(props, 'ordered')
      if (orderedRaw !== undefined && typeof orderedRaw !== 'boolean') {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.ordered`,
          message: `List item "${nodeId}" prop "ordered" must be a boolean.`,
        })
        ok = false
      }
      if (variant !== undefined && variant !== 'bullet' && variant !== 'numbered') {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.variant`,
          message: `List item "${nodeId}" variant "${variant}" must be "bullet" or "numbered".`,
        })
        ok = false
      }
      if (
        typeof orderedRaw === 'boolean' &&
        (variant === 'bullet' || variant === 'numbered') &&
        (variant === 'numbered') !== orderedRaw
      ) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.variant`,
          message: `List item "${nodeId}" variant "${variant}" conflicts with ordered=${String(orderedRaw)}.`,
        })
        ok = false
      }
      if (!ok) return []
      const ordered =
        typeof orderedRaw === 'boolean'
          ? orderedRaw
          : variant === 'numbered'
            ? true
            : variant === 'bullet'
              ? false
              : base?.kind === 'numberedItem'
      return [
        {
          kind: ordered ? 'numberedItem' : 'bulletItem',
          inline: reconcileInline(props, base?.inline, warnFlattened),
        },
      ]
    }
    case 'archway.mdx_quote@1': {
      const base = orig?.kind === 'quote' ? orig : undefined
      let ok = expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)
      ok = expectOptionalStringProp(props, 'text', nodeId, nodePath, nodeIds, errors) && ok
      if (!ok) return []
      return [{ kind: 'quote', inline: reconcileInline(props, base?.inline, warnFlattened) }]
    }
    case 'archway.mdx_code@1': {
      const base = orig?.kind === 'code' ? orig : undefined
      let ok = expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)
      ok = expectOptionalStringProp(props, 'language', nodeId, nodePath, nodeIds, errors) && ok
      ok = expectOptionalStringProp(props, 'text', nodeId, nodePath, nodeIds, errors) && ok
      if (!ok) return []
      return [
        {
          kind: 'code',
          language: stringProp(props, 'language', base?.language ?? ''),
          text: stringProp(props, 'text', base?.text ?? ''),
        },
      ]
    }
    case 'archway.mdx_image@1': {
      const base = orig?.kind === 'image' ? orig : undefined
      let ok = expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)
      ok = expectOptionalStringProp(props, 'src', nodeId, nodePath, nodeIds, errors) && ok
      ok = expectOptionalStringProp(props, 'alt', nodeId, nodePath, nodeIds, errors) && ok
      ok = expectOptionalStringProp(props, 'title', nodeId, nodePath, nodeIds, errors, true) && ok
      ok = expectOptionalStringProp(props, 'href', nodeId, nodePath, nodeIds, errors, true) && ok
      if (!ok) return []
      const title = optionalStringProp(props, 'title', base?.title)
      const href = optionalStringProp(props, 'href', base?.href)
      return [
        {
          kind: 'image',
          src: stringProp(props, 'src', base?.src ?? ''),
          alt: stringProp(props, 'alt', base?.alt ?? ''),
          ...(title !== undefined ? { title } : {}),
          ...(href !== undefined ? { href } : {}),
        },
      ]
    }
    case 'archway.mdx_divider@1': {
      if (!expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)) {
        return []
      }
      return [{ kind: 'divider' }]
    }
    case 'archway.mdx_callout@1': {
      const base = orig?.kind === 'callout' ? orig : undefined
      let ok = expectOptionalStringProp(props, 'calloutType', nodeId, nodePath, nodeIds, errors)
      ok = expectOptionalStringProp(props, 'title', nodeId, nodePath, nodeIds, errors) && ok
      ok = expectOptionalStringProp(props, 'text', nodeId, nodePath, nodeIds, errors) && ok
      const explicitCalloutType = ownProp(props, 'calloutType')
      if (
        typeof explicitCalloutType === 'string' &&
        variant !== undefined &&
        variant !== 'default' &&
        variant !== explicitCalloutType
      ) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.variant`,
          message: `Callout "${nodeId}" variant "${variant}" conflicts with calloutType "${explicitCalloutType}".`,
        })
        ok = false
      }
      if (!ok) return []
      const calloutType = stringProp(props, 'calloutType', base?.calloutType ?? variant ?? 'info')
      return [
        {
          kind: 'callout',
          calloutType,
          title: stringProp(props, 'title', base?.title ?? ''),
          inline: reconcileInline(props, base?.inline, warnFlattened),
        },
      ]
    }
    case 'archway.mdx_pullquote@1': {
      const base = orig?.kind === 'pullquote' ? orig : undefined
      let ok = expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)
      ok = expectOptionalStringProp(props, 'author', nodeId, nodePath, nodeIds, errors) && ok
      ok = expectOptionalStringProp(props, 'text', nodeId, nodePath, nodeIds, errors) && ok
      if (!ok) return []
      return [
        {
          kind: 'pullquote',
          author: stringProp(props, 'author', base?.author ?? ''),
          inline: reconcileInline(props, base?.inline, warnFlattened),
        },
      ]
    }
    case 'archway.mdx_figure@1': {
      const base = orig?.kind === 'figure' ? orig : undefined
      let ok = expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)
      ok = expectOptionalStringProp(props, 'src', nodeId, nodePath, nodeIds, errors) && ok
      ok = expectOptionalStringProp(props, 'alt', nodeId, nodePath, nodeIds, errors) && ok
      ok = expectOptionalStringProp(props, 'caption', nodeId, nodePath, nodeIds, errors) && ok
      const rawWidth = ownProp(props, 'width')
      const rawHeight = ownProp(props, 'height')
      const resolvedWidth = rawWidth !== undefined ? rawWidth : (base?.width ?? '')
      const resolvedHeight = rawHeight !== undefined ? rawHeight : (base?.height ?? '')
      if (!isValidFigureDimension(resolvedWidth)) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.width`,
          message: `Figure "${nodeId}" width must be empty or positive digits (1-5 digits).`,
        })
        ok = false
      }
      if (!isValidFigureDimension(resolvedHeight)) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.height`,
          message: `Figure "${nodeId}" height must be empty or positive digits (1-5 digits).`,
        })
        ok = false
      }
      if (!ok) return []
      return [
        {
          kind: 'figure',
          src: stringProp(props, 'src', base?.src ?? ''),
          alt: stringProp(props, 'alt', base?.alt ?? ''),
          caption: stringProp(props, 'caption', base?.caption ?? ''),
          width: resolvedWidth as string,
          height: resolvedHeight as string,
        },
      ]
    }
    case 'archway.mdx_video@1': {
      const base = orig?.kind === 'video' ? orig : undefined
      let ok = expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)
      ok = expectOptionalStringProp(props, 'url', nodeId, nodePath, nodeIds, errors) && ok
      if (!ok) return []
      return [{ kind: 'video', url: stringProp(props, 'url', base?.url ?? '') }]
    }
    case 'archway.mdx_raw@1': {
      const base = orig?.kind === 'rawMdx' ? orig : undefined
      let ok = expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)
      ok = expectOptionalStringProp(props, 'text', nodeId, nodePath, nodeIds, errors) && ok
      if (!ok) return []
      const propText = ownProp(props, 'text')
      const text =
        typeof propText === 'string' && (!base || propText !== base.text)
          ? propText
          : (base?.text ?? (typeof propText === 'string' ? propText : ''))
      return [{ kind: 'rawMdx', text }]
    }
    case 'archway.mdx_tldr_box@1': {
      if (!expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)) {
        return []
      }
      const text = ownProp(props, 'text')
      if (typeof text !== 'string') {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.text`,
          message: `Component "${componentType}" on "${nodeId}" requires a string "text" prop.`,
        })
        return []
      }
      if (isWrappedInJsxTag(text, 'TLDRBox')) {
        return [{ kind: 'rawMdx', text: text.trim() }]
      }
      if (hasClosingJsxTagBreakout(text, 'TLDRBox')) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.text`,
          message: `Component "${componentType}" on "${nodeId}" cannot contain a closing </TLDRBox> tag in body.`,
        })
        return []
      }
      return [{ kind: 'rawMdx', text: formatJsxContainer('TLDRBox', '', text) }]
    }
    case 'archway.mdx_faq@1': {
      if (!expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)) {
        return []
      }
      const rawText = ownProp(props, 'text')
      const rawAnswer = ownProp(props, 'answer')
      if (rawText !== undefined && rawAnswer !== undefined) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.answer`,
          message: `Component "${componentType}" on "${nodeId}" cannot specify both "text" and "answer"; "answer" would be dropped in MDX.`,
        })
        return []
      }
      const body =
        typeof rawText === 'string' ? rawText : typeof rawAnswer === 'string' ? rawAnswer : undefined
      const question = ownProp(props, 'question')
      if (body === undefined) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.text`,
          message: `Component "${componentType}" on "${nodeId}" requires a string "text" (or "answer") prop.`,
        })
        return []
      }
      if (question === undefined) {
        if (isWrappedInJsxTag(body, 'FAQ')) {
          return [{ kind: 'rawMdx', text: body.trim() }]
        }
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.question`,
          message: `Component "${componentType}" on "${nodeId}" requires a string "question" prop to serialize <FAQ question="...">.`,
        })
        return []
      }
      if (typeof question !== 'string' || question.trim().length === 0) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.question`,
          message: `Component "${componentType}" on "${nodeId}" requires a non-empty string "question" prop.`,
        })
        return []
      }
      if (hasClosingJsxTagBreakout(body, 'FAQ')) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.text`,
          message: `Component "${componentType}" on "${nodeId}" cannot contain a closing </FAQ> tag in body.`,
        })
        return []
      }
      const attrs = ` question="${escapeJsxStringAttr(question)}"`
      return [{ kind: 'rawMdx', text: formatJsxContainer('FAQ', attrs, body) }]
    }
    case 'archway.mdx_numbered_steps@1': {
      if (!expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)) {
        return []
      }
      const text = ownProp(props, 'text')
      const title = ownProp(props, 'title')
      if (typeof text !== 'string') {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.text`,
          message: `Component "${componentType}" on "${nodeId}" requires a string "text" prop.`,
        })
        return []
      }
      if (title !== undefined && typeof title !== 'string') {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.title`,
          message: `Component "${componentType}" on "${nodeId}" requires "title" to be a string when provided.`,
        })
        return []
      }
      if (title === undefined && isWrappedInJsxTag(text, 'NumberedSteps')) {
        return [{ kind: 'rawMdx', text: text.trim() }]
      }
      if (hasClosingJsxTagBreakout(text, 'NumberedSteps')) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.text`,
          message: `Component "${componentType}" on "${nodeId}" cannot contain a closing </NumberedSteps> tag in body.`,
        })
        return []
      }
      const attrs = title && title.length > 0 ? ` title="${escapeJsxStringAttr(title)}"` : ''
      return [{ kind: 'rawMdx', text: formatJsxContainer('NumberedSteps', attrs, text) }]
    }
    case 'archway.mdx_quick_answer@1': {
      if (!expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)) {
        return []
      }
      const text = ownProp(props, 'text')
      if (typeof text !== 'string') {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.text`,
          message: `Component "${componentType}" on "${nodeId}" requires a string "text" prop.`,
        })
        return []
      }
      if (isWrappedInJsxTag(text, 'QuickAnswer')) {
        return [{ kind: 'rawMdx', text: text.trim() }]
      }
      if (hasClosingJsxTagBreakout(text, 'QuickAnswer')) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.text`,
          message: `Component "${componentType}" on "${nodeId}" cannot contain a closing </QuickAnswer> tag in body.`,
        })
        return []
      }
      return [{ kind: 'rawMdx', text: formatJsxContainer('QuickAnswer', '', text) }]
    }
    case 'archway.mdx_policy_summary@1': {
      if (!expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)) {
        return []
      }
      const text = ownProp(props, 'text')
      if (typeof text !== 'string') {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.text`,
          message: `Component "${componentType}" on "${nodeId}" requires a string "text" prop.`,
        })
        return []
      }
      if (isWrappedInJsxTag(text, 'PolicySummary')) {
        return [{ kind: 'rawMdx', text: text.trim() }]
      }
      if (hasClosingJsxTagBreakout(text, 'PolicySummary')) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.text`,
          message: `Component "${componentType}" on "${nodeId}" cannot contain a closing </PolicySummary> tag in body.`,
        })
        return []
      }
      return [{ kind: 'rawMdx', text: formatJsxContainer('PolicySummary', '', text) }]
    }
    case 'archway.mdx_diagnostic@1': {
      if (!expectDefaultOnlyVariant(variant, nodeId, componentType, nodePath, nodeIds, errors)) {
        return []
      }
      const text = ownProp(props, 'text')
      const title = ownProp(props, 'title')
      const open = ownProp(props, 'open')
      if (typeof text !== 'string') {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.text`,
          message: `Component "${componentType}" on "${nodeId}" requires a string "text" prop.`,
        })
        return []
      }
      if (title !== undefined && typeof title !== 'string') {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.title`,
          message: `Component "${componentType}" on "${nodeId}" requires "title" to be a string when provided.`,
        })
        return []
      }
      if (open !== undefined && typeof open !== 'boolean') {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.open`,
          message: `Component "${componentType}" on "${nodeId}" requires "open" to be a boolean when provided.`,
        })
        return []
      }
      if (title === undefined && open === undefined && isWrappedInJsxTag(text, 'Diagnostic')) {
        return [{ kind: 'rawMdx', text: text.trim() }]
      }
      if (hasClosingJsxTagBreakout(text, 'Diagnostic')) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds,
          path: `${nodePath}.props.text`,
          message: `Component "${componentType}" on "${nodeId}" cannot contain a closing </Diagnostic> tag in body.`,
        })
        return []
      }
      const attrs =
        (title && title.length > 0 ? ` title="${escapeJsxStringAttr(title)}"` : '') +
        (open === true ? ' open' : '')
      return [{ kind: 'rawMdx', text: formatJsxContainer('Diagnostic', attrs, text) }]
    }
    default: {
      errors.push({
        code: 'unrepresentable_in_mdx',
        nodeIds,
        path: `${nodePath}.componentType`,
        message: `Unknown componentType "${componentType}" on "${nodeId}" has no lossless MDX serializer.`,
      })
      return []
    }
  }
}

/**
 * Projects an `archway-page-block/1` editorial document into `VBlock[]` with structured
 * diagnostics. Never silently drops unserializable components, non-editorial section props,
 * multi-block `mdxBody`, or dynamic/conditional features (`showIf`, `showOn !== "all"`, `variants[]`),
 * and emits `inline_formatting_flattened` warnings whenever a plain-text update strips rich spans.
 */
export function projectPageAstToVBlocks(doc: ArchwayPageDocumentV1): PageAstProjectionResult {
  const blocks: VBlock[] = []
  const errors: PageAstProjectionIssue<PageAstProjectionErrorCode>[] = []
  const warnings: PageAstProjectionIssue<PageAstProjectionWarningCode>[] = []

  if (
    doc.themeOverride !== undefined &&
    Object.values(doc.themeOverride).some((val) => val !== undefined)
  ) {
    errors.push({
      code: 'unrepresentable_in_mdx',
      nodeIds: [],
      path: 'page.themeOverride',
      message: 'Document carries themeOverride colors that plain MDX cannot represent.',
    })
  }

  for (let si = 0; si < doc.sections.length; si += 1) {
    const section = doc.sections[si]!
    const secPath = `page.sections[${si}]`
    const secNodeIds = [section.sectionId]

    if (
      section.styleOverrides !== undefined &&
      Object.values(section.styleOverrides).some((val) => val !== undefined)
    ) {
      errors.push({
        code: 'unrepresentable_in_mdx',
        nodeIds: secNodeIds,
        path: `${secPath}.styleOverrides`,
        message: `Section "${section.sectionId}" carries styleOverrides that plain MDX cannot represent.`,
      })
    }
    if (section.universalRef !== undefined) {
      errors.push({
        code: 'unrepresentable_in_mdx',
        nodeIds: secNodeIds,
        path: `${secPath}.universalRef`,
        message: `Section "${section.sectionId}" carries universalRef that plain MDX cannot represent.`,
      })
    }
    if (section.showIf !== undefined) {
      errors.push({
        code: 'unrepresentable_in_mdx',
        nodeIds: secNodeIds,
        path: `${secPath}.showIf`,
        message: `Section "${section.sectionId}" carries conditional showIf predicate that plain MDX cannot represent.`,
      })
    }
    if (section.showOn !== undefined && section.showOn !== 'all') {
      errors.push({
        code: 'unrepresentable_in_mdx',
        nodeIds: secNodeIds,
        path: `${secPath}.showOn`,
        message: `Section "${section.sectionId}" carries showOn="${section.showOn}" visibility rule that plain MDX cannot represent.`,
      })
    }
    if (section.experimentKey !== undefined) {
      errors.push({
        code: 'unrepresentable_in_mdx',
        nodeIds: secNodeIds,
        path: `${secPath}.experimentKey`,
        message: `Section "${section.sectionId}" carries experimentKey="${section.experimentKey}" that plain MDX cannot represent.`,
      })
    }
    if (section.variants !== undefined && section.variants.length > 0) {
      errors.push({
        code: 'unrepresentable_in_mdx',
        nodeIds: secNodeIds,
        path: `${secPath}.variants`,
        message: `Section "${section.sectionId}" carries ${section.variants.length} variant(s) that plain MDX cannot represent.`,
      })
    }

    if (section.componentType === EDITORIAL_SECTION_COMPONENT_TYPE) {
      if (section.variant !== undefined && section.variant !== 'prose' && section.variant !== 'default') {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds: secNodeIds,
          path: `${secPath}.variant`,
          message: `Editorial section "${section.sectionId}" variant "${section.variant}" cannot be represented in plain MDX.`,
        })
      }
      const extraSecProps = definedPropKeys(section.props).filter((k) => k !== 'title')
      if (extraSecProps.length > 0) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds: secNodeIds,
          path: `${secPath}.props`,
          message: `Editorial section "${section.sectionId}" carries unsupported prop(s) (${extraSecProps.join(', ')}) that plain MDX projection would drop.`,
        })
      }
      const secTitle = ownProp(section.props, 'title')
      if (secTitle !== undefined && typeof secTitle !== 'string') {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds: secNodeIds,
          path: `${secPath}.props.title`,
          message: `Editorial section "${section.sectionId}" prop "title" must be a string.`,
        })
      } else if (typeof secTitle === 'string' && secTitle !== doc.seo.title) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds: secNodeIds,
          path: `${secPath}.props.title`,
          message: `Editorial section "${section.sectionId}" title "${secTitle}" differs from seo.title and cannot be represented in plain MDX body.`,
        })
      }
      if (doc.sections.length > 1 && (!section.blocks || section.blocks.length === 0)) {
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds: secNodeIds,
          path: `${secPath}.blocks`,
          message: `Empty editorial section "${section.sectionId}" produces no MDX blocks and would be dropped.`,
        })
      }
    }

    if (section.blocks && section.blocks.length > 0) {
      if (section.componentType !== EDITORIAL_SECTION_COMPONENT_TYPE) {
        const droppedKeys = definedPropKeys(section.props)
        errors.push({
          code: 'unrepresentable_in_mdx',
          nodeIds: secNodeIds,
          path: droppedKeys.length > 0 ? `${secPath}.props` : `${secPath}.componentType`,
          message:
            droppedKeys.length > 0
              ? `Non-editorial section "${section.sectionId}" (${section.componentType}) carries props (${droppedKeys.join(', ')}) that plain MDX projection would drop.`
              : `Non-editorial section "${section.sectionId}" (${section.componentType}) cannot be represented losslessly in plain MDX.`,
        })
      }
      for (let bi = 0; bi < section.blocks.length; bi += 1) {
        const blk = section.blocks[bi]!
        const blkPath = `${secPath}.blocks[${bi}]`
        const blkNodeIds = [section.sectionId, blk.blockId]
        if (blk.universalRef !== undefined) {
          errors.push({
            code: 'unrepresentable_in_mdx',
            nodeIds: blkNodeIds,
            path: `${blkPath}.universalRef`,
            message: `Block "${blk.blockId}" carries universalRef that plain MDX cannot represent.`,
          })
        }
        if (blk.offerSlotKey !== undefined) {
          errors.push({
            code: 'unrepresentable_in_mdx',
            nodeIds: blkNodeIds,
            path: `${blkPath}.offerSlotKey`,
            message: `Block "${blk.blockId}" carries offerSlotKey that plain MDX cannot represent.`,
          })
        }
        if (blk.showIf !== undefined) {
          errors.push({
            code: 'unrepresentable_in_mdx',
            nodeIds: blkNodeIds,
            path: `${blkPath}.showIf`,
            message: `Block "${blk.blockId}" carries conditional showIf predicate that plain MDX cannot represent.`,
          })
        }
        if (blk.showOn !== undefined && blk.showOn !== 'all') {
          errors.push({
            code: 'unrepresentable_in_mdx',
            nodeIds: blkNodeIds,
            path: `${blkPath}.showOn`,
            message: `Block "${blk.blockId}" carries showOn="${blk.showOn}" visibility rule that plain MDX cannot represent.`,
          })
        }
        blocks.push(
          ...projectNodeToVBlocks(blk, {
            nodeId: blk.blockId,
            nodeIds: blkNodeIds,
            nodePath: blkPath,
            errors,
            warnings,
          })
        )
      }
      continue
    }

    if (section.componentType !== EDITORIAL_SECTION_COMPONENT_TYPE) {
      blocks.push(
        ...projectNodeToVBlocks(section, {
          nodeId: section.sectionId,
          nodeIds: secNodeIds,
          nodePath: secPath,
          isNonEditorialSection: true,
          errors,
          warnings,
        })
      )
    }
  }

  return { blocks, errors, warnings }
}

/**
 * Converts an `archway-page-block/1` editorial document back to strictly represented `VBlock[]`,
 * reflecting any surgical prop edits while preserving inline formatting and `rawMdx` verbatim.
 * Call `projectPageAstToVBlocks` when structured projection errors/warnings are required.
 */
export function pageAstToVBlocks(doc: ArchwayPageDocumentV1): VBlock[] {
  return projectPageAstToVBlocks(doc).blocks
}

// ---------------------------------------------------------------------------
// DOM Signifier Helpers (wire-compatible with @archwayai/block-ast/signifiers)
// ---------------------------------------------------------------------------

function stripControls(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      continue
    }
    out += value[i]
  }
  return out
}

export function escapeHtmlAttributeValue(value: string): string {
  return stripControls(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function normalizeRevision(revision: number | undefined): number {
  if (revision === undefined) return 0
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new RangeError('revision must be a non-negative safe integer.')
  }
  return revision
}

export function editorialSectionSignifierAttributes(
  page: Pick<ArchwayPageDocumentV1, 'pageKey'>,
  section: ArchwayPageSection,
  revision?: number
): PageSectionSignifierAttributes {
  const rev = normalizeRevision(revision)
  return {
    'data-archway-page': escapeHtmlAttributeValue(page.pageKey),
    'data-archway-page-rev': String(rev),
    'data-archway-section': escapeHtmlAttributeValue(section.sectionId),
    'data-archway-role': escapeHtmlAttributeValue(section.role),
    'data-archway-component': escapeHtmlAttributeValue(section.componentType),
    'data-archway-variant': escapeHtmlAttributeValue(section.variant ?? 'default'),
    'data-archway-lock': escapeHtmlAttributeValue(section.lock?.mode ?? 'unlocked'),
  }
}

export function editorialBlockSignifierAttributes(
  block: ArchwayPageBlock,
  slot?: string
): PageBlockSignifierAttributes {
  const resolvedSlot = slot ?? block.offerSlotKey ?? block.role
  return {
    'data-archway-block': escapeHtmlAttributeValue(block.blockId),
    'data-archway-role': escapeHtmlAttributeValue(block.role),
    'data-archway-component': escapeHtmlAttributeValue(block.componentType),
    'data-archway-slot': escapeHtmlAttributeValue(resolvedSlot),
    'data-archway-lock': escapeHtmlAttributeValue(block.lock?.mode ?? 'unlocked'),
  }
}
