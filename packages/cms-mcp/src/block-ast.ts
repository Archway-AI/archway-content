// Editorial Block AST manifest builder (archway-component-manifest/1), surgical AST patch engine
// (archway-ast-patch/1), WCAG/a11y/MDX preflight linter, and embedded live SKILL.md registry.
// Zero extra runtime dependencies; wire-compatible with @archwayai/block-ast contracts.
import {
  EDITORIAL_SECTION_COMPONENT_TYPE,
  NODE_LOCK_MODES,
  PAGE_DOCUMENT_SCHEMA_VERSION,
  PAGE_KINDS,
  SEMANTIC_ROLES,
  SHOW_IF_OPS,
  SHOW_ON_MODES,
  blocksToMdx,
  inspectMdxSemantics,
  isRawOrCodeComponentType,
  mergeNodeLockPolicies,
  pageAstToVBlocks,
  projectPageAstToVBlocks,
  validateMdx,
  type ArchwayBrandKitColors,
  type ArchwayPageBlock,
  type ArchwayPageDocumentV1,
  type ArchwayPageSection,
  type MdxValidation,
  type NodeLockMode,
  type NodeLockPolicy,
  type PageAstProjectionIssue,
  type PageAstProjectionWarningCode,
  type PageSectionVariant,
  type PageStyleOverrides,
  type SemanticRole,
  type ShowIfOp,
  type ShowIfPredicate,
  type UniversalRef,
} from '@archwayai/mdx-blocks'
import {
  FORBIDDEN_OBJECT_KEYS,
  canonicalJsonStringify,
  compareCodePoints,
  hasLoneSurrogate,
  isPlainObject,
  scanForRawSecrets,
  scanStringForRawSecrets,
  sha256Hex,
} from './config-v1.ts'
import { CMS_COMPONENTS } from './vocabulary.ts'

export const BRAND_KIT_SCHEMA_VERSION = 'archway-brand-kit/1' as const
export const COMPONENT_MANIFEST_SCHEMA_VERSION = 'archway-component-manifest/1' as const
export const AST_PATCH_SCHEMA_VERSION = 'archway-ast-patch/1' as const

export const THEME_ADAPTERS = [
  'shopify_os2',
  'archway_commerce_react',
  'campaigns_email',
] as const
export type ThemeAdapter = (typeof THEME_ADAPTERS)[number]

export const BRAND_TYPOGRAPHY_SCALES = ['compact', 'balanced', 'editorial'] as const
export type BrandTypographyScale = (typeof BRAND_TYPOGRAPHY_SCALES)[number]

export const BRAND_SHAPE_DENSITIES = ['tight', 'normal', 'airy'] as const
export type BrandShapeDensity = (typeof BRAND_SHAPE_DENSITIES)[number]

export const TOKEN_OVERRIDE_KEYS = [
  'bg',
  'surface',
  'fg',
  'accent',
  'accentFg',
  'radiusCardPx',
] as const
export type TokenOverrideKey = (typeof TOKEN_OVERRIDE_KEYS)[number]

export const DEFAULT_COPY_EDITABLE_PROPS = [
  'title',
  'headline',
  'subheadline',
  'heading',
  'subheading',
  'body',
  'text',
  'label',
  'ctaLabel',
  'badge',
  'alt',
  'caption',
  'author',
] as const

export interface ArchwayBrandKitV1 {
  readonly schemaVersion: typeof BRAND_KIT_SCHEMA_VERSION
  readonly colors: ArchwayBrandKitColors
  readonly typography: {
    readonly displayFont: string
    readonly bodyFont: string
    readonly scale: BrandTypographyScale
  }
  readonly shape: {
    readonly radiusCardPx: number
    readonly radiusButtonPx: number
    readonly density: BrandShapeDensity
  }
  readonly assets?: {
    readonly logoUrl?: string
    readonly logoDarkUrl?: string
  }
}

export interface JsonSchemaProperty {
  readonly type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object'
  readonly description?: string
  readonly enum?: readonly (string | number | boolean)[]
  readonly minLength?: number
  readonly maxLength?: number
  readonly pattern?: string
  readonly format?: 'url' | 'public_https_url' | 'hex_color'
  readonly minimum?: number
  readonly maximum?: number
  readonly minItems?: number
  readonly maxItems?: number
  readonly items?: JsonSchemaProperty
  readonly properties?: Readonly<Record<string, JsonSchemaProperty>>
  readonly required?: readonly string[]
  readonly additionalProperties?: boolean
  readonly default?: unknown
}

export interface PropsJsonSchemaObject {
  readonly type: 'object'
  readonly properties: Readonly<Record<string, JsonSchemaProperty>>
  readonly required?: readonly string[]
  readonly additionalProperties: false
}

export interface ComponentManifestEntry {
  readonly componentType: string
  readonly tier: 1 | 2 | 3
  readonly roles: readonly SemanticRole[]
  readonly allowedSlots: readonly string[]
  readonly variants: readonly string[]
  readonly propsSchema: PropsJsonSchemaObject
  readonly tokenOverridesAllowed: readonly TokenOverrideKey[]
  readonly supportsOfferBinding?: boolean
  readonly supportsExperiment?: boolean
  readonly rendererTarget: {
    readonly shopifySectionType?: string
    readonly reactExportName?: string
    readonly emailBlockType?: string
  }
  readonly constraints?: {
    readonly maxPerPage?: number
    readonly maxInlineJsBytes?: number
    readonly minContrastRatio?: number
  }
}

export interface ArchwayComponentManifestV1 {
  readonly schemaVersion: typeof COMPONENT_MANIFEST_SCHEMA_VERSION
  readonly shopId: string
  readonly themeAdapter: ThemeAdapter
  readonly themeId?: string
  readonly brandKit: ArchwayBrandKitV1
  readonly components: readonly ComponentManifestEntry[]
}

export interface AstValidationIssue {
  readonly path: string
  readonly code: string
  readonly message: string
}

export type AstValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly AstValidationIssue[] }

export type AstPatchOp =
  | {
      readonly op: 'insert_section'
      readonly afterSectionId?: string | null
      readonly afterRole?: SemanticRole
      readonly section: ArchwayPageSection
    }
  | {
      readonly op: 'update_section'
      readonly sectionId: string
      readonly propsPatch?: Readonly<Record<string, unknown>>
      readonly variant?: string
      readonly styleOverrides?: Readonly<Record<string, unknown>> | null
      readonly showIf?: ShowIfPredicate | null
    }
  | {
      readonly op: 'swap_component'
      readonly targetId: string
      readonly componentType: string
      readonly variant?: string
      readonly props: Readonly<Record<string, unknown>>
    }
  | {
      readonly op: 'move_section'
      readonly sectionId: string
      readonly toIndex?: number
      readonly afterSectionId?: string | null
    }
  | {
      readonly op: 'delete_node'
      readonly targetId: string
    }
  | {
      readonly op: 'insert_block'
      readonly sectionId: string
      readonly afterBlockId?: string | null
      readonly block: ArchwayPageBlock
    }
  | {
      readonly op: 'update_block'
      readonly sectionId: string
      readonly blockId: string
      readonly propsPatch?: Readonly<Record<string, unknown>>
      readonly variant?: string
      readonly showIf?: ShowIfPredicate | null
    }
  | {
      readonly op: 'bind_universal_ref'
      readonly targetId: string
      readonly sharedId: string
      readonly versionId: string
    }
  | {
      readonly op: 'detach_universal_ref'
      readonly targetId: string
    }
  | {
      readonly op: 'set_experiment_variant'
      readonly sectionId: string
      readonly experimentKey: string
      readonly variantKey: string
      readonly propsPatch: Readonly<Record<string, unknown>>
      readonly showIf?: ShowIfPredicate
      readonly componentType?: string
    }

export interface AstPatchRequest {
  readonly schemaVersion: typeof AST_PATCH_SCHEMA_VERSION
  readonly expectedRevision?: number
  readonly idempotencyKey?: string
  readonly ops: readonly AstPatchOp[]
}

export interface ApplyEditorialAstPatchOptions {
  readonly currentRevision?: number
}

export type AstPatchErrorCode =
  | 'invalid_document'
  | 'invalid_patch'
  | 'revision_conflict'
  | 'lock_violation'
  | 'target_not_found'
  | 'duplicate_id'
  | 'empty_sections'
  | 'forbidden_key'
  | 'invalid_op'

export interface AstPatchError {
  readonly code: AstPatchErrorCode
  readonly opIndex?: number
  readonly nodeId?: string
  readonly lockMode?: NodeLockMode
  readonly reason?: string
  readonly path?: string
  readonly message: string
}

export interface AstPatchDiffEntry {
  readonly op: AstPatchOp['op']
  readonly targetId: string
  readonly path: string
  readonly before: unknown
  readonly after: unknown
}

export type AstPatchResult =
  | {
      readonly ok: true
      readonly document: ArchwayPageDocumentV1
      readonly nextRevision: number
      readonly diff: readonly AstPatchDiffEntry[]
      readonly contentSha256: string
      readonly warnings: readonly PageAstProjectionIssue<PageAstProjectionWarningCode>[]
    }
  | {
      readonly ok: false
      readonly errors: readonly AstPatchError[]
    }

export interface EditorialLintIssue {
  readonly severity: 'error' | 'warning'
  readonly code: string
  readonly nodeIds: readonly string[]
  readonly path?: string
  readonly message: string
}

export interface EditorialLintResult {
  readonly ok: boolean
  readonly issues: readonly EditorialLintIssue[]
  readonly stats: Readonly<Record<string, number | string>>
  readonly mdxValidation: MdxValidation
  readonly mdxPreview: string
}

export interface LintEditorialPageOptions {
  readonly manifest?: ArchwayComponentManifestV1
  readonly brandKit?: ArchwayBrandKitV1
  readonly maxSections?: number
  readonly maxDepth?: number
  readonly flagEmailsAsPii?: boolean
  readonly mdxPreview?: string
  readonly mdxValidation?: MdxValidation
}

export interface EditorialManifestOptions {
  readonly siteId?: string
  readonly shopId?: string
  readonly themeId?: string
  readonly brandKit?: ArchwayBrandKitV1
}

export interface CmsSkillDocument {
  readonly name: string
  readonly description: string
  readonly content: string
}

export interface CmsSkillSummary {
  readonly name: string
  readonly description: string
}

export type CmsSkillsResult =
  | { readonly ok: true; readonly mode: 'list'; readonly skills: readonly CmsSkillSummary[] }
  | { readonly ok: true; readonly mode: 'get'; readonly skill: CmsSkillDocument }
  | {
      readonly ok: false
      readonly error: 'skill_not_found'
      readonly message: string
      readonly availableSkills: readonly string[]
    }

// ---------------------------------------------------------------------------
// Default Brand Kit & Patterns
// ---------------------------------------------------------------------------

export const DEFAULT_EDITORIAL_BRAND_KIT: ArchwayBrandKitV1 = {
  schemaVersion: BRAND_KIT_SCHEMA_VERSION,
  colors: {
    bg: '#ffffff',
    surface: '#f8fafc',
    fg: '#111827',
    mutedFg: '#4b5563',
    accent: '#1d4ed8',
    accentFg: '#ffffff',
    border: '#e5e7eb',
  },
  typography: {
    displayFont: 'Inter, system-ui, sans-serif',
    bodyFont: 'Inter, system-ui, sans-serif',
    scale: 'editorial',
  },
  shape: {
    radiusCardPx: 12,
    radiusButtonPx: 8,
    density: 'normal',
  },
}

const NODE_ID_RE = /^[a-z][a-z0-9_-]{1,63}$/
const KEY_SLUG_RE = /^[a-z][a-z0-9_-]{0,63}$/
const COMPONENT_TYPE_RE = /^[a-z0-9_-]+\.[a-z0-9_-]+@[1-9]\d*$/
const PAGE_SLUG_RE = /^\/?(?:[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*)?$/
const POSITIVE_FIGURE_DIMENSION_RE = /^[1-9]\d{0,4}$/
const FIELD_PATH_RE = /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)*$/
const REF_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/
const SAFE_FONT_STACK_RE = /^[a-zA-Z0-9,'"\s_-]{1,160}$/
const UNSAFE_FONT_TOKEN_RE = /\b(?:url|expression|import|javascript|vbscript)\b/i
const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const PUBLIC_TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9]{2,59})$/i

const SEMANTIC_ROLE_SET: ReadonlySet<string> = new Set(SEMANTIC_ROLES)
const NODE_LOCK_MODE_SET: ReadonlySet<string> = new Set(NODE_LOCK_MODES)
const SHOW_ON_SET: ReadonlySet<string> = new Set(SHOW_ON_MODES)
const SHOW_IF_OP_SET: ReadonlySet<string> = new Set(SHOW_IF_OPS)
const PAGE_KIND_SET: ReadonlySet<string> = new Set(PAGE_KINDS)
const SCALE_SET: ReadonlySet<string> = new Set(BRAND_TYPOGRAPHY_SCALES)
const DENSITY_SET: ReadonlySet<string> = new Set(BRAND_SHAPE_DENSITIES)

const DEFAULT_MAX_PAGE_SECTIONS = 24
const DEFAULT_MAX_PAGE_DEPTH = 4
const MAX_SAFETY_DEPTH = 64
const MAX_SAFETY_VALUES = 100_000

const DEFAULT_COPY_ALLOWLIST: ReadonlySet<string> = new Set(DEFAULT_COPY_EDITABLE_PROPS)

// ---------------------------------------------------------------------------
// Low-Level Safety & Cloning Helpers
// ---------------------------------------------------------------------------

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function hasDisallowedControlChar(value: string, allowMultiline = false): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (allowMultiline && (code === 0x09 || code === 0x0a || code === 0x0d)) continue
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true
    }
  }
  return false
}

type SafetyFailure =
  | { readonly kind: 'forbidden_key'; readonly path: string; readonly key: string }
  | { readonly kind: 'max_depth'; readonly path: string }
  | { readonly kind: 'max_values'; readonly path: string }
  | { readonly kind: 'circular'; readonly path: string }
  | { readonly kind: 'accessor_or_non_enumerable'; readonly path: string }
  | { readonly kind: 'symbol_key'; readonly path: string }
  | { readonly kind: 'non_plain_object'; readonly path: string }
  | { readonly kind: 'unrepresentable_value'; readonly path: string }

function inspectSafety(value: unknown, basePath = ''): SafetyFailure | null {
  const ancestors = new Set<object>()
  let visited = 0

  const visit = (node: unknown, path: string, depth: number): SafetyFailure | null => {
    visited += 1
    if (visited > MAX_SAFETY_VALUES) return { kind: 'max_values', path: path || '$' }
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string') {
      return hasLoneSurrogate(node) ? { kind: 'unrepresentable_value', path: path || '$' } : null
    }
    if (typeof node === 'number') {
      return Number.isFinite(node) ? null : { kind: 'unrepresentable_value', path: path || '$' }
    }
    if (typeof node !== 'object') return { kind: 'unrepresentable_value', path: path || '$' }
    if (depth >= MAX_SAFETY_DEPTH) return { kind: 'max_depth', path: path || '$' }
    if (ancestors.has(node)) return { kind: 'circular', path: path || '$' }

    ancestors.add(node)
    try {
      if (Array.isArray(node)) {
        if (Object.getPrototypeOf(node) !== Array.prototype) {
          return { kind: 'non_plain_object', path: path || '$' }
        }
        if (Object.getOwnPropertySymbols(node).length > 0) {
          return { kind: 'symbol_key', path: path || '$' }
        }
        const ownNames = Object.getOwnPropertyNames(node)
        for (const name of ownNames) {
          if (FORBIDDEN_OBJECT_KEYS.has(name)) {
            return { kind: 'forbidden_key', path: path ? `${path}.${name}` : name, key: name }
          }
        }
        if (ownNames.length !== node.length + 1) {
          return { kind: 'non_plain_object', path: path || '$' }
        }
        for (let i = 0; i < node.length; i += 1) {
          const itemPath = path ? `${path}[${i}]` : `[${i}]`
          const desc = Object.getOwnPropertyDescriptor(node, i)
          if (!desc || !desc.enumerable || desc.get !== undefined || desc.set !== undefined) {
            return { kind: 'accessor_or_non_enumerable', path: itemPath }
          }
          const hit = visit(desc.value, itemPath, depth + 1)
          if (hit !== null) return hit
        }
        return null
      }
      if (!isPlainObject(node)) return { kind: 'non_plain_object', path: path || '$' }
      if (Object.getOwnPropertySymbols(node).length > 0) {
        return { kind: 'symbol_key', path: path || '$' }
      }
      for (const key of Object.getOwnPropertyNames(node).toSorted(compareCodePoints)) {
        const nextPath = path ? `${path}.${key}` : key
        if (FORBIDDEN_OBJECT_KEYS.has(key)) {
          return { kind: 'forbidden_key', path: nextPath, key }
        }
        const desc = Object.getOwnPropertyDescriptor(node, key)
        if (!desc || !desc.enumerable || desc.get !== undefined || desc.set !== undefined) {
          return { kind: 'accessor_or_non_enumerable', path: nextPath }
        }
        const hit = visit(desc.value, nextPath, depth + 1)
        if (hit !== null) return hit
      }
      return null
    } finally {
      ancestors.delete(node)
    }
  }

  return visit(value, basePath, 0)
}

function cloneJsonValue(node: unknown): unknown {
  if (node === null || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((item) => cloneJsonValue(item))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (FORBIDDEN_OBJECT_KEYS.has(k) || v === undefined) continue
    out[k] = cloneJsonValue(v)
  }
  return out
}

function deepCloneJson<T>(value: T): T {
  return cloneJsonValue(value) as T
}

function deepEqualJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualJson(a[i], b[i])) return false
    }
    return true
  }
  const aRec = a as Record<string, unknown>
  const bRec = b as Record<string, unknown>
  const aKeys = Object.keys(aRec).filter((k) => aRec[k] !== undefined)
  const bKeys = Object.keys(bRec).filter((k) => bRec[k] !== undefined)
  if (aKeys.length !== bKeys.length) return false
  for (const key of aKeys) {
    if (!hasOwn(bRec, key)) return false
    if (!deepEqualJson(aRec[key], bRec[key])) return false
  }
  return true
}

function pushUnexpectedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  errors: AstValidationIssue[]
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      errors.push({
        path: path ? `${path}.${key}` : key,
        code: 'unexpected_property',
        message: `Unexpected property "${key}" is not allowed.`,
      })
    }
  }
}

function isSafeNodeId(value: unknown): value is string {
  return typeof value === 'string' && NODE_ID_RE.test(value)
}

function isSafeKeySlug(value: unknown): value is string {
  return typeof value === 'string' && KEY_SLUG_RE.test(value)
}

function isSafeComponentType(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && COMPONENT_TYPE_RE.test(value)
}

function isSafePageSlug(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= 128 &&
    !hasDisallowedControlChar(value) &&
    !value.includes('..') &&
    PAGE_SLUG_RE.test(value)
  )
}

function isSafeFieldPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 128) return false
  if (!FIELD_PATH_RE.test(value)) return false
  return !value.split('.').some((seg) => FORBIDDEN_OBJECT_KEYS.has(seg))
}

function isSafeRefId(value: unknown): value is string {
  return typeof value === 'string' && REF_ID_RE.test(value)
}

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value)
}

function isSafeFontStack(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (trimmed.length < 1 || trimmed.length > 160) return false
  if (hasDisallowedControlChar(trimmed) || !SAFE_FONT_STACK_RE.test(trimmed)) return false
  if (UNSAFE_FONT_TOKEN_RE.test(trimmed)) return false
  let singleQuotes = 0
  let doubleQuotes = 0
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === "'") singleQuotes += 1
    if (trimmed[i] === '"') doubleQuotes += 1
  }
  return singleQuotes % 2 === 0 && doubleQuotes % 2 === 0
}

function isPrivateOrDisallowedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '')
  if (
    lower.length === 0 ||
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.arpa')
  ) {
    return true
  }
  if (lower.startsWith('[') || lower.includes(':') || /^\d+(?:\.\d+)*$/.test(lower)) {
    return true
  }
  const labels = lower.split('.')
  if (labels.length < 2) return true
  for (const label of labels) {
    if (!DNS_LABEL_RE.test(label)) return true
  }
  const tld = labels.at(-1) ?? ''
  return !PUBLIC_TLD_RE.test(tld)
}

