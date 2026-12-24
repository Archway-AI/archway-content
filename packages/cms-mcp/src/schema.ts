// Lightweight, zero-dependency runtime argument validators matching each tool's JSON Schema.
import type { AssetInput } from '@archwayai/cms-core/assets'
import type { FaqEntry, PostCategory } from '@archwayai/cms-core'
import type { VBlock, VInline } from '@archwayai/mdx-blocks'

export type ValidationResult<T> = { ok: true; data: T } | { ok: false; issues: string[] }

const FORBIDDEN_ARG_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

const MAX_ARG_DEPTH = 64
const MAX_ARG_VALUES = 100_000

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function findUnsafeArgStructure(value: unknown, basePath: string): string | null {
  const ancestors = new Set<object>()
  let visited = 0

  const visit = (node: unknown, path: string, depth: number): string | null => {
    visited += 1
    if (visited > MAX_ARG_VALUES) {
      return `${path || 'arguments'}: value count exceeds safety limit`
    }
    if (node === null || node === undefined || typeof node !== 'object') return null
    if (depth >= MAX_ARG_DEPTH) {
      return `${path || 'arguments'}: nesting depth exceeds safety limit`
    }
    if (ancestors.has(node)) {
      return `${path || 'arguments'}: circular reference is not allowed`
    }
    ancestors.add(node)
    try {
      if (Array.isArray(node)) {
        for (const name of Object.getOwnPropertyNames(node)) {
          if (FORBIDDEN_ARG_KEYS.has(name)) {
            return `${path ? `${path}.${name}` : name}: forbidden property key "${name}"`
          }
        }
        for (let i = 0; i < node.length; i += 1) {
          const hit = visit(node[i], `${path}[${i}]`, depth + 1)
          if (hit !== null) return hit
        }
        return null
      }
      if (!isPlainObject(node)) {
        return `${path || 'arguments'}: expected plain JSON object`
      }
      for (const key of Object.getOwnPropertyNames(node)) {
        const nextPath = path ? `${path}.${key}` : key
        if (FORBIDDEN_ARG_KEYS.has(key)) {
          return `${nextPath}: forbidden property key "${key}"`
        }
        const desc = Object.getOwnPropertyDescriptor(node, key)
        if (!desc || !desc.enumerable || desc.get !== undefined || desc.set !== undefined) {
          return `${nextPath}: accessor or non-enumerable property is not allowed`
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

function expectedStructuredType(
  propSchema: unknown
): 'object' | 'array' | 'object_or_array' | null {
  if (!isPlainObject(propSchema)) return null
  const rawType = Object.hasOwn(propSchema, 'type') ? propSchema.type : undefined
  if (rawType === 'object' || rawType === 'array') return rawType
  if (Array.isArray(rawType)) {
    const types = rawType.filter((t): t is string => typeof t === 'string')
    if (types.includes('string')) return null
    const hasObj = types.includes('object')
    const hasArr = types.includes('array')
    if (hasObj && hasArr) return 'object_or_array'
    if (hasObj) return 'object'
    if (hasArr) return 'array'
  }
  return null
}

export type CoerceArgsResult =
  | { readonly ok: true; readonly data: unknown; readonly coercedKeys: readonly string[] }
  | { readonly ok: false; readonly issues: string[] }

/**
 * Decodes top-level JSON-stringified `"object"` or `"array"` tool arguments exactly
 * one level deep based on the tool's JSON Schema `properties`. Rejects prototype-polluting
 * keys (`__proto__`, `constructor`, `prototype`) everywhere and never double-parses nested strings.
 */
export function coerceSingleLevelJsonArgs(
  rawArgs: unknown,
  inputSchema: Readonly<Record<string, unknown>>
): CoerceArgsResult {
  if (rawArgs === null || rawArgs === undefined || typeof rawArgs !== 'object') {
    return { ok: true, data: rawArgs, coercedKeys: [] }
  }
  const topSafety = findUnsafeArgStructure(rawArgs, 'arguments')
  if (topSafety !== null) {
    return { ok: false, issues: [topSafety] }
  }
  if (!isPlainObject(rawArgs)) {
    return { ok: true, data: rawArgs, coercedKeys: [] }
  }

  const schemaProps =
    Object.hasOwn(inputSchema, 'properties') && isPlainObject(inputSchema.properties)
      ? inputSchema.properties
      : null
  if (!schemaProps) {
    return { ok: true, data: rawArgs, coercedKeys: [] }
  }

  let out: Record<string, unknown> | null = null
  const coercedKeys: string[] = []
  const issues: string[] = []

  for (const key of Object.keys(schemaProps)) {
    if (!Object.hasOwn(rawArgs, key)) continue
    const expected = expectedStructuredType(schemaProps[key])
    if (expected === null) continue
    const rawVal = rawArgs[key]
    if (typeof rawVal !== 'string') continue

    let parsed: unknown
    try {
      parsed = JSON.parse(rawVal)
    } catch {
      const label = expected === 'object_or_array' ? 'object or array' : expected
      issues.push(`${key}: invalid JSON string for ${label}`)
      continue
    }

    const parsedSafety = findUnsafeArgStructure(parsed, key)
    if (parsedSafety !== null) {
      issues.push(parsedSafety)
      continue
    }

    if (expected === 'object' && !isPlainObject(parsed)) {
      issues.push(`${key}: decoded JSON string must be an object`)
      continue
    }
    if (expected === 'array' && !Array.isArray(parsed)) {
      issues.push(`${key}: decoded JSON string must be an array`)
      continue
    }
    if (expected === 'object_or_array' && !isPlainObject(parsed) && !Array.isArray(parsed)) {
      issues.push(`${key}: decoded JSON string must be an object or array`)
      continue
    }

    if (out === null) {
      out = { ...rawArgs }
    }
    out[key] = parsed
    coercedKeys.push(key)
  }

  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, data: out ?? rawArgs, coercedKeys }
}

export function rejectUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  issues: string[],
  customMessages?: Readonly<Record<string, string>>
): void {
  for (const key of Object.keys(obj)) {
    if (allowed.has(key)) continue
    if (customMessages && Object.hasOwn(customMessages, key)) {
      issues.push(`${key}: ${customMessages[key]}`)
    } else {
      issues.push(`${key}: unexpected property`)
    }
  }
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined
}

export function reqString(
  obj: Record<string, unknown>,
  key: string,
  issues: string[],
  { allowEmpty = false }: { allowEmpty?: boolean } = {}
): string {
  const value = ownProp(obj, key)
  if (typeof value !== 'string') {
    issues.push(`${key}: expected string`)
    return ''
  }
  if (!allowEmpty && value.trim().length === 0) {
    issues.push(`${key}: must be a non-empty string`)
    return ''
  }
  return value
}

export function optString(
  obj: Record<string, unknown>,
  key: string,
  issues: string[],
  { allowEmpty = false }: { allowEmpty?: boolean } = {}
): string | undefined {
  const value = ownProp(obj, key)
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    issues.push(`${key}: expected string`)
    return undefined
  }
  if (!allowEmpty && value.trim().length === 0) {
    issues.push(`${key}: must be a non-empty string`)
    return undefined
  }
  return value
}

export function optBoolean(
  obj: Record<string, unknown>,
  key: string,
  issues: string[]
): boolean | undefined {
  const value = ownProp(obj, key)
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    issues.push(`${key}: expected boolean`)
    return undefined
  }
  return value
}

export function optNumber(
  obj: Record<string, unknown>,
  key: string,
  issues: string[],
  bounds?: { integer?: boolean; min?: number; max?: number }
): number | undefined {
  const value = ownProp(obj, key)
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    issues.push(`${key}: expected finite number`)
    return undefined
  }
  if (bounds?.integer && !Number.isInteger(value)) {
    issues.push(`${key}: expected integer`)
    return undefined
  }
  if (bounds?.min !== undefined && value < bounds.min) {
    issues.push(`${key}: must be >= ${bounds.min}`)
    return undefined
  }
  if (bounds?.max !== undefined && value > bounds.max) {
    issues.push(`${key}: must be <= ${bounds.max}`)
    return undefined
  }
  return value
}

