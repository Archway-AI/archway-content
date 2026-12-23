// Canonical Archway Estate Config-as-Code v1 engine for Archway Content (`archway.content.config.v1`).
// Zero extra runtime dependencies: uses only Node.js built-ins and `@archwayai/cms-core`.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import {
  closeSync,
  constants as fsConstants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import {
  BUILTIN_CONTENT_TYPES,
  RESERVED_STUDIO_ROUTE_NAMES,
  validateContentTypes,
  type ContentTypeDescriptor,
} from '@archwayai/cms-core/content-types'
import { CONTENT_TYPE_NAME_MAX, CONTENT_TYPE_NAME_RE } from '@archwayai/cms-core/content-id'

export const CONTENT_CONFIG_SCHEMA_ID = 'archway.content.config.v1' as const
export const CONTENT_CONFIG_SCHEMA_VERSION = '1' as const
export const CONTENT_CONFIG_SCHEMA_URI =
  'https://schemas.archwayai.com/config/archway.content.config.v1.json' as const
export const CONTENT_CONFIG_REVISION_PREFIX = 'cfg_' as const
export const DEFAULT_CONTENT_CONFIG_REL_PATH = '.archway/content.config.json' as const
export const DEFAULT_CONTENT_RECEIPTS_REL_PATH = '.archway/config-apply-receipts.json' as const
export const CONTENT_RECEIPTS_SCHEMA_ID = 'archway.content.config-receipts.v1' as const

export const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/
export const PLAN_HASH_PATTERN = /^sha256:[0-9a-f]{64}$/
export const REVISION_PATTERN = /^cfg_[0-9a-f]{16}$/

export const CANONICAL_DEFAULT_MAX_DEPTH = 64
export const CANONICAL_DEFAULT_MAX_VALUES = 100_000
export const CANONICAL_DEFAULT_MAX_BYTES = 16 * 1024 * 1024

export const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

export const SECRET_REF_SCHEMES = [
  'env',
  'custody',
  'connect',
  'vault',
  'kms',
  'aws-sm',
  'doppler',
] as const

export type SecretRefScheme = (typeof SECRET_REF_SCHEMES)[number]

export interface SecretRef {
  readonly $secretRef: string
}