export function isSafePublicHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 10 || value.length > 2048) return false
  if (hasDisallowedControlChar(value) || /\s/.test(value)) return false
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  if (parsed.username !== '' || parsed.password !== '') return false
  return !isPrivateOrDisallowedHostname(parsed.hostname)
}

export function isSafeRelativeUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 2048) return false
  if (hasDisallowedControlChar(value) || /\s/.test(value) || value.includes('\\')) return false
  if (value.startsWith('#')) {
    return value.length >= 2 && !value.includes('<') && !value.includes('>')
  }
  if (!value.startsWith('/') || value.startsWith('//')) return false
  const pathOnly = value.split(/[?#]/, 1)[0] ?? ''
  return !pathOnly.split('/').includes('..')
}

function isSafeMailtoOrTelUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 5 || value.length > 512) return false
  if (hasDisallowedControlChar(value) || /\s/.test(value) || value.includes('<') || value.includes('>')) {
    return false
  }
  const lower = value.toLowerCase()
  if (lower.startsWith('mailto:')) {
    const addr = value.slice(7).split('?', 1)[0] ?? ''
    return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(addr)
  }
  if (lower.startsWith('tel:')) {
    const num = value.slice(4)
    return /^\+?[0-9().-]{3,32}$/.test(num)
  }
  return false
}

export function isSafeEditorialUrl(value: unknown): value is string {
  return isSafeRelativeUrl(value) || isSafePublicHttpsUrl(value) || isSafeMailtoOrTelUrl(value)
}

/**
 * Normalizes a collection + slug into a valid `archway-page-block/1` `pageKey` (`^[a-z][a-z0-9_-]{0,63}$`).
 * Appends a deterministic 6-hex SHA-256 suffix whenever truncation or character normalization
 * modifies the raw input, preventing pageKey collisions.
 */
export function normalizeEditorialPageKey(collection: string, slug: string): string {
  const raw = `${collection}_${slug}`
  if (KEY_SLUG_RE.test(raw)) {
    return raw
  }
  const suffix = sha256Hex(`${collection}\0${slug}`).slice(0, 6)
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  const prefixed = /^[a-z]/.test(cleaned) ? cleaned : `doc_${cleaned || 'editorial'}`
  const stem = prefixed.slice(0, 57).replace(/_+$/, '') || 'doc'
  return `${stem}_${suffix}`
}

function normalizeSlugCandidate(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase()
  if (trimmed.length === 0) return null
  const withoutQueryOrHash = trimmed.split(/[?#]/, 1)[0] ?? ''
  const slashNormalized = withoutQueryOrHash.replaceAll('\\', '/')
  const rawSegments = slashNormalized.split('/')
  const segments: string[] = []
  for (const seg of rawSegments) {
    const cleaned = seg.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    if (cleaned.length > 0) segments.push(cleaned)
  }
  if (segments.length === 0) {
    return /^\/+$/.test(slashNormalized) ? '/' : null
  }
  let candidate = `/${segments.join('/')}`
  if (candidate.length > 128) {
    candidate = candidate.slice(0, 128).replace(/[-/]+$/g, '')
    if (candidate.length === 0) return null
  }
  return isSafePageSlug(candidate) ? candidate : null
}

/**
 * Normalizes a document permalink or slug into a safe `PAGE_SLUG_RE` path
 * (lowercase, no trailing slash, invalid chars hyphenated, falling back to `fallbackSlug`
 * or `"/editorial"` so real repository documents are always patchable).
 */
export function normalizeEditorialPageSlug(
  rawSlug: string | undefined,
  fallbackSlug?: string
): string {
  if (typeof rawSlug === 'string') {
    const first = normalizeSlugCandidate(rawSlug)
    if (first !== null) return first
  }
  if (typeof fallbackSlug === 'string') {
    const second = normalizeSlugCandidate(fallbackSlug)
    if (second !== null) return second
  }
  return '/editorial'
}

// ---------------------------------------------------------------------------
// Schema Validators (Brand Kit, ShowIf, Lock, StyleOverrides, Page Document)
// ---------------------------------------------------------------------------

const SHOW_IF_KEYS: ReadonlySet<string> = new Set(['field', 'op', 'value'])
const LOCK_KEYS: ReadonlySet<string> = new Set(['mode', 'editableProps', 'reason'])
const UNIVERSAL_REF_KEYS: ReadonlySet<string> = new Set(['sharedId', 'versionId'])
const STYLE_OVERRIDE_KEYS: ReadonlySet<string> = new Set([
  'bg',
  'surface',
  'fg',
  'accent',
  'accentFg',
  'radiusCardPx',
])
const BRAND_KIT_TOP_KEYS: ReadonlySet<string> = new Set([
  'schemaVersion',
  'colors',
  'typography',
  'shape',
  'assets',
])
const BRAND_COLORS_KEYS = [
  'bg',
  'surface',
  'fg',
  'mutedFg',
  'accent',
  'accentFg',
  'border',
] as const
const BRAND_COLORS_KEY_SET: ReadonlySet<string> = new Set(BRAND_COLORS_KEYS)
const BRAND_TYPO_KEYS: ReadonlySet<string> = new Set(['displayFont', 'bodyFont', 'scale'])
const BRAND_SHAPE_KEYS: ReadonlySet<string> = new Set([
  'radiusCardPx',
  'radiusButtonPx',
  'density',
])
const BRAND_ASSETS_KEYS: ReadonlySet<string> = new Set(['logoUrl', 'logoDarkUrl'])

const PAGE_TOP_KEYS: ReadonlySet<string> = new Set([
  'schemaVersion',
  'pageKey',
  'slug',
  'pageKind',
  'seo',
  'themeOverride',
  'sections',
])
const PAGE_SEO_KEYS: ReadonlySet<string> = new Set([
  'title',
  'description',
  'ogImageUrl',
  'noIndex',
])
const PAGE_SECTION_KEYS: ReadonlySet<string> = new Set([
  'sectionId',
  'role',
  'slot',
  'componentType',
  'variant',
  'props',
  'styleOverrides',
  'showOn',
  'showIf',
  'experimentKey',
  'variants',
  'universalRef',
  'blocks',
  'lock',
])
const PAGE_SECTION_VARIANT_KEYS: ReadonlySet<string> = new Set([
  'variantKey',
  'showIf',
  'componentType',
  'propsPatch',
])
const PAGE_BLOCK_KEYS: ReadonlySet<string> = new Set([
  'blockId',
  'role',
  'componentType',
  'variant',
  'props',
  'showOn',
  'showIf',
  'offerSlotKey',
  'mdxBody',
  'universalRef',
  'lock',
])
const MDX_INLINE_KEYS: ReadonlySet<string> = new Set(['text', 'bold', 'italic', 'code', 'href'])

function checkSafetyInto(
  input: unknown,
  path: string,
  errors: AstValidationIssue[]
): boolean {
  const failure = inspectSafety(input, path)
  if (failure !== null) {
    errors.push({
      path: failure.path,
      code: failure.kind,
      message: `Unsafe input structure (${failure.kind}) at "${failure.path}".`,
    })
    return false
  }
  return true
}

export function validateShowIfPredicate(
  input: unknown,
  path = 'showIf'
): AstValidationResult<ShowIfPredicate> {
  const errors: AstValidationIssue[] = []
  if (!checkSafetyInto(input, path, errors)) return { ok: false, errors }
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ path, code: 'invalid_type', message: 'showIf predicate must be a plain object.' }],
    }
  }
  pushUnexpectedKeys(input, SHOW_IF_KEYS, path, errors)
  const field = input.field
  if (!isSafeFieldPath(field)) {
    errors.push({
      path: `${path}.field`,
      code: 'invalid_field_path',
      message: 'showIf.field must be a safe dot-separated identifier path.',
    })
  }
  const op = input.op
  if (typeof op !== 'string' || !SHOW_IF_OP_SET.has(op)) {
    errors.push({
      path: `${path}.op`,
      code: 'invalid_enum',
      message: `showIf.op must be one of: ${SHOW_IF_OPS.join(', ')}.`,
    })
  }
  const hasVal = hasOwn(input, 'value') && input.value !== undefined
  const rawVal = input.value
  if (op === 'exists' || op === 'not_exists') {
    if (hasVal) {
      errors.push({
        path: `${path}.value`,
        code: 'unexpected_value',
        message: `showIf.value must be omitted when op is "${op}".`,
      })
    }
  } else if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) {
      errors.push({
        path: `${path}.value`,
        code: 'invalid_type',
        message: `showIf.value must be a finite number when op is "${op}".`,
      })
    }
  } else if (op === 'eq' || op === 'neq') {
    const okScalar =
      rawVal === null ||
      typeof rawVal === 'string' ||
      typeof rawVal === 'boolean' ||
      (typeof rawVal === 'number' && Number.isFinite(rawVal))
    if (!hasVal || !okScalar) {
      errors.push({
        path: `${path}.value`,
        code: 'invalid_type',
        message: `showIf.value must be a string, finite number, boolean, or null when op is "${op}".`,
      })
    }
  }
  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    value: {
      field: field as string,
      op: op as ShowIfOp,
      ...(hasVal ? { value: rawVal as string | number | boolean | null } : {}),
    },
  }
}

export function validateNodeLockPolicy(
  input: unknown,
  path = 'lock'
): AstValidationResult<NodeLockPolicy> {
  const errors: AstValidationIssue[] = []
  if (!checkSafetyInto(input, path, errors)) return { ok: false, errors }
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ path, code: 'invalid_type', message: 'lock policy must be a plain object.' }],
    }
  }
  pushUnexpectedKeys(input, LOCK_KEYS, path, errors)
  const mode = input.mode
  if (typeof mode !== 'string' || !NODE_LOCK_MODE_SET.has(mode)) {
    errors.push({
      path: `${path}.mode`,
      code: 'invalid_enum',
      message: `lock.mode must be one of: ${NODE_LOCK_MODES.join(', ')}.`,
    })
  }
  let editableProps: string[] | undefined
  if (hasOwn(input, 'editableProps') && input.editableProps !== undefined) {
    const raw = input.editableProps
    if (!Array.isArray(raw) || raw.length > 64) {
      errors.push({
        path: `${path}.editableProps`,
        code: 'invalid_type',
        message: 'lock.editableProps must be an array of at most 64 prop keys.',
      })
    } else {
      editableProps = []
      for (let i = 0; i < raw.length; i += 1) {
        const key = raw[i]
        if (
          typeof key !== 'string' ||
          key.length < 1 ||
          key.length > 64 ||
          hasDisallowedControlChar(key) ||
          FORBIDDEN_OBJECT_KEYS.has(key)
        ) {
          errors.push({
            path: `${path}.editableProps[${i}]`,
            code: 'invalid_identifier',
            message: 'editableProps entries must be safe non-empty strings.',
          })
        } else {
          editableProps.push(key)
        }
      }
    }
  }
  let reason: string | undefined
  if (hasOwn(input, 'reason') && input.reason !== undefined) {
    const rawReason = input.reason
    if (
      typeof rawReason !== 'string' ||
      rawReason.length > 512 ||
      hasDisallowedControlChar(rawReason, true)
    ) {
      errors.push({
        path: `${path}.reason`,
        code: 'invalid_type',
        message: 'lock.reason must be a string up to 512 characters.',
      })
    } else {
      reason = rawReason
    }
  }
  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    value: {
      mode: mode as NodeLockMode,
      ...(editableProps !== undefined ? { editableProps } : {}),
      ...(reason !== undefined ? { reason } : {}),
    },
  }
}

function validateUniversalRef(
  input: unknown,
  path = 'universalRef'
): AstValidationResult<UniversalRef> {
  const errors: AstValidationIssue[] = []
  if (!checkSafetyInto(input, path, errors)) return { ok: false, errors }
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ path, code: 'invalid_type', message: 'universalRef must be a plain object.' }],
    }
  }
  pushUnexpectedKeys(input, UNIVERSAL_REF_KEYS, path, errors)
  if (!isSafeRefId(input.sharedId)) {
    errors.push({
      path: `${path}.sharedId`,
      code: 'invalid_identifier',
      message: 'universalRef.sharedId must be a safe non-empty identifier.',
    })
  }
  if (!isSafeRefId(input.versionId)) {
    errors.push({
      path: `${path}.versionId`,
      code: 'invalid_identifier',
      message: 'universalRef.versionId must be a safe non-empty identifier.',
    })
  }
  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    value: { sharedId: input.sharedId as string, versionId: input.versionId as string },
  }
}

export function validateStyleOverrides(
  input: unknown,
  path = 'styleOverrides'
): AstValidationResult<PageStyleOverrides> {
  const errors: AstValidationIssue[] = []
  if (!checkSafetyInto(input, path, errors)) return { ok: false, errors }
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ path, code: 'invalid_type', message: 'styleOverrides must be a plain object.' }],
    }
  }
  pushUnexpectedKeys(input, STYLE_OVERRIDE_KEYS, path, errors)
  for (const key of ['bg', 'surface', 'fg', 'accent', 'accentFg'] as const) {
    if (hasOwn(input, key) && input[key] !== undefined && !isHexColor(input[key])) {
      errors.push({
        path: `${path}.${key}`,
        code: 'invalid_hex_color',
        message: `styleOverrides.${key} must be a #RGB or #RRGGBB hex color.`,
      })
    }
  }
  if (hasOwn(input, 'radiusCardPx') && input.radiusCardPx !== undefined) {
    const r = input.radiusCardPx
    if (typeof r !== 'number' || !Number.isFinite(r) || r < 0 || r > 32) {
      errors.push({
        path: `${path}.radiusCardPx`,
        code: 'out_of_range',
        message: 'styleOverrides.radiusCardPx must be between 0 and 32.',
      })
    }
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: input as unknown as PageStyleOverrides }
}

