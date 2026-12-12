import { parseDocument } from 'yaml'
import { baseDeclaresFaq, baseDeclaresTags } from './content-types.ts'
import { topLevelFrontmatterKeyOf } from './frontmatter-keys.ts'

export type FrontmatterData = Record<string, unknown>

const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/

export function extractFrontmatter(source: string): string | null {
  const match = source.match(FRONTMATTER_PATTERN)
  return match?.[1] ?? null
}

export function extractTopLevelFrontmatterBlock(source: string, key: string): string | undefined {
  const frontmatter = extractFrontmatter(source)

  if (!frontmatter) {
    return undefined
  }

  const newline = frontmatter.includes('\r\n') ? '\r\n' : '\n'
  const lines = frontmatter.split(/\r?\n/)
  // `key:` alone (a nested block) OR `key: value` (a scalar). Matching only
  // the bare form was written for withPreservedWorkflow, where `workflow:` is
  // always a block — but withPreservedExtraFields reuses this for EVERY
  // unknown key, and most are scalars (`version: "2.4.0"`, `popular: true`).
  // Those returned undefined and were silently dropped on update: a studio
  // save deleted `version`/`breaking` from a changelog release and
  // `jobToBeDone`/`popular`/`escalation` from every help article, and the
  // file then failed the next Velite build with no pointer back to the save.
  // The key may also be quoted or spaced (`"version": …`, `version : …`):
  // topLevelFrontmatterKeyOf is the one key grammar, and the block is
  // returned verbatim, so the file's own key form survives.
  const start = lines.findIndex((line) => topLevelFrontmatterKeyOf(line) === key)

  if (start === -1) {
    return undefined
  }

  const block = [lines[start] || `${key}:`]

  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index]

    // A whitespace-only line is blank in YAML: it never ends a block.
    if (line === undefined || (line.trim() !== '' && !line.startsWith('  '))) {
      break
    }

    block.push(line)
  }

  return block.join(newline)
}

export function insertTopLevelFrontmatterBlock(source: string, block: string): string {
  const match = source.match(FRONTMATTER_PATTERN)
  if (!match) return source

  const frontmatterBlock = match[0]
  const updatedFrontmatterBlock = frontmatterBlock.replace(
    /(\r?\n)---(\r?\n|$)$/,
    (_match, beforeFence: string, afterFence: string) => {
      const normalizedBlock = block.replace(/\r\n?|\n/g, beforeFence)
      return `${beforeFence}${normalizedBlock}${beforeFence}---${afterFence}`
    }
  )
  return updatedFrontmatterBlock + source.slice(frontmatterBlock.length)
}