export const ENV_PLACEHOLDER_PATTERN = /^\$\{[A-Z_][A-Z0-9_]{0,127}\}$/
const AUTH_HEADER_PLACEHOLDER_PATTERN = /^(?:(?:Bearer|Basic)\s+)?\$\{[A-Z_][A-Z0-9_]{0,127}\}$/
const SECRET_REF_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_./:-]{0,127}$/
const ENGLISH_OR_CAMEL_WORD_PATTERN = /^[A-Z]?[a-z]+(?:[A-Z][a-z]+)*$/
const BASE64_TOKEN_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/
const AUTH_HEADER_SCHEME_PATTERN =
  /(?:^|[\s=:'"`(,[{])authorization\s*[:=]\s*(?:bearer|basic)\s+(\$\{[A-Z_][A-Z0-9_]{0,127}\}|[^\s'"`,)\]}]{8,})/gi
const BEARER_TOKEN_PATTERN =
  /(?:^|[\s=:'"`(,[{])bearer\s+(\$\{[A-Z_][A-Z0-9_]{0,127}\}|[^\s'"`,)\]}]{8,})/gi
const BASIC_TOKEN_PATTERN =
  /(?:^|[\s=:'"`(,[{])basic\s+(\$\{[A-Z_][A-Z0-9_]{0,127}\}|[^\s'"`,)\]}]{8,})/gi
const EMBEDDED_URI_PATTERN =
  /\b[a-z][a-z0-9+.-]*:\/\/(?:\$\{[A-Z_][A-Z0-9_]{0,127}\}|\{[A-Za-z0-9_.-]{1,128}\}|[^\s'"`,)\]}])+/gi
const URL_EMBEDDED_CREDENTIALS_PATTERN =
  /\b[a-z][a-z0-9+.-]*:\/\/(?:[^/\s:@]*:[^/\s@]+|[^/\s:@]+:[^/\s@]*)@[^\s/]+/gi
const URL_PLACEHOLDER_CREDENTIALS_PATTERN =
  /^[a-z][a-z0-9+.-]*:\/\/(?:[^/\s:@]*|\$\{[A-Z_][A-Z0-9_]{0,127}\}):\$\{[A-Z_][A-Z0-9_]{0,127}\}@[^\s/]+$/i

const SECRET_QUERY_OR_FRAGMENT_KEYS: ReadonlySet<string> = new Set([
  'apikey',
  'apitoken',
  'token',
  'accesstoken',
  'refreshtoken',
  'secret',
  'clientsecret',
  'password',
  'passwd',
  'passphrase',
  'auth',
  'authorization',
  'key',
  'signature',
  'sig',
  'bearer',
  'jwt',
])

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PORTABLE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const GITHUB_REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/
const UNSAFE_CSS_PATTERN =
  /[;{}<>\\]|\/\*|\*\/|\burl\s*\(|\bexpression\s*\(|\b@import\b|\bjavascript:/i
const SAFE_COLOR_PATTERN =
  /^(?:#[0-9a-fA-F]{3,8}|(?:oklch|oklab|hsl|hsla|rgb|rgba)\([0-9a-zA-Z.%/, +-]{1,80}\))$/
const SAFE_FONT_PATTERN = /^[A-Za-z0-9 ,'"-]{1,120}$/
const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:/

export const DS_THEME_PRESETS = [
  'neutral',
  'archway',
  'paper',
  'ink',
  'mono',
  'plat',
  'press',
  'console',
  'custom',
] as const
export type ContentThemePreset = (typeof DS_THEME_PRESETS)[number]

export const SURFACE_MODES = ['light', 'dark', 'system'] as const
export type ContentSurfaceMode = (typeof SURFACE_MODES)[number]

export const BLOB_PROVIDERS = ['vercel-blob', 's3', 'gcs', 'static'] as const
export type ContentBlobProvider = (typeof BLOB_PROVIDERS)[number]

export const SEARCH_ENGINES = ['static', 'pagefind', 'algolia', 'meilisearch'] as const
export type ContentSearchEngine = (typeof SEARCH_ENGINES)[number]

export const CONTENT_CONFIG_CAPABILITIES = {
  json_files: 'supported',
  cli: 'supported',
  mcp: 'supported',
  http_api: 'not_applicable_stateless_toolkit',
  db_multi_tenant: 'not_applicable_stateless_toolkit',
  external_host_sync: 'explicit_out_of_band_only',
} as const

export type JsonPrimitive = string | number | boolean | null
export type JsonArray = JsonValue[]
export type JsonObject = { [key: string]: JsonValue }
export type JsonValue = JsonPrimitive | JsonArray | JsonObject

export interface ContentTypeSurfacesConfig {
  readonly sitemap: boolean
  readonly llms: boolean
  readonly rss: boolean
  readonly nav: boolean
}

export interface ContentTypeStudioConfig {
  readonly icon?: string
  readonly navLabel?: string
  readonly groupBy?: string
  readonly createBlocked?: string
}

export interface ContentTypeConfigEntry {
  readonly id: string
  readonly label: string
  readonly dir: string
  readonly pattern?: string
  readonly routeBase: string
  readonly base: 'article' | 'page'
  readonly surfaces: ContentTypeSurfacesConfig
  readonly visibility: 'public'
  readonly studio?: ContentTypeStudioConfig
}

export interface TaxonomyCategoryEntry {
  readonly slug: string
  readonly name: string
  readonly description: string
}

export interface TaxonomyTagEntry {
  readonly slug: string
  readonly label: string
  readonly description?: string
}

export interface TaxonomyHubEntry {
  readonly slug: string
  readonly title: string
  readonly description?: string
  readonly collection?: string
  readonly featured_slugs?: readonly string[]
}

export interface ContentTaxonomyConfig {
  readonly categories?: readonly TaxonomyCategoryEntry[]
  readonly tags?: readonly TaxonomyTagEntry[]
  readonly hubs?: readonly TaxonomyHubEntry[]
}

export interface ContentSiteSurfacesConfig {
  readonly llms_txt?: {
    readonly enabled: boolean
    readonly path?: string
    readonly include_full?: boolean
    readonly twin_prefix?: string
  }
  readonly sitemap?: {
    readonly enabled: boolean
    readonly path?: string
  }
  readonly rss?: {
    readonly enabled: boolean
    readonly path?: string
  }
  readonly docs_nav?: {
    readonly enabled: boolean
    readonly default_group_by?: string
    readonly group_order?: 'first-seen' | 'min-order'
  }
}

export interface ContentSiteConfig {
  readonly name: string
  readonly description?: string
  readonly base_url: string
  readonly content_root?: string
  readonly surfaces?: ContentSiteSurfacesConfig
}

export interface ContentThemeConfig {
  readonly preset: ContentThemePreset
  readonly accent?: string
  readonly font_display?: string
  readonly font_body?: string
  readonly font_mono?: string
  readonly surface_mode?: ContentSurfaceMode
}

export interface ContentGitHubProviderConfig {
  readonly enabled: boolean
  readonly repo: string
  readonly branch: string
  readonly deploy_branch?: string
  readonly base_path?: string
  readonly mode?: 'direct' | 'pull-request'
  readonly api_base_url?: string
  readonly token_ref?: SecretRef | null
  readonly app?: {
    readonly app_id_ref?: SecretRef
    readonly installation_id_ref?: SecretRef
    readonly private_key_ref: SecretRef
  } | null
}

export interface ContentBlobProviderConfig {
  readonly enabled: boolean
  readonly provider: ContentBlobProvider
  readonly prefix?: string
  readonly token_ref?: SecretRef | null
}

export interface ContentSearchProviderConfig {
  readonly enabled: boolean
  readonly engine: ContentSearchEngine
  readonly endpoint_url?: string
  readonly index_name?: string
  readonly api_key_ref?: SecretRef | null
}

export interface ContentProvidersConfig {
  readonly github?: ContentGitHubProviderConfig
  readonly blob?: ContentBlobProviderConfig
  readonly search?: ContentSearchProviderConfig
}

export interface ContentSurfacesDeclaration {
  readonly http_api: 'not_applicable_stateless_toolkit'
  readonly db_multi_tenant?: 'not_applicable_stateless_toolkit'
  readonly json_files?: 'supported'
  readonly cli?: 'supported'
  readonly mcp?: 'supported'
}

export interface ContentConfigResources {
  readonly content_types?: readonly ContentTypeConfigEntry[]
  readonly taxonomy?: ContentTaxonomyConfig
  readonly site?: ContentSiteConfig
  readonly theme?: ContentThemeConfig
  readonly providers?: ContentProvidersConfig
  readonly surfaces?: ContentSurfacesDeclaration
}

export interface ContentConfigEnvelope {
  readonly schema: typeof CONTENT_CONFIG_SCHEMA_ID
  readonly schema_version: typeof CONTENT_CONFIG_SCHEMA_VERSION
  readonly content_sha256: string
  readonly resources: ContentConfigResources
}

export type ContentConfigErrorCode =
  | 'INVALID_CONFIG'
  | 'UNKNOWN_KEY'
  | 'FORBIDDEN_KEY'
  | 'RAW_SECRET_DETECTED'
  | 'INVALID_SECRET_REF'
  | 'UNSAFE_URL'
  | 'PORTABLE_KEY_REQUIRED'
  | 'DUPLICATE_KEY'
  | 'HASH_MISMATCH'
  | 'INVALID_PRECONDITION'
  | 'PRECONDITION_REQUIRED'
  | 'REVISION_CONFLICT'
  | 'PLAN_HASH_CONFLICT'
  | 'IDEMPOTENCY_CONFLICT'
  | 'SYMLINK_FORBIDDEN'
  | 'PATH_TRAVERSAL_FORBIDDEN'
  | 'UNSUPPORTED_FILE_TYPE'
  | 'FILE_NOT_FOUND'
  | 'CANONICAL_JSON_ERROR'

export interface ContentConfigIssue {
  readonly code: ContentConfigErrorCode | string
  readonly path: string
  readonly message: string
}

export class ContentConfigError extends Error {
  readonly code: ContentConfigErrorCode
  readonly path?: string
  readonly details?: unknown

  constructor(code: ContentConfigErrorCode, message: string, path?: string, details?: unknown) {
    super(message)
    this.name = 'ContentConfigError'
    this.code = code
    this.path = path
    this.details = details
  }
}

export type CanonicalJsonErrorCode =
  | 'FORBIDDEN_KEY'
  | 'CIRCULAR_REFERENCE'
  | 'MAX_DEPTH_EXCEEDED'
  | 'MAX_VALUES_EXCEEDED'
  | 'MAX_BYTES_EXCEEDED'
  | 'UNREPRESENTABLE_VALUE'

export class CanonicalJsonError extends Error {
  readonly code: CanonicalJsonErrorCode
  readonly path: string

  constructor(code: CanonicalJsonErrorCode, path: string, message: string) {
    super(message)
    this.name = 'CanonicalJsonError'
    this.code = code
    this.path = path
  }
}

export interface CanonicalJsonOptions {
  readonly maxDepth?: number
  readonly maxValues?: number
  readonly maxBytes?: number
}

interface CanonicalLimits {
  readonly maxDepth: number
  readonly maxValues: number
  readonly maxBytes: number
}

interface CanonicalBudget {
  values: number
  bytes: number
}

export function compareCodePoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true
    }
  }
  return false
}

export function hasWhitespaceOrControlChar(value: string): boolean {
  return /\s/.test(value) || hasControlChar(value)
}

export function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : -1
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1
        continue
      }
      return true
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

export function constantTimeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.byteLength !== bufB.byteLength) return false
  return timingSafeEqual(bufA, bufB)
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex')
}

export function formatContentConfigRevision(contentSha256: string): string {
  if (typeof contentSha256 !== 'string' || !SHA256_HEX_PATTERN.test(contentSha256)) {
    throw new RangeError('contentSha256 must be a 64-character lowercase hex SHA-256 digest.')
  }
  return `${CONTENT_CONFIG_REVISION_PREFIX}${contentSha256.slice(0, 16)}`
}

function resolveCanonicalLimits(options: CanonicalJsonOptions): CanonicalLimits {
  const check = (val: number | undefined, fallback: number, name: string): number => {
    if (val === undefined) return fallback
    if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 1) {
      throw new RangeError(`${name} must be a positive safe integer.`)
    }
    return val
  }
  return {
    maxDepth: check(options.maxDepth, CANONICAL_DEFAULT_MAX_DEPTH, 'maxDepth'),
    maxValues: check(options.maxValues, CANONICAL_DEFAULT_MAX_VALUES, 'maxValues'),
    maxBytes: check(options.maxBytes, CANONICAL_DEFAULT_MAX_BYTES, 'maxBytes'),
  }
}

function spendValues(budget: CanonicalBudget, limits: CanonicalLimits, path: string): void {
  budget.values += 1
  if (budget.values > limits.maxValues) {
    throw new CanonicalJsonError(
      'MAX_VALUES_EXCEEDED',
      path || '$',
      `Canonical JSON value count exceeds limit (${limits.maxValues}).`
    )
  }
}

function spendBytes(
  budget: CanonicalBudget,
  limits: CanonicalLimits,
  text: string,
  path: string
): string {
  budget.bytes += Buffer.byteLength(text, 'utf8')
  if (budget.bytes > limits.maxBytes) {
    throw new CanonicalJsonError(
      'MAX_BYTES_EXCEEDED',
      path || '$',
      `Canonical JSON byte size exceeds limit (${limits.maxBytes}).`
    )
  }
  return text
}

function validateArrayShape(value: unknown[], path: string): void {
  if (
    Object.getPrototypeOf(value) !== Array.prototype ||
    Object.getOwnPropertySymbols(value).length > 0
  ) {
    throw new CanonicalJsonError(
      'UNREPRESENTABLE_VALUE',
      path || '$',
      'Arrays with custom prototypes or symbol properties cannot be canonicalized.'
    )
  }
  const ownNames = Object.getOwnPropertyNames(value)
  for (const name of ownNames) {
    if (FORBIDDEN_OBJECT_KEYS.has(name)) {
      const badPath = path ? `${path}.${name}` : name
      throw new CanonicalJsonError(
        'FORBIDDEN_KEY',
        badPath,
        `Forbidden prototype-pollution key "${name}" on array at ${badPath}.`
      )
    }
  }
  if (ownNames.length !== value.length + 1) {
    throw new CanonicalJsonError(
      'UNREPRESENTABLE_VALUE',
      path || '$',
      'Sparse arrays or arrays with extra own properties cannot be canonicalized.'
    )
  }
}

function validateObjectEntries(
  value: Record<string, unknown>,
  path: string
): ReadonlyArray<readonly [key: string, val: unknown]> {
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new CanonicalJsonError(
      'UNREPRESENTABLE_VALUE',
      path || '$',
      'Objects with symbol properties cannot be canonicalized.'
    )
  }
  const ownNames = Object.getOwnPropertyNames(value).toSorted(compareCodePoints)
  const entries: Array<readonly [string, unknown]> = []
  for (const key of ownNames) {
    const nextPath = path ? `${path}.${key}` : key
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      throw new CanonicalJsonError(
        'FORBIDDEN_KEY',
        nextPath,
        `Forbidden prototype-pollution key "${key}" at ${nextPath}.`
      )
    }
    if (hasLoneSurrogate(key)) {
      throw new CanonicalJsonError(
        'UNREPRESENTABLE_VALUE',
        nextPath,
        `Object key at ${nextPath} contains a lone UTF-16 surrogate.`
      )
    }
    const desc = Object.getOwnPropertyDescriptor(value, key)
    if (!desc || !desc.enumerable || desc.get !== undefined || desc.set !== undefined) {
      throw new CanonicalJsonError(
        'UNREPRESENTABLE_VALUE',
        nextPath,
        `Non-enumerable or accessor property "${key}" at ${nextPath} cannot be canonicalized.`
      )
    }
    entries.push([key, desc.value])
  }
  return entries
}

export function canonicalizeJsonValue(
  value: unknown,
  options: CanonicalJsonOptions = {}
): JsonValue {
  const limits = resolveCanonicalLimits(options)
  const budget: CanonicalBudget = { values: 0, bytes: 0 }
  const ancestors = new Set<object>()

  const walk = (node: unknown, path: string, depth: number): JsonValue => {
    spendValues(budget, limits, path)
    if (node === null) {
      spendBytes(budget, limits, 'null', path)
      return null
    }
    switch (typeof node) {
      case 'boolean':
        spendBytes(budget, limits, node ? 'true' : 'false', path)
        return node
      case 'string':
        if (hasLoneSurrogate(node)) {
          throw new CanonicalJsonError(
            'UNREPRESENTABLE_VALUE',
            path || '$',
            `String at ${path || '$'} contains a lone UTF-16 surrogate.`
          )
        }
        spendBytes(budget, limits, JSON.stringify(node), path)
        return node
      case 'number': {
        if (!Number.isFinite(node)) {
          throw new CanonicalJsonError(
            'UNREPRESENTABLE_VALUE',
            path || '$',
            `Non-finite number at ${path || '$'} cannot be represented in canonical JSON.`
          )
        }
        const normalized = Object.is(node, -0) ? 0 : node
        spendBytes(budget, limits, String(normalized), path)
        return normalized
      }
      case 'object':
        break
      default:
        throw new CanonicalJsonError(
          'UNREPRESENTABLE_VALUE',
          path || '$',
          `Value of type "${typeof node}" at ${path || '$'} cannot be represented in canonical JSON.`
        )
    }

    const nextDepth = depth + 1
    if (nextDepth > limits.maxDepth) {
      throw new CanonicalJsonError(
        'MAX_DEPTH_EXCEEDED',
        path || '$',
        `Nesting depth exceeds limit (${limits.maxDepth}) at ${path || '$'}.`
      )
    }
    if (ancestors.has(node)) {
      throw new CanonicalJsonError(
        'CIRCULAR_REFERENCE',
        path || '$',
        `Circular reference detected at ${path || '$'}.`
      )
    }

    ancestors.add(node)
    try {
      if (Array.isArray(node)) {
        validateArrayShape(node, path)
        spendBytes(budget, limits, '[]', path)
        const out: JsonValue[] = []
        for (let i = 0; i < node.length; i += 1) {
          if (i > 0) spendBytes(budget, limits, ',', path)
          const itemPath = path ? `${path}[${i}]` : `[${i}]`
          const desc = Object.getOwnPropertyDescriptor(node, i)
          if (!desc || !desc.enumerable || desc.get !== undefined || desc.set !== undefined) {
            throw new CanonicalJsonError(
              'UNREPRESENTABLE_VALUE',
              itemPath,
              `Sparse hole or accessor at ${itemPath} cannot be canonicalized.`
            )
          }
          out.push(walk(desc.value, itemPath, nextDepth))
        }
        return out
      }
      if (!isPlainObject(node)) {
        throw new CanonicalJsonError(
          'UNREPRESENTABLE_VALUE',
          path || '$',
          `Non-plain object at ${path || '$'} cannot be canonicalized.`
        )
      }
      const entries = validateObjectEntries(node, path)
      spendBytes(budget, limits, '{}', path)
      const out: JsonObject = {}
      let emitted = 0
      for (const [key, child] of entries) {
        if (child === undefined) continue
        if (emitted > 0) spendBytes(budget, limits, ',', path)
        const childPath = path ? `${path}.${key}` : key
        spendBytes(budget, limits, `${JSON.stringify(key)}:`, childPath)
        Object.defineProperty(out, key, {
          value: walk(child, childPath, nextDepth),
          enumerable: true,
          writable: true,
          configurable: true,
        })
        emitted += 1
      }
      return out
    } finally {
      ancestors.delete(node)
    }
  }

  return walk(value, '', 0)
}

export function canonicalJsonStringify(value: unknown, options: CanonicalJsonOptions = {}): string {
  const limits = resolveCanonicalLimits(options)
  const budget: CanonicalBudget = { values: 0, bytes: 0 }
  const ancestors = new Set<object>()

  const walk = (node: unknown, path: string, depth: number): string => {
    spendValues(budget, limits, path)
    if (node === null) return spendBytes(budget, limits, 'null', path)
    switch (typeof node) {
      case 'boolean':
        return spendBytes(budget, limits, node ? 'true' : 'false', path)
      case 'string':
        if (hasLoneSurrogate(node)) {
          throw new CanonicalJsonError(
            'UNREPRESENTABLE_VALUE',
            path || '$',
            `String at ${path || '$'} contains a lone UTF-16 surrogate.`
          )
        }
        return spendBytes(budget, limits, JSON.stringify(node), path)
      case 'number':
        if (!Number.isFinite(node)) {
          throw new CanonicalJsonError(
            'UNREPRESENTABLE_VALUE',
            path || '$',
            `Non-finite number at ${path || '$'} cannot be represented in canonical JSON.`
          )
        }
        return spendBytes(budget, limits, String(Object.is(node, -0) ? 0 : node), path)
      case 'object':
        break
      default:
        throw new CanonicalJsonError(
          'UNREPRESENTABLE_VALUE',
          path || '$',
          `Value of type "${typeof node}" at ${path || '$'} cannot be represented in canonical JSON.`
        )
    }

    const nextDepth = depth + 1
    if (nextDepth > limits.maxDepth) {
      throw new CanonicalJsonError(
        'MAX_DEPTH_EXCEEDED',
        path || '$',
        `Nesting depth exceeds limit (${limits.maxDepth}) at ${path || '$'}.`
      )
    }
    if (ancestors.has(node)) {
      throw new CanonicalJsonError(
        'CIRCULAR_REFERENCE',
        path || '$',
        `Circular reference detected at ${path || '$'}.`
      )
    }

    ancestors.add(node)
    try {
      if (Array.isArray(node)) {
        validateArrayShape(node, path)
        spendBytes(budget, limits, '[]', path)
        const parts: string[] = []
        for (let i = 0; i < node.length; i += 1) {
          if (i > 0) spendBytes(budget, limits, ',', path)
          const itemPath = path ? `${path}[${i}]` : `[${i}]`
          const desc = Object.getOwnPropertyDescriptor(node, i)
          if (!desc || !desc.enumerable || desc.get !== undefined || desc.set !== undefined) {
            throw new CanonicalJsonError(
              'UNREPRESENTABLE_VALUE',
              itemPath,
              `Sparse hole or accessor at ${itemPath} cannot be canonicalized.`
            )
          }
          parts.push(walk(desc.value, itemPath, nextDepth))
        }
        return `[${parts.join(',')}]`
      }
      if (!isPlainObject(node)) {
        throw new CanonicalJsonError(
          'UNREPRESENTABLE_VALUE',
          path || '$',
          `Non-plain object at ${path || '$'} cannot be canonicalized.`
        )
      }
      const entries = validateObjectEntries(node, path)
      spendBytes(budget, limits, '{}', path)
      const parts: string[] = []
      for (const [key, child] of entries) {
        if (child === undefined) continue
        if (parts.length > 0) spendBytes(budget, limits, ',', path)
        const childPath = path ? `${path}.${key}` : key
        const encodedKey = spendBytes(budget, limits, `${JSON.stringify(key)}:`, childPath)
        const encodedVal = walk(child, childPath, nextDepth)
        parts.push(`${encodedKey}${encodedVal}`)
      }
      return `{${parts.join(',')}}`
    } finally {
      ancestors.delete(node)
    }
  }

  return walk(value, '', 0)
}

export function computeContentConfigSha256(
  resources: unknown,
  options: CanonicalJsonOptions = {}
): string {
  const canonical = canonicalJsonStringify(
    {
      schema: CONTENT_CONFIG_SCHEMA_ID,
      schema_version: CONTENT_CONFIG_SCHEMA_VERSION,
      resources,
    },
    options
  )
  return sha256Hex(canonical)
}

export function buildContentConfigEnvelope(
  resources: ContentConfigResources,
  options: CanonicalJsonOptions = {}
): ContentConfigEnvelope {
  const canonicalResources = canonicalizeJsonValue(resources, options) as ContentConfigResources
  const contentSha256 = computeContentConfigSha256(canonicalResources, options)
  return {
    schema: CONTENT_CONFIG_SCHEMA_ID,
    schema_version: CONTENT_CONFIG_SCHEMA_VERSION,
    content_sha256: contentSha256,
    resources: canonicalResources,
  }
}

// ---------------------------------------------------------------------------
// Raw Secret Scanner & $secretRef Validator (zero literal vendor prefixes)
// ---------------------------------------------------------------------------

export const FORBIDDEN_SECRET_FIELD_NAMES = [
  'apiKey',
  'apiKeys',
  'apiToken',
  'secretKey',
  'accessToken',
  'refreshToken',
  'privateKey',
  'password',
  'passwd',
  'passphrase',
  'clientSecret',
  'webhookSecret',
  'signingSecret',
  'signingSecrets',
  'serviceSecret',
  'hmacSecret',
  'jwtSecret',
  'authToken',
  'bearerToken',
  'authorization',
  'encryptionKey',
  'masterKey',
  'sessionSecret',
  'sharedSecret',
  'bridgeToken',
  'githubToken',
  'blobToken',
  'readWriteToken',
  'rwToken',
  'searchToken',
] as const

function normalizeFieldName(name: string): string {
  return name.replace(/[_.\-\s]+/g, '').toLowerCase()
}

const NORMALIZED_FORBIDDEN_FIELDS: readonly string[] =
  FORBIDDEN_SECRET_FIELD_NAMES.map(normalizeFieldName)

export function isForbiddenSecretFieldName(fieldName: string): boolean {
  const normalized = normalizeFieldName(fieldName)
  if (normalized.length === 0) return false
  for (const forbidden of NORMALIZED_FORBIDDEN_FIELDS) {
    if (normalized === forbidden || normalized.endsWith(forbidden)) return true
  }
  return false
}

interface RawSecretRule {
  readonly rule: string
  readonly pattern: RegExp
}

function buildRawSecretRules(): readonly RawSecretRule[] {
  const awsAccess = [['A', 'K', 'I', 'A'].join(''), ['A', 'S', 'I', 'A'].join('')].join('|')
  const pemStart = ['-----', 'BEGIN'].join('')
  const pemTail = ['PRIVATE', 'KEY-----'].join(' ')
  const jwt = ['ey', 'J'].join('')
  const stripe = [['s', 'k'].join(''), ['r', 'k'].join(''), ['p', 'k'].join('')].join('|')
  const providerSk = ['s', 'k', '-'].join('')
  const shopify = [
    ['shp', 'at'].join(''),
    ['shp', 'ca'].join(''),
    ['shp', 'pa'].join(''),
    ['shp', 'ss'].join(''),
    ['shp', 'ua'].join(''),
  ].join('|')
  const ghClassic = [
    ['g', 'hp'].join(''),
    ['g', 'ho'].join(''),
    ['g', 'hu'].join(''),
    ['g', 'hs'].join(''),
    ['g', 'hr'].join(''),
  ].join('|')
  const ghFine = ['git', 'hub', '_', 'pat', '_'].join('')
  const slack = ['x', 'ox'].join('')
  const whsec = ['wh', 'sec', '_'].join('')
  const vercelBlob = ['vercel', '_', 'blob', '_', 'rw', '_'].join('')
  const archway = ['ar', 'ch'].join('')
  const archwayShort = [['a', 'w'].join(''), ['a', 'l'].join('')].join('|')

  return [
    { rule: 'aws_access_key', pattern: new RegExp(`\\b(?:${awsAccess})[0-9A-Z]{16}\\b`) },
    { rule: 'pem_private_key', pattern: new RegExp(`${pemStart}\\s+(?:[A-Z0-9 ]+\\s+)?${pemTail}`) },
    {
      rule: 'jwt_token',
      pattern: new RegExp(
        `\\b${jwt}[A-Za-z0-9_-]{8,}\\.${jwt}[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\b`
      ),
    },
    {
      rule: 'stripe_api_key',
      pattern: new RegExp(`\\b(?:${stripe})_(?:live|test)_[A-Za-z0-9_-]{12,}\\b`),
    },
    {
      rule: 'provider_sk_key',
      pattern: new RegExp(
        `(?:^|[\\s=:'"\`(,[{/:])${providerSk}(?:ant-|proj-)?[A-Za-z0-9_-]{16,}\\b`
      ),
    },
    { rule: 'shopify_token', pattern: new RegExp(`\\b(?:${shopify})_[A-Za-z0-9_-]{16,}\\b`) },
    { rule: 'github_token', pattern: new RegExp(`\\b(?:${ghClassic})_[A-Za-z0-9_]{16,}\\b`) },
    { rule: 'github_fine_grained_token', pattern: new RegExp(`\\b${ghFine}[A-Za-z0-9_]{20,}\\b`) },
    { rule: 'slack_token', pattern: new RegExp(`\\b${slack}[baprs]-[A-Za-z0-9-]{10,}\\b`) },
    { rule: 'webhook_signing_secret', pattern: new RegExp(`\\b${whsec}[A-Za-z0-9_-]{12,}\\b`) },
    { rule: 'vercel_blob_token', pattern: new RegExp(`\\b${vercelBlob}[A-Za-z0-9_-]{12,}\\b`) },
    {
      rule: 'archway_api_key',
      pattern: new RegExp(
        `\\b(?:${archway}_(?:live|test|sk)|(?:${archwayShort})_(?:live|test))_[A-Za-z0-9_-]{12,}\\b`
      ),
    },
  ]
}

const RAW_SECRET_RULES: readonly RawSecretRule[] = buildRawSecretRules()

function isCredentialShapedBearerToken(token: string): boolean {
  if (ENGLISH_OR_CAMEL_WORD_PATTERN.test(token)) {
    return false
  }
  if (token.length >= 24) return true
  return /[0-9_./+=-]/.test(token) || (/[a-z]/.test(token) && /[A-Z]/.test(token))
}

function isDecodedBasicUserPass(token: string): boolean {
  if (!BASE64_TOKEN_PATTERN.test(token)) return false
  const remainder = token.length % 4
  if (remainder === 1) return false
  const padded = remainder === 0 ? token : token + '='.repeat(4 - remainder)
  try {
    const buf = Buffer.from(padded, 'base64')
    if (buf.length < 3) return false
    // Re-encode check prevents random English letters from matching loosely
    const reencoded = buf.toString('base64').replace(/=+$/, '')
    if (reencoded !== token.replace(/=+$/, '')) return false
    const decoded = buf.toString('utf8')
    const colonIdx = decoded.indexOf(':')
    if (colonIdx === -1) return false
    for (let i = 0; i < decoded.length; i += 1) {
      const code = decoded.charCodeAt(i)
      if (code < 0x20 || code > 0x7e) return false
    }
    return true
  } catch {
    return false
  }
}

function isCredentialShapedBasicToken(token: string): boolean {
  if (isDecodedBasicUserPass(token)) return true
  if (ENGLISH_OR_CAMEL_WORD_PATTERN.test(token)) return false
  if (token.length >= 24) return true
  return /[0-9_./+=-]/.test(token)
}

function scanQueryOrFragmentPairs(
  segment: string,
  kind: 'url_query_secret' | 'url_fragment_secret',
  allowEnvPlaceholders: boolean
): string | null {
  if (segment.length === 0) return null
  for (const pair of segment.split('&')) {
    if (!pair) continue
    const eq = pair.indexOf('=')
    if (eq === -1) continue
    const rawKey = pair.slice(0, eq)
    const rawVal = pair.slice(eq + 1)
    if (rawVal.length === 0) continue
    let key = rawKey
    let val = rawVal
    try {
      key = decodeURIComponent(rawKey)
      val = decodeURIComponent(rawVal)
    } catch {
      /* keep raw */
    }
    const normKey = normalizeFieldName(key)
    if (SECRET_QUERY_OR_FRAGMENT_KEYS.has(normKey) || isForbiddenSecretFieldName(key)) {
      if (allowEnvPlaceholders && ENV_PLACEHOLDER_PATTERN.test(val)) continue
      return kind
    }
  }
  return null
}

export function isSecretRefObject(value: unknown): value is SecretRef {
  if (!isPlainObject(value)) return false
  if (Object.getOwnPropertySymbols(value).length > 0) return false
  const keys = Object.getOwnPropertyNames(value)
  if (keys.length !== 1 || keys[0] !== '$secretRef') return false
  const desc = Object.getOwnPropertyDescriptor(value, '$secretRef')
  if (!desc || !desc.enumerable || desc.get !== undefined || desc.set !== undefined) return false
  return typeof desc.value === 'string'
}

export type SecretRefValidationResult =
  | { readonly ok: true; readonly scheme: string; readonly identifier: string; readonly ref: SecretRef }
  | { readonly ok: false; readonly code: string; readonly message: string }

export function validateSecretRef(
  value: unknown,
  allowedSchemes: ReadonlySet<string> = new Set(SECRET_REF_SCHEMES)
): SecretRefValidationResult {
  if (!isSecretRefObject(value)) {
    return {
      ok: false,
      code: 'INVALID_SECRET_REF_OBJECT',
      message: 'Secret reference must be a plain single-key object: { "$secretRef": "<scheme>:<id>" }.',
    }
  }
  const raw = value.$secretRef
  if (raw.length === 0 || hasWhitespaceOrControlChar(raw) || hasLoneSurrogate(raw)) {
    return {
      ok: false,
      code: 'INVALID_SECRET_REF_SYNTAX',
      message:
        'Secret reference must not be empty or contain whitespace, control characters, or lone surrogates.',
    }
  }
  const colonIdx = raw.indexOf(':')
  if (colonIdx <= 0) {
    return {
      ok: false,
      code: 'INVALID_SECRET_REF_SYNTAX',
      message: 'Secret reference must use "<scheme>:<identifier>" syntax.',
    }
  }
  const scheme = raw.slice(0, colonIdx)
  const identifier = raw.slice(colonIdx + 1)
  if (!allowedSchemes.has(scheme)) {
    return {
      ok: false,
      code: 'DISALLOWED_SECRET_REF_SCHEME',
      message: `Secret reference scheme "${scheme}" is not in the allowed scheme list (${[...allowedSchemes].join(', ')}).`,
    }
  }
  if (!SECRET_REF_IDENTIFIER_PATTERN.test(identifier) || identifier.includes('..')) {
    return {
      ok: false,
      code: 'INVALID_SECRET_REF_SYNTAX',
      message:
        'Secret reference identifier must be 1..128 safe characters ([A-Za-z0-9_./:-]) without ".." traversal.',
    }
  }
  if (scanStringForRawSecrets(identifier) !== null || scanStringForRawSecrets(raw) !== null) {
    return {
      ok: false,
      code: 'RAW_SECRET_IN_REF',
      message: 'Secret reference identifier looks like a raw secret literal rather than a pointer.',
    }
  }
  return { ok: true, scheme, identifier, ref: { $secretRef: raw } }
}

export function scanStringForRawSecrets(
  value: string,
  options: { readonly allowEnvPlaceholders?: boolean } = {}
): string | null {
  const allowEnvPlaceholders = options.allowEnvPlaceholders === true
  if (allowEnvPlaceholders && ENV_PLACEHOLDER_PATTERN.test(value)) return null

  for (const { rule, pattern } of RAW_SECRET_RULES) {
    if (pattern.test(value)) return rule
  }
  for (const match of value.matchAll(URL_EMBEDDED_CREDENTIALS_PATTERN)) {
    const matchedUrl = match[0]
    if (allowEnvPlaceholders && URL_PLACEHOLDER_CREDENTIALS_PATTERN.test(matchedUrl)) continue
    return 'url_embedded_credentials'
  }
  for (const match of value.matchAll(EMBEDDED_URI_PATTERN)) {
    const uri = match[0]
    const qIdx = uri.indexOf('?')
    const hIdx = uri.indexOf('#')
    if (qIdx !== -1 && (hIdx === -1 || qIdx < hIdx)) {
      const queryPart = hIdx === -1 ? uri.slice(qIdx + 1) : uri.slice(qIdx + 1, hIdx)
      const hit = scanQueryOrFragmentPairs(queryPart, 'url_query_secret', allowEnvPlaceholders)
      if (hit !== null) return hit
    }
    if (hIdx !== -1) {
      const fragPart = uri.slice(hIdx + 1)
      const hit = scanQueryOrFragmentPairs(fragPart, 'url_fragment_secret', allowEnvPlaceholders)
      if (hit !== null) return hit
    }
  }
  for (const match of value.matchAll(AUTH_HEADER_SCHEME_PATTERN)) {
    const token = match[1]
    if (token && !(allowEnvPlaceholders && ENV_PLACEHOLDER_PATTERN.test(token))) {
      return 'auth_header_credential'
    }
  }
  for (const match of value.matchAll(BEARER_TOKEN_PATTERN)) {
    const token = match[1]
    if (!token) continue
    if (allowEnvPlaceholders && ENV_PLACEHOLDER_PATTERN.test(token)) continue
    if (isCredentialShapedBearerToken(token)) return 'auth_header_credential'
  }
  for (const match of value.matchAll(BASIC_TOKEN_PATTERN)) {
    const token = match[1]
    if (!token) continue
    if (allowEnvPlaceholders && ENV_PLACEHOLDER_PATTERN.test(token)) continue
    if (isCredentialShapedBasicToken(token)) return 'auth_header_credential'
  }
  return null
}

export interface SecretScanFinding {
  readonly path: string
  readonly code:
    | 'FORBIDDEN_SECRET_FIELD'
    | 'RAW_SECRET_TOKEN'
    | 'INVALID_SECRET_REF'
    | 'FORBIDDEN_KEY'
    | 'NON_PLAIN_OBJECT'
    | 'MAX_DEPTH_EXCEEDED'
    | 'MAX_VALUES_EXCEEDED'
  readonly rule: string
  readonly message: string
}

export interface ScanForRawSecretsOptions {
  readonly basePath?: string
  readonly allowEnvPlaceholders?: boolean
  readonly maxDepth?: number
  readonly maxValues?: number
}

function isAuthorizationFieldName(fieldName: string): boolean {
  const normalized = normalizeFieldName(fieldName)
  return normalized === 'authorization' || normalized.endsWith('authorization')
}

export function scanForRawSecrets(
  value: unknown,
  options: ScanForRawSecretsOptions = {}
): SecretScanFinding[] {
  const findings: SecretScanFinding[] = []
  const maxDepth = options.maxDepth ?? CANONICAL_DEFAULT_MAX_DEPTH
  const maxValues = options.maxValues ?? CANONICAL_DEFAULT_MAX_VALUES
  const allowEnvPlaceholders = options.allowEnvPlaceholders === true
  const ancestors = new Set<object>()
  let visited = 0
  let capReported = false

  const visit = (node: unknown, path: string, depth: number): void => {
    visited += 1
    if (visited > maxValues) {
      if (!capReported) {
        capReported = true
        findings.push({
          path: path || '$',
          code: 'MAX_VALUES_EXCEEDED',
          rule: 'max_values',
          message: `Configuration exceeds maximum secret scan node budget (${maxValues}).`,
        })
      }
      return
    }
    if (depth > maxDepth) {
      findings.push({
        path: path || '$',
        code: 'MAX_DEPTH_EXCEEDED',
        rule: 'max_depth',
        message: `Configuration exceeds maximum scan nesting depth (${maxDepth}).`,
      })
      return
    }
    if (typeof node === 'string') {
      const rule = scanStringForRawSecrets(node, { allowEnvPlaceholders })
      if (rule !== null) {
        findings.push({
          path: path || '$',
          code: 'RAW_SECRET_TOKEN',
          rule,
          message: `Raw secret pattern (${rule}) detected; replace with a { "$secretRef": "..." } reference.`,
        })
      }
      return
    }
    if (node === null || typeof node !== 'object') return
    if (ancestors.has(node)) return
    ancestors.add(node)
    try {
      if (Array.isArray(node)) {
        if (Object.getPrototypeOf(node) !== Array.prototype) {
          findings.push({
            path: path || '$',
            code: 'NON_PLAIN_OBJECT',
            rule: 'non_plain_array',
            message: 'Arrays with custom prototypes cannot be scanned safely.',
          })
          return
        }
        if (Object.getOwnPropertySymbols(node).length > 0) {
          findings.push({
            path: path || '$',
            code: 'NON_PLAIN_OBJECT',
            rule: 'symbol_property',
            message: 'Arrays with symbol properties cannot be scanned safely.',
          })
        }
        for (const ownName of Object.getOwnPropertyNames(node).toSorted(compareCodePoints)) {
          if (ownName === 'length') continue
          const isValidIndex =
            /^(?:0|[1-9]\d*)$/.test(ownName) && Number(ownName) >= 0 && Number(ownName) < node.length
          if (isValidIndex) continue
          const badPath = path ? `${path}.${ownName}` : ownName
          if (FORBIDDEN_OBJECT_KEYS.has(ownName)) {
            findings.push({
              path: badPath,
              code: 'FORBIDDEN_KEY',
              rule: 'forbidden_object_key',
              message: `Forbidden prototype-pollution key "${ownName}" detected.`,
            })
          } else {
            findings.push({
              path: badPath,
              code: 'NON_PLAIN_OBJECT',
              rule: 'array_extra_property',
              message: `Non-index own property "${ownName}" on array cannot be scanned safely.`,
            })
          }
          const badDesc = Object.getOwnPropertyDescriptor(node, ownName)
          if (badDesc && badDesc.get === undefined && badDesc.set === undefined) {
            visit(badDesc.value, badPath, depth + 1)
          }
        }
        for (let i = 0; i < node.length; i += 1) {
          const itemPath = path ? `${path}[${i}]` : `[${i}]`
          const desc = Object.getOwnPropertyDescriptor(node, i)
          if (!desc || desc.get !== undefined || desc.set !== undefined) {
            findings.push({
              path: itemPath,
              code: 'NON_PLAIN_OBJECT',
              rule: 'sparse_or_accessor',
              message: 'Sparse array hole or accessor cannot be scanned safely.',
            })
            continue
          }
          visit(desc.value, itemPath, depth + 1)
        }
        return
      }
      if (!isPlainObject(node)) {
        findings.push({
          path: path || '$',
          code: 'NON_PLAIN_OBJECT',
          rule: 'non_plain_object',
          message: 'Non-plain objects cannot be verified free of raw secrets.',
        })
        return
      }
      if (Object.getOwnPropertySymbols(node).length > 0) {
        findings.push({
          path: path || '$',
          code: 'NON_PLAIN_OBJECT',
          rule: 'symbol_property',
          message: 'Objects with symbol properties cannot be verified free of raw secrets.',
        })
      }

      const ownKeys = Object.getOwnPropertyNames(node).toSorted(compareCodePoints)
      const hasSecretRefKey = Object.hasOwn(node, '$secretRef')
      if (hasSecretRefKey) {
        const checked = validateSecretRef(node)
        if (checked.ok) return
        findings.push({
          path: path || '$',
          code: 'INVALID_SECRET_REF',
          rule: checked.code.toLowerCase(),
          message: checked.message,
        })
      }

      for (const key of ownKeys) {
        const nextPath = path ? `${path}.${key}` : key
        const desc = Object.getOwnPropertyDescriptor(node, key)
        if (FORBIDDEN_OBJECT_KEYS.has(key)) {
          findings.push({
            path: nextPath,
            code: 'FORBIDDEN_KEY',
            rule: 'forbidden_object_key',
            message: `Forbidden prototype-pollution key "${key}" detected.`,
          })
          if (desc && desc.get === undefined && desc.set === undefined) {
            visit(desc.value, nextPath, depth + 1)
          }
          continue
        }
        if (!desc || !desc.enumerable || desc.get !== undefined || desc.set !== undefined) {
          findings.push({
            path: nextPath,
            code: 'NON_PLAIN_OBJECT',
            rule: 'non_enumerable_or_accessor',
            message: `Non-enumerable or accessor property "${key}" cannot be verified free of raw secrets.`,
          })
          continue
        }
        const child = desc.value
        if (hasSecretRefKey && key === '$secretRef') {
          if (typeof child !== 'string') visit(child, nextPath, depth + 1)
          continue
        }
        if (isForbiddenSecretFieldName(key)) {
          if (child === null || child === undefined) continue
          if (isPlainObject(child) && Object.hasOwn(child, '$secretRef')) {
            const checked = validateSecretRef(child)
            if (checked.ok) continue
            visit(child, nextPath, depth + 1)
            continue
          }
          if (typeof child === 'string') {
            if (
              allowEnvPlaceholders &&
              (ENV_PLACEHOLDER_PATTERN.test(child) ||
                (isAuthorizationFieldName(key) && AUTH_HEADER_PLACEHOLDER_PATTERN.test(child)))
            ) {
              continue
            }
            findings.push({
              path: nextPath,
              code: 'FORBIDDEN_SECRET_FIELD',
              rule: 'forbidden_secret_field',
              message: `Secret-bearing field "${key}" must use { "$secretRef": "..." } instead of a raw string.`,
            })
            const tokenRule = scanStringForRawSecrets(child, { allowEnvPlaceholders })
            if (tokenRule !== null) {
              findings.push({
                path: nextPath,
                code: 'RAW_SECRET_TOKEN',
                rule: tokenRule,
                message: `Raw secret pattern (${tokenRule}) detected; replace with a { "$secretRef": "..." } reference.`,
              })
            }
            continue
          }
          if (Array.isArray(child)) {
            if (Object.getPrototypeOf(child) !== Array.prototype) {
              findings.push({
                path: nextPath,
                code: 'NON_PLAIN_OBJECT',
                rule: 'non_plain_array',
                message: 'Secret-bearing array with custom prototype cannot be scanned safely.',
              })
              continue
            }
            if (Object.getOwnPropertySymbols(child).length > 0) {
              findings.push({
                path: nextPath,
                code: 'NON_PLAIN_OBJECT',
                rule: 'symbol_property',
                message: 'Secret-bearing array with symbol properties cannot be scanned safely.',
              })
            }
            for (const ownName of Object.getOwnPropertyNames(child).toSorted(compareCodePoints)) {
              if (ownName === 'length') continue
              const isIdx =
                /^(?:0|[1-9]\d*)$/.test(ownName) &&
                Number(ownName) >= 0 &&
                Number(ownName) < child.length
              if (isIdx) continue
              const badPath = `${nextPath}.${ownName}`
              findings.push({
                path: badPath,
                code: FORBIDDEN_OBJECT_KEYS.has(ownName) ? 'FORBIDDEN_KEY' : 'NON_PLAIN_OBJECT',
                rule: FORBIDDEN_OBJECT_KEYS.has(ownName)
                  ? 'forbidden_object_key'
                  : 'array_extra_property',
                message: `Unexpected own property "${ownName}" on secret-bearing array.`,
              })
              const badDesc = Object.getOwnPropertyDescriptor(child, ownName)
              if (badDesc && badDesc.get === undefined && badDesc.set === undefined) {
                visit(badDesc.value, badPath, depth + 2)
              }
            }
            if (ancestors.has(child)) continue
            ancestors.add(child)
            try {
              for (let i = 0; i < child.length; i += 1) {
                const itemPath = `${nextPath}[${i}]`
                visited += 1
                if (visited > maxValues) {
                  if (!capReported) {
                    capReported = true
                    findings.push({
                      path: itemPath,
                      code: 'MAX_VALUES_EXCEEDED',
                      rule: 'max_values',
                      message: `Configuration exceeds maximum secret scan node budget (${maxValues}).`,
                    })
                  }
                  break
                }
                const itemDesc = Object.getOwnPropertyDescriptor(child, i)
                if (!itemDesc || itemDesc.get !== undefined || itemDesc.set !== undefined) {
                  findings.push({
                    path: itemPath,
                    code: 'NON_PLAIN_OBJECT',
                    rule: 'sparse_or_accessor',
                    message: 'Sparse array hole or accessor cannot be scanned safely.',
                  })
                  continue
                }
                const item = itemDesc.value
                if (item === null || item === undefined) continue
                if (isPlainObject(item) && Object.hasOwn(item, '$secretRef')) {
                  const checked = validateSecretRef(item)
                  if (checked.ok) continue
                  visit(item, itemPath, depth + 2)
                  continue
                }
                if (typeof item === 'string') {
                  if (
                    allowEnvPlaceholders &&
                    (ENV_PLACEHOLDER_PATTERN.test(item) ||
                      (isAuthorizationFieldName(key) && AUTH_HEADER_PLACEHOLDER_PATTERN.test(item)))
                  ) {
                    continue
                  }
                  findings.push({
                    path: itemPath,
                    code: 'FORBIDDEN_SECRET_FIELD',
                    rule: 'forbidden_secret_field',
                    message: `Secret-bearing array entry "${itemPath}" must use { "$secretRef": "..." } instead of a raw string.`,
                  })
                  const tokenRule = scanStringForRawSecrets(item, { allowEnvPlaceholders })
                  if (tokenRule !== null) {
                    findings.push({
                      path: itemPath,
                      code: 'RAW_SECRET_TOKEN',
                      rule: tokenRule,
                      message: `Raw secret pattern (${tokenRule}) detected; replace with a { "$secretRef": "..." } reference.`,
                    })
                  }
                  continue
                }
                findings.push({
                  path: itemPath,
                  code: 'FORBIDDEN_SECRET_FIELD',
                  rule: 'forbidden_secret_field',
                  message: `Secret-bearing array entry "${itemPath}" must be null or a valid { "$secretRef": "..." } leaf object.`,
                })
                visit(item, itemPath, depth + 2)
              }
            } finally {
              ancestors.delete(child)
            }
            continue
          }
          if (isAuthorizationFieldName(key) && isPlainObject(child)) {
            visit(child, nextPath, depth + 1)
            continue
          }
          findings.push({
            path: nextPath,
            code: 'FORBIDDEN_SECRET_FIELD',
            rule: 'forbidden_secret_field',
            message: `Secret-bearing field "${key}" must be null or a valid { "$secretRef": "..." } leaf object.`,
          })
          visit(child, nextPath, depth + 1)
          continue
        }
        visit(child, nextPath, depth + 1)
      }
    } finally {
      ancestors.delete(node)
    }
  }

  visit(value, options.basePath ?? '', 0)
  return findings
}

export class RawSecretError extends ContentConfigError {
  readonly findings: readonly SecretScanFinding[]

  constructor(findings: readonly SecretScanFinding[]) {
    const summary = findings
      .slice(0, 5)
      .map((f) => `${f.path} (${f.code}:${f.rule})`)
      .join(', ')
    const suffix = findings.length > 5 ? ` (+${findings.length - 5} more)` : ''
    super(
      'RAW_SECRET_DETECTED',
      `Plaintext secret or invalid secret reference detected: ${summary}${suffix}.`,
      findings[0]?.path,
      findings
    )
    this.name = 'RawSecretError'
    this.findings = [...findings]
  }
}

export function assertNoRawSecrets(value: unknown, options: ScanForRawSecretsOptions = {}): void {
  const findings = scanForRawSecrets(value, options)
  if (findings.length > 0) throw new RawSecretError(findings)
}

// ---------------------------------------------------------------------------
// Public HTTPS URL & Path Safety Helpers
// ---------------------------------------------------------------------------

const FORBIDDEN_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.home.arpa',
  '.arpa',
  '.intranet',
  '.corp',
  '.lan',
] as const

const FORBIDDEN_EXACT_HOSTS = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'instance-data',
])