export function validateBrandKit(
  input: unknown,
  path = 'brandKit'
): AstValidationResult<ArchwayBrandKitV1> {
  const errors: AstValidationIssue[] = []
  if (!checkSafetyInto(input, path, errors)) return { ok: false, errors }
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ path, code: 'invalid_type', message: 'Brand kit must be a plain object.' }],
    }
  }
  pushUnexpectedKeys(input, BRAND_KIT_TOP_KEYS, path, errors)
  if (input.schemaVersion !== BRAND_KIT_SCHEMA_VERSION) {
    errors.push({
      path: `${path}.schemaVersion`,
      code: 'invalid_schema_version',
      message: `schemaVersion must equal "${BRAND_KIT_SCHEMA_VERSION}".`,
    })
  }
  const colorsRaw = input.colors
  const colorsOut: Record<string, string> = {}
  if (!isPlainObject(colorsRaw)) {
    errors.push({ path: `${path}.colors`, code: 'invalid_type', message: 'colors must be an object.' })
  } else {
    pushUnexpectedKeys(colorsRaw, BRAND_COLORS_KEY_SET, `${path}.colors`, errors)
    for (const key of BRAND_COLORS_KEYS) {
      if (!isHexColor(colorsRaw[key])) {
        errors.push({
          path: `${path}.colors.${key}`,
          code: 'invalid_hex_color',
          message: `colors.${key} must be a #RGB or #RRGGBB hex color.`,
        })
      } else {
        colorsOut[key] = colorsRaw[key]
      }
    }
  }
  const typoRaw = input.typography
  let displayFont = ''
  let bodyFont = ''
  let scale: BrandTypographyScale = 'editorial'
  if (!isPlainObject(typoRaw)) {
    errors.push({
      path: `${path}.typography`,
      code: 'invalid_type',
      message: 'typography must be an object.',
    })
  } else {
    pushUnexpectedKeys(typoRaw, BRAND_TYPO_KEYS, `${path}.typography`, errors)
    if (!isSafeFontStack(typoRaw.displayFont)) {
      errors.push({
        path: `${path}.typography.displayFont`,
        code: 'invalid_font_stack',
        message: 'typography.displayFont must be a safe CSS font stack.',
      })
    } else {
      displayFont = typoRaw.displayFont.trim()
    }
    if (!isSafeFontStack(typoRaw.bodyFont)) {
      errors.push({
        path: `${path}.typography.bodyFont`,
        code: 'invalid_font_stack',
        message: 'typography.bodyFont must be a safe CSS font stack.',
      })
    } else {
      bodyFont = typoRaw.bodyFont.trim()
    }
    if (typeof typoRaw.scale !== 'string' || !SCALE_SET.has(typoRaw.scale)) {
      errors.push({
        path: `${path}.typography.scale`,
        code: 'invalid_enum',
        message: `typography.scale must be one of: ${BRAND_TYPOGRAPHY_SCALES.join(', ')}.`,
      })
    } else {
      scale = typoRaw.scale as BrandTypographyScale
    }
  }
  const shapeRaw = input.shape
  let radiusCardPx = 0
  let radiusButtonPx = 0
  let density: BrandShapeDensity = 'normal'
  if (!isPlainObject(shapeRaw)) {
    errors.push({ path: `${path}.shape`, code: 'invalid_type', message: 'shape must be an object.' })
  } else {
    pushUnexpectedKeys(shapeRaw, BRAND_SHAPE_KEYS, `${path}.shape`, errors)
    const rc = shapeRaw.radiusCardPx
    if (typeof rc !== 'number' || !Number.isFinite(rc) || rc < 0 || rc > 32) {
      errors.push({
        path: `${path}.shape.radiusCardPx`,
        code: 'out_of_range',
        message: 'shape.radiusCardPx must be between 0 and 32.',
      })
    } else {
      radiusCardPx = rc
    }
    const rb = shapeRaw.radiusButtonPx
    if (typeof rb !== 'number' || !Number.isFinite(rb) || rb < 0 || rb > 999) {
      errors.push({
        path: `${path}.shape.radiusButtonPx`,
        code: 'out_of_range',
        message: 'shape.radiusButtonPx must be between 0 and 999.',
      })
    } else {
      radiusButtonPx = rb
    }
    if (typeof shapeRaw.density !== 'string' || !DENSITY_SET.has(shapeRaw.density)) {
      errors.push({
        path: `${path}.shape.density`,
        code: 'invalid_enum',
        message: `shape.density must be one of: ${BRAND_SHAPE_DENSITIES.join(', ')}.`,
      })
    } else {
      density = shapeRaw.density as BrandShapeDensity
    }
  }
  let assets: { readonly logoUrl?: string; readonly logoDarkUrl?: string } | undefined
  if (hasOwn(input, 'assets') && input.assets !== undefined) {
    if (!isPlainObject(input.assets)) {
      errors.push({
        path: `${path}.assets`,
        code: 'invalid_type',
        message: 'assets must be an object.',
      })
    } else {
      pushUnexpectedKeys(input.assets, BRAND_ASSETS_KEYS, `${path}.assets`, errors)
      let logoUrl: string | undefined
      let logoDarkUrl: string | undefined
      if (hasOwn(input.assets, 'logoUrl') && input.assets.logoUrl !== undefined) {
        if (!isSafePublicHttpsUrl(input.assets.logoUrl)) {
          errors.push({
            path: `${path}.assets.logoUrl`,
            code: 'unsafe_url',
            message: 'assets.logoUrl must be a public https:// URL.',
          })
        } else {
          logoUrl = input.assets.logoUrl
        }
      }
      if (hasOwn(input.assets, 'logoDarkUrl') && input.assets.logoDarkUrl !== undefined) {
        if (!isSafePublicHttpsUrl(input.assets.logoDarkUrl)) {
          errors.push({
            path: `${path}.assets.logoDarkUrl`,
            code: 'unsafe_url',
            message: 'assets.logoDarkUrl must be a public https:// URL.',
          })
        } else {
          logoDarkUrl = input.assets.logoDarkUrl
        }
      }
      assets = {
        ...(logoUrl !== undefined ? { logoUrl } : {}),
        ...(logoDarkUrl !== undefined ? { logoDarkUrl } : {}),
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    value: {
      schemaVersion: BRAND_KIT_SCHEMA_VERSION,
      colors: colorsOut as unknown as ArchwayBrandKitColors,
      typography: { displayFont, bodyFont, scale },
      shape: { radiusCardPx, radiusButtonPx, density },
      ...(assets !== undefined ? { assets } : {}),
    },
  }
}

function validateMdxInlineArray(input: unknown, path: string, errors: AstValidationIssue[]): void {
  if (!Array.isArray(input)) {
    errors.push({ path, code: 'invalid_type', message: 'inline must be an array.' })
    return
  }
  for (let i = 0; i < input.length; i += 1) {
    const item = input[i]
    const itemPath = `${path}[${i}]`
    if (!isPlainObject(item)) {
      errors.push({ path: itemPath, code: 'invalid_type', message: 'MDX inline item must be an object.' })
      continue
    }
    pushUnexpectedKeys(item, MDX_INLINE_KEYS, itemPath, errors)
    if (typeof item.text !== 'string') {
      errors.push({ path: `${itemPath}.text`, code: 'invalid_type', message: 'text must be a string.' })
    }
    for (const flag of ['bold', 'italic', 'code'] as const) {
      if (hasOwn(item, flag) && item[flag] !== undefined && typeof item[flag] !== 'boolean') {
        errors.push({ path: `${itemPath}.${flag}`, code: 'invalid_type', message: `${flag} must be a boolean.` })
      }
    }
    if (hasOwn(item, 'href') && item.href !== undefined && typeof item.href !== 'string') {
      errors.push({ path: `${itemPath}.href`, code: 'invalid_type', message: 'href must be a string.' })
    }
  }
}

function validateMdxVBlock(input: unknown, path: string, errors: AstValidationIssue[]): void {
  if (!isPlainObject(input)) {
    errors.push({ path, code: 'invalid_type', message: 'mdxBody item must be an object.' })
    return
  }
  switch (input.kind) {
    case 'heading': {
      pushUnexpectedKeys(input, new Set(['kind', 'level', 'inline']), path, errors)
      if (
        typeof input.level !== 'number' ||
        !Number.isInteger(input.level) ||
        input.level < 1 ||
        input.level > 6
      ) {
        errors.push({ path: `${path}.level`, code: 'out_of_range', message: 'heading.level must be 1..6.' })
      }
      validateMdxInlineArray(input.inline, `${path}.inline`, errors)
      return
    }
    case 'paragraph':
    case 'bulletItem':
    case 'numberedItem':
    case 'quote': {
      pushUnexpectedKeys(input, new Set(['kind', 'inline']), path, errors)
      validateMdxInlineArray(input.inline, `${path}.inline`, errors)
      return
    }
    case 'code': {
      pushUnexpectedKeys(input, new Set(['kind', 'language', 'text']), path, errors)
      if (typeof input.language !== 'string' || input.language.length > 64) {
        errors.push({ path: `${path}.language`, code: 'invalid_type', message: 'code.language must be a string.' })
      }
      if (typeof input.text !== 'string') {
        errors.push({ path: `${path}.text`, code: 'invalid_type', message: 'code.text must be a string.' })
      }
      return
    }
    case 'image': {
      pushUnexpectedKeys(input, new Set(['kind', 'src', 'alt', 'title', 'href']), path, errors)
      if (typeof input.src !== 'string') {
        errors.push({ path: `${path}.src`, code: 'invalid_type', message: 'image.src must be a string.' })
      }
      if (typeof input.alt !== 'string' || input.alt.length > 512) {
        errors.push({ path: `${path}.alt`, code: 'invalid_type', message: 'image.alt must be a string.' })
      }
      if (hasOwn(input, 'title') && input.title !== undefined && typeof input.title !== 'string') {
        errors.push({ path: `${path}.title`, code: 'invalid_type', message: 'image.title must be a string.' })
      }
      if (hasOwn(input, 'href') && input.href !== undefined && typeof input.href !== 'string') {
        errors.push({ path: `${path}.href`, code: 'invalid_type', message: 'image.href must be a string.' })
      }
      return
    }
    case 'divider':
      pushUnexpectedKeys(input, new Set(['kind']), path, errors)
      return
    case 'callout': {
      pushUnexpectedKeys(input, new Set(['kind', 'calloutType', 'title', 'inline']), path, errors)
      if (typeof input.calloutType !== 'string' || input.calloutType.length > 64) {
        errors.push({ path: `${path}.calloutType`, code: 'invalid_type', message: 'calloutType must be a string.' })
      }
      if (typeof input.title !== 'string' || input.title.length > 256) {
        errors.push({ path: `${path}.title`, code: 'invalid_type', message: 'title must be a string.' })
      }
      validateMdxInlineArray(input.inline, `${path}.inline`, errors)
      return
    }
    case 'pullquote': {
      pushUnexpectedKeys(input, new Set(['kind', 'author', 'inline']), path, errors)
      if (typeof input.author !== 'string' || input.author.length > 160) {
        errors.push({ path: `${path}.author`, code: 'invalid_type', message: 'author must be a string.' })
      }
      validateMdxInlineArray(input.inline, `${path}.inline`, errors)
      return
    }
    case 'figure': {
      pushUnexpectedKeys(
        input,
        new Set(['kind', 'src', 'alt', 'caption', 'width', 'height']),
        path,
        errors
      )
      for (const field of ['src', 'alt', 'caption', 'width', 'height'] as const) {
        if (typeof input[field] !== 'string') {
          errors.push({ path: `${path}.${field}`, code: 'invalid_type', message: `figure.${field} must be a string.` })
        }
      }
      for (const dim of ['width', 'height'] as const) {
        const val = input[dim]
        if (typeof val === 'string' && val !== '' && !POSITIVE_FIGURE_DIMENSION_RE.test(val)) {
          errors.push({
            path: `${path}.${dim}`,
            code: 'invalid_figure_dimension',
            message: `figure.${dim} must be empty or positive digits (1-5 digits).`,
          })
        }
      }
      return
    }
    case 'video': {
      pushUnexpectedKeys(input, new Set(['kind', 'url']), path, errors)
      if (typeof input.url !== 'string') {
        errors.push({ path: `${path}.url`, code: 'invalid_type', message: 'video.url must be a string.' })
      }
      return
    }
    case 'rawMdx': {
      pushUnexpectedKeys(input, new Set(['kind', 'text']), path, errors)
      if (typeof input.text !== 'string') {
        errors.push({ path: `${path}.text`, code: 'invalid_type', message: 'rawMdx.text must be a string.' })
      }
      return
    }
    default:
      errors.push({ path: `${path}.kind`, code: 'invalid_enum', message: 'Unsupported mdxBody block kind.' })
  }
}

function validateFigureDimensionProps(
  componentType: unknown,
  props: unknown,
  path: string,
  errors: AstValidationIssue[]
): void {
  if (componentType !== 'archway.mdx_figure@1' || !isPlainObject(props)) return
  for (const dim of ['width', 'height'] as const) {
    if (!hasOwn(props, dim) || props[dim] === undefined) continue
    const val = props[dim]
    if (typeof val !== 'string' || (val !== '' && !POSITIVE_FIGURE_DIMENSION_RE.test(val))) {
      errors.push({
        path: `${path}.props.${dim}`,
        code: 'invalid_figure_dimension',
        message: `Figure ${dim} must be empty or positive digits matching /^[1-9]\\d{0,4}$/.`,
      })
    }
  }
}

export function validatePageBlock(
  input: unknown,
  path = 'block'
): AstValidationResult<ArchwayPageBlock> {
  const errors: AstValidationIssue[] = []
  if (!checkSafetyInto(input, path, errors)) return { ok: false, errors }
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ path, code: 'invalid_type', message: 'Page block must be a plain object.' }],
    }
  }
  pushUnexpectedKeys(input, PAGE_BLOCK_KEYS, path, errors)
  if (!isSafeNodeId(input.blockId)) {
    errors.push({
      path: `${path}.blockId`,
      code: 'invalid_node_id',
      message: 'blockId must match ^[a-z][a-z0-9_-]{1,63}$.',
    })
  }
  if (typeof input.role !== 'string' || !SEMANTIC_ROLE_SET.has(input.role)) {
    errors.push({ path: `${path}.role`, code: 'invalid_enum', message: 'Invalid semantic role.' })
  }
  if (!isSafeComponentType(input.componentType)) {
    errors.push({
      path: `${path}.componentType`,
      code: 'invalid_component_type',
      message: 'componentType must match <namespace>.<name>@<major>.',
    })
  }
  if (hasOwn(input, 'variant') && input.variant !== undefined && !isSafeKeySlug(input.variant)) {
    errors.push({
      path: `${path}.variant`,
      code: 'invalid_identifier',
      message: 'variant must be a lowercase slug key.',
    })
  }
  if (!isPlainObject(input.props)) {
    errors.push({ path: `${path}.props`, code: 'invalid_type', message: 'props must be a plain object.' })
  } else {
    validateFigureDimensionProps(input.componentType, input.props, path, errors)
  }
  if (
    hasOwn(input, 'showOn') &&
    input.showOn !== undefined &&
    (typeof input.showOn !== 'string' || !SHOW_ON_SET.has(input.showOn))
  ) {
    errors.push({ path: `${path}.showOn`, code: 'invalid_enum', message: 'showOn must be all, desktop, or mobile.' })
  }
  if (hasOwn(input, 'showIf') && input.showIf !== undefined) {
    const res = validateShowIfPredicate(input.showIf, `${path}.showIf`)
    if (!res.ok) errors.push(...res.errors)
  }
  if (
    hasOwn(input, 'offerSlotKey') &&
    input.offerSlotKey !== undefined &&
    !isSafeKeySlug(input.offerSlotKey)
  ) {
    errors.push({
      path: `${path}.offerSlotKey`,
      code: 'invalid_identifier',
      message: 'offerSlotKey must be a lowercase slug key.',
    })
  }
  if (hasOwn(input, 'mdxBody') && input.mdxBody !== undefined) {
    if (!Array.isArray(input.mdxBody)) {
      errors.push({ path: `${path}.mdxBody`, code: 'invalid_type', message: 'mdxBody must be an array.' })
    } else {
      for (let i = 0; i < input.mdxBody.length; i += 1) {
        validateMdxVBlock(input.mdxBody[i], `${path}.mdxBody[${i}]`, errors)
      }
    }
  }
  if (hasOwn(input, 'universalRef') && input.universalRef !== undefined) {
    const res = validateUniversalRef(input.universalRef, `${path}.universalRef`)
    if (!res.ok) errors.push(...res.errors)
  }
  if (hasOwn(input, 'lock') && input.lock !== undefined) {
    const res = validateNodeLockPolicy(input.lock, `${path}.lock`)
    if (!res.ok) errors.push(...res.errors)
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: input as unknown as ArchwayPageBlock }
}

export function validatePageSection(
  input: unknown,
  path = 'section'
): AstValidationResult<ArchwayPageSection> {
  const errors: AstValidationIssue[] = []
  if (!checkSafetyInto(input, path, errors)) return { ok: false, errors }
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ path, code: 'invalid_type', message: 'Page section must be a plain object.' }],
    }
  }
  pushUnexpectedKeys(input, PAGE_SECTION_KEYS, path, errors)
  if (!isSafeNodeId(input.sectionId)) {
    errors.push({
      path: `${path}.sectionId`,
      code: 'invalid_node_id',
      message: 'sectionId must match ^[a-z][a-z0-9_-]{1,63}$.',
    })
  }
  if (typeof input.role !== 'string' || !SEMANTIC_ROLE_SET.has(input.role)) {
    errors.push({ path: `${path}.role`, code: 'invalid_enum', message: 'Invalid semantic role.' })
  }
  if (!isSafeKeySlug(input.slot)) {
    errors.push({ path: `${path}.slot`, code: 'invalid_identifier', message: 'slot must be a lowercase slug key.' })
  }
  if (!isSafeComponentType(input.componentType)) {
    errors.push({
      path: `${path}.componentType`,
      code: 'invalid_component_type',
      message: 'componentType must match <namespace>.<name>@<major>.',
    })
  }
  if (hasOwn(input, 'variant') && input.variant !== undefined && !isSafeKeySlug(input.variant)) {
    errors.push({ path: `${path}.variant`, code: 'invalid_identifier', message: 'variant must be a lowercase slug key.' })
  }
  if (!isPlainObject(input.props)) {
    errors.push({ path: `${path}.props`, code: 'invalid_type', message: 'props must be a plain object.' })
  } else {
    validateFigureDimensionProps(input.componentType, input.props, path, errors)
  }
  if (hasOwn(input, 'styleOverrides') && input.styleOverrides !== undefined) {
    const res = validateStyleOverrides(input.styleOverrides, `${path}.styleOverrides`)
    if (!res.ok) errors.push(...res.errors)
  }
  if (
    hasOwn(input, 'showOn') &&
    input.showOn !== undefined &&
    (typeof input.showOn !== 'string' || !SHOW_ON_SET.has(input.showOn))
  ) {
    errors.push({ path: `${path}.showOn`, code: 'invalid_enum', message: 'showOn must be all, desktop, or mobile.' })
  }
  if (hasOwn(input, 'showIf') && input.showIf !== undefined) {
    const res = validateShowIfPredicate(input.showIf, `${path}.showIf`)
    if (!res.ok) errors.push(...res.errors)
  }
  if (
    hasOwn(input, 'experimentKey') &&
    input.experimentKey !== undefined &&
    !isSafeKeySlug(input.experimentKey)
  ) {
    errors.push({
      path: `${path}.experimentKey`,
      code: 'invalid_identifier',
      message: 'experimentKey must be a lowercase slug key.',
    })
  }
  if (hasOwn(input, 'variants') && input.variants !== undefined) {
    if (!Array.isArray(input.variants) || input.variants.length > 20) {
      errors.push({
        path: `${path}.variants`,
        code: 'invalid_type',
        message: 'variants must be an array of at most 20 items.',
      })
    } else {
      const seenKeys = new Set<string>()
      for (let i = 0; i < input.variants.length; i += 1) {
        const v = input.variants[i]
        const vPath = `${path}.variants[${i}]`
        if (!isPlainObject(v)) {
          errors.push({ path: vPath, code: 'invalid_type', message: 'variant must be a plain object.' })
          continue
        }
        pushUnexpectedKeys(v, PAGE_SECTION_VARIANT_KEYS, vPath, errors)
        if (!isSafeKeySlug(v.variantKey)) {
          errors.push({ path: `${vPath}.variantKey`, code: 'invalid_identifier', message: 'variantKey must be a lowercase slug key.' })
        } else if (seenKeys.has(v.variantKey)) {
          errors.push({ path: `${vPath}.variantKey`, code: 'duplicate_variant_key', message: `Duplicate variantKey "${v.variantKey}".` })
        } else {
          seenKeys.add(v.variantKey)
        }
        if (hasOwn(v, 'showIf') && v.showIf !== undefined) {
          const res = validateShowIfPredicate(v.showIf, `${vPath}.showIf`)
          if (!res.ok) errors.push(...res.errors)
        }
        if (
          hasOwn(v, 'componentType') &&
          v.componentType !== undefined &&
          !isSafeComponentType(v.componentType)
        ) {
          errors.push({
            path: `${vPath}.componentType`,
            code: 'invalid_component_type',
            message: 'variant componentType must match <namespace>.<name>@<major>.',
          })
        }
        if (!isPlainObject(v.propsPatch)) {
          errors.push({ path: `${vPath}.propsPatch`, code: 'invalid_type', message: 'propsPatch must be a plain object.' })
        }
      }
    }
  }
  if (hasOwn(input, 'universalRef') && input.universalRef !== undefined) {
    const res = validateUniversalRef(input.universalRef, `${path}.universalRef`)
    if (!res.ok) errors.push(...res.errors)
  }
  if (hasOwn(input, 'blocks') && input.blocks !== undefined) {
    if (!Array.isArray(input.blocks)) {
      errors.push({ path: `${path}.blocks`, code: 'invalid_type', message: 'blocks must be an array.' })
    } else {
      for (let i = 0; i < input.blocks.length; i += 1) {
        const res = validatePageBlock(input.blocks[i], `${path}.blocks[${i}]`)
        if (!res.ok) errors.push(...res.errors)
      }
    }
  }
  if (hasOwn(input, 'lock') && input.lock !== undefined) {
    const res = validateNodeLockPolicy(input.lock, `${path}.lock`)
    if (!res.ok) errors.push(...res.errors)
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: input as unknown as ArchwayPageSection }
}