function isRecord(value: unknown): value is FrontmatterData {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Parse the YAML frontmatter once, rejecting syntax errors, duplicates, and aliases. */
export function parseFrontmatterData(source: string): FrontmatterData {
  const frontmatter = extractFrontmatter(source)
  if (frontmatter === null) {
    return {}
  }

  const document = parseDocument(frontmatter, {
    schema: 'core',
    strict: true,
    uniqueKeys: true,
  })
  if (document.errors.length > 0) {
    throw new Error(
      `Invalid frontmatter YAML: ${document.errors.map((error) => error.message).join('; ')}`
    )
  }

  let parsed: unknown
  try {
    parsed = document.toJS({ maxAliasCount: 0 })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Invalid frontmatter YAML: ${message}`, { cause: error })
  }
  if (parsed === null) {
    return {}
  }
  if (!isRecord(parsed)) {
    throw new Error('Frontmatter YAML must contain a top-level mapping.')
  }
  return parsed
}

export function readFrontmatterString(data: FrontmatterData, key: string): string | undefined {
  const value = data[key]
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return undefined
}

export function readFrontmatterBoolean(data: FrontmatterData, key: string): boolean | undefined {
  const value = data[key]
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  return undefined
}

export function readFrontmatterNumber(data: FrontmatterData, key: string): number | undefined {
  const value = data[key]
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

export function readFrontmatterArray(data: FrontmatterData, key: string): string[] | undefined {
  const value = data[key]
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    throw new Error(`Frontmatter field ${key} must be an array.`)
  }
  return value.map((item) => {
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      return String(item)
    }
    throw new Error(`Frontmatter field ${key} must contain only scalar values.`)
  })
}

export function readFrontmatterObject(
  data: FrontmatterData,
  key: string
): FrontmatterData | undefined {
  const value = data[key]
  if (value === undefined) return undefined
  if (!isRecord(value)) {
    throw new Error(`Frontmatter field ${key} must be an object.`)
  }
  return value
}

export function readFrontmatterObjectArray(
  data: FrontmatterData,
  key: string
): Record<string, string>[] | undefined {
  const value = data[key]
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    throw new Error(`Frontmatter field ${key} must be an array.`)
  }

  return value.map((item) => {
    if (!isRecord(item)) {
      throw new Error(`Frontmatter field ${key} must contain only objects.`)
    }
    return Object.fromEntries(
      Object.entries(item).map(([entryKey, entryValue]) => {
        if (
          typeof entryValue !== 'string' &&
          typeof entryValue !== 'number' &&
          typeof entryValue !== 'boolean'
        ) {
          throw new Error(`Frontmatter field ${key}.${entryKey} must be a scalar value.`)
        }
        return [entryKey, String(entryValue)]
      })
    )
  })
}

export interface LintableFrontmatter {
  title?: string
  description?: string
  tags?: string[]
  heroImage?: string
  heroImageAlt?: string
  faq?: { q?: string; a?: string }[]
}

/**
 * Project frontmatter down to what the LINT reads.
 *
 * Two rules, both learned the hard way, and both about matching the build
 * rather than second-guessing it.
 *
 * 1. PARSE ONLY WHAT THE BASE DECLARES. `faq` and `tags` are article-base
 *    fields. A page-base document carrying either is carrying an UNDECLARED
 *    key, which the build's `s.object` strips — so `velite --strict` accepts
 *    the document. Reading them anyway made the gate reject content the build
 *    accepts. `base` is optional: when it is absent (an unregistered
 *    directory, or a caller that has no descriptor) nothing is skipped, since
 *    inventing a schema for a document no type owns would be the same mistake
 *    in the other direction.
 *
 * 2. NEVER THROW. The array readers reject a non-array by throwing, and this
 *    function is called at the TOP of the gate — so one malformed key took
 *    down the whole gate run instead of failing one document. A crash is not a
 *    rejection: it reports nothing, blocks everything, and hides which
 *    document was at fault. A malformed DECLARED field is still caught, and
 *    caught better, by `validateBaseFrontmatter`, which asks the real schema
 *    and returns a `schema-invalid` finding naming the field.
 */
export function toLintableFrontmatter(
  data: FrontmatterData,
  /** The owning type's `base`, when the caller knows it. */
  base?: unknown
): LintableFrontmatter {
  // A base we recognise can tell us a key is undeclared. An unknown one cannot,
  // so it skips nothing.
  const knownBase = base === 'article' || base === 'page'
  const declares = (fieldIsDeclared: boolean) => !knownBase || fieldIsDeclared
  const tolerant = <T>(read: () => T | undefined): T | undefined => {
    try {
      return read()
    } catch {
      // Malformed. Not this function's business to report — the schema does it.
      return undefined
    }
  }

  return {
    title: readFrontmatterString(data, 'title'),
    description: readFrontmatterString(data, 'description'),
    tags: declares(baseDeclaresTags(base))
      ? tolerant(() => readFrontmatterArray(data, 'tags'))
      : undefined,
    heroImage: readFrontmatterString(data, 'heroImage'),
    heroImageAlt: readFrontmatterString(data, 'heroImageAlt'),
    faq: declares(baseDeclaresFaq(base))
      ? tolerant(() => readFrontmatterObjectArray(data, 'faq'))
      : undefined,
  }
}

export function parseLintableFrontmatter(source: string, base?: unknown): LintableFrontmatter {
  return toLintableFrontmatter(parseFrontmatterData(source), base)
}

export function extractFrontmatterString(source: string, key: string): string | undefined {
  return readFrontmatterString(parseFrontmatterData(source), key)
}

export function extractFrontmatterBoolean(source: string, key: string): boolean | undefined {
  return readFrontmatterBoolean(parseFrontmatterData(source), key)
}

export function extractFrontmatterNumber(source: string, key: string): number | undefined {
  return readFrontmatterNumber(parseFrontmatterData(source), key)
}

export function extractFrontmatterArray(source: string, key: string): string[] | undefined {
  return readFrontmatterArray(parseFrontmatterData(source), key)
}

export function extractWorkflowField(source: string, key: string): string | undefined {
  const workflow = readFrontmatterObject(parseFrontmatterData(source), 'workflow')
  return workflow ? readFrontmatterString(workflow, key) : undefined
}

export function extractWorkflowIngestKey(source: string): string | undefined {
  return extractWorkflowField(source, 'ingestKey')
}

export function extractFrontmatterObjectArray(
  source: string,
  key: string
): Record<string, string>[] | undefined {
  return readFrontmatterObjectArray(parseFrontmatterData(source), key)
}

/**
 * Split a document source into its frontmatter block (including the `---`
 * fences and the trailing newline after the closing fence) and the remaining
 * body. Byte-exact: `frontmatterBlock + body === source` always. When there is
 * no frontmatter, `frontmatterBlock` is '' and `body` is the whole source.
 *
 * Used by the optimizer apply path to (a) feed BODY-ONLY to compileMdxToCode
 * (which has no frontmatter remark plugin) and (b) reassemble byte-for-byte so
 * the draft/date frontmatter invariant is provably untouched.
 */
export function splitFrontmatter(source: string): { frontmatterBlock: string; body: string } {
  const match = source.match(FRONTMATTER_PATTERN)
  if (!match) return { frontmatterBlock: '', body: source }
  const frontmatterBlock = match[0]
  return { frontmatterBlock, body: source.slice(frontmatterBlock.length) }
}