const DNS_HOST_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/
const PUBLIC_DNS_TLD_PATTERN = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/
const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/

export function validatePublicHttpsUrl(
  value: unknown,
  path: string,
  issues: ContentConfigIssue[]
): string | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) {
    issues.push({
      code: 'INVALID_CONFIG',
      path,
      message: `${path} must be a non-empty public HTTPS URL string.`,
    })
    return undefined
  }
  if (
    value !== value.trim() ||
    hasWhitespaceOrControlChar(value) ||
    hasLoneSurrogate(value) ||
    value.length > 2048
  ) {
    issues.push({
      code: 'UNSAFE_URL',
      path,
      message: `${path} contains whitespace, control characters, or exceeds 2048 chars.`,
    })
    return undefined
  }
  if (value.includes('@')) {
    issues.push({
      code: 'RAW_SECRET_DETECTED',
      path,
      message: `${path} must not contain "@" (userinfo/credentials are forbidden).`,
    })
    return undefined
  }
  if (value.includes('\\') || value.includes('?') || value.includes('#')) {
    issues.push({
      code: 'UNSAFE_URL',
      path,
      message: `${path} must not contain backslashes, query parameters, or fragments.`,
    })
    return undefined
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    issues.push({
      code: 'UNSAFE_URL',
      path,
      message: `${path} is not a valid URL.`,
    })
    return undefined
  }
  if (parsed.protocol !== 'https:') {
    issues.push({
      code: 'UNSAFE_URL',
      path,
      message: `${path} must use https:// (got "${parsed.protocol}").`,
    })
    return undefined
  }
  if (parsed.username !== '' || parsed.password !== '') {
    issues.push({
      code: 'RAW_SECRET_DETECTED',
      path,
      message: `${path} must not contain embedded URL credentials (userinfo).`,
    })
    return undefined
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    issues.push({
      code: 'UNSAFE_URL',
      path,
      message: `${path} must not contain query parameters or fragments.`,
    })
    return undefined
  }
  if (parsed.port !== '') {
    issues.push({
      code: 'UNSAFE_URL',
      path,
      message: `${path} must not specify a non-default port.`,
    })
    return undefined
  }
  const host = parsed.hostname.toLowerCase()
  const labels = host.split('.')
  const tld = labels[labels.length - 1] ?? ''
  if (
    host.endsWith('.') ||
    host.startsWith('[') ||
    host.includes(':') ||
    IPV4_PATTERN.test(host) ||
    FORBIDDEN_EXACT_HOSTS.has(host) ||
    FORBIDDEN_HOST_SUFFIXES.some((s) => host.endsWith(s)) ||
    !DNS_HOST_PATTERN.test(host) ||
    !PUBLIC_DNS_TLD_PATTERN.test(tld)
  ) {
    issues.push({
      code: 'UNSAFE_URL',
      path,
      message: `${path} host "${host}" is rejected (only public HTTPS DNS hostnames with valid TLDs are allowed; loopback, link-local, private IPs, and internal hosts are forbidden).`,
    })
    return undefined
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${cleanPath}`
}

function validateSafeRelativePosixPath(
  value: unknown,
  path: string,
  issues: ContentConfigIssue[],
  { allowEmpty = false }: { allowEmpty?: boolean } = {}
): string | undefined {
  if (typeof value !== 'string') {
    issues.push({ code: 'INVALID_CONFIG', path, message: `${path} must be a string.` })
    return undefined
  }
  if (allowEmpty && value === '') return ''
  if (
    value.trim().length === 0 ||
    value !== value.trim() ||
    value.startsWith('/') ||
    value.includes('\\') ||
    value.includes('\0') ||
    WINDOWS_DRIVE_PREFIX_PATTERN.test(value) ||
    hasControlChar(value) ||
    hasLoneSurrogate(value)
  ) {
    issues.push({
      code: 'PATH_TRAVERSAL_FORBIDDEN',
      path,
      message: `${path} must be a clean relative POSIX path.`,
    })
    return undefined
  }
  const segments = value.split('/')
  if (segments.some((s) => s === '' || s === '.' || s === '..' || FORBIDDEN_OBJECT_KEYS.has(s))) {
    issues.push({
      code: 'PATH_TRAVERSAL_FORBIDDEN',
      path,
      message: `${path} must not contain ".", "..", empty, or forbidden segments.`,
    })
    return undefined
  }
  return value
}

function validateSafeSiteRoutePath(
  value: unknown,
  path: string,
  issues: ContentConfigIssue[]
): string | undefined {
  if (typeof value !== 'string') {
    issues.push({ code: 'INVALID_CONFIG', path, message: `${path} must be a string.` })
    return undefined
  }
  if (
    !value.startsWith('/') ||
    value.includes('\\') ||
    value.includes('..') ||
    value.includes('?') ||
    value.includes('#') ||
    hasWhitespaceOrControlChar(value) ||
    hasLoneSurrogate(value)
  ) {
    issues.push({
      code: 'INVALID_CONFIG',
      path,
      message: `${path} must start with "/" and contain no whitespace, "..", query, or fragment.`,
    })
    return undefined
  }
  return value
}

function validatePortableSlug(
  value: unknown,
  path: string,
  issues: ContentConfigIssue[]
): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 80) {
    issues.push({
      code: 'PORTABLE_KEY_REQUIRED',
      path,
      message: `${path} must be a portable kebab-case slug (1..80 chars).`,
    })
    return undefined
  }
  if (UUID_PATTERN.test(value)) {
    issues.push({
      code: 'PORTABLE_KEY_REQUIRED',
      path,
      message: `${path} must use a portable human-meaningful slug rather than a raw UUID.`,
    })
    return undefined
  }
  if (!PORTABLE_SLUG_PATTERN.test(value)) {
    issues.push({
      code: 'PORTABLE_KEY_REQUIRED',
      path,
      message: `${path} "${value}" must match lowercase kebab-case ([a-z0-9]+(?:-[a-z0-9]+)*).`,
    })
    return undefined
  }
  return value
}

function rejectUnknownObjectKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  basePath: string,
  issues: ContentConfigIssue[]
): void {
  for (const key of Object.getOwnPropertyNames(obj).toSorted(compareCodePoints)) {
    const nextPath = basePath ? `${basePath}.${key}` : key
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      issues.push({
        code: 'FORBIDDEN_KEY',
        path: nextPath,
        message: `Forbidden prototype-pollution key "${key}" at ${nextPath}.`,
      })
      continue
    }
    if (!allowed.has(key)) {
      issues.push({
        code: 'UNKNOWN_KEY',
        path: nextPath,
        message: `Unexpected property "${key}" at ${nextPath} (strict schema rejects unknown keys).`,
      })
    }
  }
}

function validateSafeText(
  value: unknown,
  path: string,
  issues: ContentConfigIssue[],
  { min = 1, max = 300 }: { min?: number; max?: number } = {}
): string | undefined {
  if (typeof value !== 'string') {
    issues.push({ code: 'INVALID_CONFIG', path, message: `${path} must be a string.` })
    return undefined
  }
  if (hasControlChar(value) || hasLoneSurrogate(value)) {
    issues.push({
      code: 'INVALID_CONFIG',
      path,
      message: `${path} must not contain control characters or lone surrogates.`,
    })
    return undefined
  }
  const trimmed = value.trim()
  if (trimmed.length < min || value.length > max) {
    issues.push({
      code: 'INVALID_CONFIG',
      path,
      message: `${path} length must be between ${min} and ${max} characters.`,
    })
    return undefined
  }
  return value
}

// ---------------------------------------------------------------------------
// Strict Schema Validator for `archway.content.config.v1`
// ---------------------------------------------------------------------------

const ENVELOPE_ALLOWED_KEYS = new Set(['schema', 'schema_version', 'content_sha256', 'resources'])
const RESOURCES_ALLOWED_KEYS = new Set([
  'content_types',
  'taxonomy',
  'site',
  'theme',
  'providers',
  'surfaces',
])
const CONTENT_TYPE_ALLOWED_KEYS = new Set([
  'id',
  'label',
  'dir',
  'pattern',
  'routeBase',
  'base',
  'surfaces',
  'visibility',
  'studio',
])
const CONTENT_TYPE_SURFACES_KEYS = new Set(['sitemap', 'llms', 'rss', 'nav'])
const CONTENT_TYPE_STUDIO_KEYS = new Set(['icon', 'navLabel', 'groupBy', 'createBlocked'])
const TAXONOMY_ALLOWED_KEYS = new Set(['categories', 'tags', 'hubs'])
const CATEGORY_ALLOWED_KEYS = new Set(['slug', 'name', 'description'])
const TAG_ALLOWED_KEYS = new Set(['slug', 'label', 'description'])
const HUB_ALLOWED_KEYS = new Set(['slug', 'title', 'description', 'collection', 'featured_slugs'])
const SITE_ALLOWED_KEYS = new Set(['name', 'description', 'base_url', 'content_root', 'surfaces'])
const SITE_SURFACES_KEYS = new Set(['llms_txt', 'sitemap', 'rss', 'docs_nav'])
const LLMS_SURFACE_KEYS = new Set(['enabled', 'path', 'include_full', 'twin_prefix'])
const SIMPLE_SURFACE_KEYS = new Set(['enabled', 'path'])
const DOCS_NAV_SURFACE_KEYS = new Set(['enabled', 'default_group_by', 'group_order'])
const THEME_ALLOWED_KEYS = new Set([
  'preset',
  'accent',
  'font_display',
  'font_body',
  'font_mono',
  'surface_mode',
])
const PROVIDERS_ALLOWED_KEYS = new Set(['github', 'blob', 'search'])
const GITHUB_PROVIDER_KEYS = new Set([
  'enabled',
  'repo',
  'branch',
  'deploy_branch',
  'base_path',
  'mode',
  'api_base_url',
  'token_ref',
  'app',
])
const GITHUB_APP_KEYS = new Set(['app_id_ref', 'installation_id_ref', 'private_key_ref'])
const BLOB_PROVIDER_KEYS = new Set(['enabled', 'provider', 'prefix', 'token_ref'])
const SEARCH_PROVIDER_KEYS = new Set([
  'enabled',
  'engine',
  'endpoint_url',
  'index_name',
  'api_key_ref',
])
const SURFACES_DECL_KEYS = new Set([
  'http_api',
  'db_multi_tenant',
  'json_files',
  'cli',
  'mcp',
])

export interface ContentConfigValidationResult {
  readonly ok: boolean
  readonly valid: boolean
  readonly envelope: ContentConfigEnvelope | null
  readonly revision: string | null
  readonly content_sha256: string | null
  readonly issues: readonly ContentConfigIssue[]
  readonly warnings: readonly ContentConfigIssue[]
}

function validateOptionalSecretRefField(
  obj: Record<string, unknown>,
  key: string,
  basePath: string,
  issues: ContentConfigIssue[],
  { allowNull = true }: { allowNull?: boolean } = {}
): SecretRef | null | undefined {
  if (!Object.hasOwn(obj, key) || obj[key] === undefined) return undefined
  const val = obj[key]
  const fieldPath = `${basePath}.${key}`
  if (val === null) {
    if (allowNull) return null
    issues.push({
      code: 'INVALID_SECRET_REF',
      path: fieldPath,
      message: `${fieldPath} must be a valid { "$secretRef": "<scheme>:<id>" } object (null is not allowed).`,
    })
    return undefined
  }
  const checked = validateSecretRef(val)
  if (!checked.ok) {
    issues.push({
      code: checked.code === 'RAW_SECRET_IN_REF' ? 'RAW_SECRET_DETECTED' : 'INVALID_SECRET_REF',
      path: fieldPath,
      message: checked.message,
    })
    return undefined
  }
  return checked.ref
}

function assertNoUndefinedOwnProperties(value: unknown, basePath = ''): void {
  const ancestors = new Set<object>()
  const walk = (node: unknown, path: string, depth: number): void => {
    if (depth > CANONICAL_DEFAULT_MAX_DEPTH) return
    if (node === null || typeof node !== 'object' || ancestors.has(node)) return
    ancestors.add(node)
    try {
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i += 1) {
          const desc = Object.getOwnPropertyDescriptor(node, i)
          if (desc && desc.get === undefined && desc.set === undefined) {
            walk(desc.value, path ? `${path}[${i}]` : `[${i}]`, depth + 1)
          }
        }
        return
      }
      if (!isPlainObject(node)) return
      for (const key of Object.getOwnPropertyNames(node).toSorted(compareCodePoints)) {
        const nextPath = path ? `${path}.${key}` : key
        const desc = Object.getOwnPropertyDescriptor(node, key)
        if (!desc || desc.get !== undefined || desc.set !== undefined) continue
        if (desc.value === undefined) {
          throw new ContentConfigError(
            'INVALID_CONFIG',
            `Property "${key}" at ${nextPath} cannot have an explicit undefined value.`,
            nextPath
          )
        }
        walk(desc.value, nextPath, depth + 1)
      }
    } finally {
      ancestors.delete(node)
    }
  }
  walk(value, basePath, 0)
}

export function validateContentConfigV1(
  raw: unknown,
  options: { readonly verifyDeclaredHash?: boolean } = {}
): ContentConfigValidationResult {
  const issues: ContentConfigIssue[] = []
  const warnings: ContentConfigIssue[] = []

  // Step 1: Canonical structural safety check (depth, nodes, bytes, prototype pollution, non-plain objects, lone surrogates)
  try {
    canonicalizeJsonValue(raw)
  } catch (error) {
    if (error instanceof CanonicalJsonError) {
      issues.push({
        code: error.code === 'FORBIDDEN_KEY' ? 'FORBIDDEN_KEY' : 'CANONICAL_JSON_ERROR',
        path: error.path,
        message: error.message,
      })
      return {
        ok: false,
        valid: false,
        envelope: null,
        revision: null,
        content_sha256: null,
        issues,
        warnings,
      }
    }
    throw error
  }

  // Step 2: Raw secret scan across the entire raw document before domain parsing
  const secretFindings = scanForRawSecrets(raw)
  for (const finding of secretFindings) {
    issues.push({
      code:
        finding.code === 'FORBIDDEN_KEY'
          ? 'FORBIDDEN_KEY'
          : finding.code === 'INVALID_SECRET_REF'
            ? 'INVALID_SECRET_REF'
            : 'RAW_SECRET_DETECTED',
      path: finding.path,
      message: finding.message,
    })
  }

  if (!isPlainObject(raw)) {
    issues.push({
      code: 'INVALID_CONFIG',
      path: '$',
      message: 'Configuration document must be a plain JSON object.',
    })
    return {
      ok: false,
      valid: false,
      envelope: null,
      revision: null,
      content_sha256: null,
      issues,
      warnings,
    }
  }

  rejectUnknownObjectKeys(raw, ENVELOPE_ALLOWED_KEYS, '', issues)

  if (raw.schema !== CONTENT_CONFIG_SCHEMA_ID) {
    issues.push({
      code: 'INVALID_CONFIG',
      path: 'schema',
      message: `schema must strictly equal "${CONTENT_CONFIG_SCHEMA_ID}".`,
    })
  }
  if (raw.schema_version !== CONTENT_CONFIG_SCHEMA_VERSION) {
    issues.push({
      code: 'INVALID_CONFIG',
      path: 'schema_version',
      message: `schema_version must strictly equal "${CONTENT_CONFIG_SCHEMA_VERSION}".`,
    })
  }
  let declaredSha: string | undefined
  if (Object.hasOwn(raw, 'content_sha256') && raw.content_sha256 !== undefined) {
    if (typeof raw.content_sha256 !== 'string' || !SHA256_HEX_PATTERN.test(raw.content_sha256)) {
      issues.push({
        code: 'INVALID_CONFIG',
        path: 'content_sha256',
        message: 'content_sha256 must be a 64-character lowercase hex SHA-256 digest when provided.',
      })
    } else {
      declaredSha = raw.content_sha256
    }
  }

  if (!Object.hasOwn(raw, 'resources') || !isPlainObject(raw.resources)) {
    issues.push({
      code: 'INVALID_CONFIG',
      path: 'resources',
      message: 'resources must be a plain JSON object.',
    })
    return {
      ok: false,
      valid: false,
      envelope: null,
      revision: null,
      content_sha256: null,
      issues,
      warnings,
    }
  }

  const res = raw.resources
  rejectUnknownObjectKeys(res, RESOURCES_ALLOWED_KEYS, 'resources', issues)

  const normalized: {
    content_types?: ContentTypeConfigEntry[]
    taxonomy?: ContentTaxonomyConfig
    site?: ContentSiteConfig
    theme?: ContentThemeConfig
    providers?: ContentProvidersConfig
    surfaces?: ContentSurfacesDeclaration
  } = {}

  // --- Domain 1: content_types ---
  if (Object.hasOwn(res, 'content_types') && res.content_types !== undefined) {
    if (!Array.isArray(res.content_types)) {
      issues.push({
        code: 'INVALID_CONFIG',
        path: 'resources.content_types',
        message: 'resources.content_types must be an array.',
      })
    } else {
      const seenIds = new Set<string>()
      const entries: ContentTypeConfigEntry[] = []
      const descriptorsForCore: ContentTypeDescriptor[] = []
      for (let i = 0; i < res.content_types.length; i += 1) {
        const entry = res.content_types[i]
        const p = `resources.content_types[${i}]`
        if (!isPlainObject(entry)) {
          issues.push({ code: 'INVALID_CONFIG', path: p, message: `${p} must be a plain object.` })
          continue
        }
        rejectUnknownObjectKeys(entry, CONTENT_TYPE_ALLOWED_KEYS, p, issues)

        let id = ''
        if (typeof entry.id !== 'string' || entry.id.length === 0) {
          issues.push({
            code: 'PORTABLE_KEY_REQUIRED',
            path: `${p}.id`,
            message: `${p}.id must be a non-empty portable content type identifier.`,
          })
        } else if (UUID_PATTERN.test(entry.id)) {
          issues.push({
            code: 'PORTABLE_KEY_REQUIRED',
            path: `${p}.id`,
            message: `${p}.id must be a portable name, not a raw UUID.`,
          })
        } else if (!CONTENT_TYPE_NAME_RE.test(entry.id) || entry.id.length > CONTENT_TYPE_NAME_MAX) {
          issues.push({
            code: 'INVALID_CONFIG',
            path: `${p}.id`,
            message: `${p}.id "${entry.id}" must start with a lowercase letter and contain only lowercase letters, digits, and hyphens (max ${CONTENT_TYPE_NAME_MAX} chars).`,
          })
        } else if (RESERVED_STUDIO_ROUTE_NAMES.includes(entry.id)) {
          issues.push({
            code: 'INVALID_CONFIG',
            path: `${p}.id`,
            message: `${p}.id "${entry.id}" collides with a reserved studio route name.`,
          })
        } else if (seenIds.has(entry.id)) {
          issues.push({
            code: 'DUPLICATE_KEY',
            path: `${p}.id`,
            message: `Duplicate content type id "${entry.id}".`,
          })
        } else {
          seenIds.add(entry.id)
          id = entry.id
        }

        const label = validateSafeText(entry.label, `${p}.label`, issues, { min: 1, max: 100 }) ?? ''
        const dir = validateSafeRelativePosixPath(entry.dir, `${p}.dir`, issues) ?? ''

        let pattern: string | undefined
        if (Object.hasOwn(entry, 'pattern') && entry.pattern !== undefined) {
          if (
            typeof entry.pattern !== 'string' ||
            entry.pattern.trim().length === 0 ||
            entry.pattern.startsWith('/') ||
            entry.pattern.includes('\\') ||
            entry.pattern.includes('..') ||
            hasControlChar(entry.pattern)
          ) {
            issues.push({
              code: 'PATH_TRAVERSAL_FORBIDDEN',
              path: `${p}.pattern`,
              message: `${p}.pattern must be a safe relative POSIX glob pattern.`,
            })
          } else {
            pattern = entry.pattern
          }
        }

        let routeBase = ''
        if (typeof entry.routeBase !== 'string') {
          issues.push({
            code: 'INVALID_CONFIG',
            path: `${p}.routeBase`,
            message: `${p}.routeBase must be a string ("" or starting with "/").`,
          })
        } else if (
          entry.routeBase !== '' &&
          (!entry.routeBase.startsWith('/') ||
            entry.routeBase.includes('..') ||
            entry.routeBase.includes('\\') ||
            hasWhitespaceOrControlChar(entry.routeBase))
        ) {
          issues.push({
            code: 'INVALID_CONFIG',
            path: `${p}.routeBase`,
            message: `${p}.routeBase "${entry.routeBase}" must be "" or start with "/" without traversal/whitespace.`,
          })
        } else {
          routeBase = entry.routeBase
        }

        let base: 'article' | 'page' = 'article'
        if (entry.base !== 'article' && entry.base !== 'page') {
          issues.push({
            code: 'INVALID_CONFIG',
            path: `${p}.base`,
            message: `${p}.base must be "article" or "page" (raw field-map bases are rejected fail-closed).`,
          })
        } else {
          base = entry.base
        }

        const visibility = 'public' as const
        if (Object.hasOwn(entry, 'visibility') && entry.visibility !== undefined) {
          if (entry.visibility !== 'public') {
            issues.push({
              code: 'INVALID_CONFIG',
              path: `${p}.visibility`,
              message: `${p}.visibility "${String(entry.visibility)}" is not supported (only "public" is allowed).`,
            })
          }
        }

        let surfaces: ContentTypeSurfacesConfig = {
          sitemap: true,
          llms: false,
          rss: false,
          nav: false,
        }
        if (Object.hasOwn(entry, 'surfaces') && entry.surfaces !== undefined) {
          if (!isPlainObject(entry.surfaces)) {
            issues.push({
              code: 'INVALID_CONFIG',
              path: `${p}.surfaces`,
              message: `${p}.surfaces must be a plain object.`,
            })
          } else {
            rejectUnknownObjectKeys(entry.surfaces, CONTENT_TYPE_SURFACES_KEYS, `${p}.surfaces`, issues)
            const readBool = (k: keyof ContentTypeSurfacesConfig, fallback: boolean): boolean => {
              if (!Object.hasOwn(entry.surfaces as Record<string, unknown>, k)) return fallback
              const v = (entry.surfaces as Record<string, unknown>)[k]
              if (typeof v !== 'boolean') {
                issues.push({
                  code: 'INVALID_CONFIG',
                  path: `${p}.surfaces.${k}`,
                  message: `${p}.surfaces.${k} must be a boolean.`,
                })
                return fallback
              }
              return v
            }
            surfaces = {
              sitemap: readBool('sitemap', true),
              llms: readBool('llms', false),
              rss: readBool('rss', false),
              nav: readBool('nav', false),
            }
          }
        }

        let studio: ContentTypeStudioConfig | undefined
        if (Object.hasOwn(entry, 'studio') && entry.studio !== undefined) {
          if (!isPlainObject(entry.studio)) {
            issues.push({
              code: 'INVALID_CONFIG',
              path: `${p}.studio`,
              message: `${p}.studio must be a plain object.`,
            })
          } else {
            rejectUnknownObjectKeys(entry.studio, CONTENT_TYPE_STUDIO_KEYS, `${p}.studio`, issues)
            const sOut: Record<string, string> = {}
            for (const k of ['icon', 'navLabel', 'groupBy', 'createBlocked'] as const) {
              if (Object.hasOwn(entry.studio, k) && entry.studio[k] !== undefined) {
                const v = validateSafeText(entry.studio[k], `${p}.studio.${k}`, issues, {
                  min: 1,
                  max: 240,
                })
                if (v !== undefined) sOut[k] = v
              }
            }
            studio = sOut as ContentTypeStudioConfig
          }
        }

        if (id && dir) {
          const item: ContentTypeConfigEntry = {
            id,
            label,
            dir,
            ...(pattern !== undefined ? { pattern } : {}),
            routeBase,
            base,
            surfaces,
            visibility,
            ...(studio !== undefined ? { studio } : {}),
          }
          entries.push(item)
          descriptorsForCore.push({
            name: item.id,
            label: item.label,
            dir: item.dir,
            ...(item.pattern !== undefined ? { pattern: item.pattern } : {}),
            routeBase: item.routeBase,
            base: item.base,
            surfaces: item.surfaces,
            visibility: item.visibility,
            ...(item.studio !== undefined ? { studio: item.studio } : {}),
          })
        }
      }

      // Cross-type invariants (overlapping dirs, duplicate routeBase, etc.) via @archwayai/cms-core
      if (descriptorsForCore.length > 0 && issues.length === 0) {
        try {
          validateContentTypes(descriptorsForCore)
        } catch (err) {
          issues.push({
            code: 'INVALID_CONFIG',
            path: 'resources.content_types',
            message: err instanceof Error ? err.message : 'Invalid content_types registry.',
          })
        }
      }
      normalized.content_types = entries
    }
  }

  // --- Domain 2: taxonomy ---
  if (Object.hasOwn(res, 'taxonomy') && res.taxonomy !== undefined) {
    if (!isPlainObject(res.taxonomy)) {
      issues.push({
        code: 'INVALID_CONFIG',
        path: 'resources.taxonomy',
        message: 'resources.taxonomy must be a plain object.',
      })
    } else {
      rejectUnknownObjectKeys(res.taxonomy, TAXONOMY_ALLOWED_KEYS, 'resources.taxonomy', issues)
      const taxOut: {
        categories?: TaxonomyCategoryEntry[]
        tags?: TaxonomyTagEntry[]
        hubs?: TaxonomyHubEntry[]
      } = {}

      if (Object.hasOwn(res.taxonomy, 'categories') && res.taxonomy.categories !== undefined) {
        if (!Array.isArray(res.taxonomy.categories)) {
          issues.push({
            code: 'INVALID_CONFIG',
            path: 'resources.taxonomy.categories',
            message: 'resources.taxonomy.categories must be an array.',
          })
        } else {
          const seen = new Set<string>()
          const cats: TaxonomyCategoryEntry[] = []
          for (let i = 0; i < res.taxonomy.categories.length; i += 1) {
            const c = res.taxonomy.categories[i]
            const p = `resources.taxonomy.categories[${i}]`
            if (!isPlainObject(c)) {
              issues.push({ code: 'INVALID_CONFIG', path: p, message: `${p} must be a plain object.` })
              continue
            }
            rejectUnknownObjectKeys(c, CATEGORY_ALLOWED_KEYS, p, issues)
            const slug = validatePortableSlug(c.slug, `${p}.slug`, issues)
            if (slug) {
              if (seen.has(slug)) {
                issues.push({
                  code: 'DUPLICATE_KEY',
                  path: `${p}.slug`,
                  message: `Duplicate taxonomy category slug "${slug}".`,
                })
              } else {
                seen.add(slug)
              }
            }
            const name = validateSafeText(c.name, `${p}.name`, issues, { min: 1, max: 100 })
            const description = validateSafeText(c.description, `${p}.description`, issues, {
              min: 1,
              max: 320,
            })
            if (slug && name && description) cats.push({ slug, name, description })
          }
          taxOut.categories = cats
        }
      }

      if (Object.hasOwn(res.taxonomy, 'tags') && res.taxonomy.tags !== undefined) {
        if (!Array.isArray(res.taxonomy.tags)) {
          issues.push({
            code: 'INVALID_CONFIG',
            path: 'resources.taxonomy.tags',
            message: 'resources.taxonomy.tags must be an array.',
          })
        } else {
          const seen = new Set<string>()
          const tags: TaxonomyTagEntry[] = []
          for (let i = 0; i < res.taxonomy.tags.length; i += 1) {
            const t = res.taxonomy.tags[i]
            const p = `resources.taxonomy.tags[${i}]`
            if (!isPlainObject(t)) {
              issues.push({ code: 'INVALID_CONFIG', path: p, message: `${p} must be a plain object.` })
              continue
            }
            rejectUnknownObjectKeys(t, TAG_ALLOWED_KEYS, p, issues)
            const slug = validatePortableSlug(t.slug, `${p}.slug`, issues)
            if (slug) {
              if (seen.has(slug)) {
                issues.push({
                  code: 'DUPLICATE_KEY',
                  path: `${p}.slug`,
                  message: `Duplicate taxonomy tag slug "${slug}".`,
                })
              } else {
                seen.add(slug)
              }
            }
            const label = validateSafeText(t.label, `${p}.label`, issues, { min: 1, max: 80 })
            const description =
              Object.hasOwn(t, 'description') && t.description !== undefined
                ? validateSafeText(t.description, `${p}.description`, issues, { min: 1, max: 320 })
                : undefined
            if (slug && label) {
              tags.push({ slug, label, ...(description !== undefined ? { description } : {}) })
            }
          }
          taxOut.tags = tags
        }
      }

      if (Object.hasOwn(res.taxonomy, 'hubs') && res.taxonomy.hubs !== undefined) {
        if (!Array.isArray(res.taxonomy.hubs)) {
          issues.push({
            code: 'INVALID_CONFIG',
            path: 'resources.taxonomy.hubs',
            message: 'resources.taxonomy.hubs must be an array.',
          })
        } else {
          const seen = new Set<string>()
          const hubs: TaxonomyHubEntry[] = []
          for (let i = 0; i < res.taxonomy.hubs.length; i += 1) {
            const h = res.taxonomy.hubs[i]
            const p = `resources.taxonomy.hubs[${i}]`
            if (!isPlainObject(h)) {
              issues.push({ code: 'INVALID_CONFIG', path: p, message: `${p} must be a plain object.` })
              continue
            }
            rejectUnknownObjectKeys(h, HUB_ALLOWED_KEYS, p, issues)
            const slug = validatePortableSlug(h.slug, `${p}.slug`, issues)
            if (slug) {
              if (seen.has(slug)) {
                issues.push({
                  code: 'DUPLICATE_KEY',
                  path: `${p}.slug`,
                  message: `Duplicate taxonomy hub slug "${slug}".`,
                })
              } else {
                seen.add(slug)
              }
            }
            const title = validateSafeText(h.title, `${p}.title`, issues, { min: 1, max: 120 })
            const description =
              Object.hasOwn(h, 'description') && h.description !== undefined
                ? validateSafeText(h.description, `${p}.description`, issues, { min: 1, max: 320 })
                : undefined
            const collection =
              Object.hasOwn(h, 'collection') && h.collection !== undefined
                ? validatePortableSlug(h.collection, `${p}.collection`, issues)
                : undefined
            let featuredSlugs: string[] | undefined
            if (Object.hasOwn(h, 'featured_slugs') && h.featured_slugs !== undefined) {
              if (!Array.isArray(h.featured_slugs)) {
                issues.push({
                  code: 'INVALID_CONFIG',
                  path: `${p}.featured_slugs`,
                  message: `${p}.featured_slugs must be an array of portable slugs.`,
                })
              } else {
                featuredSlugs = []
                for (let j = 0; j < h.featured_slugs.length; j += 1) {
                  const fsSlug = validatePortableSlug(
                    h.featured_slugs[j],
                    `${p}.featured_slugs[${j}]`,
                    issues
                  )
                  if (fsSlug) featuredSlugs.push(fsSlug)
                }
              }
            }
            if (slug && title) {
              hubs.push({
                slug,
                title,
                ...(description !== undefined ? { description } : {}),
                ...(collection !== undefined ? { collection } : {}),
                ...(featuredSlugs !== undefined ? { featured_slugs: featuredSlugs } : {}),
              })
            }
          }
          taxOut.hubs = hubs
        }
      }

      normalized.taxonomy = taxOut
    }
  }

  // --- Domain 3: site ---
  if (Object.hasOwn(res, 'site') && res.site !== undefined) {
    if (!isPlainObject(res.site)) {
      issues.push({
        code: 'INVALID_CONFIG',
        path: 'resources.site',
        message: 'resources.site must be a plain object.',
      })
    } else {
      rejectUnknownObjectKeys(res.site, SITE_ALLOWED_KEYS, 'resources.site', issues)
      const name = validateSafeText(res.site.name, 'resources.site.name', issues, {
        min: 1,
        max: 120,
      })
      const description =
        Object.hasOwn(res.site, 'description') && res.site.description !== undefined
          ? validateSafeText(res.site.description, 'resources.site.description', issues, {
              min: 1,
              max: 320,
            })
          : undefined
      const baseUrl = validatePublicHttpsUrl(res.site.base_url, 'resources.site.base_url', issues)
      const contentRoot =
        Object.hasOwn(res.site, 'content_root') && res.site.content_root !== undefined
          ? validateSafeRelativePosixPath(
              res.site.content_root,
              'resources.site.content_root',
              issues
            )
          : undefined

      let surfacesOut: ContentSiteSurfacesConfig | undefined
      if (Object.hasOwn(res.site, 'surfaces') && res.site.surfaces !== undefined) {
        if (!isPlainObject(res.site.surfaces)) {
          issues.push({
            code: 'INVALID_CONFIG',
            path: 'resources.site.surfaces',
            message: 'resources.site.surfaces must be a plain object.',
          })
        } else {
          const sf = res.site.surfaces
          rejectUnknownObjectKeys(sf, SITE_SURFACES_KEYS, 'resources.site.surfaces', issues)
          const built: Record<string, unknown> = {}

          if (Object.hasOwn(sf, 'llms_txt') && sf.llms_txt !== undefined) {
            if (!isPlainObject(sf.llms_txt)) {
              issues.push({
                code: 'INVALID_CONFIG',
                path: 'resources.site.surfaces.llms_txt',
                message: 'llms_txt must be a plain object.',
              })
            } else {
              rejectUnknownObjectKeys(
                sf.llms_txt,
                LLMS_SURFACE_KEYS,
                'resources.site.surfaces.llms_txt',
                issues
              )
              if (typeof sf.llms_txt.enabled !== 'boolean') {
                issues.push({
                  code: 'INVALID_CONFIG',
                  path: 'resources.site.surfaces.llms_txt.enabled',
                  message: 'llms_txt.enabled must be a boolean.',
                })
              }
              const lp =
                Object.hasOwn(sf.llms_txt, 'path') && sf.llms_txt.path !== undefined
                  ? validateSafeSiteRoutePath(
                      sf.llms_txt.path,
                      'resources.site.surfaces.llms_txt.path',
                      issues
                    )
                  : undefined
              if (
                Object.hasOwn(sf.llms_txt, 'include_full') &&
                sf.llms_txt.include_full !== undefined &&
                typeof sf.llms_txt.include_full !== 'boolean'
              ) {
                issues.push({
                  code: 'INVALID_CONFIG',
                  path: 'resources.site.surfaces.llms_txt.include_full',
                  message: 'llms_txt.include_full must be a boolean.',
                })
              }
              const twinPrefix =
                Object.hasOwn(sf.llms_txt, 'twin_prefix') && sf.llms_txt.twin_prefix !== undefined
                  ? validateSafeSiteRoutePath(
                      sf.llms_txt.twin_prefix,
                      'resources.site.surfaces.llms_txt.twin_prefix',
                      issues
                    )
                  : undefined
              built.llms_txt = {
                enabled: sf.llms_txt.enabled === true,
                ...(lp !== undefined ? { path: lp } : {}),
                ...(sf.llms_txt.include_full !== undefined
                  ? { include_full: sf.llms_txt.include_full === true }
                  : {}),
                ...(twinPrefix !== undefined ? { twin_prefix: twinPrefix } : {}),
              }
            }
          }

          for (const key of ['sitemap', 'rss'] as const) {
            if (Object.hasOwn(sf, key) && sf[key] !== undefined) {
              const entry = sf[key]
              const ep = `resources.site.surfaces.${key}`
              if (!isPlainObject(entry)) {
                issues.push({ code: 'INVALID_CONFIG', path: ep, message: `${ep} must be a plain object.` })
              } else {
                rejectUnknownObjectKeys(entry, SIMPLE_SURFACE_KEYS, ep, issues)
                if (typeof entry.enabled !== 'boolean') {
                  issues.push({
                    code: 'INVALID_CONFIG',
                    path: `${ep}.enabled`,
                    message: `${ep}.enabled must be a boolean.`,
                  })
                }
                const sp =
                  Object.hasOwn(entry, 'path') && entry.path !== undefined
                    ? validateSafeSiteRoutePath(entry.path, `${ep}.path`, issues)
                    : undefined
                built[key] = {
                  enabled: entry.enabled === true,
                  ...(sp !== undefined ? { path: sp } : {}),
                }
              }
            }
          }

          if (Object.hasOwn(sf, 'docs_nav') && sf.docs_nav !== undefined) {
            const dn = sf.docs_nav
            const ep = 'resources.site.surfaces.docs_nav'
            if (!isPlainObject(dn)) {
              issues.push({ code: 'INVALID_CONFIG', path: ep, message: `${ep} must be a plain object.` })
            } else {
              rejectUnknownObjectKeys(dn, DOCS_NAV_SURFACE_KEYS, ep, issues)
              if (typeof dn.enabled !== 'boolean') {
                issues.push({
                  code: 'INVALID_CONFIG',
                  path: `${ep}.enabled`,
                  message: `${ep}.enabled must be a boolean.`,
                })
              }
              const defaultGroupBy =
                Object.hasOwn(dn, 'default_group_by') && dn.default_group_by !== undefined
                  ? validateSafeText(dn.default_group_by, `${ep}.default_group_by`, issues, {
                      min: 1,
                      max: 64,
                    })
                  : undefined
              let groupOrder: 'first-seen' | 'min-order' | undefined
              if (Object.hasOwn(dn, 'group_order') && dn.group_order !== undefined) {
                if (dn.group_order !== 'first-seen' && dn.group_order !== 'min-order') {
                  issues.push({
                    code: 'INVALID_CONFIG',
                    path: `${ep}.group_order`,
                    message: `${ep}.group_order must be "first-seen" or "min-order".`,
                  })
                } else {
                  groupOrder = dn.group_order
                }
              }
              built.docs_nav = {
                enabled: dn.enabled === true,
                ...(defaultGroupBy !== undefined ? { default_group_by: defaultGroupBy } : {}),
                ...(groupOrder !== undefined ? { group_order: groupOrder } : {}),
              }
            }
          }

          surfacesOut = built as ContentSiteSurfacesConfig
        }
      }

      if (name && baseUrl) {
        normalized.site = {
          name,
          ...(description !== undefined ? { description } : {}),
          base_url: baseUrl,
          ...(contentRoot !== undefined ? { content_root: contentRoot } : {}),
          ...(surfacesOut !== undefined ? { surfaces: surfacesOut } : {}),
        }
      }
    }
  }

  // --- Domain 4: theme ---
  if (Object.hasOwn(res, 'theme') && res.theme !== undefined) {
    if (!isPlainObject(res.theme)) {
      issues.push({
        code: 'INVALID_CONFIG',
        path: 'resources.theme',
        message: 'resources.theme must be a plain object.',
      })
    } else {
      rejectUnknownObjectKeys(res.theme, THEME_ALLOWED_KEYS, 'resources.theme', issues)
      let preset: ContentThemePreset | undefined
      if (
        typeof res.theme.preset !== 'string' ||
        !(DS_THEME_PRESETS as readonly string[]).includes(res.theme.preset)
      ) {
        issues.push({
          code: 'INVALID_CONFIG',
          path: 'resources.theme.preset',
          message: `resources.theme.preset must be one of: ${DS_THEME_PRESETS.join(', ')}.`,
        })
      } else {
        preset = res.theme.preset as ContentThemePreset
      }

      let accent: string | undefined
      if (Object.hasOwn(res.theme, 'accent') && res.theme.accent !== undefined) {
        if (
          typeof res.theme.accent !== 'string' ||
          hasControlChar(res.theme.accent) ||
          hasLoneSurrogate(res.theme.accent) ||
          UNSAFE_CSS_PATTERN.test(res.theme.accent) ||
          !SAFE_COLOR_PATTERN.test(res.theme.accent)
        ) {
          issues.push({
            code: 'INVALID_CONFIG',
            path: 'resources.theme.accent',
            message: 'resources.theme.accent must be a safe hex or CSS color function token.',
          })
        } else {
          accent = res.theme.accent
        }
      }

      const fontFields: Partial<Record<'font_display' | 'font_body' | 'font_mono', string>> = {}
      for (const fk of ['font_display', 'font_body', 'font_mono'] as const) {
        if (Object.hasOwn(res.theme, fk) && res.theme[fk] !== undefined) {
          const val = res.theme[fk]
          if (
            typeof val !== 'string' ||
            val.trim().length === 0 ||
            hasControlChar(val) ||
            hasLoneSurrogate(val) ||
            UNSAFE_CSS_PATTERN.test(val) ||
            !SAFE_FONT_PATTERN.test(val)
          ) {
            issues.push({
              code: 'INVALID_CONFIG',
              path: `resources.theme.${fk}`,
              message: `resources.theme.${fk} must be a safe font token string without CSS injection characters.`,
            })
          } else {
            fontFields[fk] = val
          }
        }
      }

      let surfaceMode: ContentSurfaceMode | undefined
      if (Object.hasOwn(res.theme, 'surface_mode') && res.theme.surface_mode !== undefined) {
        if (
          typeof res.theme.surface_mode !== 'string' ||
          !(SURFACE_MODES as readonly string[]).includes(res.theme.surface_mode)
        ) {
          issues.push({
            code: 'INVALID_CONFIG',
            path: 'resources.theme.surface_mode',
            message: `resources.theme.surface_mode must be one of: ${SURFACE_MODES.join(', ')}.`,
          })
        } else {
          surfaceMode = res.theme.surface_mode as ContentSurfaceMode
        }
      }

      if (preset) {
        normalized.theme = {
          preset,
          ...(accent !== undefined ? { accent } : {}),
          ...fontFields,
          ...(surfaceMode !== undefined ? { surface_mode: surfaceMode } : {}),
        }
      }
    }
  }

  // --- Domain 5: providers ---
  if (Object.hasOwn(res, 'providers') && res.providers !== undefined) {
    if (!isPlainObject(res.providers)) {
      issues.push({
        code: 'INVALID_CONFIG',
        path: 'resources.providers',
        message: 'resources.providers must be a plain object.',
      })
    } else {
      rejectUnknownObjectKeys(res.providers, PROVIDERS_ALLOWED_KEYS, 'resources.providers', issues)
      const provOut: {
        github?: ContentGitHubProviderConfig
        blob?: ContentBlobProviderConfig
        search?: ContentSearchProviderConfig
      } = {}

      if (Object.hasOwn(res.providers, 'github') && res.providers.github !== undefined) {
        const gh = res.providers.github
        const p = 'resources.providers.github'
        if (!isPlainObject(gh)) {
          issues.push({ code: 'INVALID_CONFIG', path: p, message: `${p} must be a plain object.` })
        } else {
          rejectUnknownObjectKeys(gh, GITHUB_PROVIDER_KEYS, p, issues)
          if (typeof gh.enabled !== 'boolean') {
            issues.push({ code: 'INVALID_CONFIG', path: `${p}.enabled`, message: `${p}.enabled must be boolean.` })
          }
          let repo = ''
          if (
            typeof gh.repo !== 'string' ||
            !GITHUB_REPO_PATTERN.test(gh.repo) ||
            gh.repo.includes('..') ||
            gh.repo.split('/').some((seg) => seg === '.' || seg === '..' || seg.endsWith('.'))
          ) {
            issues.push({
              code: 'INVALID_CONFIG',
              path: `${p}.repo`,
              message: `${p}.repo must use clean "owner/repo" format without traversal segments.`,
            })
          } else {
            repo = gh.repo
          }
          const branch =
            validateSafeText(gh.branch, `${p}.branch`, issues, { min: 1, max: 120 }) ?? ''
          const deployBranch =
            Object.hasOwn(gh, 'deploy_branch') && gh.deploy_branch !== undefined
              ? validateSafeText(gh.deploy_branch, `${p}.deploy_branch`, issues, {
                  min: 1,
                  max: 120,
                })
              : undefined
          if (deployBranch && branch && deployBranch === branch) {
            issues.push({
              code: 'INVALID_CONFIG',
              path: `${p}.branch`,
              message: `${p}.branch must not equal deploy_branch ("${deployBranch}").`,
            })
          }
          const basePath =
            Object.hasOwn(gh, 'base_path') && gh.base_path !== undefined
              ? validateSafeRelativePosixPath(gh.base_path, `${p}.base_path`, issues, {
                  allowEmpty: true,
                })
              : undefined
          let mode: 'direct' | 'pull-request' | undefined
          if (Object.hasOwn(gh, 'mode') && gh.mode !== undefined) {
            if (gh.mode !== 'direct' && gh.mode !== 'pull-request') {
              issues.push({
                code: 'INVALID_CONFIG',
                path: `${p}.mode`,
                message: `${p}.mode must be "direct" or "pull-request".`,
              })
            } else {
              mode = gh.mode
            }
          }
          const apiBaseUrl =
            Object.hasOwn(gh, 'api_base_url') && gh.api_base_url !== undefined
              ? validatePublicHttpsUrl(gh.api_base_url, `${p}.api_base_url`, issues)
              : undefined
          const tokenRef = validateOptionalSecretRefField(gh, 'token_ref', p, issues)

          let appOut: ContentGitHubProviderConfig['app']
          if (Object.hasOwn(gh, 'app') && gh.app !== undefined) {
            if (gh.app === null) {
              appOut = null
            } else if (!isPlainObject(gh.app)) {
              issues.push({
                code: 'INVALID_CONFIG',
                path: `${p}.app`,
                message: `${p}.app must be null or a plain object.`,
              })
            } else {
              rejectUnknownObjectKeys(gh.app, GITHUB_APP_KEYS, `${p}.app`, issues)
              const appIdRef = validateOptionalSecretRefField(gh.app, 'app_id_ref', `${p}.app`, issues, {
                allowNull: false,
              }) as SecretRef | undefined
              const installRef = validateOptionalSecretRefField(
                gh.app,
                'installation_id_ref',
                `${p}.app`,
                issues,
                { allowNull: false }
              ) as SecretRef | undefined
              const pkRef = validateOptionalSecretRefField(
                gh.app,
                'private_key_ref',
                `${p}.app`,
                issues,
                { allowNull: false }
              ) as SecretRef | undefined
              if (!pkRef) {
                issues.push({
                  code: 'INVALID_SECRET_REF',
                  path: `${p}.app.private_key_ref`,
                  message: `${p}.app.private_key_ref is required and must be a valid $secretRef.`,
                })
              } else {
                appOut = {
                  ...(appIdRef ? { app_id_ref: appIdRef } : {}),
                  ...(installRef ? { installation_id_ref: installRef } : {}),
                  private_key_ref: pkRef,
                }
              }
            }
          }

          if (repo && branch) {
            provOut.github = {
              enabled: gh.enabled === true,
              repo,
              branch,
              ...(deployBranch !== undefined ? { deploy_branch: deployBranch } : {}),
              ...(basePath !== undefined ? { base_path: basePath } : {}),
              ...(mode !== undefined ? { mode } : {}),
              ...(apiBaseUrl !== undefined ? { api_base_url: apiBaseUrl } : {}),
              ...(tokenRef !== undefined ? { token_ref: tokenRef } : {}),
              ...(appOut !== undefined ? { app: appOut } : {}),
            }
          }
        }
      }

      if (Object.hasOwn(res.providers, 'blob') && res.providers.blob !== undefined) {
        const bl = res.providers.blob
        const p = 'resources.providers.blob'
        if (!isPlainObject(bl)) {
          issues.push({ code: 'INVALID_CONFIG', path: p, message: `${p} must be a plain object.` })
        } else {
          rejectUnknownObjectKeys(bl, BLOB_PROVIDER_KEYS, p, issues)
          if (typeof bl.enabled !== 'boolean') {
            issues.push({ code: 'INVALID_CONFIG', path: `${p}.enabled`, message: `${p}.enabled must be boolean.` })
          }
          let provider: ContentBlobProvider | undefined
          if (
            typeof bl.provider !== 'string' ||
            !(BLOB_PROVIDERS as readonly string[]).includes(bl.provider)
          ) {
            issues.push({
              code: 'INVALID_CONFIG',
              path: `${p}.provider`,
              message: `${p}.provider must be one of: ${BLOB_PROVIDERS.join(', ')}.`,
            })
          } else {
            provider = bl.provider as ContentBlobProvider
          }
          const prefix =
            Object.hasOwn(bl, 'prefix') && bl.prefix !== undefined
              ? validateSafeRelativePosixPath(bl.prefix, `${p}.prefix`, issues, { allowEmpty: true })
              : undefined
          const tokenRef = validateOptionalSecretRefField(bl, 'token_ref', p, issues)
          if (provider) {
            provOut.blob = {
              enabled: bl.enabled === true,
              provider,
              ...(prefix !== undefined ? { prefix } : {}),
              ...(tokenRef !== undefined ? { token_ref: tokenRef } : {}),
            }
          }
        }
      }

      if (Object.hasOwn(res.providers, 'search') && res.providers.search !== undefined) {
        const sr = res.providers.search
        const p = 'resources.providers.search'
        if (!isPlainObject(sr)) {
          issues.push({ code: 'INVALID_CONFIG', path: p, message: `${p} must be a plain object.` })
        } else {
          rejectUnknownObjectKeys(sr, SEARCH_PROVIDER_KEYS, p, issues)
          if (typeof sr.enabled !== 'boolean') {
            issues.push({ code: 'INVALID_CONFIG', path: `${p}.enabled`, message: `${p}.enabled must be boolean.` })
          }
          let engine: ContentSearchEngine | undefined
          if (
            typeof sr.engine !== 'string' ||
            !(SEARCH_ENGINES as readonly string[]).includes(sr.engine)
          ) {
            issues.push({
              code: 'INVALID_CONFIG',
              path: `${p}.engine`,
              message: `${p}.engine must be one of: ${SEARCH_ENGINES.join(', ')}.`,
            })
          } else {
            engine = sr.engine as ContentSearchEngine
          }
          const endpointUrl =
            Object.hasOwn(sr, 'endpoint_url') && sr.endpoint_url !== undefined
              ? validatePublicHttpsUrl(sr.endpoint_url, `${p}.endpoint_url`, issues)
              : undefined
          const indexName =
            Object.hasOwn(sr, 'index_name') && sr.index_name !== undefined
              ? validateSafeText(sr.index_name, `${p}.index_name`, issues, { min: 1, max: 120 })
              : undefined
          const apiKeyRef = validateOptionalSecretRefField(sr, 'api_key_ref', p, issues)
          if (engine) {
            provOut.search = {
              enabled: sr.enabled === true,
              engine,
              ...(endpointUrl !== undefined ? { endpoint_url: endpointUrl } : {}),
              ...(indexName !== undefined ? { index_name: indexName } : {}),
              ...(apiKeyRef !== undefined ? { api_key_ref: apiKeyRef } : {}),
            }
          }
        }
      }

      normalized.providers = provOut
    }
  }

  // --- Domain 6: surfaces (Estate surface capability declaration) ---
  if (Object.hasOwn(res, 'surfaces') && res.surfaces !== undefined) {
    if (!isPlainObject(res.surfaces)) {
      issues.push({
        code: 'INVALID_CONFIG',
        path: 'resources.surfaces',
        message: 'resources.surfaces must be a plain object.',
      })
    } else {
      const sd = res.surfaces
      rejectUnknownObjectKeys(sd, SURFACES_DECL_KEYS, 'resources.surfaces', issues)
      if (sd.http_api !== 'not_applicable_stateless_toolkit') {
        issues.push({
          code: 'INVALID_CONFIG',
          path: 'resources.surfaces.http_api',
          message:
            'resources.surfaces.http_api must be "not_applicable_stateless_toolkit" for this stateless Git-native toolkit.',
        })
      }
      if (
        Object.hasOwn(sd, 'db_multi_tenant') &&
        sd.db_multi_tenant !== undefined &&
        sd.db_multi_tenant !== 'not_applicable_stateless_toolkit'
      ) {
        issues.push({
          code: 'INVALID_CONFIG',
          path: 'resources.surfaces.db_multi_tenant',
          message:
            'resources.surfaces.db_multi_tenant must be "not_applicable_stateless_toolkit".',
        })
      }
      for (const k of ['json_files', 'cli', 'mcp'] as const) {
        if (Object.hasOwn(sd, k) && sd[k] !== undefined && sd[k] !== 'supported') {
          issues.push({
            code: 'INVALID_CONFIG',
            path: `resources.surfaces.${k}`,
            message: `resources.surfaces.${k} must be "supported".`,
          })
        }
      }
      normalized.surfaces = {
        http_api: 'not_applicable_stateless_toolkit',
        ...(sd.db_multi_tenant !== undefined
          ? { db_multi_tenant: 'not_applicable_stateless_toolkit' as const }
          : {}),
        ...(sd.json_files !== undefined ? { json_files: 'supported' as const } : {}),
        ...(sd.cli !== undefined ? { cli: 'supported' as const } : {}),
        ...(sd.mcp !== undefined ? { mcp: 'supported' as const } : {}),
      }
    }
  }

  if (issues.length > 0) {
    return {
      ok: false,
      valid: false,
      envelope: null,
      revision: null,
      content_sha256: null,
      issues,
      warnings,
    }
  }

  const envelope = buildContentConfigEnvelope(normalized)

  // Verify declared content_sha256 in constant time when provided
  if (declaredSha !== undefined && options.verifyDeclaredHash !== false) {
    // Compare against both canonicalized normalized resources and raw input resources so
    // callers with exact pre-computed hashes pass while tampered hashes fail closed.
    const rawSha = computeContentConfigSha256(res)
    if (
      !constantTimeEqualStrings(declaredSha, envelope.content_sha256) &&
      !constantTimeEqualStrings(declaredSha, rawSha)
    ) {
      issues.push({
        code: 'HASH_MISMATCH',
        path: 'content_sha256',
        message: `Declared content_sha256 (${declaredSha}) does not match computed digest (${envelope.content_sha256}).`,
      })
      return {
        ok: false,
        valid: false,
        envelope: null,
        revision: null,
        content_sha256: null,
        issues,
        warnings,
      }
    }
  }

  return {
    ok: true,
    valid: true,
    envelope,
    revision: formatContentConfigRevision(envelope.content_sha256),
    content_sha256: envelope.content_sha256,
    issues: [],
    warnings,
  }
}

// ---------------------------------------------------------------------------
// Overlay Merge (prototype/getter/sparse-array safe, atomic $secretRef, keyed arrays)
// ---------------------------------------------------------------------------

const OVERLAY_ALLOWED_KEYS = new Set(['schema', 'schema_version', 'resources'])

function mergeKeyedArray(
  baseList: unknown,
  overlayList: unknown,
  keyField: 'id' | 'slug',
  path: string
): JsonValue[] {
  if (!Array.isArray(overlayList)) {
    throw new ContentConfigError(
      'INVALID_CONFIG',
      `Overlay ${path} must be an array of objects keyed by "${keyField}".`,
      path
    )
  }
  const result: JsonObject[] = []
  const indexByKey = new Map<string, number>()

  if (baseList !== undefined) {
    if (!Array.isArray(baseList)) {
      throw new ContentConfigError(
        'INVALID_CONFIG',
        `Base ${path} must be an array of objects keyed by "${keyField}".`,
        path
      )
    }
    for (let i = 0; i < baseList.length; i += 1) {
      const item = baseList[i]
      if (!isPlainObject(item) || typeof item[keyField] !== 'string' || !item[keyField]) {
        throw new ContentConfigError(
          'INVALID_CONFIG',
          `Base ${path}[${i}] must be a plain object with string "${keyField}".`,
          `${path}[${i}]`
        )
      }
      const key = item[keyField] as string
      if (indexByKey.has(key)) {
        throw new ContentConfigError(
          'DUPLICATE_KEY',
          `Duplicate base key "${key}" in ${path}.`,
          `${path}[${i}].${keyField}`
        )
      }
      indexByKey.set(key, result.length)
      result.push(canonicalizeJsonValue(item) as JsonObject)
    }
  }

  const seenOverlayKeys = new Set<string>()
  for (let i = 0; i < overlayList.length; i += 1) {
    const item = overlayList[i]
    if (!isPlainObject(item) || typeof item[keyField] !== 'string' || !item[keyField]) {
      throw new ContentConfigError(
        'INVALID_CONFIG',
        `Overlay ${path}[${i}] must be a plain object with string "${keyField}".`,
        `${path}[${i}]`
      )
    }
    const key = item[keyField] as string
    if (seenOverlayKeys.has(key)) {
      throw new ContentConfigError(
        'DUPLICATE_KEY',
        `Duplicate overlay key "${key}" in ${path}.`,
        `${path}[${i}].${keyField}`
      )
    }
    seenOverlayKeys.add(key)

    const existingIdx = indexByKey.get(key)
    if (existingIdx !== undefined) {
      result[existingIdx] = mergePlainObjectsSafe(
        result[existingIdx]!,
        item,
        `${path}[${key}]`,
        0
      ) as JsonObject
    } else {
      indexByKey.set(key, result.length)
      result.push(canonicalizeJsonValue(item) as JsonObject)
    }
  }

  return result
}

function mergePlainObjectsSafe(
  left: unknown,
  right: unknown,
  path: string,
  depth: number
): JsonValue {
  if (depth > CANONICAL_DEFAULT_MAX_DEPTH) {
    throw new ContentConfigError(
      'CANONICAL_JSON_ERROR',
      `Overlay merge depth exceeds limit (${CANONICAL_DEFAULT_MAX_DEPTH}) at ${path}.`,
      path
    )
  }
  if (right === undefined) return canonicalizeJsonValue(left)

  // Atomic replacement for { "$secretRef": ... } objects (never merge into them)
  if (isPlainObject(right) && Object.hasOwn(right, '$secretRef')) {
    if (left !== undefined) canonicalizeJsonValue(left)
    return canonicalizeJsonValue(right)
  }
  if (isPlainObject(left) && Object.hasOwn(left, '$secretRef')) {
    return canonicalizeJsonValue(right)
  }

  if (isPlainObject(left) && isPlainObject(right)) {
    const out: JsonObject = {}
    const leftEntries = validateObjectEntries(left, path)
    const rightEntries = validateObjectEntries(right, path)
    const rightMap = new Map<string, unknown>(rightEntries)

    for (const [k, lVal] of leftEntries) {
      const childPath = path ? `${path}.${k}` : k
      const mergedVal = rightMap.has(k)
        ? mergePlainObjectsSafe(lVal, rightMap.get(k), childPath, depth + 1)
        : canonicalizeJsonValue(lVal)
      Object.defineProperty(out, k, {
        value: mergedVal,
        enumerable: true,
        writable: true,
        configurable: true,
      })
    }
    for (const [k, rVal] of rightEntries) {
      if (Object.hasOwn(out, k)) continue
      const childPath = path ? `${path}.${k}` : k
      Object.defineProperty(out, k, {
        value: canonicalizeJsonValue(rVal),
        enumerable: true,
        writable: true,
        configurable: true,
      })
      void childPath
    }
    return out
  }

  if (left !== undefined) canonicalizeJsonValue(left)
  return canonicalizeJsonValue(right)
}

/**
 * Safely merges a base `archway.content.config.v1` object with an environment overlay object:
 * - Guards both base and overlay against prototype pollution, getters, sparse arrays, cycles, and depth/byte DoS.
 * - Deep-merges singleton domains (`site`, `theme`, `providers`, `surfaces`).
 * - Atomically replaces `{ "$secretRef": ... }` leaf objects.
 * - Performs keyed upsert on `content_types` (by `id`) and `taxonomy.{categories,tags,hubs}` (by `slug`),
 *   rejecting duplicate keys within base or overlay.
 */
function assertSafeBeforeCanonicalize(value: unknown, basePath: string): void {
  const findings = scanForRawSecrets(value, { basePath })
  const forbidden = findings.find((f) => f.code === 'FORBIDDEN_KEY')
  if (forbidden) {
    throw new ContentConfigError('FORBIDDEN_KEY', forbidden.message, forbidden.path)
  }
  if (findings.length > 0) {
    throw new RawSecretError(findings)
  }
  assertNoUndefinedOwnProperties(value, basePath)
}

export function mergeContentConfigOverlay(base: unknown, overlay: unknown): Record<string, unknown> {
  // Scan raw base and overlay BEFORE canonicalization so undefined-valued properties on
  // hybrid $secretRef objects or unknown overlay keys can never be silently stripped.
  assertSafeBeforeCanonicalize(base, 'base')
  assertSafeBeforeCanonicalize(overlay, 'overlay')

  // Fail-closed structural safety walk on BOTH base and overlay up front.
  let safeBase: JsonValue
  let safeOverlay: JsonValue
  try {
    safeBase = canonicalizeJsonValue(base)
    safeOverlay = canonicalizeJsonValue(overlay)
  } catch (error) {
    if (error instanceof CanonicalJsonError) {
      throw new ContentConfigError(
        error.code === 'FORBIDDEN_KEY' ? 'FORBIDDEN_KEY' : 'CANONICAL_JSON_ERROR',
        error.message,
        error.path
      )
    }
    throw error
  }

  if (!isPlainObject(safeBase)) {
    throw new ContentConfigError('INVALID_CONFIG', 'Base config must be a plain JSON object.', '$')
  }
  if (!isPlainObject(safeOverlay)) {
    throw new ContentConfigError('INVALID_CONFIG', 'Overlay config must be a plain JSON object.', '$')
  }

  // Validate overlay top-level keys strictly
  for (const key of Object.getOwnPropertyNames(safeOverlay)) {
    if (!OVERLAY_ALLOWED_KEYS.has(key)) {
      throw new ContentConfigError(
        'UNKNOWN_KEY',
        `Unexpected top-level property "${key}" in overlay config.`,
        key
      )
    }
  }
  if (safeOverlay.schema !== undefined && safeOverlay.schema !== CONTENT_CONFIG_SCHEMA_ID) {
    throw new ContentConfigError(
      'INVALID_CONFIG',
      `Overlay schema must equal "${CONTENT_CONFIG_SCHEMA_ID}" when provided.`,
      'schema'
    )
  }
  if (
    safeOverlay.schema_version !== undefined &&
    safeOverlay.schema_version !== CONTENT_CONFIG_SCHEMA_VERSION
  ) {
    throw new ContentConfigError(
      'INVALID_CONFIG',
      `Overlay schema_version must equal "${CONTENT_CONFIG_SCHEMA_VERSION}" when provided.`,
      'schema_version'
    )
  }
  if (!isPlainObject(safeBase.resources)) {
    throw new ContentConfigError('INVALID_CONFIG', 'Base config.resources must be a plain object.', 'resources')
  }
  if (!isPlainObject(safeOverlay.resources)) {
    throw new ContentConfigError(
      'INVALID_CONFIG',
      'Overlay config.resources must be a plain object.',
      'resources'
    )
  }

  const baseRes = safeBase.resources as Record<string, unknown>
  const ovRes = safeOverlay.resources as Record<string, unknown>
  const mergedRes: Record<string, unknown> = {}

  for (const [k, v] of Object.entries(baseRes)) {
    Object.defineProperty(mergedRes, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }

  for (const [k, ovVal] of Object.entries(ovRes)) {
    if (k === 'content_types') {
      mergedRes.content_types = mergeKeyedArray(
        baseRes.content_types,
        ovVal,
        'id',
        'resources.content_types'
      )
      continue
    }
    if (k === 'taxonomy') {
      if (!isPlainObject(ovVal)) {
        throw new ContentConfigError(
          'INVALID_CONFIG',
          'Overlay resources.taxonomy must be a plain object.',
          'resources.taxonomy'
        )
      }
      const baseTax = isPlainObject(baseRes.taxonomy) ? baseRes.taxonomy : {}
      const taxMerged: Record<string, unknown> = { ...baseTax }
      for (const [tk, tv] of Object.entries(ovVal)) {
        if (tk === 'categories' || tk === 'tags' || tk === 'hubs') {
          taxMerged[tk] = mergeKeyedArray(baseTax[tk], tv, 'slug', `resources.taxonomy.${tk}`)
        } else {
          // Preserve unknown key so strict validator reports UNKNOWN_KEY rather than silently stripping!
          taxMerged[tk] = tv
        }
      }
      mergedRes.taxonomy = taxMerged
      continue
    }
    mergedRes[k] = mergePlainObjectsSafe(baseRes[k], ovVal, `resources.${k}`, 0)
  }

  // Omit stale base `content_sha256` after overlay merge so validation computes the fresh hash;
  // preserve any extra base keys so strict validation catches unknown base keys.
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(safeBase)) {
    if (k === 'content_sha256' || k === 'resources') continue
    Object.defineProperty(out, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  out.resources = mergedRes
  return out
}

// ---------------------------------------------------------------------------
// Deterministic Diff & Risk Engine (`diffContentConfigV1`)
// ---------------------------------------------------------------------------

export type ContentDiffAction = 'create' | 'update' | 'delete' | 'unchanged'
export type ContentRiskLevel = 'none' | 'low' | 'medium' | 'high'

export interface ContentDiffOperation {
  readonly action: ContentDiffAction
  readonly resource: string
  readonly key: string
  readonly path: string
  readonly before?: JsonValue
  readonly after?: JsonValue
}

export interface ContentDiffSummary {
  readonly create: number
  readonly update: number
  readonly delete: number
  readonly unchanged: number
}

export interface ContentRiskSummary {
  readonly level: ContentRiskLevel
  readonly reasons: readonly string[]
}

export interface ContentConfigDiffPlan {
  readonly schema: typeof CONTENT_CONFIG_SCHEMA_ID
  readonly schema_version: typeof CONTENT_CONFIG_SCHEMA_VERSION
  readonly base_revision: string
  readonly base_content_sha256: string
  readonly desired_revision: string
  readonly desired_content_sha256: string
  readonly effective_preview_revision: string
  readonly effective_preview_sha256: string
  readonly prune: boolean
  readonly in_sync: boolean
  readonly has_changes: boolean
  readonly plan_hash: string
  readonly summary: ContentDiffSummary
  readonly risk: ContentRiskSummary
  readonly operations: readonly ContentDiffOperation[]
  readonly unmanaged: readonly string[]
}

function bumpRisk(current: ContentRiskLevel, candidate: ContentRiskLevel): ContentRiskLevel {
  const rank: Record<ContentRiskLevel, number> = { none: 0, low: 1, medium: 2, high: 3 }
  return rank[candidate] > rank[current] ? candidate : current
}

function jsonEqual(a: unknown, b: unknown): boolean {
  return canonicalJsonStringify(a) === canonicalJsonStringify(b)
}

function diffKeyedList<T extends object>(
  currentList: readonly T[] | undefined,
  desiredList: readonly T[],
  getKey: (item: T) => string,
  resourceName: string,
  basePath: string,
  prune: boolean,
  operations: ContentDiffOperation[],
  unmanaged: string[]
): T[] {
  const currMap = new Map<string, T>()
  const currOrder: string[] = []
  for (const item of currentList ?? []) {
    const k = getKey(item)
    currMap.set(k, item)
    currOrder.push(k)
  }
  const desiredMap = new Map<string, T>()
  const desiredOrder: string[] = []
  for (const item of desiredList) {
    const k = getKey(item)
    desiredMap.set(k, item)
    desiredOrder.push(k)
  }

  const allKeys = [...new Set([...currOrder, ...desiredOrder])].toSorted(compareCodePoints)
  for (const key of allKeys) {
    const before = currMap.get(key)
    const after = desiredMap.get(key)
    const opPath = `${basePath}.${key}`
    if (before === undefined && after !== undefined) {
      operations.push({
        action: 'create',
        resource: resourceName,
        key,
        path: opPath,
        after: canonicalizeJsonValue(after),
      })
    } else if (before !== undefined && after === undefined) {
      if (prune) {
        operations.push({
          action: 'delete',
          resource: resourceName,
          key,
          path: opPath,
          before: canonicalizeJsonValue(before),
        })
      } else {
        unmanaged.push(`${resourceName}.${key}`)
      }
    } else if (before !== undefined && after !== undefined) {
      if (jsonEqual(before, after)) {
        operations.push({
          action: 'unchanged',
          resource: resourceName,
          key,
          path: opPath,
          before: canonicalizeJsonValue(before),
          after: canonicalizeJsonValue(after),
        })
      } else {
        operations.push({
          action: 'update',
          resource: resourceName,
          key,
          path: opPath,
          before: canonicalizeJsonValue(before),
          after: canonicalizeJsonValue(after),
        })
      }
    }
  }

  // Build effective list deterministically:
  // - When prune === true: exact desiredList order.
  // - When prune === false: preserve unmanaged items in their existing relative positions,
  //   slot managed items in desiredOrder, and append newly created items at the end.
  let effective: T[]
  if (prune) {
    effective = [...desiredList]
  } else {
    const existingManagedDesired = desiredOrder.filter((k) => currMap.has(k))
    let managedCursor = 0
    effective = []
    for (const k of currOrder) {
      if (!desiredMap.has(k)) {
        effective.push(currMap.get(k)!)
      } else {
        const nextDesiredKey = existingManagedDesired[managedCursor]!
        managedCursor += 1
        effective.push(desiredMap.get(nextDesiredKey)!)
      }
    }
    for (const k of desiredOrder) {
      if (!currMap.has(k)) {
        effective.push(desiredMap.get(k)!)
      }
    }
  }

  // Emit an explicit reorder update operation when array order changes even if all items are unchanged,
  // preserving the invariant: `in_sync === true` ALWAYS implies `effective_preview_sha256 === base_content_sha256`.
  const effectiveOrder = effective.map(getKey)
  const orderChanged =
    currOrder.length === effectiveOrder.length &&
    currOrder.some((k, idx) => k !== effectiveOrder[idx])
  if (orderChanged) {
    operations.push({
      action: 'update',
      resource: resourceName,
      key: '__order__',
      path: `${basePath}.__order__`,
      before: currOrder,
      after: effectiveOrder,
    })
  }

  if (currentList === undefined && desiredList.length === 0) {
    operations.push({
      action: 'create',
      resource: resourceName,
      key: basePath.split('.').pop() ?? resourceName,
      path: basePath,
      after: [],
    })
  }

  return effective
}

function diffSingleton(
  before: unknown,
  after: unknown,
  resourceName: string,
  key: string,
  path: string,
  operations: ContentDiffOperation[]
): void {
  if (before === undefined) {
    operations.push({
      action: 'create',
      resource: resourceName,
      key,
      path,
      after: canonicalizeJsonValue(after),
    })
  } else if (jsonEqual(before, after)) {
    operations.push({
      action: 'unchanged',
      resource: resourceName,
      key,
      path,
      before: canonicalizeJsonValue(before),
      after: canonicalizeJsonValue(after),
    })
  } else {
    operations.push({
      action: 'update',
      resource: resourceName,
      key,
      path,
      before: canonicalizeJsonValue(before),
      after: canonicalizeJsonValue(after),
    })
  }
}

export function computeEffectiveResourcesAndDiff(
  current: ContentConfigEnvelope,
  desired: ContentConfigEnvelope,
  options: { readonly prune?: boolean } = {}
): { readonly plan: ContentConfigDiffPlan; readonly effective: ContentConfigEnvelope } {
  const prune = options.prune === true
  const operations: ContentDiffOperation[] = []
  const unmanaged: string[] = []

  const cur = current.resources
  const des = desired.resources

  // Start effective resources from current so omitted optional domains are preserved untouched!
  const eff: {
    content_types?: readonly ContentTypeConfigEntry[]
    taxonomy?: ContentTaxonomyConfig
    site?: ContentSiteConfig
    theme?: ContentThemeConfig
    providers?: ContentProvidersConfig
    surfaces?: ContentSurfacesDeclaration
  } = {
    ...(cur.content_types !== undefined ? { content_types: cur.content_types } : {}),
    ...(cur.taxonomy !== undefined ? { taxonomy: cur.taxonomy } : {}),
    ...(cur.site !== undefined ? { site: cur.site } : {}),
    ...(cur.theme !== undefined ? { theme: cur.theme } : {}),
    ...(cur.providers !== undefined ? { providers: cur.providers } : {}),
    ...(cur.surfaces !== undefined ? { surfaces: cur.surfaces } : {}),
  }

  // 1. content_types
  if (des.content_types !== undefined) {
    eff.content_types = diffKeyedList(
      cur.content_types,
      des.content_types,
      (item) => item.id,
      'content_types',
      'resources.content_types',
      prune,
      operations,
      unmanaged
    )
  } else if (prune && cur.content_types !== undefined) {
    for (const ct of cur.content_types) {
      operations.push({
        action: 'delete',
        resource: 'content_types',
        key: ct.id,
        path: `resources.content_types.${ct.id}`,
        before: canonicalizeJsonValue(ct),
      })
    }
    if (cur.content_types.length === 0) {
      operations.push({
        action: 'delete',
        resource: 'content_types',
        key: 'content_types',
        path: 'resources.content_types',
        before: [],
      })
    }
    delete eff.content_types
  }

  // 2. taxonomy (per sub-list partial-edit preservation when prune === false; full prune when prune === true)
  if (des.taxonomy !== undefined) {
    const effTax: {
      categories?: readonly TaxonomyCategoryEntry[]
      tags?: readonly TaxonomyTagEntry[]
      hubs?: readonly TaxonomyHubEntry[]
    } = {
      ...(cur.taxonomy?.categories !== undefined ? { categories: cur.taxonomy.categories } : {}),
      ...(cur.taxonomy?.tags !== undefined ? { tags: cur.taxonomy.tags } : {}),
      ...(cur.taxonomy?.hubs !== undefined ? { hubs: cur.taxonomy.hubs } : {}),
    }
    if (des.taxonomy.categories !== undefined) {
      effTax.categories = diffKeyedList(
        cur.taxonomy?.categories,
        des.taxonomy.categories,
        (item) => item.slug,
        'taxonomy.categories',
        'resources.taxonomy.categories',
        prune,
        operations,
        unmanaged
      )
    } else if (prune && cur.taxonomy?.categories !== undefined) {
      for (const c of cur.taxonomy.categories) {
        operations.push({
          action: 'delete',
          resource: 'taxonomy.categories',
          key: c.slug,
          path: `resources.taxonomy.categories.${c.slug}`,
          before: canonicalizeJsonValue(c),
        })
      }
      if (cur.taxonomy.categories.length === 0) {
        operations.push({
          action: 'delete',
          resource: 'taxonomy.categories',
          key: 'categories',
          path: 'resources.taxonomy.categories',
          before: [],
        })
      }
      delete effTax.categories
    }
    if (des.taxonomy.tags !== undefined) {
      effTax.tags = diffKeyedList(
        cur.taxonomy?.tags,
        des.taxonomy.tags,
        (item) => item.slug,
        'taxonomy.tags',
        'resources.taxonomy.tags',
        prune,
        operations,
        unmanaged
      )
    } else if (prune && cur.taxonomy?.tags !== undefined) {
      for (const t of cur.taxonomy.tags) {
        operations.push({
          action: 'delete',
          resource: 'taxonomy.tags',
          key: t.slug,
          path: `resources.taxonomy.tags.${t.slug}`,
          before: canonicalizeJsonValue(t),
        })
      }
      if (cur.taxonomy.tags.length === 0) {
        operations.push({
          action: 'delete',
          resource: 'taxonomy.tags',
          key: 'tags',
          path: 'resources.taxonomy.tags',
          before: [],
        })
      }
      delete effTax.tags
    }
    if (des.taxonomy.hubs !== undefined) {
      effTax.hubs = diffKeyedList(
        cur.taxonomy?.hubs,
        des.taxonomy.hubs,
        (item) => item.slug,
        'taxonomy.hubs',
        'resources.taxonomy.hubs',
        prune,
        operations,
        unmanaged
      )
    } else if (prune && cur.taxonomy?.hubs !== undefined) {
      for (const h of cur.taxonomy.hubs) {
        operations.push({
          action: 'delete',
          resource: 'taxonomy.hubs',
          key: h.slug,
          path: `resources.taxonomy.hubs.${h.slug}`,
          before: canonicalizeJsonValue(h),
        })
      }
      if (cur.taxonomy.hubs.length === 0) {
        operations.push({
          action: 'delete',
          resource: 'taxonomy.hubs',
          key: 'hubs',
          path: 'resources.taxonomy.hubs',
          before: [],
        })
      }
      delete effTax.hubs
    }
    if (
      cur.taxonomy === undefined &&
      des.taxonomy.categories === undefined &&
      des.taxonomy.tags === undefined &&
      des.taxonomy.hubs === undefined
    ) {
      operations.push({
        action: 'create',
        resource: 'taxonomy',
        key: 'taxonomy',
        path: 'resources.taxonomy',
        after: {},
      })
    }
    eff.taxonomy = effTax
  } else if (prune && cur.taxonomy !== undefined) {
    for (const c of cur.taxonomy.categories ?? []) {
      operations.push({
        action: 'delete',
        resource: 'taxonomy.categories',
        key: c.slug,
        path: `resources.taxonomy.categories.${c.slug}`,
        before: canonicalizeJsonValue(c),
      })
    }
    for (const t of cur.taxonomy.tags ?? []) {
      operations.push({
        action: 'delete',
        resource: 'taxonomy.tags',
        key: t.slug,
        path: `resources.taxonomy.tags.${t.slug}`,
        before: canonicalizeJsonValue(t),
      })
    }
    for (const h of cur.taxonomy.hubs ?? []) {
      operations.push({
        action: 'delete',
        resource: 'taxonomy.hubs',
        key: h.slug,
        path: `resources.taxonomy.hubs.${h.slug}`,
        before: canonicalizeJsonValue(h),
      })
    }
    if (
      (cur.taxonomy.categories?.length ?? 0) === 0 &&
      (cur.taxonomy.tags?.length ?? 0) === 0 &&
      (cur.taxonomy.hubs?.length ?? 0) === 0
    ) {
      operations.push({
        action: 'delete',
        resource: 'taxonomy',
        key: 'taxonomy',
        path: 'resources.taxonomy',
        before: canonicalizeJsonValue(cur.taxonomy),
      })
    }
    delete eff.taxonomy
  }

  // 3. site
  if (des.site !== undefined) {
    diffSingleton(cur.site, des.site, 'site', 'site', 'resources.site', operations)
    eff.site = des.site
  } else if (prune && cur.site !== undefined) {
    operations.push({
      action: 'delete',
      resource: 'site',
      key: 'site',
      path: 'resources.site',
      before: canonicalizeJsonValue(cur.site),
    })
    delete eff.site
  }

  // 4. theme
  if (des.theme !== undefined) {
    diffSingleton(cur.theme, des.theme, 'theme', 'theme', 'resources.theme', operations)
    eff.theme = des.theme
  } else if (prune && cur.theme !== undefined) {
    operations.push({
      action: 'delete',
      resource: 'theme',
      key: 'theme',
      path: 'resources.theme',
      before: canonicalizeJsonValue(cur.theme),
    })
    delete eff.theme
  }

  // 5. providers (per-provider partial-edit preservation)
  if (des.providers !== undefined) {
    const effProv: {
      github?: ContentGitHubProviderConfig
      blob?: ContentBlobProviderConfig
      search?: ContentSearchProviderConfig
    } = {
      ...(cur.providers?.github !== undefined ? { github: cur.providers.github } : {}),
      ...(cur.providers?.blob !== undefined ? { blob: cur.providers.blob } : {}),
      ...(cur.providers?.search !== undefined ? { search: cur.providers.search } : {}),
    }
    for (const pk of ['github', 'blob', 'search'] as const) {
      const before = cur.providers?.[pk]
      const after = des.providers[pk]
      if (after !== undefined) {
        diffSingleton(before, after, 'providers', pk, `resources.providers.${pk}`, operations)
        effProv[pk] = after as never
      } else if (before !== undefined && prune) {
        operations.push({
          action: 'delete',
          resource: 'providers',
          key: pk,
          path: `resources.providers.${pk}`,
          before: canonicalizeJsonValue(before),
        })
        delete effProv[pk]
      } else if (before !== undefined) {
        unmanaged.push(`providers.${pk}`)
      }
    }
    if (
      cur.providers === undefined &&
      des.providers.github === undefined &&
      des.providers.blob === undefined &&
      des.providers.search === undefined
    ) {
      operations.push({
        action: 'create',
        resource: 'providers',
        key: 'providers',
        path: 'resources.providers',
        after: {},
      })
    }
    eff.providers = effProv
  } else if (prune && cur.providers !== undefined) {
    let emittedAny = false
    for (const pk of ['github', 'blob', 'search'] as const) {
      const before = cur.providers[pk]
      if (before !== undefined) {
        emittedAny = true
        operations.push({
          action: 'delete',
          resource: 'providers',
          key: pk,
          path: `resources.providers.${pk}`,
          before: canonicalizeJsonValue(before),
        })
      }
    }
    if (!emittedAny) {
      operations.push({
        action: 'delete',
        resource: 'providers',
        key: 'providers',
        path: 'resources.providers',
        before: canonicalizeJsonValue(cur.providers),
      })
    }
    delete eff.providers
  }

  // 6. surfaces
  if (des.surfaces !== undefined) {
    diffSingleton(cur.surfaces, des.surfaces, 'surfaces', 'surfaces', 'resources.surfaces', operations)
    eff.surfaces = des.surfaces
  } else if (prune && cur.surfaces !== undefined) {
    operations.push({
      action: 'delete',
      resource: 'surfaces',
      key: 'surfaces',
      path: 'resources.surfaces',
      before: canonicalizeJsonValue(cur.surfaces),
    })
    delete eff.surfaces
  }

  const summary = {
    create: operations.filter((o) => o.action === 'create').length,
    update: operations.filter((o) => o.action === 'update').length,
    delete: operations.filter((o) => o.action === 'delete').length,
    unchanged: operations.filter((o) => o.action === 'unchanged').length,
  }
  const hasChanges = summary.create > 0 || summary.update > 0 || summary.delete > 0

  // Risk calculation
  let riskLevel: ContentRiskLevel = hasChanges ? 'low' : 'none'
  const riskReasons: string[] = []

  if (prune) {
    if (summary.delete > 0) {
      riskLevel = bumpRisk(riskLevel, 'high')
      riskReasons.push(`prune=true deletes ${summary.delete} unmanaged resource(s)`)
    } else {
      riskLevel = bumpRisk(riskLevel, 'medium')
      riskReasons.push('prune=true enabled (destructive mode; 0 unmanaged deletions in current plan)')
    }
  }

  for (const op of operations) {
    if (op.action === 'unchanged') continue
    if (op.resource === 'content_types' && op.action === 'delete') {
      riskLevel = bumpRisk(riskLevel, 'high')
      riskReasons.push(`removing content type "${op.key}"`)
    } else if (op.resource === 'content_types' && op.action === 'update') {
      riskLevel = bumpRisk(riskLevel, 'medium')
      riskReasons.push(`updating content type "${op.key}"`)
    } else if (op.resource === 'site' && op.action === 'update') {
      const beforeUrl = isPlainObject(op.before) ? op.before.base_url : undefined
      const afterUrl = isPlainObject(op.after) ? op.after.base_url : undefined
      if (beforeUrl !== afterUrl) {
        riskLevel = bumpRisk(riskLevel, 'high')
        riskReasons.push(
          `changing site.base_url (${String(beforeUrl)} -> ${String(afterUrl)}) affects canonical links, sitemaps, and /llms.txt`
        )
      }
    } else if (op.resource === 'providers') {
      riskLevel = bumpRisk(riskLevel, 'high')
      riskReasons.push(`${op.action} provider binding "${op.path}"`)
    } else if (op.action === 'delete') {
      riskLevel = bumpRisk(riskLevel, 'medium')
      riskReasons.push(`deleting "${op.path}"`)
    }
  }

  const effective = buildContentConfigEnvelope(eff)
  const baseRevision = formatContentConfigRevision(current.content_sha256)
  const desiredRevision = formatContentConfigRevision(desired.content_sha256)
  const effectiveRevision = formatContentConfigRevision(effective.content_sha256)

  const planHash = `sha256:${sha256Hex(
    canonicalJsonStringify({
      base_revision: baseRevision,
      desired_revision: desiredRevision,
      desired_content_sha256: desired.content_sha256,
      prune,
      operations,
    })
  )}`

  return {
    effective,
    plan: {
      schema: CONTENT_CONFIG_SCHEMA_ID,
      schema_version: CONTENT_CONFIG_SCHEMA_VERSION,
      base_revision: baseRevision,
      base_content_sha256: current.content_sha256,
      desired_revision: desiredRevision,
      desired_content_sha256: desired.content_sha256,
      effective_preview_revision: effectiveRevision,
      effective_preview_sha256: effective.content_sha256,
      prune,
      in_sync: !hasChanges,
      has_changes: hasChanges,
      plan_hash: planHash,
      summary,
      risk: {
        level: riskLevel,
        reasons: riskReasons,
      },
      operations,
      unmanaged: unmanaged.toSorted(compareCodePoints),
    },
  }
}

export function diffContentConfigV1(
  current: ContentConfigEnvelope,
  desired: ContentConfigEnvelope,
  options: { readonly prune?: boolean } = {}
): ContentConfigDiffPlan {
  return computeEffectiveResourcesAndDiff(current, desired, options).plan
}

// ---------------------------------------------------------------------------
// Draft 2020-12 JSON Schema (`getContentConfigJsonSchema`)
// ---------------------------------------------------------------------------

export function getContentConfigJsonSchema(): Record<string, unknown> {
  const secretRefSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['$secretRef'],
    properties: {
      $secretRef: {
        type: 'string',
        pattern: `^(?:${SECRET_REF_SCHEMES.join('|')}):[A-Za-z0-9][A-Za-z0-9_./:-]{0,127}$`,
        description: 'Structured secret pointer (never a raw credential literal).',
      },
    },
  }

  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: CONTENT_CONFIG_SCHEMA_URI,
    title: 'Archway Content Config-as-Code v1',
    description:
      'Declarative repository configuration for Archway Content (stateless Git-native toolkit). HTTP API and DB multi-tenant surfaces are N/A until a hosted service exists.',
    type: 'object',
    additionalProperties: false,
    required: ['schema', 'schema_version', 'resources'],
    'x-archway-capabilities': CONTENT_CONFIG_CAPABILITIES,
    $defs: {
      SecretRef: secretRefSchema,
      PortableSlug: {
        type: 'string',
        minLength: 1,
        maxLength: 80,
        pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$',
        description: 'Portable kebab-case identifier (zero raw UUIDs).',
      },
      ContentType: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'label', 'dir', 'routeBase', 'base'],
        properties: {
          id: {
            type: 'string',
            pattern: '^[a-z][a-z0-9-]*$',
            maxLength: CONTENT_TYPE_NAME_MAX,
          },
          label: { type: 'string', minLength: 1, maxLength: 100 },
          dir: { type: 'string', minLength: 1 },
          pattern: { type: 'string', minLength: 1 },
          routeBase: { type: 'string' },
          base: { type: 'string', enum: ['article', 'page'] },
          surfaces: {
            type: 'object',
            additionalProperties: false,
            properties: {
              sitemap: { type: 'boolean' },
              llms: { type: 'boolean' },
              rss: { type: 'boolean' },
              nav: { type: 'boolean' },
            },
          },
          visibility: { type: 'string', const: 'public' },
          studio: {
            type: 'object',
            additionalProperties: false,
            properties: {
              icon: { type: 'string', minLength: 1, maxLength: 240 },
              navLabel: { type: 'string', minLength: 1, maxLength: 240 },
              groupBy: { type: 'string', minLength: 1, maxLength: 240 },
              createBlocked: { type: 'string', minLength: 1, maxLength: 240 },
            },
          },
        },
      },
    },
    properties: {
      schema: { const: CONTENT_CONFIG_SCHEMA_ID },
      schema_version: { const: CONTENT_CONFIG_SCHEMA_VERSION },
      content_sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
      resources: {
        type: 'object',
        additionalProperties: false,
        properties: {
          content_types: {
            type: 'array',
            items: { $ref: '#/$defs/ContentType' },
          },
          taxonomy: {
            type: 'object',
            additionalProperties: false,
            properties: {
              categories: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['slug', 'name', 'description'],
                  properties: {
                    slug: { $ref: '#/$defs/PortableSlug' },
                    name: { type: 'string', minLength: 1, maxLength: 100 },
                    description: { type: 'string', minLength: 1, maxLength: 320 },
                  },
                },
              },
              tags: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['slug', 'label'],
                  properties: {
                    slug: { $ref: '#/$defs/PortableSlug' },
                    label: { type: 'string', minLength: 1, maxLength: 80 },
                    description: { type: 'string', minLength: 1, maxLength: 320 },
                  },
                },
              },
              hubs: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['slug', 'title'],
                  properties: {
                    slug: { $ref: '#/$defs/PortableSlug' },
                    title: { type: 'string', minLength: 1, maxLength: 120 },
                    description: { type: 'string', minLength: 1, maxLength: 320 },
                    collection: { $ref: '#/$defs/PortableSlug' },
                    featured_slugs: {
                      type: 'array',
                      items: { $ref: '#/$defs/PortableSlug' },
                    },
                  },
                },
              },
            },
          },
          site: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'base_url'],
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 120 },
              description: { type: 'string', minLength: 1, maxLength: 320 },
              base_url: { type: 'string', format: 'uri', pattern: '^https://' },
              content_root: { type: 'string', minLength: 1 },
              surfaces: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  llms_txt: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['enabled'],
                    properties: {
                      enabled: { type: 'boolean' },
                      path: { type: 'string', pattern: '^/' },
                      include_full: { type: 'boolean' },
                      twin_prefix: { type: 'string', pattern: '^/' },
                    },
                  },
                  sitemap: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['enabled'],
                    properties: {
                      enabled: { type: 'boolean' },
                      path: { type: 'string', pattern: '^/' },
                    },
                  },
                  rss: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['enabled'],
                    properties: {
                      enabled: { type: 'boolean' },
                      path: { type: 'string', pattern: '^/' },
                    },
                  },
                  docs_nav: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['enabled'],
                    properties: {
                      enabled: { type: 'boolean' },
                      default_group_by: { type: 'string', minLength: 1, maxLength: 64 },
                      group_order: { type: 'string', enum: ['first-seen', 'min-order'] },
                    },
                  },
                },
              },
            },
          },
          theme: {
            type: 'object',
            additionalProperties: false,
            required: ['preset'],
            properties: {
              preset: { type: 'string', enum: [...DS_THEME_PRESETS] },
              accent: { type: 'string' },
              font_display: { type: 'string', minLength: 1, maxLength: 120 },
              font_body: { type: 'string', minLength: 1, maxLength: 120 },
              font_mono: { type: 'string', minLength: 1, maxLength: 120 },
              surface_mode: { type: 'string', enum: [...SURFACE_MODES] },
            },
          },
          providers: {
            type: 'object',
            additionalProperties: false,
            properties: {
              github: {
                type: 'object',
                additionalProperties: false,
                required: ['enabled', 'repo', 'branch'],
                properties: {
                  enabled: { type: 'boolean' },
                  repo: { type: 'string', pattern: '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' },
                  branch: { type: 'string', minLength: 1, maxLength: 120 },
                  deploy_branch: { type: 'string', minLength: 1, maxLength: 120 },
                  base_path: { type: 'string' },
                  mode: { type: 'string', enum: ['direct', 'pull-request'] },
                  api_base_url: { type: 'string', format: 'uri', pattern: '^https://' },
                  token_ref: { anyOf: [{ $ref: '#/$defs/SecretRef' }, { type: 'null' }] },
                  app: {
                    anyOf: [
                      { type: 'null' },
                      {
                        type: 'object',
                        additionalProperties: false,
                        required: ['private_key_ref'],
                        properties: {
                          app_id_ref: { $ref: '#/$defs/SecretRef' },
                          installation_id_ref: { $ref: '#/$defs/SecretRef' },
                          private_key_ref: { $ref: '#/$defs/SecretRef' },
                        },
                      },
                    ],
                  },
                },
              },
              blob: {
                type: 'object',
                additionalProperties: false,
                required: ['enabled', 'provider'],
                properties: {
                  enabled: { type: 'boolean' },
                  provider: { type: 'string', enum: [...BLOB_PROVIDERS] },
                  prefix: { type: 'string' },
                  token_ref: { anyOf: [{ $ref: '#/$defs/SecretRef' }, { type: 'null' }] },
                },
              },
              search: {
                type: 'object',
                additionalProperties: false,
                required: ['enabled', 'engine'],
                properties: {
                  enabled: { type: 'boolean' },
                  engine: { type: 'string', enum: [...SEARCH_ENGINES] },
                  endpoint_url: { type: 'string', format: 'uri', pattern: '^https://' },
                  index_name: { type: 'string', minLength: 1, maxLength: 120 },
                  api_key_ref: { anyOf: [{ $ref: '#/$defs/SecretRef' }, { type: 'null' }] },
                },
              },
            },
          },
          surfaces: {
            type: 'object',
            additionalProperties: false,
            required: ['http_api'],
            properties: {
              http_api: { const: 'not_applicable_stateless_toolkit' },
              db_multi_tenant: { const: 'not_applicable_stateless_toolkit' },
              json_files: { const: 'supported' },
              cli: { const: 'supported' },
              mcp: { const: 'supported' },
            },
          },
        },
      },
    },
  }
}

// ---------------------------------------------------------------------------
// Repo-Backed Containment, Safe I/O, Export & Transactional-Atomic Apply
// ---------------------------------------------------------------------------

/**
 * Resolves `relPath` strictly inside `repoRoot`, rejecting path traversal,
 * absolute/drive paths, symlinks on ANY ancestor segment or leaf, and non-regular files.
 * Never calls `existsSync` before `lstatSync`.
 */
export function resolveContainedPath(repoRoot: string, relPath: string): string {
  const resolvedRoot = resolve(repoRoot)
  let rootStat: ReturnType<typeof lstatSync>
  try {
    rootStat = lstatSync(resolvedRoot)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    throw new ContentConfigError(
      code === 'ENOENT' ? 'FILE_NOT_FOUND' : 'PATH_TRAVERSAL_FORBIDDEN',
      `Repository root "${resolvedRoot}" is not accessible (${code ?? 'IO_ERROR'}).`,
      '.'
    )
  }
  if (rootStat.isSymbolicLink()) {
    throw new ContentConfigError(
      'SYMLINK_FORBIDDEN',
      `Repository root "${resolvedRoot}" must not be a symbolic link.`,
      '.'
    )
  }
  if (!rootStat.isDirectory()) {
    throw new ContentConfigError(
      'UNSUPPORTED_FILE_TYPE',
      `Repository root "${resolvedRoot}" must be a directory.`,
      '.'
    )
  }

  if (
    relPath.length === 0 ||
    relPath.startsWith('/') ||
    relPath.includes('\\') ||
    relPath.includes('\0') ||
    WINDOWS_DRIVE_PREFIX_PATTERN.test(relPath) ||
    hasControlChar(relPath) ||
    hasLoneSurrogate(relPath)
  ) {
    throw new ContentConfigError(
      'PATH_TRAVERSAL_FORBIDDEN',
      `Path "${relPath}" is not a safe relative POSIX path inside the repository.`,
      relPath
    )
  }
  const segments = relPath.split('/')
  if (segments.some((s) => s === '' || s === '.' || s === '..' || FORBIDDEN_OBJECT_KEYS.has(s))) {
    throw new ContentConfigError(
      'PATH_TRAVERSAL_FORBIDDEN',
      `Path "${relPath}" contains forbidden or traversal segments.`,
      relPath
    )
  }

  // Walk every segment via lstatSync to reject symlinks at any level.
  let current = resolvedRoot
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!
    const isLast = i === segments.length - 1
    current = join(current, seg)
    let st: ReturnType<typeof lstatSync> | null = null
    try {
      st = lstatSync(current)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code === 'ENOENT') {
        st = null
      } else {
        throw new ContentConfigError(
          'PATH_TRAVERSAL_FORBIDDEN',
          `Cannot inspect path segment "${relPath}" (${code ?? 'IO_ERROR'}).`,
          relPath
        )
      }
    }
    if (st !== null) {
      if (st.isSymbolicLink()) {
        throw new ContentConfigError(
          'SYMLINK_FORBIDDEN',
          `Symbolic link detected at "${relPath}" (symlinks are forbidden).`,
          relPath
        )
      }
      if (!isLast && !st.isDirectory()) {
        throw new ContentConfigError(
          'UNSUPPORTED_FILE_TYPE',
          `Non-directory ancestor encountered along "${relPath}".`,
          relPath
        )
      }
      if (isLast && !st.isFile()) {
        throw new ContentConfigError(
          'UNSUPPORTED_FILE_TYPE',
          `Target "${relPath}" is not a regular file.`,
          relPath
        )
      }
    }
  }

  const finalResolved = resolve(resolvedRoot, relPath)
  if (!finalResolved.startsWith(`${resolvedRoot}${sep}`)) {
    throw new ContentConfigError(
      'PATH_TRAVERSAL_FORBIDDEN',
      `Resolved path "${relPath}" escapes repository root.`,
      relPath
    )
  }
  return finalResolved
}

function readContainedRegularFile(
  repoRoot: string,
  relPath: string
): { readonly exists: false } | { readonly exists: true; readonly content: string } {
  const fullPath = resolveContainedPath(repoRoot, relPath)
  const noFollowFlag = fsConstants.O_NOFOLLOW ?? 0
  const nonBlockFlag = fsConstants.O_NONBLOCK ?? 0
  let fd: number
  try {
    fd = openSync(fullPath, fsConstants.O_RDONLY | noFollowFlag | nonBlockFlag)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOENT') return { exists: false }
    if (code === 'ELOOP' || code === 'EMLINK') {
      throw new ContentConfigError(
        'SYMLINK_FORBIDDEN',
        `Symbolic link "${relPath}" is forbidden.`,
        relPath
      )
    }
    if (code === 'ENXIO' || code === 'EISDIR') {
      throw new ContentConfigError(
        'UNSUPPORTED_FILE_TYPE',
        `Entry "${relPath}" is not a regular file.`,
        relPath
      )
    }
    throw new ContentConfigError(
      'INVALID_CONFIG',
      `Cannot read "${relPath}" (${code ?? 'IO_ERROR'}).`,
      relPath
    )
  }
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) {
      throw new ContentConfigError(
        'UNSUPPORTED_FILE_TYPE',
        `Entry "${relPath}" is not a regular file.`,
        relPath
      )
    }
    if (st.size > CANONICAL_DEFAULT_MAX_BYTES) {
      throw new ContentConfigError(
        'CANONICAL_JSON_ERROR',
        `File "${relPath}" (${st.size} bytes) exceeds maximum allowed size (${CANONICAL_DEFAULT_MAX_BYTES} bytes).`,
        relPath
      )
    }
    return { exists: true, content: readFileSync(fd, 'utf8') }
  } finally {
    try {
      closeSync(fd)
    } catch {
      /* ignore */
    }
  }
}

function writeContainedFileAtomically(
  repoRoot: string,
  relPath: string,
  content: string,
  mode: number
): void {
  const targetPath = resolveContainedPath(repoRoot, relPath)
  const parentDir = dirname(targetPath)
  mkdirSync(parentDir, { recursive: true })
  // Re-verify containment after mkdirSync so no symlink ancestor appeared.
  resolveContainedPath(repoRoot, relPath)

  const tmpName = `.archway-tmp-${randomBytes(12).toString('hex')}`
  const tmpPath = join(parentDir, tmpName)
  const noFollowFlag = fsConstants.O_NOFOLLOW ?? 0
  const nonBlockFlag = fsConstants.O_NONBLOCK ?? 0
  const flags =
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollowFlag | nonBlockFlag

  let fd: number | null = null
  try {
    // Always create the temporary file with restrictive 0o600 first, then apply target mode before rename.
    fd = openSync(tmpPath, flags, 0o600)
    const st = fstatSync(fd)
    if (!st.isFile()) {
      throw new ContentConfigError(
        'UNSUPPORTED_FILE_TYPE',
        `Atomic temp target for "${relPath}" is not a regular file.`,
        relPath
      )
    }
    writeFileSync(fd, content, 'utf8')
    if (mode !== 0o600) {
      fchmodSync(fd, mode)
    }
    fsyncSync(fd)
    closeSync(fd)
    fd = null
    renameSync(tmpPath, targetPath)
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        /* ignore */
      }
    }
    try {
      unlinkSync(tmpPath)
    } catch {
      /* ignore */
    }
    throw err
  }
}

const CONTENT_TYPES_FILE_ALLOWED_KEYS = new Set([
  'name',
  'label',
  'dir',
  'pattern',
  'routeBase',
  'base',
  'surfaces',
  'visibility',
  'studio',
])

function descriptorToConfigEntry(raw: Record<string, unknown>, idx: number): ContentTypeConfigEntry {
  const p = `content-types.json[${idx}]`
  for (const key of Object.getOwnPropertyNames(raw).toSorted(compareCodePoints)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      throw new ContentConfigError('FORBIDDEN_KEY', `Forbidden key "${key}" at ${p}.${key}.`, `${p}.${key}`)
    }
    if (!CONTENT_TYPES_FILE_ALLOWED_KEYS.has(key)) {
      throw new ContentConfigError(
        'UNKNOWN_KEY',
        `Unexpected property "${key}" at ${p}.${key} (strict schema rejects unknown keys).`,
        `${p}.${key}`
      )
    }
  }
  if (typeof raw.name !== 'string' || raw.name.trim().length === 0) {
    throw new ContentConfigError('INVALID_CONFIG', `${p}.name must be a non-empty string.`, `${p}.name`)
  }
  if (typeof raw.label !== 'string' || raw.label.trim().length === 0) {
    throw new ContentConfigError('INVALID_CONFIG', `${p}.label must be a non-empty string.`, `${p}.label`)
  }
  if (typeof raw.dir !== 'string' || raw.dir.trim().length === 0) {
    throw new ContentConfigError('INVALID_CONFIG', `${p}.dir must be a non-empty string.`, `${p}.dir`)
  }
  if (typeof raw.routeBase !== 'string') {
    throw new ContentConfigError('INVALID_CONFIG', `${p}.routeBase must be a string.`, `${p}.routeBase`)
  }
  if (raw.base !== 'article' && raw.base !== 'page') {
    throw new ContentConfigError(
      'INVALID_CONFIG',
      `${p}.base must be "article" or "page" (raw field-map objects are rejected fail-closed).`,
      `${p}.base`
    )
  }
  if (Object.hasOwn(raw, 'pattern') && raw.pattern !== undefined && typeof raw.pattern !== 'string') {
    throw new ContentConfigError('INVALID_CONFIG', `${p}.pattern must be a string.`, `${p}.pattern`)
  }
  if (Object.hasOwn(raw, 'visibility') && raw.visibility !== undefined && raw.visibility !== 'public') {
    throw new ContentConfigError(
      'INVALID_CONFIG',
      `${p}.visibility "${String(raw.visibility)}" is not supported (only "public" is allowed).`,
      `${p}.visibility`
    )
  }

  let surfaces: ContentTypeSurfacesConfig = { sitemap: true, llms: false, rss: false, nav: false }
  if (Object.hasOwn(raw, 'surfaces') && raw.surfaces !== undefined) {
    if (!isPlainObject(raw.surfaces)) {
      throw new ContentConfigError('INVALID_CONFIG', `${p}.surfaces must be a plain object.`, `${p}.surfaces`)
    }
    for (const sk of Object.getOwnPropertyNames(raw.surfaces).toSorted(compareCodePoints)) {
      if (!CONTENT_TYPE_SURFACES_KEYS.has(sk)) {
        throw new ContentConfigError(
          'UNKNOWN_KEY',
          `Unexpected property "${sk}" at ${p}.surfaces.${sk}.`,
          `${p}.surfaces.${sk}`
        )
      }
      if (typeof raw.surfaces[sk] !== 'boolean') {
        throw new ContentConfigError(
          'INVALID_CONFIG',
          `${p}.surfaces.${sk} must be a boolean.`,
          `${p}.surfaces.${sk}`
        )
      }
    }
    surfaces = {
      sitemap: typeof raw.surfaces.sitemap === 'boolean' ? raw.surfaces.sitemap : true,
      llms: typeof raw.surfaces.llms === 'boolean' ? raw.surfaces.llms : false,
      rss: typeof raw.surfaces.rss === 'boolean' ? raw.surfaces.rss : false,
      nav: typeof raw.surfaces.nav === 'boolean' ? raw.surfaces.nav : false,
    }
  }

  let studio: ContentTypeStudioConfig | undefined
  if (Object.hasOwn(raw, 'studio') && raw.studio !== undefined) {
    if (!isPlainObject(raw.studio)) {
      throw new ContentConfigError('INVALID_CONFIG', `${p}.studio must be a plain object.`, `${p}.studio`)
    }
    const studioOut: Record<string, string> = {}
    for (const stk of Object.getOwnPropertyNames(raw.studio).toSorted(compareCodePoints)) {
      if (!CONTENT_TYPE_STUDIO_KEYS.has(stk)) {
        throw new ContentConfigError(
          'UNKNOWN_KEY',
          `Unexpected property "${stk}" at ${p}.studio.${stk}.`,
          `${p}.studio.${stk}`
        )
      }
      if (typeof raw.studio[stk] !== 'string') {
        throw new ContentConfigError(
          'INVALID_CONFIG',
          `${p}.studio.${stk} must be a string.`,
          `${p}.studio.${stk}`
        )
      }
      studioOut[stk] = raw.studio[stk] as string
    }
    studio = studioOut as ContentTypeStudioConfig
  }

  return {
    id: raw.name,
    label: raw.label,
    dir: raw.dir,
    ...(typeof raw.pattern === 'string' ? { pattern: raw.pattern } : {}),
    routeBase: raw.routeBase,
    base: raw.base,
    surfaces,
    visibility: 'public',
    ...(studio !== undefined ? { studio } : {}),
  }
}

function configEntryToContentTypeFileRecord(entry: ContentTypeConfigEntry): Record<string, unknown> {
  return {
    name: entry.id,
    label: entry.label,
    dir: entry.dir,
    ...(entry.pattern !== undefined ? { pattern: entry.pattern } : {}),
    routeBase: entry.routeBase,
    base: entry.base,
    surfaces: {
      sitemap: entry.surfaces.sitemap,
      llms: entry.surfaces.llms,
      rss: entry.surfaces.rss,
      nav: entry.surfaces.nav,
    },
    ...(entry.studio !== undefined ? { studio: entry.studio } : {}),
  }
}

export interface ExportRepoConfigResult {
  readonly ok: true
  readonly schema: typeof CONTENT_CONFIG_SCHEMA_ID
  readonly schema_version: typeof CONTENT_CONFIG_SCHEMA_VERSION
  readonly revision: string
  readonly content_sha256: string
  readonly envelope: ContentConfigEnvelope
  readonly sources: readonly string[]
  readonly capabilities: typeof CONTENT_CONFIG_CAPABILITIES
}

/**
 * Exports canonical `archway.content.config.v1` from a repository root:
 * reads `.archway/content.config.json`, `content-types.json`, and `taxonomy.data.json`
 * (when present) via strict symlink-safe containment.
 */
export function exportRepoConfigV1(
  repoRoot: string,
  options: { readonly includeBuiltinTypesIfEmpty?: boolean } = {}
): ExportRepoConfigResult {
  const sources: string[] = []
  let resources: Record<string, unknown> = {}

  const mainFile = readContainedRegularFile(repoRoot, DEFAULT_CONTENT_CONFIG_REL_PATH)
  if (mainFile.exists) {
    sources.push(DEFAULT_CONTENT_CONFIG_REL_PATH)
    let parsed: unknown
    try {
      parsed = JSON.parse(mainFile.content) as unknown
    } catch (e) {
      throw new ContentConfigError(
        'INVALID_CONFIG',
        `${DEFAULT_CONTENT_CONFIG_REL_PATH} is not valid JSON: ${(e as Error).message}`,
        DEFAULT_CONTENT_CONFIG_REL_PATH
      )
    }
    const checked = validateContentConfigV1(parsed)
    if (!checked.ok || !checked.envelope) {
      throw new ContentConfigError(
        'INVALID_CONFIG',
        `${DEFAULT_CONTENT_CONFIG_REL_PATH} failed validation: ${checked.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
        DEFAULT_CONTENT_CONFIG_REL_PATH,
        checked.issues
      )
    }
    resources = { ...checked.envelope.resources }
  }

  const typesFile = readContainedRegularFile(repoRoot, 'content-types.json')
  if (typesFile.exists) {
    sources.push('content-types.json')
    let parsed: unknown
    try {
      parsed = JSON.parse(typesFile.content) as unknown
    } catch (e) {
      throw new ContentConfigError(
        'INVALID_CONFIG',
        `content-types.json is not valid JSON: ${(e as Error).message}`,
        'content-types.json'
      )
    }
    if (!Array.isArray(parsed)) {
      throw new ContentConfigError(
        'INVALID_CONFIG',
        'content-types.json must contain a JSON array of ContentTypeDescriptor objects.',
        'content-types.json'
      )
    }
    try {
      canonicalizeJsonValue(parsed)
    } catch (error) {
      if (error instanceof CanonicalJsonError) {
        throw new ContentConfigError(
          error.code === 'FORBIDDEN_KEY' ? 'FORBIDDEN_KEY' : 'CANONICAL_JSON_ERROR',
          error.message,
          `content-types.json${error.path === '$' ? '' : `.${error.path}`}`
        )
      }
      throw error
    }
    assertNoRawSecrets(parsed, { basePath: 'content-types.json' })
    const entries: ContentTypeConfigEntry[] = []
    for (let i = 0; i < parsed.length; i += 1) {
      const item = parsed[i]
      if (!isPlainObject(item)) {
        throw new ContentConfigError(
          'INVALID_CONFIG',
          `content-types.json[${i}] must be a plain object.`,
          `content-types.json[${i}]`
        )
      }
      entries.push(descriptorToConfigEntry(item, i))
    }
    resources.content_types = entries
  } else if (options.includeBuiltinTypesIfEmpty && resources.content_types === undefined) {
    resources.content_types = BUILTIN_CONTENT_TYPES.map((t, i) =>
      descriptorToConfigEntry(t as unknown as Record<string, unknown>, i)
    )
  }

  const taxFile = readContainedRegularFile(repoRoot, 'taxonomy.data.json')
  if (taxFile.exists) {
    sources.push('taxonomy.data.json')
    let parsed: unknown
    try {
      parsed = JSON.parse(taxFile.content) as unknown
    } catch (e) {
      throw new ContentConfigError(
        'INVALID_CONFIG',
        `taxonomy.data.json is not valid JSON: ${(e as Error).message}`,
        'taxonomy.data.json'
      )
    }
    if (!Array.isArray(parsed)) {
      throw new ContentConfigError(
        'INVALID_CONFIG',
        'taxonomy.data.json must contain a JSON array of category objects.',
        'taxonomy.data.json'
      )
    }
    try {
      canonicalizeJsonValue(parsed)
    } catch (error) {
      if (error instanceof CanonicalJsonError) {
        throw new ContentConfigError(
          error.code === 'FORBIDDEN_KEY' ? 'FORBIDDEN_KEY' : 'CANONICAL_JSON_ERROR',
          error.message,
          `taxonomy.data.json${error.path === '$' ? '' : `.${error.path}`}`
        )
      }
      throw error
    }
    assertNoRawSecrets(parsed, { basePath: 'taxonomy.data.json' })
    const existingTax = isPlainObject(resources.taxonomy) ? resources.taxonomy : {}
    resources.taxonomy = { ...existingTax, categories: parsed }
  }

  const finalCheck = validateContentConfigV1(
    {
      schema: CONTENT_CONFIG_SCHEMA_ID,
      schema_version: CONTENT_CONFIG_SCHEMA_VERSION,
      resources,
    },
    { verifyDeclaredHash: false }
  )
  if (!finalCheck.ok || !finalCheck.envelope || !finalCheck.revision || !finalCheck.content_sha256) {
    throw new ContentConfigError(
      'INVALID_CONFIG',
      `Exported repository config failed validation: ${finalCheck.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
      'resources',
      finalCheck.issues
    )
  }

  return {
    ok: true,
    schema: CONTENT_CONFIG_SCHEMA_ID,
    schema_version: CONTENT_CONFIG_SCHEMA_VERSION,
    revision: finalCheck.revision,
    content_sha256: finalCheck.content_sha256,
    envelope: finalCheck.envelope,
    sources,
    capabilities: CONTENT_CONFIG_CAPABILITIES,
  }
}

// ---------------------------------------------------------------------------
// Precondition Checks & Durable Idempotency Ledger
// ---------------------------------------------------------------------------

function validatePreconditionString(
  raw: unknown,
  fieldName: string,
  pattern?: RegExp
): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string') {
    throw new ContentConfigError(
      'INVALID_PRECONDITION',
      `${fieldName} must be a non-empty string.`,
      fieldName
    )
  }
  const trimmed = raw.trim()
  if (
    trimmed.length === 0 ||
    trimmed !== raw ||
    trimmed === '*' ||
    trimmed === '""' ||
    trimmed === "''" ||
    /^[wW]\/["']{2}$/.test(trimmed) ||
    trimmed.includes('"') ||
    trimmed.includes("'") ||
    FORBIDDEN_OBJECT_KEYS.has(trimmed) ||
    trimmed.length > 256 ||
    hasWhitespaceOrControlChar(trimmed) ||
    hasLoneSurrogate(trimmed)
  ) {
    throw new ContentConfigError(
      'INVALID_PRECONDITION',
      `${fieldName} must be a strict non-empty token (blank, whitespace, quoted, weak-empty, "*", or prototype-key values are rejected).`,
      fieldName
    )
  }
  if (pattern && !pattern.test(trimmed)) {
    throw new ContentConfigError(
      'INVALID_PRECONDITION',
      `${fieldName} has invalid format (expected ${pattern.source}).`,
      fieldName
    )
  }
  return trimmed
}

export interface ContentConfigApplyReceipt {
  readonly ok: true
  readonly schema: typeof CONTENT_CONFIG_SCHEMA_ID
  readonly schema_version: typeof CONTENT_CONFIG_SCHEMA_VERSION
  readonly receipt_id: string | null
  readonly applied: boolean
  readonly dry_run: boolean
  readonly prune: boolean
  readonly idempotency_key: string | null
  readonly idempotent_replay: boolean
  readonly actor_id: string
  readonly applied_at: string | null
  readonly plan_hash: string
  readonly before_revision: string
  readonly before_content_sha256: string
  readonly after_revision: string
  readonly after_content_sha256: string
  readonly summary: ContentDiffSummary
  readonly risk: ContentRiskSummary
  readonly operations: readonly ContentDiffOperation[]
  readonly unmanaged: readonly string[]
  readonly files_written: readonly string[]
  readonly rollback_snapshot: ContentConfigEnvelope | null
  readonly effective_config: ContentConfigEnvelope
  readonly capabilities: typeof CONTENT_CONFIG_CAPABILITIES
}

interface StoredReceiptRecord {
  readonly idempotency_key: string
  readonly desired_content_sha256: string
  readonly prune: boolean
  readonly expected_revision: string
  readonly plan_hash: string
  readonly fingerprint: string
  readonly receipt: ContentConfigApplyReceipt
}

interface ReceiptLedgerFile {
  readonly schema: typeof CONTENT_RECEIPTS_SCHEMA_ID
  readonly receipts: Record<string, StoredReceiptRecord>
}

function readReceiptLedger(repoRoot: string): ReceiptLedgerFile {
  const file = readContainedRegularFile(repoRoot, DEFAULT_CONTENT_RECEIPTS_REL_PATH)
  if (!file.exists) {
    return { schema: CONTENT_RECEIPTS_SCHEMA_ID, receipts: Object.create(null) }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(file.content) as unknown
  } catch (e) {
    throw new ContentConfigError(
      'INVALID_CONFIG',
      `Corrupt idempotency receipt ledger (${DEFAULT_CONTENT_RECEIPTS_REL_PATH}): ${(e as Error).message}`,
      DEFAULT_CONTENT_RECEIPTS_REL_PATH
    )
  }
  if (
    !isPlainObject(parsed) ||
    parsed.schema !== CONTENT_RECEIPTS_SCHEMA_ID ||
    !isPlainObject(parsed.receipts)
  ) {
    throw new ContentConfigError(
      'INVALID_CONFIG',
      `Invalid idempotency receipt ledger schema in ${DEFAULT_CONTENT_RECEIPTS_REL_PATH}.`,
      DEFAULT_CONTENT_RECEIPTS_REL_PATH
    )
  }
  const safeMap: Record<string, StoredReceiptRecord> = Object.create(null)
  for (const key of Object.getOwnPropertyNames(parsed.receipts)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      throw new ContentConfigError(
        'FORBIDDEN_KEY',
        `Forbidden key "${key}" inside idempotency receipt ledger.`,
        `${DEFAULT_CONTENT_RECEIPTS_REL_PATH}.receipts.${key}`
      )
    }
    const rawRec = parsed.receipts[key]
    if (
      !isPlainObject(rawRec) ||
      typeof rawRec.idempotency_key !== 'string' ||
      rawRec.idempotency_key !== key ||
      typeof rawRec.desired_content_sha256 !== 'string' ||
      !SHA256_HEX_PATTERN.test(rawRec.desired_content_sha256) ||
      typeof rawRec.prune !== 'boolean' ||
      typeof rawRec.expected_revision !== 'string' ||
      !REVISION_PATTERN.test(rawRec.expected_revision) ||
      typeof rawRec.plan_hash !== 'string' ||
      !PLAN_HASH_PATTERN.test(rawRec.plan_hash) ||
      typeof rawRec.fingerprint !== 'string' ||
      !SHA256_HEX_PATTERN.test(rawRec.fingerprint) ||
      !isPlainObject(rawRec.receipt) ||
      rawRec.receipt.ok !== true ||
      rawRec.receipt.schema !== CONTENT_CONFIG_SCHEMA_ID
    ) {
      throw new ContentConfigError(
        'INVALID_CONFIG',
        `Malformed stored receipt record for key "${key}" in ${DEFAULT_CONTENT_RECEIPTS_REL_PATH}.`,
        `${DEFAULT_CONTENT_RECEIPTS_REL_PATH}.receipts.${key}`
      )
    }
    Object.defineProperty(safeMap, key, {
      value: rawRec as unknown as StoredReceiptRecord,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return { schema: CONTENT_RECEIPTS_SCHEMA_ID, receipts: safeMap }
}

function writeReceiptLedger(repoRoot: string, ledger: ReceiptLedgerFile): void {
  const orderedReceipts: Record<string, StoredReceiptRecord> = {}
  for (const key of Object.getOwnPropertyNames(ledger.receipts).toSorted(compareCodePoints)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) continue
    Object.defineProperty(orderedReceipts, key, {
      value: ledger.receipts[key],
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  const payload = `${JSON.stringify({ schema: CONTENT_RECEIPTS_SCHEMA_ID, receipts: orderedReceipts }, null, 2)}\n`
  writeContainedFileAtomically(repoRoot, DEFAULT_CONTENT_RECEIPTS_REL_PATH, payload, 0o600)
}

export interface ApplyRepoConfigOptions {
  readonly overlay?: unknown
  readonly dryRun?: boolean
  readonly prune?: boolean
  readonly expectedRevision?: string
  readonly planHash?: string
  readonly idempotencyKey?: string
  readonly actorId?: string
  readonly now?: () => Date
}

/**
 * Transactional-atomic repo config apply for `archway.content.config.v1`:
 * - Defaults to `dryRun = true`, `prune = false`.
 * - Enforces strict fail-closed preconditions (`expectedRevision`, `planHash`, `idempotencyKey`).
 * - Enforces durable idempotency replay vs `IDEMPOTENCY_CONFLICT` even on `dryRun: true` (without writing on dry-run).
 * - Never mutates external GitHub / Blob / Search hosts.
 */
export function applyRepoConfigV1(
  repoRoot: string,
  rawConfig: unknown,
  options: ApplyRepoConfigOptions = {}
): ContentConfigApplyReceipt {
  const dryRun = options.dryRun !== false
  const prune = options.prune === true
  const actorId = options.actorId?.trim() || 'local-operator'
  const now = options.now ?? (() => new Date())

  // 1. Strict fail-closed precondition syntax validation
  const expectedRevision = validatePreconditionString(
    options.expectedRevision,
    'expected_revision',
    REVISION_PATTERN
  )
  const planHash = validatePreconditionString(options.planHash, 'plan_hash', PLAN_HASH_PATTERN)
  const idempotencyKey = validatePreconditionString(options.idempotencyKey, 'idempotency_key')

  // 2. On live apply, require BOTH expectedRevision and planHash BEFORE consulting idempotency replay
  if (!dryRun) {
    if (!expectedRevision) {
      throw new ContentConfigError(
        'PRECONDITION_REQUIRED',
        'Live config apply requires explicit expected_revision matching current repository revision.',
        'expected_revision'
      )
    }
    if (!planHash) {
      throw new ContentConfigError(
        'PRECONDITION_REQUIRED',
        'Live config apply requires explicit plan_hash matching the reviewed diff plan.',
        'plan_hash'
      )
    }
  }

  // 3. Validate desired config (with optional overlay)
  let candidate: unknown = rawConfig
  if (options.overlay !== undefined) {
    // Verify base config first (including any declared content_sha256) before merging overlay.
    const baseCheck = validateContentConfigV1(rawConfig)
    if (!baseCheck.ok) {
      throw new ContentConfigError(
        (baseCheck.issues[0]?.code as ContentConfigErrorCode) ?? 'INVALID_CONFIG',
        `Base config validation failed: ${baseCheck.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
        baseCheck.issues[0]?.path,
        baseCheck.issues
      )
    }
    candidate = mergeContentConfigOverlay(rawConfig, options.overlay)
  }

  const desiredCheck = validateContentConfigV1(candidate, {
    verifyDeclaredHash: options.overlay === undefined,
  })
  if (!desiredCheck.ok || !desiredCheck.envelope) {
    throw new ContentConfigError(
      (desiredCheck.issues[0]?.code as ContentConfigErrorCode) ?? 'INVALID_CONFIG',
      `Desired config validation failed: ${desiredCheck.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
      desiredCheck.issues[0]?.path,
      desiredCheck.issues
    )
  }
  const desired = desiredCheck.envelope

  // 4. Check durable idempotency ledger BEFORE checking current repo revision (even on dry_run: true!)
  const ledger = idempotencyKey !== undefined ? readReceiptLedger(repoRoot) : null
  if (idempotencyKey !== undefined && ledger && Object.hasOwn(ledger.receipts, idempotencyKey)) {
    const stored = ledger.receipts[idempotencyKey]!
    const sameCore =
      constantTimeEqualStrings(stored.desired_content_sha256, desired.content_sha256) &&
      stored.prune === prune
    const revMatches =
      expectedRevision !== undefined
        ? constantTimeEqualStrings(stored.expected_revision, expectedRevision)
        : dryRun
    const hashMatches =
      planHash !== undefined ? constantTimeEqualStrings(stored.plan_hash, planHash) : dryRun

    if (sameCore && revMatches && hashMatches) {
      return {
        ...stored.receipt,
        idempotent_replay: true,
      }
    }
    throw new ContentConfigError(
      'IDEMPOTENCY_CONFLICT',
      `Idempotency key "${idempotencyKey}" was already used with a different config payload or preconditions.`,
      'idempotency_key'
    )
  }

  // 5. Export current repo state & compute diff + effective target
  const current = exportRepoConfigV1(repoRoot)
  const { plan, effective } = computeEffectiveResourcesAndDiff(current.envelope, desired, { prune })

  // 6. Verify revision & plan_hash preconditions in constant time
  if (expectedRevision !== undefined && !constantTimeEqualStrings(expectedRevision, current.revision)) {
    throw new ContentConfigError(
      'REVISION_CONFLICT',
      `Stale expected_revision "${expectedRevision}"; current repository revision is "${current.revision}". Re-export and re-diff before applying.`,
      'expected_revision',
      { expected_revision: expectedRevision, current_revision: current.revision }
    )
  }
  if (planHash !== undefined && !constantTimeEqualStrings(planHash, plan.plan_hash)) {
    throw new ContentConfigError(
      'PLAN_HASH_CONFLICT',
      `Stale or mismatched plan_hash "${planHash}"; current plan_hash is "${plan.plan_hash}". Review the fresh diff before applying.`,
      'plan_hash',
      { expected_plan_hash: planHash, actual_plan_hash: plan.plan_hash }
    )
  }

  // 7. Dry-run returns preview receipt with ZERO disk writes
  if (dryRun) {
    return {
      ok: true,
      schema: CONTENT_CONFIG_SCHEMA_ID,
      schema_version: CONTENT_CONFIG_SCHEMA_VERSION,
      receipt_id: null,
      applied: false,
      dry_run: true,
      prune,
      idempotency_key: idempotencyKey ?? null,
      idempotent_replay: false,
      actor_id: actorId,
      applied_at: null,
      plan_hash: plan.plan_hash,
      before_revision: current.revision,
      before_content_sha256: current.content_sha256,
      after_revision: plan.effective_preview_revision,
      after_content_sha256: plan.effective_preview_sha256,
      summary: plan.summary,
      risk: plan.risk,
      operations: plan.operations,
      unmanaged: plan.unmanaged,
      files_written: [],
      rollback_snapshot: current.envelope,
      effective_config: effective,
      capabilities: CONTENT_CONFIG_CAPABILITIES,
    }
  }

  // 8. Live transactional-atomic apply (capture previous snapshots for rollback on I/O failure)
  const filesToWrite: Array<{ readonly relPath: string; readonly content: string; readonly mode: number }> = [
    {
      relPath: DEFAULT_CONTENT_CONFIG_REL_PATH,
      content: `${JSON.stringify(effective, null, 2)}\n`,
      mode: 0o644,
    },
  ]
  const filesToUnlink: string[] = []

  if (effective.resources.content_types !== undefined) {
    const contentTypesRecords = effective.resources.content_types.map(configEntryToContentTypeFileRecord)
    filesToWrite.push({
      relPath: 'content-types.json',
      content: `${JSON.stringify(contentTypesRecords, null, 2)}\n`,
      mode: 0o644,
    })
  } else if (readContainedRegularFile(repoRoot, 'content-types.json').exists) {
    filesToUnlink.push('content-types.json')
  }

  if (effective.resources.taxonomy?.categories !== undefined) {
    filesToWrite.push({
      relPath: 'taxonomy.data.json',
      content: `${JSON.stringify(effective.resources.taxonomy.categories, null, 2)}\n`,
      mode: 0o644,
    })
  } else if (readContainedRegularFile(repoRoot, 'taxonomy.data.json').exists) {
    filesToUnlink.push('taxonomy.data.json')
  }

  const allTouched = [
    ...filesToWrite.map((f) => ({ relPath: f.relPath, mode: f.mode })),
    ...filesToUnlink.map((relPath) => ({ relPath, mode: 0o644 })),
  ]
  const backups = allTouched.map((f) => ({
    relPath: f.relPath,
    mode: f.mode,
    prev: readContainedRegularFile(repoRoot, f.relPath),
  }))

  const mutatedPaths = new Set<string>()
  const writtenPaths: string[] = []
  try {
    for (const file of filesToWrite) {
      writeContainedFileAtomically(repoRoot, file.relPath, file.content, file.mode)
      mutatedPaths.add(file.relPath)
      writtenPaths.push(file.relPath)
    }
    for (const relPath of filesToUnlink) {
      const targetPath = resolveContainedPath(repoRoot, relPath)
      unlinkSync(targetPath)
      mutatedPaths.add(relPath)
    }

    const receipt: ContentConfigApplyReceipt = {
      ok: true,
      schema: CONTENT_CONFIG_SCHEMA_ID,
      schema_version: CONTENT_CONFIG_SCHEMA_VERSION,
      receipt_id: `rcpt_${randomUUID().slice(0, 12)}`,
      applied: true,
      dry_run: false,
      prune,
      idempotency_key: idempotencyKey ?? null,
      idempotent_replay: false,
      actor_id: actorId,
      applied_at: now().toISOString(),
      plan_hash: plan.plan_hash,
      before_revision: current.revision,
      before_content_sha256: current.content_sha256,
      after_revision: plan.effective_preview_revision,
      after_content_sha256: plan.effective_preview_sha256,
      summary: plan.summary,
      risk: plan.risk,
      operations: plan.operations,
      unmanaged: plan.unmanaged,
      files_written: [...writtenPaths],
      rollback_snapshot: current.envelope,
      effective_config: effective,
      capabilities: CONTENT_CONFIG_CAPABILITIES,
    }

    if (idempotencyKey !== undefined && ledger) {
      const fingerprint = sha256Hex(
        canonicalJsonStringify({
          desired_content_sha256: desired.content_sha256,
          prune,
          expected_revision: expectedRevision!,
          plan_hash: planHash!,
        })
      )
      Object.defineProperty(ledger.receipts, idempotencyKey, {
        value: {
          idempotency_key: idempotencyKey,
          desired_content_sha256: desired.content_sha256,
          prune,
          expected_revision: expectedRevision!,
          plan_hash: planHash!,
          fingerprint,
          receipt,
        } satisfies StoredReceiptRecord,
        enumerable: true,
        writable: true,
        configurable: true,
      })
      writeReceiptLedger(repoRoot, ledger)
    }

    return receipt
  } catch (err) {
    // Best-effort transactional rollback of every written OR unlinked file
    for (const backup of backups) {
      if (!mutatedPaths.has(backup.relPath)) continue
      try {
        if (backup.prev.exists) {
          writeContainedFileAtomically(repoRoot, backup.relPath, backup.prev.content, backup.mode)
        } else {
          const target = resolveContainedPath(repoRoot, backup.relPath)
          unlinkSync(target)
        }
      } catch {
        /* ignore rollback failure */
      }
    }
    throw err
  }
}