export function validateEditorialPageDocument(
  input: unknown,
  path = 'page'
): AstValidationResult<ArchwayPageDocumentV1> {
  const errors: AstValidationIssue[] = []
  if (!checkSafetyInto(input, path, errors)) return { ok: false, errors }
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ path, code: 'invalid_type', message: 'Page document must be a plain object.' }],
    }
  }
  pushUnexpectedKeys(input, PAGE_TOP_KEYS, path, errors)
  if (input.schemaVersion !== PAGE_DOCUMENT_SCHEMA_VERSION) {
    errors.push({
      path: `${path}.schemaVersion`,
      code: 'invalid_schema_version',
      message: `schemaVersion must equal "${PAGE_DOCUMENT_SCHEMA_VERSION}".`,
    })
  }
  if (!isSafeKeySlug(input.pageKey)) {
    errors.push({ path: `${path}.pageKey`, code: 'invalid_identifier', message: 'pageKey must be a lowercase slug key.' })
  }
  if (!isSafePageSlug(input.slug)) {
    errors.push({ path: `${path}.slug`, code: 'invalid_slug', message: 'slug must be a valid URL slug path.' })
  }
  if (typeof input.pageKind !== 'string' || !PAGE_KIND_SET.has(input.pageKind)) {
    errors.push({
      path: `${path}.pageKind`,
      code: 'invalid_enum',
      message: `pageKind must be one of: ${PAGE_KINDS.join(', ')}.`,
    })
  }
  const seoRaw = input.seo
  if (!isPlainObject(seoRaw)) {
    errors.push({ path: `${path}.seo`, code: 'invalid_type', message: 'seo must be a plain object.' })
  } else {
    pushUnexpectedKeys(seoRaw, PAGE_SEO_KEYS, `${path}.seo`, errors)
    const title = seoRaw.title
    if (
      typeof title !== 'string' ||
      title.trim().length < 1 ||
      title.length > 160 ||
      hasDisallowedControlChar(title)
    ) {
      errors.push({
        path: `${path}.seo.title`,
        code: 'invalid_type',
        message: 'seo.title must be a non-empty single-line string up to 160 chars.',
      })
    }
    if (hasOwn(seoRaw, 'description') && seoRaw.description !== undefined) {
      const desc = seoRaw.description
      if (typeof desc !== 'string' || desc.length > 320 || hasDisallowedControlChar(desc, true)) {
        errors.push({
          path: `${path}.seo.description`,
          code: 'invalid_type',
          message: 'seo.description must be a string up to 320 chars.',
        })
      }
    }
    if (hasOwn(seoRaw, 'ogImageUrl') && seoRaw.ogImageUrl !== undefined) {
      if (!isSafePublicHttpsUrl(seoRaw.ogImageUrl)) {
        errors.push({
          path: `${path}.seo.ogImageUrl`,
          code: 'unsafe_url',
          message: 'seo.ogImageUrl must be a public https:// URL.',
        })
      }
    }
    if (hasOwn(seoRaw, 'noIndex') && seoRaw.noIndex !== undefined && typeof seoRaw.noIndex !== 'boolean') {
      errors.push({ path: `${path}.seo.noIndex`, code: 'invalid_type', message: 'seo.noIndex must be a boolean.' })
    }
  }
  if (hasOwn(input, 'themeOverride') && input.themeOverride !== undefined) {
    const themeOverride = input.themeOverride
    if (!isPlainObject(themeOverride)) {
      errors.push({
        path: `${path}.themeOverride`,
        code: 'invalid_type',
        message: 'themeOverride must be a plain object.',
      })
    } else {
      pushUnexpectedKeys(themeOverride, BRAND_COLORS_KEY_SET, `${path}.themeOverride`, errors)
      for (const key of BRAND_COLORS_KEYS) {
        if (hasOwn(themeOverride, key) && themeOverride[key] !== undefined && !isHexColor(themeOverride[key])) {
          errors.push({
            path: `${path}.themeOverride.${key}`,
            code: 'invalid_hex_color',
            message: `themeOverride.${key} must be a #RGB or #RRGGBB hex color.`,
          })
        }
      }
    }
  }
  const sectionsRaw = input.sections
  if (!Array.isArray(sectionsRaw) || sectionsRaw.length === 0) {
    errors.push({ path: `${path}.sections`, code: 'empty_sections', message: 'sections must be a non-empty array.' })
  } else {
    const seenIds = new Set<string>()
    for (let i = 0; i < sectionsRaw.length; i += 1) {
      const res = validatePageSection(sectionsRaw[i], `${path}.sections[${i}]`)
      if (!res.ok) {
        errors.push(...res.errors)
        continue
      }
      const sec = res.value
      if (seenIds.has(sec.sectionId)) {
        errors.push({
          path: `${path}.sections[${i}].sectionId`,
          code: 'duplicate_id',
          message: `Duplicate node ID "${sec.sectionId}".`,
        })
      } else {
        seenIds.add(sec.sectionId)
      }
      for (let j = 0; j < (sec.blocks ?? []).length; j += 1) {
        const blk = sec.blocks![j]!
        if (seenIds.has(blk.blockId)) {
          errors.push({
            path: `${path}.sections[${i}].blocks[${j}].blockId`,
            code: 'duplicate_id',
            message: `Duplicate node ID "${blk.blockId}".`,
          })
        } else {
          seenIds.add(blk.blockId)
        }
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: input as unknown as ArchwayPageDocumentV1 }
}

// ---------------------------------------------------------------------------
// Editorial Component Manifest Builder (archway-component-manifest/1)
// ---------------------------------------------------------------------------

function camelToSnake(name: string): string {
  return name
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
}

function customCmsComponentEntry(name: string, when: string): ComponentManifestEntry {
  const snake = camelToSnake(name)
  const roles: SemanticRole[] =
    name === 'FAQ' ? ['faq', 'editorial'] : name === 'QuickAnswer' ? ['editorial', 'faq'] : ['editorial']

  let propsSchema: PropsJsonSchemaObject
  switch (name) {
    case 'FAQ':
      propsSchema = {
        type: 'object',
        additionalProperties: false,
        required: ['question', 'text'],
        properties: {
          question: {
            type: 'string',
            description: 'Question attribute rendered as <FAQ question="...">.',
            minLength: 1,
            maxLength: 500,
          },
          text: {
            type: 'string',
            description: `Answer body for <FAQ>. ${when}`,
            maxLength: 32000,
          },
        },
      }
      break
    case 'NumberedSteps':
      propsSchema = {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: {
          title: {
            type: 'string',
            description: 'Optional title attribute rendered as <NumberedSteps title="...">.',
            maxLength: 256,
          },
          text: {
            type: 'string',
            description: `Step body for <NumberedSteps>. ${when}`,
            maxLength: 32000,
          },
        },
      }
      break
    case 'Diagnostic':
      propsSchema = {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: {
          title: {
            type: 'string',
            description: 'Optional title attribute rendered as <Diagnostic title="...">.',
            maxLength: 256,
          },
          open: {
            type: 'boolean',
            description: 'Whether the <Diagnostic> disclosure starts open.',
          },
          text: {
            type: 'string',
            description: `Troubleshooting body for <Diagnostic>. ${when}`,
            maxLength: 32000,
          },
        },
      }
      break
    default:
      propsSchema = {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: {
          text: {
            type: 'string',
            description: `Body content wrapped in <${name}>...</${name}>. ${when}`,
            maxLength: 32000,
          },
        },
      }
      break
  }

  return {
    componentType: `archway.mdx_${snake}@1`,
    tier: 2,
    roles,
    allowedSlots: ['main'],
    variants: ['default'],
    propsSchema,
    tokenOverridesAllowed: ['bg', 'surface', 'fg', 'radiusCardPx'],
    rendererTarget: { reactExportName: name },
    constraints: { minContrastRatio: 4.5 },
  }
}

/**
 * Builds an editorial `archway-component-manifest/1` covering the section container,
 * all 12 versioned MDX VBlock components, unmodeled `CMS_COMPONENTS`, and Brand Kit tokens.
 */
export function buildEditorialComponentManifest(
  options: EditorialManifestOptions = {}
): ArchwayComponentManifestV1 {
  const brandKit = options.brandKit ?? DEFAULT_EDITORIAL_BRAND_KIT
  const shopId = options.siteId ?? options.shopId ?? 'archway-content'

  const coreEditorialComponents: ComponentManifestEntry[] = [
    {
      componentType: EDITORIAL_SECTION_COMPONENT_TYPE,
      tier: 1,
      roles: ['editorial', 'custom', 'faq', 'social_proof', 'hero', 'cta_banner'],
      allowedSlots: ['main', 'above_fold', 'footer'],
      variants: ['prose', 'default', 'narrow'],
      propsSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          title: { type: 'string', maxLength: 160 },
          heading: { type: 'string', maxLength: 160 },
          description: { type: 'string', maxLength: 320 },
        },
      },
      tokenOverridesAllowed: ['bg', 'surface', 'fg', 'accent', 'accentFg', 'radiusCardPx'],
      supportsExperiment: true,
      rendererTarget: { reactExportName: 'MdxSection' },
      constraints: { maxInlineJsBytes: 0, minContrastRatio: 4.5 },
    },
    {
      componentType: 'archway.mdx_heading@1',
      tier: 1,
      roles: ['editorial', 'hero'],
      allowedSlots: ['main', 'above_fold'],
      variants: ['default'],
      propsSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['level', 'text'],
        properties: {
          level: { type: 'integer', minimum: 1, maximum: 6 },
          text: { type: 'string', maxLength: 500 },
        },
      },
      tokenOverridesAllowed: ['fg'],
      rendererTarget: { reactExportName: 'MdxHeading' },
      constraints: { minContrastRatio: 4.5 },
    },
    {
      componentType: 'archway.mdx_paragraph@1',
      tier: 1,
      roles: ['editorial'],
      allowedSlots: ['main'],
      variants: ['default'],
      propsSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: {
          text: { type: 'string', maxLength: 16000 },
        },
      },
      tokenOverridesAllowed: ['fg'],
      rendererTarget: { reactExportName: 'MdxParagraph' },
      constraints: { minContrastRatio: 4.5 },
    },
    {
      componentType: 'archway.mdx_list_item@1',
      tier: 1,
      roles: ['editorial'],
      allowedSlots: ['main'],
      variants: ['bullet', 'numbered'],
      propsSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['ordered', 'text'],
        properties: {
          ordered: { type: 'boolean' },
          text: { type: 'string', maxLength: 4000 },
        },
      },
      tokenOverridesAllowed: ['fg'],
      rendererTarget: { reactExportName: 'MdxListItem' },
      constraints: { minContrastRatio: 4.5 },
    },
    {
      componentType: 'archway.mdx_quote@1',
      tier: 1,
      roles: ['social_proof', 'editorial'],
      allowedSlots: ['main'],
      variants: ['default'],
      propsSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: {
          text: { type: 'string', maxLength: 4000 },
        },
      },
      tokenOverridesAllowed: ['bg', 'surface', 'fg', 'accent'],
      rendererTarget: { reactExportName: 'MdxQuote' },
      constraints: { minContrastRatio: 4.5 },
    },
    {
      componentType: 'archway.mdx_code@1',
      tier: 1,
      roles: ['editorial'],
      allowedSlots: ['main'],
      variants: ['default'],
      propsSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['language', 'text'],
        properties: {
          language: { type: 'string', maxLength: 64 },
          text: { type: 'string', maxLength: 64000 },
        },
      },
      tokenOverridesAllowed: ['bg', 'surface', 'fg', 'radiusCardPx'],
      rendererTarget: { reactExportName: 'MdxCodeBlock' },
      constraints: { minContrastRatio: 4.5 },
    },
    {
      componentType: 'archway.mdx_image@1',
      tier: 1,
      roles: ['editorial', 'product_showcase'],
      allowedSlots: ['main', 'above_fold'],
      variants: ['default'],
      propsSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['src', 'alt'],
        properties: {
          src: { type: 'string', format: 'url', maxLength: 2048 },
          alt: { type: 'string', minLength: 1, maxLength: 512 },
          title: { type: 'string', maxLength: 256 },
          href: { type: 'string', format: 'url', maxLength: 2048 },
        },
      },
      tokenOverridesAllowed: ['radiusCardPx'],
      rendererTarget: { reactExportName: 'MdxImage' },
    },
    {
      componentType: 'archway.mdx_divider@1',
      tier: 1,
      roles: ['editorial'],
      allowedSlots: ['main'],
      variants: ['default'],
      propsSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
      tokenOverridesAllowed: [],
      rendererTarget: { reactExportName: 'MdxDivider' },
    },
    {
      componentType: 'archway.mdx_callout@1',
      tier: 1,
      roles: ['editorial', 'announcement'],
      allowedSlots: ['main', 'above_fold'],
      variants: ['info', 'warning', 'success', 'error', 'default'],
      propsSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['calloutType', 'text'],
        properties: {
          calloutType: { type: 'string', maxLength: 64 },
          title: { type: 'string', maxLength: 256 },
          text: { type: 'string', maxLength: 8000 },
        },
      },
      tokenOverridesAllowed: ['bg', 'surface', 'fg', 'accent', 'radiusCardPx'],
      rendererTarget: { reactExportName: 'Callout' },
      constraints: { minContrastRatio: 4.5 },
    },
    {
      componentType: 'archway.mdx_pullquote@1',
      tier: 1,
      roles: ['social_proof', 'editorial'],
      allowedSlots: ['main'],
      variants: ['default'],
      propsSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: {
          author: { type: 'string', maxLength: 160 },
          text: { type: 'string', maxLength: 4000 },
        },
      },
      tokenOverridesAllowed: ['bg', 'surface', 'fg', 'accent'],
      rendererTarget: { reactExportName: 'PullQuote' },
      constraints: { minContrastRatio: 4.5 },
    },
    {
      componentType: 'archway.mdx_figure@1',
      tier: 1,
      roles: ['editorial', 'product_showcase'],
      allowedSlots: ['main'],
      variants: ['default'],
      propsSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['src', 'alt'],
        properties: {
          src: { type: 'string', format: 'url', maxLength: 2048 },
          alt: { type: 'string', minLength: 1, maxLength: 512 },
          caption: { type: 'string', maxLength: 512 },
          width: { type: 'string', pattern: '^(?:[1-9]\\d{0,4})?$', maxLength: 5 },
          height: { type: 'string', pattern: '^(?:[1-9]\\d{0,4})?$', maxLength: 5 },
        },
      },
      tokenOverridesAllowed: ['radiusCardPx'],
      rendererTarget: { reactExportName: 'Figure' },
    },
    {
      componentType: 'archway.mdx_video@1',
      tier: 1,
      roles: ['editorial'],
      allowedSlots: ['main'],
      variants: ['default'],
      propsSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['url'],
        properties: {
          url: { type: 'string', format: 'public_https_url', maxLength: 2048 },
        },
      },
      tokenOverridesAllowed: ['radiusCardPx'],
      rendererTarget: { reactExportName: 'VideoEmbed' },
    },
    {
      componentType: 'archway.mdx_raw@1',
      tier: 2,
      roles: ['custom', 'editorial', 'faq'],
      allowedSlots: ['main'],
      variants: ['default'],
      propsSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: {
          text: { type: 'string', maxLength: 64000 },
        },
      },
      tokenOverridesAllowed: [],
      rendererTarget: { reactExportName: 'MdxRaw' },
    },
  ]

  const unmodeledCmsEntries = CMS_COMPONENTS.filter((c) => !c.modeledInBlocks).map((c) =>
    customCmsComponentEntry(c.name, c.when)
  )

  return {
    schemaVersion: COMPONENT_MANIFEST_SCHEMA_VERSION,
    shopId,
    themeAdapter: 'archway_commerce_react',
    ...(options.themeId !== undefined ? { themeId: options.themeId } : {}),
    brandKit,
    components: [...coreEditorialComponents, ...unmodeledCmsEntries],
  }
}

// ---------------------------------------------------------------------------
// Surgical AST Patch Engine (archway-ast-patch/1)
// ---------------------------------------------------------------------------

const PATCH_REQUEST_KEYS: ReadonlySet<string> = new Set([
  'schemaVersion',
  'expectedRevision',
  'idempotencyKey',
  'ops',
])

const VALID_OP_NAMES: ReadonlySet<string> = new Set([
  'insert_section',
  'update_section',
  'swap_component',
  'move_section',
  'delete_node',
  'insert_block',
  'update_block',
  'bind_universal_ref',
  'detach_universal_ref',
  'set_experiment_variant',
])