export function optEnum<const T extends readonly string[]>(
  obj: Record<string, unknown>,
  key: string,
  allowed: T,
  issues: string[]
): T[number] | undefined {
  const value = ownProp(obj, key)
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !allowed.includes(value)) {
    issues.push(`${key}: expected one of ${allowed.join(', ')}`)
    return undefined
  }
  return value as T[number]
}

export function optStringArray(
  obj: Record<string, unknown>,
  key: string,
  issues: string[]
): string[] | undefined {
  const value = ownProp(obj, key)
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    issues.push(`${key}: expected array of strings`)
    return undefined
  }
  const out: string[] = []
  for (let i = 0; i < value.length; i++) {
    const item = value[i]
    if (typeof item !== 'string') {
      issues.push(`${key}[${i}]: expected string`)
    } else {
      out.push(item)
    }
  }
  return out
}

export const POST_CATEGORIES = ['product', 'engineering', 'guides', 'other'] as const

export function optCategory(
  obj: Record<string, unknown>,
  key: string,
  issues: string[]
): PostCategory | undefined {
  return optEnum(obj, key, POST_CATEGORIES, issues) as PostCategory | undefined
}

const FAQ_ALLOWED = new Set(['q', 'a'])

export function optFaqArray(
  obj: Record<string, unknown>,
  key: string,
  issues: string[]
): FaqEntry[] | undefined {
  const value = ownProp(obj, key)
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    issues.push(`${key}: expected array of { q, a } objects`)
    return undefined
  }
  const out: FaqEntry[] = []
  for (let i = 0; i < value.length; i++) {
    const entry = value[i]
    if (!isPlainObject(entry)) {
      issues.push(`${key}[${i}]: expected object with { q, a }`)
      continue
    }
    const sub: string[] = []
    rejectUnknownKeys(entry, FAQ_ALLOWED, sub)
    for (const s of sub) issues.push(`${key}[${i}].${s}`)
    const rawQ = ownProp(entry, 'q')
    const rawA = ownProp(entry, 'a')
    const q = typeof rawQ === 'string' ? rawQ : undefined
    const a = typeof rawA === 'string' ? rawA : undefined
    if (q === undefined) issues.push(`${key}[${i}].q: expected string`)
    if (a === undefined) issues.push(`${key}[${i}].a: expected string`)
    if (q !== undefined && a !== undefined) out.push({ q, a })
  }
  return out
}