export function validateAstPatchRequest(
  input: unknown,
  path = 'patch'
): AstValidationResult<AstPatchRequest> {
  const safety = inspectSafety(input, path)
  if (safety !== null) {
    return {
      ok: false,
      errors: [
        {
          path: safety.path,
          code: safety.kind,
          message: `Unsafe patch payload (${safety.kind}) at "${safety.path}".`,
        },
      ],
    }
  }
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ path, code: 'invalid_type', message: 'Patch request must be a plain object.' }],
    }
  }
  const errors: AstValidationIssue[] = []
  pushUnexpectedKeys(input, PATCH_REQUEST_KEYS, path, errors)

  if (input.schemaVersion !== AST_PATCH_SCHEMA_VERSION) {
    errors.push({
      path: `${path}.schemaVersion`,
      code: 'invalid_schema_version',
      message: `schemaVersion must equal "${AST_PATCH_SCHEMA_VERSION}".`,
    })
  }
  if (hasOwn(input, 'expectedRevision') && input.expectedRevision !== undefined) {
    const rev = input.expectedRevision
    if (typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 0) {
      errors.push({
        path: `${path}.expectedRevision`,
        code: 'invalid_type',
        message: 'expectedRevision must be a non-negative safe integer.',
      })
    }
  }
  if (hasOwn(input, 'idempotencyKey') && input.idempotencyKey !== undefined) {
    const key = input.idempotencyKey
    if (
      typeof key !== 'string' ||
      key.trim().length < 1 ||
      key.length > 128 ||
      hasDisallowedControlChar(key)
    ) {
      errors.push({
        path: `${path}.idempotencyKey`,
        code: 'invalid_identifier',
        message: 'idempotencyKey must be a non-empty single-line string up to 128 chars.',
      })
    }
  }

  const ops = input.ops
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > 100) {
    errors.push({
      path: `${path}.ops`,
      code: 'invalid_type',
      message: 'ops must be a non-empty array of at most 100 patch operations.',
    })
  } else {
    for (let i = 0; i < ops.length; i += 1) {
      const op = ops[i]
      const opPath = `${path}.ops[${i}]`
      if (!isPlainObject(op) || typeof op.op !== 'string' || !VALID_OP_NAMES.has(op.op)) {
        errors.push({
          path: opPath,
          code: 'invalid_op',
          message: 'Each patch op must be an object with a supported op discriminator.',
        })
        continue
      }

      switch (op.op) {
        case 'insert_section': {
          pushUnexpectedKeys(op, new Set(['op', 'afterSectionId', 'afterRole', 'section']), opPath, errors)
          if (hasOwn(op, 'afterSectionId') && op.afterSectionId !== undefined && op.afterSectionId !== null) {
            if (!isSafeNodeId(op.afterSectionId)) {
              errors.push({ path: `${opPath}.afterSectionId`, code: 'invalid_node_id', message: 'afterSectionId must be a valid section ID or null.' })
            }
          }
          if (hasOwn(op, 'afterRole') && op.afterRole !== undefined) {
            if (typeof op.afterRole !== 'string' || !SEMANTIC_ROLE_SET.has(op.afterRole)) {
              errors.push({ path: `${opPath}.afterRole`, code: 'invalid_enum', message: 'afterRole must be a valid semantic role.' })
            }
          }
          if (
            hasOwn(op, 'afterSectionId') &&
            op.afterSectionId !== undefined &&
            hasOwn(op, 'afterRole') &&
            op.afterRole !== undefined
          ) {
            errors.push({ path: opPath, code: 'ambiguous_anchor', message: 'insert_section cannot specify both afterSectionId and afterRole.' })
          }
          if (!isPlainObject(op.section)) {
            errors.push({ path: `${opPath}.section`, code: 'invalid_type', message: 'insert_section.section must be a plain object.' })
          }
          break
        }
        case 'update_section': {
          pushUnexpectedKeys(
            op,
            new Set(['op', 'sectionId', 'propsPatch', 'variant', 'styleOverrides', 'showIf']),
            opPath,
            errors
          )
          if (!isSafeNodeId(op.sectionId)) {
            errors.push({ path: `${opPath}.sectionId`, code: 'invalid_node_id', message: 'Invalid sectionId.' })
          }
          if (hasOwn(op, 'propsPatch') && op.propsPatch !== undefined && !isPlainObject(op.propsPatch)) {
            errors.push({ path: `${opPath}.propsPatch`, code: 'invalid_type', message: 'propsPatch must be an object.' })
          }
          if (hasOwn(op, 'variant') && op.variant !== undefined && !isSafeKeySlug(op.variant)) {
            errors.push({ path: `${opPath}.variant`, code: 'invalid_identifier', message: 'Invalid variant key.' })
          }
          if (hasOwn(op, 'styleOverrides') && op.styleOverrides !== undefined && op.styleOverrides !== null) {
            const res = validateStyleOverrides(op.styleOverrides, `${opPath}.styleOverrides`)
            if (!res.ok) errors.push(...res.errors)
          }
          if (hasOwn(op, 'showIf') && op.showIf !== undefined && op.showIf !== null) {
            const res = validateShowIfPredicate(op.showIf, `${opPath}.showIf`)
            if (!res.ok) errors.push(...res.errors)
          }
          break
        }
        case 'swap_component': {
          pushUnexpectedKeys(op, new Set(['op', 'targetId', 'componentType', 'variant', 'props']), opPath, errors)
          if (!isSafeNodeId(op.targetId)) {
            errors.push({ path: `${opPath}.targetId`, code: 'invalid_node_id', message: 'Invalid targetId.' })
          }
          if (!isSafeComponentType(op.componentType)) {
            errors.push({ path: `${opPath}.componentType`, code: 'invalid_component_type', message: 'Invalid componentType.' })
          }
          if (hasOwn(op, 'variant') && op.variant !== undefined && !isSafeKeySlug(op.variant)) {
            errors.push({ path: `${opPath}.variant`, code: 'invalid_identifier', message: 'Invalid variant key.' })
          }
          if (!isPlainObject(op.props)) {
            errors.push({ path: `${opPath}.props`, code: 'invalid_type', message: 'props must be a plain object.' })
          }
          break
        }
        case 'move_section': {
          pushUnexpectedKeys(op, new Set(['op', 'sectionId', 'toIndex', 'afterSectionId']), opPath, errors)
          if (!isSafeNodeId(op.sectionId)) {
            errors.push({ path: `${opPath}.sectionId`, code: 'invalid_node_id', message: 'Invalid sectionId.' })
          }
          const hasToIndex = hasOwn(op, 'toIndex') && op.toIndex !== undefined
          const hasAfter = hasOwn(op, 'afterSectionId') && op.afterSectionId !== undefined
          if (hasToIndex && hasAfter) {
            errors.push({ path: opPath, code: 'ambiguous_anchor', message: 'move_section cannot specify both toIndex and afterSectionId.' })
          } else if (!hasToIndex && !hasAfter) {
            errors.push({ path: opPath, code: 'missing_anchor', message: 'move_section must specify either toIndex or afterSectionId.' })
          }
          if (hasToIndex) {
            const idx = op.toIndex
            if (typeof idx !== 'number' || !Number.isSafeInteger(idx) || idx < 0) {
              errors.push({ path: `${opPath}.toIndex`, code: 'out_of_range', message: 'toIndex must be an integer >= 0.' })
            }
          }
          if (hasAfter && op.afterSectionId !== null && !isSafeNodeId(op.afterSectionId)) {
            errors.push({ path: `${opPath}.afterSectionId`, code: 'invalid_node_id', message: 'afterSectionId must be a valid section ID or null.' })
          }
          break
        }
        case 'delete_node': {
          pushUnexpectedKeys(op, new Set(['op', 'targetId']), opPath, errors)
          if (!isSafeNodeId(op.targetId)) {
            errors.push({ path: `${opPath}.targetId`, code: 'invalid_node_id', message: 'Invalid targetId.' })
          }
          break
        }
        case 'insert_block': {
          pushUnexpectedKeys(op, new Set(['op', 'sectionId', 'afterBlockId', 'block']), opPath, errors)
          if (!isSafeNodeId(op.sectionId)) {
            errors.push({ path: `${opPath}.sectionId`, code: 'invalid_node_id', message: 'Invalid sectionId.' })
          }
          if (hasOwn(op, 'afterBlockId') && op.afterBlockId !== undefined && op.afterBlockId !== null) {
            if (!isSafeNodeId(op.afterBlockId)) {
              errors.push({ path: `${opPath}.afterBlockId`, code: 'invalid_node_id', message: 'afterBlockId must be a valid block ID or null.' })
            }
          }
          if (!isPlainObject(op.block)) {
            errors.push({ path: `${opPath}.block`, code: 'invalid_type', message: 'block must be a plain object.' })
          }
          break
        }
        case 'update_block': {
          pushUnexpectedKeys(
            op,
            new Set(['op', 'sectionId', 'blockId', 'propsPatch', 'variant', 'showIf']),
            opPath,
            errors
          )
          if (!isSafeNodeId(op.sectionId)) {
            errors.push({ path: `${opPath}.sectionId`, code: 'invalid_node_id', message: 'Invalid sectionId.' })
          }
          if (!isSafeNodeId(op.blockId)) {
            errors.push({ path: `${opPath}.blockId`, code: 'invalid_node_id', message: 'Invalid blockId.' })
          }
          if (hasOwn(op, 'propsPatch') && op.propsPatch !== undefined && !isPlainObject(op.propsPatch)) {
            errors.push({ path: `${opPath}.propsPatch`, code: 'invalid_type', message: 'propsPatch must be an object.' })
          }
          if (hasOwn(op, 'variant') && op.variant !== undefined && !isSafeKeySlug(op.variant)) {
            errors.push({ path: `${opPath}.variant`, code: 'invalid_identifier', message: 'Invalid variant key.' })
          }
          if (hasOwn(op, 'showIf') && op.showIf !== undefined && op.showIf !== null) {
            const res = validateShowIfPredicate(op.showIf, `${opPath}.showIf`)
            if (!res.ok) errors.push(...res.errors)
          }
          break
        }
        case 'bind_universal_ref': {
          pushUnexpectedKeys(op, new Set(['op', 'targetId', 'sharedId', 'versionId']), opPath, errors)
          if (!isSafeNodeId(op.targetId)) {
            errors.push({ path: `${opPath}.targetId`, code: 'invalid_node_id', message: 'Invalid targetId.' })
          }
          if (!isSafeRefId(op.sharedId)) {
            errors.push({ path: `${opPath}.sharedId`, code: 'invalid_identifier', message: 'Invalid sharedId.' })
          }
          if (!isSafeRefId(op.versionId)) {
            errors.push({ path: `${opPath}.versionId`, code: 'invalid_identifier', message: 'Invalid versionId.' })
          }
          break
        }
        case 'detach_universal_ref': {
          pushUnexpectedKeys(op, new Set(['op', 'targetId']), opPath, errors)
          if (!isSafeNodeId(op.targetId)) {
            errors.push({ path: `${opPath}.targetId`, code: 'invalid_node_id', message: 'Invalid targetId.' })
          }
          break
        }
        case 'set_experiment_variant': {
          pushUnexpectedKeys(
            op,
            new Set([
              'op',
              'sectionId',
              'experimentKey',
              'variantKey',
              'propsPatch',
              'showIf',
              'componentType',
            ]),
            opPath,
            errors
          )
          if (!isSafeNodeId(op.sectionId)) {
            errors.push({ path: `${opPath}.sectionId`, code: 'invalid_node_id', message: 'Invalid sectionId.' })
          }
          if (!isSafeKeySlug(op.experimentKey)) {
            errors.push({ path: `${opPath}.experimentKey`, code: 'invalid_identifier', message: 'Invalid experimentKey.' })
          }
          if (!isSafeKeySlug(op.variantKey)) {
            errors.push({ path: `${opPath}.variantKey`, code: 'invalid_identifier', message: 'Invalid variantKey.' })
          }
          if (!isPlainObject(op.propsPatch)) {
            errors.push({ path: `${opPath}.propsPatch`, code: 'invalid_type', message: 'propsPatch must be an object.' })
          }
          if (hasOwn(op, 'showIf') && op.showIf !== undefined) {
            const res = validateShowIfPredicate(op.showIf, `${opPath}.showIf`)
            if (!res.ok) errors.push(...res.errors)
          }
          if (
            hasOwn(op, 'componentType') &&
            op.componentType !== undefined &&
            !isSafeComponentType(op.componentType)
          ) {
            errors.push({
              path: `${opPath}.componentType`,
              code: 'invalid_component_type',
              message: 'Invalid componentType.',
            })
          }
          break
        }
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: input as unknown as AstPatchRequest }
}

type MutableBlock = Record<string, unknown> & { blockId: string; lock?: NodeLockPolicy }
type MutableSection = Record<string, unknown> & {
  sectionId: string
  role?: SemanticRole
  lock?: NodeLockPolicy
  blocks?: MutableBlock[]
}
type MutablePageDoc = Record<string, unknown> & {
  schemaVersion: typeof PAGE_DOCUMENT_SCHEMA_VERSION
  sections: MutableSection[]
}

function makeLockError(
  opIndex: number,
  nodeId: string,
  lock: NodeLockPolicy,
  detail: string
): AstPatchError {
  return {
    code: 'lock_violation',
    opIndex,
    nodeId,
    lockMode: lock.mode,
    ...(lock.reason !== undefined ? { reason: lock.reason } : {}),
    message: `Node "${nodeId}" is "${lock.mode}": ${detail}${lock.reason ? ` (${lock.reason})` : ''}`,
  }
}

function checkStyleLockedEditorialProps(
  opIndex: number,
  nodeId: string,
  componentType: unknown,
  lock: NodeLockPolicy,
  propsPatch: Readonly<Record<string, unknown>>
): AstPatchError | null {
  if (componentType === 'archway.mdx_raw@1' && Object.keys(propsPatch).length > 0) {
    return makeLockError(
      opIndex,
      nodeId,
      lock,
      'style_locked blocks mutations on raw MDX blocks because raw MDX encodes component type and styling'
    )
  }
  if (
    isRawOrCodeComponentType(componentType) &&
    componentType !== 'archway.mdx_code@1' &&
    typeof propsPatch.text === 'string' &&
    /^\s*</.test(propsPatch.text)
  ) {
    return makeLockError(
      opIndex,
      nodeId,
      lock,
      'style_locked blocks pre-wrapped JSX tag markup that can alter component attributes or styling'
    )
  }
  if (componentType === 'archway.mdx_callout@1' && hasOwn(propsPatch, 'calloutType')) {
    return makeLockError(
      opIndex,
      nodeId,
      lock,
      'calloutType changes are blocked on a style_locked callout'
    )
  }
  if (componentType === 'archway.mdx_list_item@1' && hasOwn(propsPatch, 'ordered')) {
    return makeLockError(
      opIndex,
      nodeId,
      lock,
      'ordered changes are blocked on a style_locked list item'
    )
  }
  return null
}

function checkCopyOnlyProps(
  opIndex: number,
  nodeId: string,
  lock: NodeLockPolicy,
  propsPatch: Readonly<Record<string, unknown>>,
  componentType?: unknown
): AstPatchError | null {
  if (
    isRawOrCodeComponentType(componentType) &&
    componentType !== 'archway.mdx_code@1' &&
    componentType !== 'archway.mdx_raw@1' &&
    typeof propsPatch.text === 'string' &&
    /^\s*</.test(propsPatch.text)
  ) {
    return makeLockError(
      opIndex,
      nodeId,
      lock,
      'copy_only blocks pre-wrapped JSX tag markup that can alter component attributes or styling'
    )
  }
  const allow = lock.editableProps !== undefined ? new Set(lock.editableProps) : DEFAULT_COPY_ALLOWLIST
  for (const key of Object.keys(propsPatch)) {
    if (!allow.has(key)) {
      return makeLockError(
        opIndex,
        nodeId,
        lock,
        `property "${key}" is not in editableProps allowlist`
      )
    }
  }
  return null
}

function checkRawOrCodeCopyOnlyLock(
  opIndex: number,
  nodeId: string,
  componentType: unknown,
  lock: NodeLockPolicy | undefined
): AstPatchError | null {
  if (!lock || lock.mode !== 'copy_only' || !isRawOrCodeComponentType(componentType)) return null
  if (lock.editableProps !== undefined && lock.editableProps.includes('text')) return null
  return makeLockError(
    opIndex,
    nodeId,
    {
      mode: 'locked',
      ...(lock.reason !== undefined ? { reason: lock.reason } : {}),
    },
    `copy_only treats "${String(componentType)}" as locked unless editableProps explicitly includes "text"`
  )
}

function collectNodeIds(doc: ArchwayPageDocumentV1): Set<string> {
  const ids = new Set<string>()
  for (const sec of doc.sections) {
    ids.add(sec.sectionId)
    for (const blk of sec.blocks ?? []) ids.add(blk.blockId)
  }
  return ids
}

function findNode(
  doc: MutablePageDoc,
  targetId: string
):
  | { readonly kind: 'section'; readonly sectionIndex: number; readonly section: MutableSection }
  | {
      readonly kind: 'block'
      readonly sectionIndex: number
      readonly section: MutableSection
      readonly blockIndex: number
      readonly block: MutableBlock
    }
  | null {
  for (let si = 0; si < doc.sections.length; si += 1) {
    const sec = doc.sections[si]!
    if (sec.sectionId === targetId) {
      return { kind: 'section', sectionIndex: si, section: sec }
    }
    const blocks = sec.blocks ?? []
    for (let bi = 0; bi < blocks.length; bi += 1) {
      const blk = blocks[bi]!
      if (blk.blockId === targetId) {
        return { kind: 'block', sectionIndex: si, section: sec, blockIndex: bi, block: blk }
      }
    }
  }
  return null
}

/**
 * Deterministically applies an `archway-ast-patch/1` request to an `archway-page-block/1`
 * editorial document in memory with optimistic CAS, lock enforcement, and structured diffs.
 * Never mutates the caller's input document.
 */
export function applyEditorialAstPatch(
  doc: ArchwayPageDocumentV1,
  patchRequest: AstPatchRequest,
  options: ApplyEditorialAstPatchOptions = {}
): AstPatchResult {
  const docCheck = validateEditorialPageDocument(doc)
  if (!docCheck.ok) {
    return {
      ok: false,
      errors: docCheck.errors.map((e) => ({
        code: e.code === 'forbidden_key' ? 'forbidden_key' : 'invalid_document',
        path: e.path,
        message: e.message,
      })),
    }
  }

  const patchCheck = validateAstPatchRequest(patchRequest)
  if (!patchCheck.ok) {
    return {
      ok: false,
      errors: patchCheck.errors.map((e) => ({
        code: e.code === 'forbidden_key' ? 'forbidden_key' : 'invalid_patch',
        path: e.path,
        message: e.message,
      })),
    }
  }

  const validatedPatch = patchCheck.value
  if (
    options.currentRevision !== undefined &&
    (!Number.isSafeInteger(options.currentRevision) || options.currentRevision < 0)
  ) {
    return {
      ok: false,
      errors: [
        { code: 'invalid_patch', message: 'options.currentRevision must be a non-negative safe integer.' },
      ],
    }
  }
  if (validatedPatch.expectedRevision !== undefined && options.currentRevision === undefined) {
    return {
      ok: false,
      errors: [
        {
          code: 'revision_conflict',
          message: `Cannot verify expectedRevision ${validatedPatch.expectedRevision} because options.currentRevision was not provided.`,
        },
      ],
    }
  }
  if (
    validatedPatch.expectedRevision !== undefined &&
    options.currentRevision !== undefined &&
    validatedPatch.expectedRevision !== options.currentRevision
  ) {
    return {
      ok: false,
      errors: [
        {
          code: 'revision_conflict',
          message: `Revision mismatch: expected ${validatedPatch.expectedRevision}, current revision is ${options.currentRevision}.`,
        },
      ],
    }
  }

  const working = deepCloneJson(docCheck.value) as unknown as MutablePageDoc
  const knownIds = collectNodeIds(working as unknown as ArchwayPageDocumentV1)
  const diff: AstPatchDiffEntry[] = []
  const warnings: PageAstProjectionIssue<PageAstProjectionWarningCode>[] = []

  for (let opIndex = 0; opIndex < validatedPatch.ops.length; opIndex += 1) {
    const op = validatedPatch.ops[opIndex]!

    switch (op.op) {
      case 'insert_section': {
        const secVal = validatePageSection(op.section, `ops[${opIndex}].section`)
        if (!secVal.ok) {
          return {
            ok: false,
            errors: secVal.errors.map((e) => ({
              code: e.code === 'forbidden_key' ? 'forbidden_key' : 'invalid_op',
              opIndex,
              path: e.path,
              message: e.message,
            })),
          }
        }
        const newSection = deepCloneJson(secVal.value) as unknown as MutableSection
        const newIds = new Set<string>()
        if (knownIds.has(newSection.sectionId)) {
          return {
            ok: false,
            errors: [
              {
                code: 'duplicate_id',
                opIndex,
                nodeId: newSection.sectionId,
                message: `Section ID "${newSection.sectionId}" already exists in document.`,
              },
            ],
          }
        }
        newIds.add(newSection.sectionId)
        for (const blk of newSection.blocks ?? []) {
          if (knownIds.has(blk.blockId) || newIds.has(blk.blockId)) {
            return {
              ok: false,
              errors: [
                {
                  code: 'duplicate_id',
                  opIndex,
                  nodeId: blk.blockId,
                  message: `Block ID "${blk.blockId}" collides with an existing node ID.`,
                },
              ],
            }
          }
          newIds.add(blk.blockId)
        }

        let insertAt = working.sections.length
        if (op.afterSectionId === null) {
          insertAt = 0
        } else if (typeof op.afterSectionId === 'string') {
          const idx = working.sections.findIndex((s) => s.sectionId === op.afterSectionId)
          if (idx === -1) {
            return {
              ok: false,
              errors: [
                {
                  code: 'target_not_found',
                  opIndex,
                  nodeId: op.afterSectionId,
                  message: `Anchor section "${op.afterSectionId}" was not found.`,
                },
              ],
            }
          }
          insertAt = idx + 1
        } else if (op.afterRole !== undefined) {
          const idx = working.sections.findIndex((s) => s.role === op.afterRole)
          if (idx === -1) {
            return {
              ok: false,
              errors: [
                {
                  code: 'target_not_found',
                  opIndex,
                  message: `No section with role "${op.afterRole}" was found.`,
                },
              ],
            }
          }
          insertAt = idx + 1
        }

        working.sections.splice(insertAt, 0, newSection)
        for (const id of newIds) knownIds.add(id)
        diff.push({
          op: 'insert_section',
          targetId: newSection.sectionId,
          path: `sections[${insertAt}]`,
          before: null,
          after: deepCloneJson(newSection),
        })
        break
      }

      case 'update_section': {
        const idx = working.sections.findIndex((s) => s.sectionId === op.sectionId)
        if (idx === -1) {
          return {
            ok: false,
            errors: [
              {
                code: 'target_not_found',
                opIndex,
                nodeId: op.sectionId,
                message: `Section "${op.sectionId}" was not found.`,
              },
            ],
          }
        }
        const sec = working.sections[idx]!
        const lock = sec.lock
        if (lock?.mode === 'locked') {
          return { ok: false, errors: [makeLockError(opIndex, op.sectionId, lock, 'all mutations are blocked')] }
        }
        const rawSecLockErr = checkRawOrCodeCopyOnlyLock(opIndex, op.sectionId, sec.componentType, lock)
        if (rawSecLockErr) return { ok: false, errors: [rawSecLockErr] }
        if (lock?.mode === 'copy_only') {
          if (op.variant !== undefined) {
            return { ok: false, errors: [makeLockError(opIndex, op.sectionId, lock, 'variant changes are blocked')] }
          }
          if (op.styleOverrides !== undefined) {
            return { ok: false, errors: [makeLockError(opIndex, op.sectionId, lock, 'styleOverrides changes are blocked')] }
          }
          if (op.showIf !== undefined) {
            return { ok: false, errors: [makeLockError(opIndex, op.sectionId, lock, 'showIf changes are blocked')] }
          }
          if (op.propsPatch !== undefined) {
            const propErr = checkCopyOnlyProps(opIndex, op.sectionId, lock, op.propsPatch)
            if (propErr) return { ok: false, errors: [propErr] }
          }
        }
        if (lock?.mode === 'style_locked') {
          if (op.styleOverrides !== undefined) {
            return { ok: false, errors: [makeLockError(opIndex, op.sectionId, lock, 'styleOverrides changes are blocked')] }
          }
          if (op.variant !== undefined) {
            return { ok: false, errors: [makeLockError(opIndex, op.sectionId, lock, 'variant changes are blocked')] }
          }
          if (op.propsPatch !== undefined) {
            const stylePropErr = checkStyleLockedEditorialProps(
              opIndex,
              op.sectionId,
              sec.componentType,
              lock,
              op.propsPatch
            )
            if (stylePropErr) return { ok: false, errors: [stylePropErr] }
          }
        }
        if (op.showIf !== undefined) {
          const protectedChild = (sec.blocks ?? []).find(
            (b) => b.lock?.mode === 'locked' || b.lock?.mode === 'copy_only'
          )
          if (protectedChild?.lock) {
            return {
              ok: false,
              errors: [
                makeLockError(
                  opIndex,
                  protectedChild.blockId,
                  protectedChild.lock,
                  `cannot change showIf on parent section "${op.sectionId}" containing "${protectedChild.lock.mode}" block`
                ),
              ],
            }
          }
        }

        if (op.propsPatch !== undefined) {
          const prevProps = isPlainObject(sec.props) ? deepCloneJson(sec.props) : {}
          const nextProps = { ...prevProps, ...deepCloneJson(op.propsPatch) }
          if (!deepEqualJson(prevProps, nextProps)) {
            sec.props = nextProps
            diff.push({
              op: 'update_section',
              targetId: op.sectionId,
              path: `sections[${idx}].props`,
              before: prevProps,
              after: deepCloneJson(nextProps),
            })
          }
        }
        if (op.variant !== undefined && sec.variant !== op.variant) {
          const before = sec.variant ?? null
          sec.variant = op.variant
          diff.push({
            op: 'update_section',
            targetId: op.sectionId,
            path: `sections[${idx}].variant`,
            before,
            after: op.variant,
          })
        }
        if (op.styleOverrides !== undefined) {
          const before = sec.styleOverrides ? deepCloneJson(sec.styleOverrides) : null
          if (op.styleOverrides === null) {
            delete sec.styleOverrides
            if (before !== null) {
              diff.push({
                op: 'update_section',
                targetId: op.sectionId,
                path: `sections[${idx}].styleOverrides`,
                before,
                after: null,
              })
            }
          } else {
            const merged = {
              ...(isPlainObject(sec.styleOverrides) ? deepCloneJson(sec.styleOverrides) : {}),
              ...deepCloneJson(op.styleOverrides),
            }
            const styleCheck = validateStyleOverrides(merged, `sections[${idx}].styleOverrides`)
            if (!styleCheck.ok) {
              return {
                ok: false,
                errors: styleCheck.errors.map((e) => ({
                  code: 'invalid_op',
                  opIndex,
                  nodeId: op.sectionId,
                  path: e.path,
                  message: e.message,
                })),
              }
            }
            sec.styleOverrides = merged
            if (!deepEqualJson(before, merged)) {
              diff.push({
                op: 'update_section',
                targetId: op.sectionId,
                path: `sections[${idx}].styleOverrides`,
                before,
                after: deepCloneJson(merged),
              })
            }
          }
        }
        if (op.showIf !== undefined) {
          const before = sec.showIf ? deepCloneJson(sec.showIf) : null
          if (op.showIf === null) {
            delete sec.showIf
            if (before !== null) {
              diff.push({
                op: 'update_section',
                targetId: op.sectionId,
                path: `sections[${idx}].showIf`,
                before,
                after: null,
              })
            }
          } else {
            const nextShowIf = deepCloneJson(op.showIf)
            sec.showIf = nextShowIf
            if (!deepEqualJson(before, nextShowIf)) {
              diff.push({
                op: 'update_section',
                targetId: op.sectionId,
                path: `sections[${idx}].showIf`,
                before,
                after: deepCloneJson(nextShowIf),
              })
            }
          }
        }
        break
      }

      case 'swap_component': {
        const found = findNode(working, op.targetId)
        if (!found) {
          return {
            ok: false,
            errors: [
              {
                code: 'target_not_found',
                opIndex,
                nodeId: op.targetId,
                message: `Target node "${op.targetId}" was not found.`,
              },
            ],
          }
        }
        const parentLock = found.kind === 'block' ? found.section.lock : undefined
        if (parentLock && parentLock.mode !== 'unlocked') {
          return {
            ok: false,
            errors: [
              makeLockError(
                opIndex,
                found.section.sectionId,
                parentLock,
                `cannot swap component inside "${parentLock.mode}" parent section`
              ),
            ],
          }
        }
        const targetNode = found.kind === 'section' ? found.section : found.block
        if (targetNode.lock && targetNode.lock.mode !== 'unlocked') {
          return {
            ok: false,
            errors: [makeLockError(opIndex, op.targetId, targetNode.lock, 'swap_component is blocked')],
          }
        }
        if (found.kind === 'section') {
          const protectedChild = (found.section.blocks ?? []).find(
            (b) => b.lock !== undefined && b.lock.mode !== 'unlocked'
          )
          if (protectedChild?.lock) {
            return {
              ok: false,
              errors: [
                makeLockError(
                  opIndex,
                  protectedChild.blockId,
                  protectedChild.lock,
                  `swap_component on parent section "${op.targetId}" is blocked by "${protectedChild.lock.mode}" child block`
                ),
              ],
            }
          }
        }

        const before = {
          componentType: targetNode.componentType ?? null,
          variant: targetNode.variant ?? null,
          props: deepCloneJson(targetNode.props ?? {}),
        }
        targetNode.componentType = op.componentType
        if (op.variant !== undefined) {
          targetNode.variant = op.variant
        } else {
          delete targetNode.variant
        }
        targetNode.props = deepCloneJson(op.props)
        if (found.kind === 'block') {
          delete targetNode.mdxBody
        }

        const nodePath =
          found.kind === 'section'
            ? `sections[${found.sectionIndex}]`
            : `sections[${found.sectionIndex}].blocks[${found.blockIndex}]`
        diff.push({
          op: 'swap_component',
          targetId: op.targetId,
          path: nodePath,
          before,
          after: {
            componentType: op.componentType,
            variant: op.variant ?? null,
            props: deepCloneJson(op.props),
          },
        })
        break
      }

      case 'move_section': {
        const fromIdx = working.sections.findIndex((s) => s.sectionId === op.sectionId)
        if (fromIdx === -1) {
          return {
            ok: false,
            errors: [
              {
                code: 'target_not_found',
                opIndex,
                nodeId: op.sectionId,
                message: `Section "${op.sectionId}" was not found.`,
              },
            ],
          }
        }
        const sec = working.sections[fromIdx]!
        if (sec.lock && (sec.lock.mode === 'locked' || sec.lock.mode === 'copy_only')) {
          return {
            ok: false,
            errors: [makeLockError(opIndex, op.sectionId, sec.lock, 'move_section is blocked')],
          }
        }
        const immovableMoveChild = (sec.blocks ?? []).find(
          (b) => b.lock?.mode === 'locked' || b.lock?.mode === 'copy_only'
        )
        if (immovableMoveChild?.lock) {
          return {
            ok: false,
            errors: [
              makeLockError(
                opIndex,
                immovableMoveChild.blockId,
                immovableMoveChild.lock,
                `move_section on "${op.sectionId}" is blocked by "${immovableMoveChild.lock.mode}" child block`
              ),
            ],
          }
        }

        let targetIdx: number
        if (op.toIndex !== undefined) {
          if (op.toIndex < 0 || op.toIndex >= working.sections.length) {
            return {
              ok: false,
              errors: [
                {
                  code: 'invalid_op',
                  opIndex,
                  nodeId: op.sectionId,
                  message: `toIndex ${op.toIndex} is out of bounds for ${working.sections.length} sections.`,
                },
              ],
            }
          }
          targetIdx = op.toIndex
          const [moved] = working.sections.splice(fromIdx, 1)
          working.sections.splice(targetIdx, 0, moved!)
        } else if (op.afterSectionId === null) {
          targetIdx = 0
          const [moved] = working.sections.splice(fromIdx, 1)
          working.sections.splice(0, 0, moved!)
        } else {
          if (op.afterSectionId === op.sectionId) {
            return {
              ok: false,
              errors: [
                {
                  code: 'invalid_op',
                  opIndex,
                  nodeId: op.sectionId,
                  message: 'Cannot move a section relative to itself.',
                },
              ],
            }
          }
          if (!working.sections.some((s) => s.sectionId === op.afterSectionId)) {
            return {
              ok: false,
              errors: [
                {
                  code: 'target_not_found',
                  opIndex,
                  nodeId: op.afterSectionId!,
                  message: `Anchor section "${op.afterSectionId}" was not found.`,
                },
              ],
            }
          }
          const [moved] = working.sections.splice(fromIdx, 1)
          const anchorIdx = working.sections.findIndex((s) => s.sectionId === op.afterSectionId)
          targetIdx = anchorIdx + 1
          working.sections.splice(targetIdx, 0, moved!)
        }

        if (fromIdx !== targetIdx) {
          diff.push({
            op: 'move_section',
            targetId: op.sectionId,
            path: 'sections',
            before: { index: fromIdx },
            after: { index: targetIdx },
          })
        }
        break
      }

      case 'delete_node': {
        const found = findNode(working, op.targetId)
        if (!found) {
          return {
            ok: false,
            errors: [
              {
                code: 'target_not_found',
                opIndex,
                nodeId: op.targetId,
                message: `Target node "${op.targetId}" was not found.`,
              },
            ],
          }
        }
        if (found.kind === 'section') {
          const lock = found.section.lock
          if (lock && lock.mode !== 'unlocked') {
            return { ok: false, errors: [makeLockError(opIndex, op.targetId, lock, 'delete_node is blocked')] }
          }
          for (const blk of found.section.blocks ?? []) {
            if (blk.lock && blk.lock.mode !== 'unlocked') {
              return {
                ok: false,
                errors: [
                  makeLockError(
                    opIndex,
                    blk.blockId,
                    blk.lock,
                    `cannot delete section "${op.targetId}" containing "${blk.lock.mode}" block`
                  ),
                ],
              }
            }
          }
          if (working.sections.length <= 1) {
            return {
              ok: false,
              errors: [
                {
                  code: 'empty_sections',
                  opIndex,
                  nodeId: op.targetId,
                  message: 'Cannot delete the last remaining section in the document.',
                },
              ],
            }
          }
          const [removed] = working.sections.splice(found.sectionIndex, 1)
          knownIds.delete(removed!.sectionId)
          for (const blk of removed!.blocks ?? []) knownIds.delete(blk.blockId)
          diff.push({
            op: 'delete_node',
            targetId: op.targetId,
            path: `sections[${found.sectionIndex}]`,
            before: deepCloneJson(removed),
            after: null,
          })
        } else {
          const parentLock = found.section.lock
          if (parentLock && parentLock.mode !== 'unlocked') {
            return {
              ok: false,
              errors: [
                makeLockError(
                  opIndex,
                  found.section.sectionId,
                  parentLock,
                  `cannot delete block inside "${parentLock.mode}" section`
                ),
              ],
            }
          }
          const blockLock = found.block.lock
          if (blockLock && blockLock.mode !== 'unlocked') {
            return {
              ok: false,
              errors: [makeLockError(opIndex, op.targetId, blockLock, 'delete_node is blocked')],
            }
          }
          const [removed] = found.section.blocks!.splice(found.blockIndex, 1)
          knownIds.delete(removed!.blockId)
          diff.push({
            op: 'delete_node',
            targetId: op.targetId,
            path: `sections[${found.sectionIndex}].blocks[${found.blockIndex}]`,
            before: deepCloneJson(removed),
            after: null,
          })
        }
        break
      }

      case 'insert_block': {
        const secIdx = working.sections.findIndex((s) => s.sectionId === op.sectionId)
        if (secIdx === -1) {
          return {
            ok: false,
            errors: [
              {
                code: 'target_not_found',
                opIndex,
                nodeId: op.sectionId,
                message: `Section "${op.sectionId}" was not found.`,
              },
            ],
          }
        }
        const sec = working.sections[secIdx]!
        if (sec.lock && sec.lock.mode !== 'unlocked') {
          return {
            ok: false,
            errors: [makeLockError(opIndex, op.sectionId, sec.lock, 'insert_block is blocked')],
          }
        }
        const blkVal = validatePageBlock(op.block, `ops[${opIndex}].block`)
        if (!blkVal.ok) {
          return {
            ok: false,
            errors: blkVal.errors.map((e) => ({
              code: e.code === 'forbidden_key' ? 'forbidden_key' : 'invalid_op',
              opIndex,
              path: e.path,
              message: e.message,
            })),
          }
        }
        const newBlock = deepCloneJson(blkVal.value) as unknown as MutableBlock
        if (knownIds.has(newBlock.blockId)) {
          return {
            ok: false,
            errors: [
              {
                code: 'duplicate_id',
                opIndex,
                nodeId: newBlock.blockId,
                message: `Block ID "${newBlock.blockId}" already exists in document.`,
              },
            ],
          }
        }
        if (!Array.isArray(sec.blocks)) sec.blocks = []
        let insertAt = sec.blocks.length
        if (op.afterBlockId === null) {
          insertAt = 0
        } else if (typeof op.afterBlockId === 'string') {
          const anchor = sec.blocks.findIndex((b) => b.blockId === op.afterBlockId)
          if (anchor === -1) {
            return {
              ok: false,
              errors: [
                {
                  code: 'target_not_found',
                  opIndex,
                  nodeId: op.afterBlockId,
                  message: `Anchor block "${op.afterBlockId}" was not found in section "${op.sectionId}".`,
                },
              ],
            }
          }
          insertAt = anchor + 1
        }
        sec.blocks.splice(insertAt, 0, newBlock)
        knownIds.add(newBlock.blockId)
        diff.push({
          op: 'insert_block',
          targetId: newBlock.blockId,
          path: `sections[${secIdx}].blocks[${insertAt}]`,
          before: null,
          after: deepCloneJson(newBlock),
        })
        break
      }

      case 'update_block': {
        const secIdx = working.sections.findIndex((s) => s.sectionId === op.sectionId)
        if (secIdx === -1) {
          return {
            ok: false,
            errors: [
              {
                code: 'target_not_found',
                opIndex,
                nodeId: op.sectionId,
                message: `Section "${op.sectionId}" was not found.`,
              },
            ],
          }
        }
        const sec = working.sections[secIdx]!
        if (sec.lock?.mode === 'locked') {
          return {
            ok: false,
            errors: [
              makeLockError(
                opIndex,
                op.sectionId,
                sec.lock,
                `cannot mutate block "${op.blockId}" inside locked section`
              ),
            ],
          }
        }
        const blocks = sec.blocks ?? []
        const blkIdx = blocks.findIndex((b) => b.blockId === op.blockId)
        if (blkIdx === -1) {
          return {
            ok: false,
            errors: [
              {
                code: 'target_not_found',
                opIndex,
                nodeId: op.blockId,
                message: `Block "${op.blockId}" was not found in section "${op.sectionId}".`,
              },
            ],
          }
        }
        const blk = blocks[blkIdx]!
        const isRawOrCode = isRawOrCodeComponentType(blk.componentType)
        const lock = mergeNodeLockPolicies(sec.lock, blk.lock, {
          defaultCopyEditableProps: DEFAULT_COPY_EDITABLE_PROPS,
          treatCopyOnlyWithoutExplicitTextAsLocked: isRawOrCode,
        })

        if (lock?.mode === 'locked') {
          return { ok: false, errors: [makeLockError(opIndex, op.blockId, lock, 'all mutations are blocked')] }
        }
        const rawBlkLockErr = checkRawOrCodeCopyOnlyLock(opIndex, op.blockId, blk.componentType, lock)
        if (rawBlkLockErr) return { ok: false, errors: [rawBlkLockErr] }
        if (lock?.mode === 'copy_only') {
          if (op.variant !== undefined) {
            return { ok: false, errors: [makeLockError(opIndex, op.blockId, lock, 'variant changes are blocked')] }
          }
          if (op.showIf !== undefined) {
            return { ok: false, errors: [makeLockError(opIndex, op.blockId, lock, 'showIf changes are blocked')] }
          }
          if (op.propsPatch !== undefined) {
            // Orthogonal check: if either parent section or block itself is style_locked, enforce style_locked rules too.
            const styleSourceLock =
              sec.lock?.mode === 'style_locked'
                ? sec.lock
                : blk.lock?.mode === 'style_locked'
                  ? blk.lock
                  : undefined
            if (styleSourceLock) {
              const orthoStyleErr = checkStyleLockedEditorialProps(
                opIndex,
                op.blockId,
                blk.componentType,
                styleSourceLock,
                op.propsPatch
              )
              if (orthoStyleErr) return { ok: false, errors: [orthoStyleErr] }
            }
            const propErr = checkCopyOnlyProps(opIndex, op.blockId, lock, op.propsPatch, blk.componentType)
            if (propErr) return { ok: false, errors: [propErr] }
          }
        }
        if (lock?.mode === 'style_locked') {
          if (op.variant !== undefined) {
            return { ok: false, errors: [makeLockError(opIndex, op.blockId, lock, 'variant changes are blocked')] }
          }
          if (op.propsPatch !== undefined) {
            const stylePropErr = checkStyleLockedEditorialProps(
              opIndex,
              op.blockId,
              blk.componentType,
              lock,
              op.propsPatch
            )
            if (stylePropErr) return { ok: false, errors: [stylePropErr] }
          }
        }

        const effectivePropsPatch: Record<string, unknown> | undefined =
          op.propsPatch !== undefined
            ? { ...(deepCloneJson(op.propsPatch) as Record<string, unknown>) }
            : undefined
        let effectiveVariant = op.variant

        // Keep calloutType/ordered and variant synchronized when only one is specified.
        if (blk.componentType === 'archway.mdx_callout@1') {
          if (
            effectiveVariant !== undefined &&
            (effectivePropsPatch === undefined || !hasOwn(effectivePropsPatch, 'calloutType'))
          ) {
            const synced = effectivePropsPatch ?? {}
            synced.calloutType = effectiveVariant
            const prevProps = isPlainObject(blk.props) ? deepCloneJson(blk.props) : {}
            const nextProps = { ...prevProps, ...synced }
            if (!deepEqualJson(prevProps, nextProps)) {
              blk.props = nextProps
              diff.push({
                op: 'update_block',
                targetId: op.blockId,
                path: `sections[${secIdx}].blocks[${blkIdx}].props`,
                before: prevProps,
                after: deepCloneJson(nextProps),
              })
            }
          } else if (effectivePropsPatch !== undefined) {
            if (effectiveVariant === undefined && typeof effectivePropsPatch.calloutType === 'string') {
              effectiveVariant = KEY_SLUG_RE.test(effectivePropsPatch.calloutType)
                ? effectivePropsPatch.calloutType
                : 'default'
            }
            const prevProps = isPlainObject(blk.props) ? deepCloneJson(blk.props) : {}
            const nextProps = { ...prevProps, ...effectivePropsPatch }
            if (!deepEqualJson(prevProps, nextProps)) {
              blk.props = nextProps
              diff.push({
                op: 'update_block',
                targetId: op.blockId,
                path: `sections[${secIdx}].blocks[${blkIdx}].props`,
                before: prevProps,
                after: deepCloneJson(nextProps),
              })
            }
          }
        } else if (blk.componentType === 'archway.mdx_list_item@1') {
          if (
            (effectiveVariant === 'numbered' || effectiveVariant === 'bullet') &&
            (effectivePropsPatch === undefined || !hasOwn(effectivePropsPatch, 'ordered'))
          ) {
            const synced = effectivePropsPatch ?? {}
            synced.ordered = effectiveVariant === 'numbered'
            const prevProps = isPlainObject(blk.props) ? deepCloneJson(blk.props) : {}
            const nextProps = { ...prevProps, ...synced }
            if (!deepEqualJson(prevProps, nextProps)) {
              blk.props = nextProps
              diff.push({
                op: 'update_block',
                targetId: op.blockId,
                path: `sections[${secIdx}].blocks[${blkIdx}].props`,
                before: prevProps,
                after: deepCloneJson(nextProps),
              })
            }
          } else if (effectivePropsPatch !== undefined) {
            if (effectiveVariant === undefined && typeof effectivePropsPatch.ordered === 'boolean') {
              effectiveVariant = effectivePropsPatch.ordered ? 'numbered' : 'bullet'
            }
            const prevProps = isPlainObject(blk.props) ? deepCloneJson(blk.props) : {}
            const nextProps = { ...prevProps, ...effectivePropsPatch }
            if (!deepEqualJson(prevProps, nextProps)) {
              blk.props = nextProps
              diff.push({
                op: 'update_block',
                targetId: op.blockId,
                path: `sections[${secIdx}].blocks[${blkIdx}].props`,
                before: prevProps,
                after: deepCloneJson(nextProps),
              })
            }
          }
        } else if (effectivePropsPatch !== undefined) {
          const prevProps = isPlainObject(blk.props) ? deepCloneJson(blk.props) : {}
          const nextProps = { ...prevProps, ...effectivePropsPatch }
          if (!deepEqualJson(prevProps, nextProps)) {
            blk.props = nextProps
            diff.push({
              op: 'update_block',
              targetId: op.blockId,
              path: `sections[${secIdx}].blocks[${blkIdx}].props`,
              before: prevProps,
              after: deepCloneJson(nextProps),
            })
          }
        }
        if (effectiveVariant !== undefined && blk.variant !== effectiveVariant) {
          const before = blk.variant ?? null
          blk.variant = effectiveVariant
          diff.push({
            op: 'update_block',
            targetId: op.blockId,
            path: `sections[${secIdx}].blocks[${blkIdx}].variant`,
            before,
            after: effectiveVariant,
          })
        }
        // Keep single-block mdxBody projections synchronized with patched props/variant
        // so downstream AST consumers and security scanners never read stale pre-patch values,
        // while capturing inline_formatting_flattened warnings and keeping rawMdx wire-clean.
        if (
          (op.propsPatch !== undefined || op.variant !== undefined) &&
          Array.isArray(blk.mdxBody) &&
          blk.mdxBody.length === 1
        ) {
          const synced = projectPageAstToVBlocks({
            schemaVersion: PAGE_DOCUMENT_SCHEMA_VERSION,
            pageKey: 'sync',
            slug: '/sync',
            pageKind: 'editorial',
            seo: { title: 'sync' },
            sections: [
              {
                sectionId: sec.sectionId,
                role: 'editorial',
                slot: 'main',
                componentType: EDITORIAL_SECTION_COMPONENT_TYPE,
                props: {},
                blocks: [blk as unknown as ArchwayPageBlock],
              },
            ],
          })
          for (const warn of synced.warnings) {
            warnings.push({
              code: warn.code,
              nodeIds: [sec.sectionId, blk.blockId],
              path: `page.sections[${secIdx}].blocks[${blkIdx}].props.text`,
              message: warn.message,
            })
          }
          if (blk.componentType === 'archway.mdx_raw@1') {
            const curProps = isPlainObject(blk.props) ? blk.props : {}
            if (typeof curProps.text !== 'string') {
              const rawFirst = blk.mdxBody[0] as Record<string, unknown> | undefined
              if (rawFirst && typeof rawFirst.text === 'string') {
                blk.props = { ...curProps, text: rawFirst.text }
              }
            }
            delete blk.mdxBody
          } else if (synced.blocks.length > 0 && synced.blocks.every((v) => v.kind !== 'rawMdx')) {
            blk.mdxBody = synced.blocks
          }
        }
        if (op.showIf !== undefined) {
          const before = blk.showIf ? deepCloneJson(blk.showIf) : null
          if (op.showIf === null) {
            delete blk.showIf
            if (before !== null) {
              diff.push({
                op: 'update_block',
                targetId: op.blockId,
                path: `sections[${secIdx}].blocks[${blkIdx}].showIf`,
                before,
                after: null,
              })
            }
          } else {
            const nextShowIf = deepCloneJson(op.showIf)
            blk.showIf = nextShowIf
            if (!deepEqualJson(before, nextShowIf)) {
              diff.push({
                op: 'update_block',
                targetId: op.blockId,
                path: `sections[${secIdx}].blocks[${blkIdx}].showIf`,
                before,
                after: deepCloneJson(nextShowIf),
              })
            }
          }
        }
        break
      }

      case 'bind_universal_ref':
      case 'detach_universal_ref': {
        const found = findNode(working, op.targetId)
        if (!found) {
          return {
            ok: false,
            errors: [
              {
                code: 'target_not_found',
                opIndex,
                nodeId: op.targetId,
                message: `Target node "${op.targetId}" was not found.`,
              },
            ],
          }
        }
        if (
          found.kind === 'block' &&
          found.section.lock &&
          found.section.lock.mode !== 'unlocked'
        ) {
          return {
            ok: false,
            errors: [
              makeLockError(
                opIndex,
                found.section.sectionId,
                found.section.lock,
                `${op.op} is blocked on "${found.section.lock.mode}" parent section`
              ),
            ],
          }
        }
        const targetNode = found.kind === 'section' ? found.section : found.block
        if (targetNode.lock && targetNode.lock.mode !== 'unlocked') {
          return {
            ok: false,
            errors: [makeLockError(opIndex, op.targetId, targetNode.lock, `${op.op} is blocked`)],
          }
        }
        if (found.kind === 'section') {
          const protectedChild = (found.section.blocks ?? []).find(
            (b) => b.lock !== undefined && b.lock.mode !== 'unlocked'
          )
          if (protectedChild?.lock) {
            return {
              ok: false,
              errors: [
                makeLockError(
                  opIndex,
                  protectedChild.blockId,
                  protectedChild.lock,
                  `${op.op} on parent section is blocked by "${protectedChild.lock.mode}" child block`
                ),
              ],
            }
          }
        }
        const before = targetNode.universalRef ? deepCloneJson(targetNode.universalRef) : null
        const refPath =
          found.kind === 'section'
            ? `sections[${found.sectionIndex}].universalRef`
            : `sections[${found.sectionIndex}].blocks[${found.blockIndex}].universalRef`
        if (op.op === 'bind_universal_ref') {
          const after = { sharedId: op.sharedId, versionId: op.versionId }
          targetNode.universalRef = after
          if (!deepEqualJson(before, after)) {
            diff.push({
              op: 'bind_universal_ref',
              targetId: op.targetId,
              path: refPath,
              before,
              after: deepCloneJson(after),
            })
          }
        } else {
          delete targetNode.universalRef
          if (before !== null) {
            diff.push({
              op: 'detach_universal_ref',
              targetId: op.targetId,
              path: refPath,
              before,
              after: null,
            })
          }
        }
        break
      }

      case 'set_experiment_variant': {
        const secIdx = working.sections.findIndex((s) => s.sectionId === op.sectionId)
        if (secIdx === -1) {
          return {
            ok: false,
            errors: [
              {
                code: 'target_not_found',
                opIndex,
                nodeId: op.sectionId,
                message: `Section "${op.sectionId}" was not found.`,
              },
            ],
          }
        }
        const sec = working.sections[secIdx]!
        const lock = sec.lock
        const prevExperimentKey = sec.experimentKey ?? null
        const prevVariants = Array.isArray(sec.variants)
          ? (deepCloneJson(sec.variants) as PageSectionVariant[])
          : []
        const nextVariants = [...prevVariants]
        const existingIdx = nextVariants.findIndex((v) => v.variantKey === op.variantKey)
        const existingVariant = existingIdx >= 0 ? nextVariants[existingIdx] : undefined

        if (lock?.mode === 'locked') {
          return {
            ok: false,
            errors: [makeLockError(opIndex, op.sectionId, lock, 'set_experiment_variant is blocked')],
          }
        }
        const rawSecExpErr = checkRawOrCodeCopyOnlyLock(opIndex, op.sectionId, sec.componentType, lock)
        if (rawSecExpErr) return { ok: false, errors: [rawSecExpErr] }
        if (existingVariant?.componentType !== undefined) {
          const rawVarExpErr = checkRawOrCodeCopyOnlyLock(
            opIndex,
            op.sectionId,
            existingVariant.componentType,
            lock
          )
          if (rawVarExpErr) return { ok: false, errors: [rawVarExpErr] }
        }
        if (lock?.mode === 'copy_only') {
          if (typeof sec.experimentKey !== 'string') {
            return {
              ok: false,
              errors: [
                makeLockError(
                  opIndex,
                  op.sectionId,
                  lock,
                  'experiment variant cannot create a new experiment on a copy_only section'
                ),
              ],
            }
          }
          if (sec.experimentKey !== op.experimentKey) {
            return {
              ok: false,
              errors: [makeLockError(opIndex, op.sectionId, lock, 'experiment variant cannot change experimentKey')],
            }
          }
          if (op.componentType !== undefined) {
            return {
              ok: false,
              errors: [makeLockError(opIndex, op.sectionId, lock, 'experiment variant cannot change componentType')],
            }
          }
          if (op.showIf !== undefined) {
            return {
              ok: false,
              errors: [makeLockError(opIndex, op.sectionId, lock, 'experiment variant cannot change showIf')],
            }
          }
          const propErr = checkCopyOnlyProps(opIndex, op.sectionId, lock, op.propsPatch)
          if (propErr) return { ok: false, errors: [propErr] }
        }
        if (lock?.mode === 'style_locked') {
          if (op.componentType !== undefined) {
            return {
              ok: false,
              errors: [
                makeLockError(
                  opIndex,
                  op.sectionId,
                  lock,
                  'experiment variant cannot swap componentType on style_locked section'
                ),
              ],
            }
          }
          const stylePropErr = checkStyleLockedEditorialProps(
            opIndex,
            op.sectionId,
            existingVariant?.componentType ?? sec.componentType,
            lock,
            op.propsPatch
          )
          if (stylePropErr) return { ok: false, errors: [stylePropErr] }
        }
        if (op.componentType !== undefined) {
          const protectedChild = (sec.blocks ?? []).find(
            (b) => b.lock !== undefined && b.lock.mode !== 'unlocked'
          )
          if (protectedChild?.lock) {
            return {
              ok: false,
              errors: [
                makeLockError(
                  opIndex,
                  protectedChild.blockId,
                  protectedChild.lock,
                  `set_experiment_variant componentType swap on "${op.sectionId}" is blocked by "${protectedChild.lock.mode}" child block`
                ),
              ],
            }
          }
        }

        let nextVariant: PageSectionVariant
        if (existingVariant && (lock?.mode === 'copy_only' || lock?.mode === 'style_locked')) {
          const mergedProps = {
            ...deepCloneJson(existingVariant.propsPatch),
            ...deepCloneJson(op.propsPatch),
          }
          const mergedShowIf =
            lock.mode === 'copy_only'
              ? existingVariant.showIf !== undefined
                ? deepCloneJson(existingVariant.showIf)
                : undefined
              : op.showIf !== undefined
                ? deepCloneJson(op.showIf)
                : existingVariant.showIf !== undefined
                  ? deepCloneJson(existingVariant.showIf)
                  : undefined
          nextVariant = {
            variantKey: op.variantKey,
            ...(mergedShowIf !== undefined ? { showIf: mergedShowIf } : {}),
            ...(existingVariant.componentType !== undefined
              ? { componentType: existingVariant.componentType }
              : {}),
            propsPatch: mergedProps,
          }
        } else {
          nextVariant = {
            variantKey: op.variantKey,
            ...(op.showIf !== undefined ? { showIf: deepCloneJson(op.showIf) } : {}),
            ...(op.componentType !== undefined ? { componentType: op.componentType } : {}),
            propsPatch: deepCloneJson(op.propsPatch),
          }
        }

        if (existingIdx >= 0) nextVariants[existingIdx] = nextVariant
        else nextVariants.push(nextVariant)

        sec.experimentKey = op.experimentKey
        sec.variants = nextVariants
        diff.push({
          op: 'set_experiment_variant',
          targetId: op.sectionId,
          path: `sections[${secIdx}].variants`,
          before: { experimentKey: prevExperimentKey, variants: prevVariants },
          after: { experimentKey: op.experimentKey, variants: deepCloneJson(nextVariants) },
        })
        break
      }
    }
  }

  const finalCheck = validateEditorialPageDocument(working)
  if (!finalCheck.ok) {
    return {
      ok: false,
      errors: finalCheck.errors.map((e) => ({
        code: 'invalid_document',
        path: e.path,
        message: e.message,
      })),
    }
  }

  const nextRevision = (options.currentRevision ?? validatedPatch.expectedRevision ?? 0) + 1
  const contentSha256 = sha256Hex(canonicalJsonStringify(finalCheck.value))
  return {
    ok: true,
    document: finalCheck.value,
    nextRevision,
    diff,
    contentSha256,
    warnings,
  }
}

// ---------------------------------------------------------------------------
// Editorial Preflight Linter (WCAG contrast, H1, alt, safe URLs, secrets/PII, MDX)
// ---------------------------------------------------------------------------

function parseHexChannels(hex: string): readonly [number, number, number] {
  if (!isHexColor(hex)) {
    throw new RangeError(`Invalid hex color "${hex}". Expected #RGB or #RRGGBB.`)
  }
  const raw = hex.slice(1)
  if (raw.length === 3) {
    return [
      Number.parseInt(raw[0]! + raw[0]!, 16),
      Number.parseInt(raw[1]! + raw[1]!, 16),
      Number.parseInt(raw[2]! + raw[2]!, 16),
    ]
  }
  return [
    Number.parseInt(raw.slice(0, 2), 16),
    Number.parseInt(raw.slice(2, 4), 16),
    Number.parseInt(raw.slice(4, 6), 16),
  ]
}

function linearizeSrgbChannel(channel255: number): number {
  const s = channel255 / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexChannels(hex)
  return (
    0.2126 * linearizeSrgbChannel(r) +
    0.7152 * linearizeSrgbChannel(g) +
    0.0722 * linearizeSrgbChannel(b)
  )
}

/** Exact WCAG 2.1 contrast ratio in [1, 21] between two #RGB or #RRGGBB hex colors. */
export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA)
  const l2 = relativeLuminance(hexB)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function isRangeOp(op: ShowIfPredicate['op']): boolean {
  return op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte'
}

function eqContradictsRange(eqVal: number, rangeOp: ShowIfPredicate['op'], bound: number): boolean {
  switch (rangeOp) {
    case 'gt':
      return eqVal <= bound
    case 'gte':
      return eqVal < bound
    case 'lt':
      return eqVal >= bound
    case 'lte':
      return eqVal > bound
    default:
      return false
  }
}

export function predicatesContradict(a: ShowIfPredicate, b: ShowIfPredicate): boolean {
  if (a.field !== b.field) return false
  if (a.op === 'eq' && b.op === 'eq' && a.value !== b.value) return true
  if (a.op === 'eq' && b.op === 'neq' && a.value === b.value) return true
  if (a.op === 'neq' && b.op === 'eq' && a.value === b.value) return true
  if (a.op === 'exists' && b.op === 'not_exists') return true
  if (a.op === 'not_exists' && b.op === 'exists') return true
  if (a.op === 'not_exists' && b.op === 'eq' && b.value !== null && b.value !== undefined) return true
  if (b.op === 'not_exists' && a.op === 'eq' && a.value !== null && a.value !== undefined) return true
  if (a.op === 'not_exists' && isRangeOp(b.op)) return true
  if (b.op === 'not_exists' && isRangeOp(a.op)) return true
  if (typeof a.value === 'number' && typeof b.value === 'number') {
    if (a.op === 'eq' && isRangeOp(b.op) && eqContradictsRange(a.value, b.op, b.value)) return true
    if (b.op === 'eq' && isRangeOp(a.op) && eqContradictsRange(b.value, a.op, a.value)) return true
    if ((a.op === 'gt' || a.op === 'gte') && (b.op === 'lt' || b.op === 'lte')) {
      if (a.value > b.value) return true
      if (a.value === b.value && (a.op === 'gt' || b.op === 'lt')) return true
    }
    if ((b.op === 'gt' || b.op === 'gte') && (a.op === 'lt' || a.op === 'lte')) {
      if (b.value > a.value) return true
      if (b.value === a.value && (b.op === 'gt' || a.op === 'lt')) return true
    }
  }
  return false
}