const HERO_ALLOWED = new Set(['src', 'key', 'alt', 'width', 'height', 'provider'])
export const HERO_PROVIDERS = [
  'static',
  'cloudinary',
  's3',
  'gcs',
  'vercel-blob',
  'remote',
] as const

export function optHeroInput(
  obj: Record<string, unknown>,
  key: string,
  issues: string[]
): AssetInput | undefined {
  const value = ownProp(obj, key)
  if (value === undefined) return undefined
  if (!isPlainObject(value)) {
    issues.push(`${key}: expected hero asset object`)
    return undefined
  }
  const subIssues: string[] = []
  rejectUnknownKeys(value, HERO_ALLOWED, subIssues)
  const src = optString(value, 'src', subIssues)
  const assetKey = optString(value, 'key', subIssues)
  const alt = optString(value, 'alt', subIssues, { allowEmpty: true })
  const width = optNumber(value, 'width', subIssues, { integer: true, min: 1 })
  const height = optNumber(value, 'height', subIssues, { integer: true, min: 1 })
  const provider = optEnum(value, 'provider', HERO_PROVIDERS, subIssues)
  for (const issue of subIssues) issues.push(`${key}.${issue}`)
  if (!src && !assetKey) {
    issues.push(`${key}: at least one of src or key is required`)
  }
  if ((src || assetKey) && (!alt || alt.trim().length === 0)) {
    issues.push(`${key}.alt: non-empty alt text is required when hero.src or hero.key is set`)
  }
  return {
    ...(src !== undefined ? { src } : {}),
    ...(assetKey !== undefined ? { key: assetKey } : {}),
    ...(alt !== undefined ? { alt } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(provider !== undefined ? { provider } : {}),
  }
}

const INLINE_ALLOWED = new Set(['text', 'bold', 'italic', 'code', 'href'])

function validateInlineArray(value: unknown, path: string, issues: string[]): VInline[] {
  if (!Array.isArray(value)) {
    issues.push(`${path}: expected array of VInline objects`)
    return []
  }
  const out: VInline[] = []
  for (let i = 0; i < value.length; i++) {
    const item = value[i]
    if (!isPlainObject(item)) {
      issues.push(`${path}[${i}]: expected object`)
      continue
    }
    const sub: string[] = []
    rejectUnknownKeys(item, INLINE_ALLOWED, sub)
    const text = reqString(item, 'text', sub, { allowEmpty: true })
    const bold = optBoolean(item, 'bold', sub)
    const italic = optBoolean(item, 'italic', sub)
    const code = optBoolean(item, 'code', sub)
    const href = optString(item, 'href', sub, { allowEmpty: true })
    for (const s of sub) issues.push(`${path}[${i}].${s}`)
    out.push({
      text,
      ...(bold !== undefined ? { bold } : {}),
      ...(italic !== undefined ? { italic } : {}),
      ...(code !== undefined ? { code } : {}),
      ...(href !== undefined ? { href } : {}),
    })
  }
  return out
}

export function validateVBlocks(value: unknown, issues: string[]): VBlock[] {
  if (!Array.isArray(value)) {
    issues.push('blocks: expected array of VBlock objects')
    return []
  }
  const out: VBlock[] = []
  for (let i = 0; i < value.length; i++) {
    const item = value[i]
    const p = `blocks[${i}]`
    if (!isPlainObject(item) || typeof item.kind !== 'string') {
      issues.push(`${p}: expected object with string "kind"`)
      continue
    }
    const sub: string[] = []
    switch (item.kind) {
      case 'heading': {
        rejectUnknownKeys(item, new Set(['kind', 'level', 'inline']), sub)
        const level =
          ownProp(item, 'level') === undefined
            ? (sub.push('level: expected integer 1..6'), undefined)
            : optNumber(item, 'level', sub, { integer: true, min: 1, max: 6 })
        const inline = validateInlineArray(ownProp(item, 'inline'), `${p}.inline`, issues)
        for (const s of sub) issues.push(`${p}.${s}`)
        if (level !== undefined) {
          out.push({ kind: 'heading', level: level as 1 | 2 | 3 | 4 | 5 | 6, inline })
        }
        break
      }
      case 'paragraph':
      case 'bulletItem':
      case 'numberedItem':
      case 'quote': {
        rejectUnknownKeys(item, new Set(['kind', 'inline']), sub)
        const inline = validateInlineArray(item.inline, `${p}.inline`, issues)
        for (const s of sub) issues.push(`${p}.${s}`)
        out.push({ kind: item.kind, inline })
        break
      }
      case 'code': {
        rejectUnknownKeys(item, new Set(['kind', 'language', 'text']), sub)
        const language = reqString(item, 'language', sub, { allowEmpty: true })
        const text = reqString(item, 'text', sub, { allowEmpty: true })
        for (const s of sub) issues.push(`${p}.${s}`)
        out.push({ kind: 'code', language, text })
        break
      }
      case 'image': {
        rejectUnknownKeys(item, new Set(['kind', 'src', 'alt', 'title', 'href']), sub)
        const src = reqString(item, 'src', sub, { allowEmpty: true })
        const alt = reqString(item, 'alt', sub, { allowEmpty: true })
        const title = optString(item, 'title', sub, { allowEmpty: true })
        const href = optString(item, 'href', sub, { allowEmpty: true })
        for (const s of sub) issues.push(`${p}.${s}`)
        out.push({
          kind: 'image',
          src,
          alt,
          ...(title !== undefined ? { title } : {}),
          ...(href !== undefined ? { href } : {}),
        })
        break
      }
      case 'divider': {
        rejectUnknownKeys(item, new Set(['kind']), sub)
        for (const s of sub) issues.push(`${p}.${s}`)
        out.push({ kind: 'divider' })
        break
      }
      case 'callout': {
        rejectUnknownKeys(item, new Set(['kind', 'calloutType', 'title', 'inline']), sub)
        const calloutType = reqString(item, 'calloutType', sub, { allowEmpty: true })
        const title = reqString(item, 'title', sub, { allowEmpty: true })
        const inline = validateInlineArray(item.inline, `${p}.inline`, issues)
        for (const s of sub) issues.push(`${p}.${s}`)
        out.push({ kind: 'callout', calloutType, title, inline })
        break
      }
      case 'pullquote': {
        rejectUnknownKeys(item, new Set(['kind', 'author', 'inline']), sub)
        const author = reqString(item, 'author', sub, { allowEmpty: true })
        const inline = validateInlineArray(item.inline, `${p}.inline`, issues)
        for (const s of sub) issues.push(`${p}.${s}`)
        out.push({ kind: 'pullquote', author, inline })
        break
      }
      case 'figure': {
        rejectUnknownKeys(
          item,
          new Set(['kind', 'src', 'alt', 'caption', 'width', 'height']),
          sub
        )
        const src = reqString(item, 'src', sub, { allowEmpty: true })
        const alt = reqString(item, 'alt', sub, { allowEmpty: true })
        const caption = reqString(item, 'caption', sub, { allowEmpty: true })
        const width = reqString(item, 'width', sub, { allowEmpty: true })
        const height = reqString(item, 'height', sub, { allowEmpty: true })
        for (const s of sub) issues.push(`${p}.${s}`)
        out.push({ kind: 'figure', src, alt, caption, width, height })
        break
      }
      case 'video': {
        rejectUnknownKeys(item, new Set(['kind', 'url']), sub)
        const url = reqString(item, 'url', sub, { allowEmpty: true })
        for (const s of sub) issues.push(`${p}.${s}`)
        out.push({ kind: 'video', url })
        break
      }
      case 'rawMdx': {
        rejectUnknownKeys(item, new Set(['kind', 'text']), sub)
        const text = reqString(item, 'text', sub, { allowEmpty: true })
        for (const s of sub) issues.push(`${p}.${s}`)
        out.push({ kind: 'rawMdx', text })
        break
      }
      default:
        issues.push(`${p}.kind: unsupported block kind ${JSON.stringify(item.kind)}`)
    }
  }
  return out
}