const IMAGE_URL_TO_ALT_KEYS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['imageUrl', ['imageAlt', 'alt']],
  ['heroImage', ['heroImageAlt', 'imageAlt', 'alt']],
  ['mediaUrl', ['mediaAlt', 'alt']],
  ['thumbnailUrl', ['thumbnailAlt', 'alt']],
  ['src', ['alt']],
  ['image', ['imageAlt', 'alt']],
]

const URL_PROP_KEY_RE =
  /^(?:url|href|src|link|actionUrl|ctaHref|imageUrl|mediaUrl|thumbnailUrl|logoUrl|ogImageUrl)$|(?:Url|Href)$/

const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/
const EMAIL_PII_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/
const SCRIPT_TAG_RE = /<\s*\/?\s*script\b/i
const DANGEROUS_URI_RE = /\b(?:javascript|vbscript)\s*:|\bdata\s*:\s*text\/html\b/i
const INLINE_EVENT_RE =
  /<[^>]*\bon[a-z]{2,24}\s*=|\bon(?:click|error|load|mouseover|focus|submit|input)\s*=/i

function measureDepth(value: unknown, depth = 0): number {
  if (value === null || typeof value !== 'object') return depth
  if (Array.isArray(value)) {
    let max = depth
    for (const item of value) {
      const child = measureDepth(item, depth + 1)
      if (child > max) max = child
    }
    return max
  }
  let max = depth
  for (const child of Object.values(value as Record<string, unknown>)) {
    if (child !== null && typeof child === 'object') {
      const d = measureDepth(child, depth + 1)
      if (d > max) max = d
    }
  }
  return max
}

function lintLockSanity(
  lock: NodeLockPolicy | undefined,
  nodeId: string,
  path: string,
  issues: EditorialLintIssue[],
  parentLock?: NodeLockPolicy
): void {
  if (parentLock?.mode === 'locked' && lock && lock.mode !== 'locked') {
    issues.push({
      severity: 'warning',
      code: 'parent_lock_overrides_child',
      nodeIds: [nodeId],
      path,
      message: `Node "${nodeId}" declares lock "${lock.mode}", which is overridden by its locked parent section.`,
    })
  }
  if (!lock) return
  if (lock.mode === 'unlocked' && lock.editableProps && lock.editableProps.length > 0) {
    issues.push({
      severity: 'warning',
      code: 'redundant_lock_editable_props',
      nodeIds: [nodeId],
      path: `${path}.editableProps`,
      message: `Node "${nodeId}" is unlocked so editableProps has no effect.`,
    })
  }
  if (lock.mode === 'locked' && lock.editableProps && lock.editableProps.length > 0) {
    issues.push({
      severity: 'warning',
      code: 'conflicting_lock_policy',
      nodeIds: [nodeId],
      path: `${path}.editableProps`,
      message: `Node "${nodeId}" is locked; editableProps will be ignored.`,
    })
  }
  if (lock.mode === 'copy_only' && lock.editableProps && lock.editableProps.length === 0) {
    issues.push({
      severity: 'warning',
      code: 'empty_editable_props',
      nodeIds: [nodeId],
      path: `${path}.editableProps`,
      message: `Node "${nodeId}" has copy_only lock with an empty editableProps list.`,
    })
  }
}

function inspectPropsAccessibilityAndUrls(
  value: unknown,
  path: string,
  nodeIds: readonly string[],
  issues: EditorialLintIssue[],
  depth = 0
): void {
  if (depth > 16 || value === null || value === undefined || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      inspectPropsAccessibilityAndUrls(value[i], `${path}[${i}]`, nodeIds, issues, depth + 1)
    }
    return
  }
  const obj = value as Record<string, unknown>
  const isDecorative = obj.decorative === true

  if (!isDecorative) {
    for (const [imgKey, altKeys] of IMAGE_URL_TO_ALT_KEYS) {
      const imgVal = obj[imgKey]
      if (typeof imgVal === 'string' && imgVal.trim().length > 0) {
        const hasAlt = altKeys.some(
          (k) => typeof obj[k] === 'string' && (obj[k] as string).trim().length > 0
        )
        if (!hasAlt) {
          issues.push({
            severity: 'error',
            code: 'missing_image_alt',
            nodeIds,
            path: `${path}.${imgKey}`,
            message: `Image prop "${imgKey}" requires non-empty alt text (${altKeys.join(' or ')}).`,
          })
        }
      }
    }
  }

  for (const [k, v] of Object.entries(obj)) {
    const nextPath = `${path}.${k}`
    if (typeof v === 'string' && v.trim().length > 0 && URL_PROP_KEY_RE.test(k)) {
      if (!isSafeEditorialUrl(v)) {
        issues.push({
          severity: 'error',
          code: 'unsafe_url',
          nodeIds,
          path: nextPath,
          message: `Unsafe URL at "${nextPath}". Only safe relative paths or public https:// URLs are allowed.`,
        })
      }
    } else if (v !== null && typeof v === 'object') {
      inspectPropsAccessibilityAndUrls(v, nextPath, nodeIds, issues, depth + 1)
    }
  }
}

function scanEditorialSecurityThreats(
  doc: ArchwayPageDocumentV1,
  mdxPreview: string,
  issues: EditorialLintIssue[],
  flagEmailsAsPii = false
): void {
  // Reuse config-v1 raw secret scanner across the full document object.
  const secretFindings = scanForRawSecrets(doc, { basePath: 'page', allowEnvPlaceholders: false })
  for (const sf of secretFindings) {
    issues.push({
      severity: 'error',
      code: 'secret_detected',
      nodeIds: [],
      path: sf.path,
      message: `${sf.message} (${sf.rule})`,
    })
  }

  const seenStrings = new Set<string>()
  const scanText = (text: string, path: string) => {
    const key = `${path}:${text}`
    if (seenStrings.has(key)) return
    seenStrings.add(key)

    if (SSN_RE.test(text)) {
      issues.push({
        severity: 'error',
        code: 'pii_detected',
        nodeIds: [],
        path,
        message: `Potential US SSN PII detected at "${path}".`,
      })
    }
    if (flagEmailsAsPii && EMAIL_PII_RE.test(text)) {
      issues.push({
        severity: 'error',
        code: 'pii_detected',
        nodeIds: [],
        path,
        message: `Email address PII detected at "${path}".`,
      })
    }
    if (SCRIPT_TAG_RE.test(text) || DANGEROUS_URI_RE.test(text) || INLINE_EVENT_RE.test(text)) {
      issues.push({
        severity: 'error',
        code: 'unsafe_html_or_script',
        nodeIds: [],
        path,
        message: `Unsafe script, URI scheme, or inline event handler detected at "${path}".`,
      })
    }
  }

  const walk = (node: unknown, path: string, depth: number) => {
    if (depth > 32 || node === null || node === undefined) return
    if (typeof node === 'string') {
      scanText(node, path)
      return
    }
    if (typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) walk(node[i], `${path}[${i}]`, depth + 1)
      return
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      walk(v, `${path}.${k}`, depth + 1)
    }
  }

  walk(doc, 'page', 0)

  // Also scan rendered MDX preview for secrets/XSS introduced via rawMdx.
  const previewSecret = scanStringForRawSecrets(mdxPreview)
  if (previewSecret !== null && secretFindings.length === 0) {
    issues.push({
      severity: 'error',
      code: 'secret_detected',
      nodeIds: [],
      path: 'mdxPreview',
      message: `Raw secret material detected in rendered MDX (${previewSecret}).`,
    })
  }
}

/**
 * Deterministic editorial preflight linter covering schema, WCAG 2.1 contrast, single `<h1>`,
 * non-empty image alt, safe URLs, showIf/showOn contradictions, secrets/PII/XSS, and MDX syntax.
 */
export function lintEditorialPageDocument(
  doc: ArchwayPageDocumentV1,
  options: LintEditorialPageOptions = {}
): EditorialLintResult {
  const issues: EditorialLintIssue[] = []
  const docCheck = validateEditorialPageDocument(doc)
  if (!docCheck.ok) {
    for (const err of docCheck.errors) {
      issues.push({
        severity: 'error',
        code: 'schema_invalid',
        nodeIds: [],
        path: err.path,
        message: err.message,
      })
    }
    return {
      ok: false,
      issues,
      stats: { sectionCount: 0, h1Count: 0 },
      mdxValidation: { ok: false, errors: ['Page document failed schema validation.'] },
      mdxPreview: '',
    }
  }

  const validDoc = docCheck.value
  const vblocks = pageAstToVBlocks(validDoc)
  const mdxPreview = options.mdxPreview ?? blocksToMdx(vblocks)
  const mdxValidation = options.mdxValidation ?? validateMdx(mdxPreview)
  if (!mdxValidation.ok) {
    for (const err of mdxValidation.errors ?? ['Invalid MDX syntax']) {
      issues.push({
        severity: 'error',
        code: 'invalid_mdx',
        nodeIds: [],
        path: 'mdxPreview',
        message: `Serialized MDX failed syntax validation: ${err}`,
      })
    }
  }

  const maxSections = options.maxSections ?? DEFAULT_MAX_PAGE_SECTIONS
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_PAGE_DEPTH
  if (validDoc.sections.length > maxSections) {
    issues.push({
      severity: 'error',
      code: 'max_sections_exceeded',
      nodeIds: [],
      path: 'page.sections',
      message: `Page has ${validDoc.sections.length} sections, exceeding maxSections (${maxSections}).`,
    })
  }

  const baseBrandKit = options.brandKit ?? options.manifest?.brandKit ?? DEFAULT_EDITORIAL_BRAND_KIT
  const pageColors: Partial<ArchwayBrandKitColors> = {
    ...baseBrandKit.colors,
    ...validDoc.themeOverride,
  }

  if (pageColors.fg && pageColors.bg) {
    const ratio = contrastRatio(pageColors.fg, pageColors.bg)
    if (ratio < 4.5) {
      issues.push({
        severity: 'error',
        code: 'insufficient_contrast',
        nodeIds: [],
        path: 'page.themeOverride',
        message: `Page text contrast ratio ${ratio.toFixed(2)}:1 (${pageColors.fg} on ${pageColors.bg}) is below WCAG AA 4.5:1.`,
      })
    }
  }
  if (pageColors.accentFg && pageColors.accent) {
    const ratio = contrastRatio(pageColors.accentFg, pageColors.accent)
    if (ratio < 4.5) {
      issues.push({
        severity: 'error',
        code: 'insufficient_accent_contrast',
        nodeIds: [],
        path: 'page.themeOverride',
        message: `Page accent contrast ratio ${ratio.toFixed(2)}:1 (${pageColors.accentFg} on ${pageColors.accent}) is below WCAG AA 4.5:1.`,
      })
    }
  }

  const h1Sources: string[] = []

  for (let si = 0; si < validDoc.sections.length; si += 1) {
    const sec = validDoc.sections[si]!
    const secPath = `page.sections[${si}]`

    const secDepth = measureDepth(sec.props, 0)
    if (secDepth > maxDepth) {
      issues.push({
        severity: 'error',
        code: 'max_depth_exceeded',
        nodeIds: [sec.sectionId],
        path: `${secPath}.props`,
        message: `Section "${sec.sectionId}" props nesting depth ${secDepth} exceeds maxDepth (${maxDepth}).`,
      })
    }

    lintLockSanity(sec.lock, sec.sectionId, `${secPath}.lock`, issues)

    const resolvedFg = sec.styleOverrides?.fg ?? pageColors.fg
    const resolvedBg = sec.styleOverrides?.bg ?? pageColors.bg
    const resolvedSurface = sec.styleOverrides?.surface ?? pageColors.surface
    const resolvedAccent = sec.styleOverrides?.accent ?? pageColors.accent
    const resolvedAccentFg = sec.styleOverrides?.accentFg ?? pageColors.accentFg

    if (sec.styleOverrides && resolvedFg && resolvedBg) {
      const ratio = contrastRatio(resolvedFg, resolvedBg)
      if (ratio < 4.5) {
        issues.push({
          severity: 'error',
          code: 'insufficient_contrast',
          nodeIds: [sec.sectionId],
          path: `${secPath}.styleOverrides`,
          message: `Section "${sec.sectionId}" text contrast ratio ${ratio.toFixed(2)}:1 (${resolvedFg} on ${resolvedBg}) is below WCAG AA 4.5:1.`,
        })
      }
    }
    if (sec.styleOverrides?.surface && resolvedFg && resolvedSurface) {
      const ratio = contrastRatio(resolvedFg, resolvedSurface)
      if (ratio < 4.5) {
        issues.push({
          severity: 'error',
          code: 'insufficient_contrast',
          nodeIds: [sec.sectionId],
          path: `${secPath}.styleOverrides.surface`,
          message: `Section "${sec.sectionId}" surface contrast ratio ${ratio.toFixed(2)}:1 (${resolvedFg} on ${resolvedSurface}) is below WCAG AA 4.5:1.`,
        })
      }
    }
    if (sec.styleOverrides && resolvedAccentFg && resolvedAccent) {
      const ratio = contrastRatio(resolvedAccentFg, resolvedAccent)
      if (ratio < 4.5) {
        issues.push({
          severity: 'error',
          code: 'insufficient_accent_contrast',
          nodeIds: [sec.sectionId],
          path: `${secPath}.styleOverrides`,
          message: `Section "${sec.sectionId}" accent contrast ratio ${ratio.toFixed(2)}:1 (${resolvedAccentFg} on ${resolvedAccent}) is below WCAG AA 4.5:1.`,
        })
      }
    }

    if (sec.props.headingLevel === 1 || sec.props.headingTag === 'h1') {
      h1Sources.push(sec.sectionId)
    }

    if (sec.variants) {
      const seenVariantShowIf = new Set<string>()
      for (let vi = 0; vi < sec.variants.length; vi += 1) {
        const variant = sec.variants[vi]!
        const vPath = `${secPath}.variants[${vi}]`
        if (sec.showIf && variant.showIf && predicatesContradict(sec.showIf, variant.showIf)) {
          issues.push({
            severity: 'error',
            code: 'contradicting_show_if',
            nodeIds: [sec.sectionId, variant.variantKey],
            path: `${vPath}.showIf`,
            message: `Variant "${variant.variantKey}" showIf contradicts parent section "${sec.sectionId}".`,
          })
        }
        if (variant.showIf) {
          const sig = canonicalJsonStringify(variant.showIf)
          if (seenVariantShowIf.has(sig)) {
            issues.push({
              severity: 'error',
              code: 'shadowed_variant',
              nodeIds: [sec.sectionId, variant.variantKey],
              path: `${vPath}.showIf`,
              message: `Variant "${variant.variantKey}" is shadowed by an earlier identical showIf predicate.`,
            })
          } else {
            seenVariantShowIf.add(sig)
          }
        }
        inspectPropsAccessibilityAndUrls(
          variant.propsPatch,
          `${vPath}.propsPatch`,
          [sec.sectionId, variant.variantKey],
          issues
        )
      }
    }

    inspectPropsAccessibilityAndUrls(sec.props, `${secPath}.props`, [sec.sectionId], issues)

    for (let bi = 0; bi < (sec.blocks ?? []).length; bi += 1) {
      const blk = sec.blocks![bi]!
      const blkPath = `${secPath}.blocks[${bi}]`
      lintLockSanity(blk.lock, blk.blockId, `${blkPath}.lock`, issues, sec.lock)

      const blkDepth = measureDepth(blk.props, 1)
      if (blkDepth > maxDepth) {
        issues.push({
          severity: 'error',
          code: 'max_depth_exceeded',
          nodeIds: [sec.sectionId, blk.blockId],
          path: `${blkPath}.props`,
          message: `Block "${blk.blockId}" nesting depth ${blkDepth} exceeds maxDepth (${maxDepth}).`,
        })
      }

      if (sec.showIf && blk.showIf && predicatesContradict(sec.showIf, blk.showIf)) {
        issues.push({
          severity: 'error',
          code: 'contradicting_show_if',
          nodeIds: [sec.sectionId, blk.blockId],
          path: `${blkPath}.showIf`,
          message: `Block "${blk.blockId}" showIf contradicts parent section "${sec.sectionId}".`,
        })
      }
      if (sec.showOn && blk.showOn && sec.showOn !== 'all' && blk.showOn !== 'all' && sec.showOn !== blk.showOn) {
        issues.push({
          severity: 'error',
          code: 'contradicting_show_on',
          nodeIds: [sec.sectionId, blk.blockId],
          path: `${blkPath}.showOn`,
          message: `Block "${blk.blockId}" showOn="${blk.showOn}" contradicts parent section showOn="${sec.showOn}".`,
        })
      }

      // Evaluate effective reconciled block(s) once so prop fixes reflect immediately and H1 is never double-counted.
      const effectiveVBlocks = pageAstToVBlocks({
        ...validDoc,
        sections: [{ ...sec, blocks: [blk] }],
      })

      let countedBlockH1 = false
      if (blk.props.headingLevel === 1 || blk.props.headingTag === 'h1') {
        h1Sources.push(blk.blockId)
        countedBlockH1 = true
      }

      for (let mi = 0; mi < effectiveVBlocks.length; mi += 1) {
        const vb = effectiveVBlocks[mi]!
        if (!countedBlockH1 && vb.kind === 'heading' && vb.level === 1) {
          h1Sources.push(blk.blockId)
          countedBlockH1 = true
        }
        if (vb.kind === 'image') {
          if (vb.src.trim().length > 0 && !isSafeEditorialUrl(vb.src)) {
            issues.push({
              severity: 'error',
              code: 'unsafe_url',
              nodeIds: [sec.sectionId, blk.blockId],
              path: `${blkPath}.mdxBody[${mi}].src`,
              message: `Unsafe image src URL "${vb.src}" on block "${blk.blockId}".`,
            })
          }
          if (typeof vb.href === 'string' && vb.href.trim().length > 0 && !isSafeEditorialUrl(vb.href)) {
            issues.push({
              severity: 'error',
              code: 'unsafe_url',
              nodeIds: [sec.sectionId, blk.blockId],
              path: `${blkPath}.mdxBody[${mi}].href`,
              message: `Unsafe image href URL "${vb.href}" on block "${blk.blockId}".`,
            })
          }
          if (vb.alt.trim().length === 0) {
            issues.push({
              severity: 'error',
              code: 'missing_image_alt',
              nodeIds: [sec.sectionId, blk.blockId],
              path: `${blkPath}.mdxBody[${mi}].alt`,
              message: `Image block "${blk.blockId}" must include non-empty alt text.`,
            })
          }
        }
        if (vb.kind === 'figure') {
          if (vb.src.trim().length > 0 && !isSafeEditorialUrl(vb.src)) {
            issues.push({
              severity: 'error',
              code: 'unsafe_url',
              nodeIds: [sec.sectionId, blk.blockId],
              path: `${blkPath}.mdxBody[${mi}].src`,
              message: `Unsafe figure src URL "${vb.src}" on block "${blk.blockId}".`,
            })
          }
          if (vb.alt.trim().length === 0) {
            issues.push({
              severity: 'error',
              code: 'missing_image_alt',
              nodeIds: [sec.sectionId, blk.blockId],
              path: `${blkPath}.mdxBody[${mi}].alt`,
              message: `Figure block "${blk.blockId}" must include non-empty alt text.`,
            })
          }
        }
        if (vb.kind === 'video' && vb.url.trim().length > 0 && !isSafePublicHttpsUrl(vb.url)) {
          issues.push({
            severity: 'error',
            code: 'unsafe_url',
            nodeIds: [sec.sectionId, blk.blockId],
            path: `${blkPath}.props.url`,
            message: `Video URL on block "${blk.blockId}" must be a public https:// URL.`,
          })
        }
        if (
          vb.kind === 'heading' ||
          vb.kind === 'paragraph' ||
          vb.kind === 'bulletItem' ||
          vb.kind === 'numberedItem' ||
          vb.kind === 'quote' ||
          vb.kind === 'callout' ||
          vb.kind === 'pullquote'
        ) {
          for (let ii = 0; ii < vb.inline.length; ii += 1) {
            const href = vb.inline[ii]?.href
            if (typeof href === 'string' && href.trim().length > 0 && !isSafeEditorialUrl(href)) {
              issues.push({
                severity: 'error',
                code: 'unsafe_url',
                nodeIds: [sec.sectionId, blk.blockId],
                path: `${blkPath}.mdxBody[${mi}].inline[${ii}].href`,
                message: `Unsafe inline link href "${href}" on block "${blk.blockId}".`,
              })
            }
          }
        }
      }

      inspectPropsAccessibilityAndUrls(
        blk.props,
        `${blkPath}.props`,
        [sec.sectionId, blk.blockId],
        issues
      )
    }
  }

  // Walk the final parsed mdast + MDX JSX tree so obfuscated entities (e.g. javascript&colon;),
  // raw MDX blocks, and JSX container children (TLDRBox, FAQ, etc.) cannot bypass URL, alt, or H1 lint.
  const mdxSemantics = inspectMdxSemantics(mdxPreview)
  const existingUnsafeUrls = new Set(
    issues.filter((i) => i.code === 'unsafe_url').map((i) => i.message)
  )
  for (const finding of mdxSemantics.urls) {
    const trimmed = finding.url.trim()
    if (trimmed.length === 0) continue
    const isVideo = finding.component === 'VideoEmbed' && finding.attr === 'url'
    const isSafe = isVideo ? isSafePublicHttpsUrl(trimmed) : isSafeEditorialUrl(trimmed)
    if (!isSafe) {
      const alreadyReported = [...existingUnsafeUrls].some((msg) => msg.includes(`"${trimmed}"`))
      if (!alreadyReported) {
        const msg = isVideo
          ? `Rendered MDX VideoEmbed URL "${trimmed}" must be a public https:// URL.`
          : `Unsafe URL "${trimmed}" detected in rendered MDX (${finding.component ?? finding.kind}).`
        existingUnsafeUrls.add(msg)
        issues.push({
          severity: 'error',
          code: 'unsafe_url',
          nodeIds: [],
          path: 'mdxPreview',
          message: msg,
        })
      }
    }
  }
  const hasMissingAltIssue = issues.some((i) => i.code === 'missing_image_alt')
  if (!hasMissingAltIssue && mdxSemantics.missingAlts.length > 0) {
    for (const missing of mdxSemantics.missingAlts) {
      issues.push({
        severity: 'error',
        code: 'missing_image_alt',
        nodeIds: [],
        path: 'mdxPreview',
        message: `Rendered MDX ${missing.component ?? 'image'} is missing non-empty alt text.`,
      })
    }
  }

  const totalH1Count = Math.max(h1Sources.length, mdxSemantics.h1Count)
  if (totalH1Count > 1) {
    issues.push({
      severity: 'error',
      code: 'multiple_h1_headings',
      nodeIds: h1Sources,
      path: 'page.sections',
      message: `Page contains ${totalH1Count} <h1> headings (${h1Sources.join(', ') || 'mdxPreview'}); only one <h1> is allowed per page.`,
    })
  }

  scanEditorialSecurityThreats(validDoc, mdxPreview, issues, options.flagEmailsAsPii === true)

  return {
    ok: issues.every((i) => i.severity !== 'error'),
    issues,
    stats: {
      sectionCount: validDoc.sections.length,
      blockCount: vblocks.length,
      h1Count: totalH1Count,
    },
    mdxValidation,
    mdxPreview,
  }
}

// ---------------------------------------------------------------------------
// Embedded Live SKILL.md Guides (Replo-style progressive disclosure)
// ---------------------------------------------------------------------------

export const CMS_LIVE_SKILLS: readonly CmsSkillDocument[] = [
  {
    name: 'archway-content-block-ast',
    description:
      'Surgical editorial Block AST workflow (archway-page-block/1, archway-ast-patch/1, lock policies, and dry-run validation).',
    content: [
      '---',
      'name: archway-content-block-ast',
      'description: "Surgical editorial Block AST workflow for Archway Content MCP tools."',
      '---',
      '',
      '# Archway Content Block AST Workflow',
      '',
      'Use surgical `archway-ast-patch/1` edits instead of rewriting full MDX bodies blindly.',
      '',
      '## Recommended Tool Sequence',
      '',
      '1. Call `cms_manifest_get` to inspect supported editorial component types (`archway.mdx_*@1`), allowed slots, variants, and Brand Kit tokens.',
      '2. Call `cms_get_document` or `cms_parse_mdx_blocks` to inspect the existing MDX body and modeled `VBlock[]` blocks.',
      '3. Call `cms_document_patch_dry_run` with either `{ type, slug, patch }`, `{ mdx, patch }`, or `{ pageAst, patch }` to test surgical edits in memory with zero disk writes.',
      '4. Fix every error in `issues` (lock violations, CAS revision conflicts, WCAG 4.5:1 contrast, single `<h1>`, image `alt`, safe URLs, secret/PII scans, and `mdxValidation`).',
      '5. Propose the resulting `mdxPreview` via `cms_update_draft` or `cms_create_draft` to produce a human-reviewed Decision Card.',
      '',
      '## Lock Policy Rules',
      '',
      '- `unlocked`: all patch operations allowed.',
      '- `style_locked`: copy and structural props allowed; `variant`, `styleOverrides`, and `swap_component` blocked.',
      '- `copy_only`: only `editableProps` allowlist mutations allowed; deletes, moves, swaps, and structural edits blocked.',
      '- `locked`: all mutations on the node and its child blocks are blocked.',
      '',
    ].join('\n'),
  },
  {
    name: 'archway-content-mdx-authoring',
    description:
      'Lossless MDX authoring rules, modeled components (Callout, PullQuote, Figure, VideoEmbed), rawMdx preservation, and editorial lint checks.',
    content: [
      '---',
      'name: archway-content-mdx-authoring',
      'description: "Lossless MDX authoring rules and component vocabulary for Archway Content."',
      '---',
      '',
      '# Archway Content MDX Authoring',
      '',
      '## Modeled vs Raw MDX Blocks',
      '',
      '- Modeled components (`Callout`, `PullQuote`, `Figure`, `VideoEmbed`) project cleanly to versioned `archway.mdx_*@1` blocks with editable props.',
      '- Standard Markdown nodes (`heading`, `paragraph`, `bulletItem`, `numberedItem`, `quote`, `code`, `image`, `divider`) round-trip losslessly with inline bold/italic/code/link spans preserved via `mdxBody`.',
      '- Unknown JSX components (`TLDRBox`, `NumberedSteps`, `FAQ`, `QuickAnswer`, `PolicySummary`, `Diagnostic`), GFM tables, expressions, and loose lists remain byte-exact inside `archway.mdx_raw@1`.',
      '',
      '## Editorial Quality Gates',
      '',
      '- Keep at most one `<h1>` heading per document.',
      '- Supply non-empty `alt` text for every `image`, `Figure`, and frontmatter `hero`.',
      '- Use only safe relative paths (`/docs/...`, `#anchor`) or public `https://` URLs; never embed `javascript:`, `http://`, localhost, or credentials.',
      '- Maintain WCAG AA contrast (>= 4.5:1) when overriding theme or section colors.',
      '- Run `cms_lint_draft` or `cms_document_patch_dry_run` before proposing any draft.',
      '',
    ].join('\n'),
  },
  {
    name: 'archway-content-write-safety',
    description:
      'Draft-only two-key Decision Card write safety rules for cms_create_draft, cms_update_draft, and cms_config_apply.',
    content: [
      '---',
      'name: archway-content-write-safety',
      'description: "Draft-only two-key Decision Card write safety boundaries."',
      '---',
      '',
      '# Write Safety and Decision Cards',
      '',
      '- Read-only tools (`cms_manifest_get`, `cms_skills_get`, `cms_document_patch_dry_run`, `cms_lint_draft`, `cms_get_document`) never write to disk or GitHub.',
      '- Draft write tools (`cms_create_draft`, `cms_update_draft`) ALWAYS force `draft: true`, refuse already-published documents, and require BOTH `confirm: true` AND `CMS_MCP_ALLOW_WRITES=1` after human approval of the Decision Card.',
      '- Config writes (`cms_config_apply`) default to `dry_run: true` and require `dry_run: false`, `confirm: true`, `CMS_MCP_ALLOW_WRITES=1`, matching `expected_revision`, and matching `plan_hash`.',
      '- Never embed raw secrets, tokens, private keys, or PII in MDX or config files.',
      '',
    ].join('\n'),
  },
]

const SKILL_BY_NAME: ReadonlyMap<string, CmsSkillDocument> = new Map(
  CMS_LIVE_SKILLS.map((s) => [s.name, s])
)

export function getCmsSkills(name?: string): CmsSkillsResult {
  if (name === undefined) {
    return {
      ok: true,
      mode: 'list',
      skills: CMS_LIVE_SKILLS.map((s) => ({ name: s.name, description: s.description })),
    }
  }
  const found = SKILL_BY_NAME.get(name)
  if (!found) {
    return {
      ok: false,
      error: 'skill_not_found',
      message: `Skill "${name}" was not found.`,
      availableSkills: CMS_LIVE_SKILLS.map((s) => s.name),
    }
  }
  return {
    ok: true,
    mode: 'get',
    skill: found,
  }
}
