import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import ts from 'typescript'
import {
  BUILTIN_CONTENT_TYPES,
  type ContentTypeDescriptor,
} from '../packages/cms-core/src/lib/content-types.ts'
import {
  buildContentCollections,
  validateBaseFrontmatter,
} from '../packages/cms-core/src/lib/content-schema.mjs'
import { buildGateDoc, gatePublish } from '../packages/cms-core/src/lib/studio-publish.ts'
import type { ContentDocumentDetail } from '../packages/cms-core/src/lib/content-api.ts'
import { createContentWriter } from '../packages/cms-core/src/lib/content-writer.ts'
import {
  CONTENT_TYPE_NAME_MAX,
  CONTENT_TYPE_NAME_RE,
  contentIdProblem,
  generateContentId,
  isContentId,
  pinContentId,
  pinnedContentIdOf,
  uniqueContentId,
} from '../packages/cms-core/src/lib/content-id.ts'
import {
  REVIEW_REJECTION_REASONS,
  isValidReviewRejectionReason,
  validateReviewRejectionEvent,
} from '../packages/cms-core/src/lib/review-rejection.ts'
import { dateModifiedOf } from '../packages/cms-core/src/lib/dates.ts'
import { lastModifiedOf } from '../packages/cms-core/src/lib/last-modified.ts'
import {
  BASE_OWNED_FRONTMATTER_KEYS,
  PAGE_OWNED_FRONTMATTER_KEYS,
  extraFrontmatter,
  topLevelFrontmatterKeyOf,
} from '../packages/cms-core/src/lib/frontmatter-keys.ts'
import {
  ContentApiError,
  mapContentApiErrorStatus,
} from '../packages/cms-core/src/lib/content-api-error.ts'
import { ContentApiError as ReexportedContentApiError } from '../packages/cms-core/src/lib/content-api.ts'

const ROOT = resolve(import.meta.dirname, '..')
const PKG_DIR = resolve(ROOT, 'packages/cms-core')
const LIB_DIR = resolve(PKG_DIR, 'src/lib')

function stripComments(source: string): string {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, source)
  let out = ''
  let prevEnd = 0
  let token = scanner.scan()
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    const start = scanner.getTokenStart()
    const end = scanner.getTokenEnd()
    if (
      token === ts.SyntaxKind.SingleLineCommentTrivia ||
      token === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      out += source.slice(prevEnd, start)
      prevEnd = end
    }
    token = scanner.scan()
  }
  out += source.slice(prevEnd)
  return out
}

function calledIdentifier(expr: ts.LeftHandSideExpression): string | null {
  if (ts.isIdentifier(expr)) return expr.text
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text
  return null
}

/**
 * Find every function declared in `sf` that transitively invokes `targetName`,
 * then report every call to `targetName` or any wrapper inside a `try { ... }`
 * block (ignoring `catch` and `finally` blocks and never miscounting braces
 * inside string, template, or regex literals).
 */
function findTryWrappedCalls(source: string, fileName: string, targetName: string): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const calleesByFn = new Map<string, Set<string>>()

  function collectCalls(node: ts.Node, acc: Set<string>): void {
    if (ts.isCallExpression(node)) {
      const name = calledIdentifier(node.expression)
      if (name) acc.add(name)
    }
    ts.forEachChild(node, (child) => collectCalls(child, acc))
  }

  function indexFunctions(node: ts.Node): void {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      const acc = calleesByFn.get(node.name.text) ?? new Set<string>()
      collectCalls(node.body, acc)
      calleesByFn.set(node.name.text, acc)
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      const acc = calleesByFn.get(node.name.text) ?? new Set<string>()
      collectCalls(node.initializer.body, acc)
      calleesByFn.set(node.name.text, acc)
    }
    ts.forEachChild(node, indexFunctions)
  }
  indexFunctions(sf)

  const tainted = new Set<string>([targetName])
  let changed = true
  while (changed) {
    changed = false
    for (const [fnName, calls] of calleesByFn) {
      if (tainted.has(fnName)) continue
      for (const c of calls) {
        if (tainted.has(c)) {
          tainted.add(fnName)
          changed = true
          break
        }
      }
    }
  }

  const hits: string[] = []
  function walk(node: ts.Node, inTryBlock: boolean): void {
    if (ts.isTryStatement(node)) {
      walk(node.tryBlock, true)
      if (node.catchClause) walk(node.catchClause, inTryBlock)
      if (node.finallyBlock) walk(node.finallyBlock, inTryBlock)
      return
    }
    if (inTryBlock && ts.isCallExpression(node)) {
      const name = calledIdentifier(node.expression)
      if (name && tainted.has(name)) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
        hits.push(`${fileName}:${line + 1} calls ${name}() inside try`)
      }
    }
    ts.forEachChild(node, (child) => walk(child, inTryBlock))
  }
  walk(sf, false)
  return hits
}

describe('@archwayai/cms-core export map & boundary contracts', () => {
  const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8')) as {
    exports: Record<string, string>
    publishConfig: {
      exports: Record<string, string | { types: string; import: string }>
    }
  }

  it('declares explicit non-wildcard subpaths with 1:1 parity between dev and published exports', () => {
    for (const map of [pkg.exports, pkg.publishConfig.exports]) {
      assert.equal(
        Object.keys(map).some((key) => key.includes('*')),
        false,
        'export map must not contain wildcards'
      )
    }
    assert.deepEqual(Object.keys(pkg.exports).sort(), Object.keys(pkg.publishConfig.exports).sort())

    for (const [subpath, target] of Object.entries(pkg.exports)) {
      const full = resolve(PKG_DIR, target)
      assert.equal(existsSync(full), true, `dev export ${subpath} -> ${target} does not exist`)
    }

    for (const [subpath, target] of Object.entries(pkg.publishConfig.exports)) {
      if (typeof target === 'string') {
        assert.equal(
          existsSync(resolve(PKG_DIR, target)),
          true,
          `published export ${subpath} -> ${target} does not exist`
        )
      } else {
        assert.equal(
          existsSync(resolve(PKG_DIR, target.import)),
          true,
          `published import ${subpath} -> ${target.import} does not exist`
        )
        assert.equal(
          existsSync(resolve(PKG_DIR, target.types)),
          true,
          `published types ${subpath} -> ${target.types} does not exist`
        )
      }
    }
  })

  it('keeps headless docs modules (docs-nav, search, llms) free of external or UI imports transitively', () => {
    const entries = ['docs-nav.ts', 'search.ts', 'llms.ts']
    const violations: string[] = []
    const seen = new Set<string>()
    const stack = entries.map((e) => resolve(LIB_DIR, e))

    while (stack.length) {
      const file = stack.pop()!
      if (seen.has(file)) continue
      seen.add(file)
      const rel = relative(LIB_DIR, file)
      if (!existsSync(file)) {
        violations.push(`missing ${rel}`)
        continue
      }
      const info = ts.preProcessFile(readFileSync(file, 'utf8'), true, true)
      for (const ref of info.typeReferenceDirectives) {
        violations.push(`${rel} references types '${ref.fileName}'`)
      }
      for (const { fileName: spec } of [...info.referencedFiles, ...info.importedFiles]) {
        if (spec.startsWith('.')) {
          const target = resolve(dirname(file), spec)
          const inside = relative(LIB_DIR, target)
          if (inside.startsWith('..') || isAbsolute(inside)) {
            violations.push(`${rel} reaches outside src/lib: ${spec}`)
          } else {
            stack.push(target)
          }
          continue
        }
        violations.push(`${rel} imports external package '${spec}'`)
      }
    }
    assert.deepEqual(violations, [])
  })

  it('keeps published content-schema.d.ts aligned with source declaration', () => {
    const srcDecl = readFileSync(join(LIB_DIR, 'content-schema.d.ts'), 'utf8')
    const distDecl = readFileSync(join(PKG_DIR, 'dist/lib/content-schema.d.ts'), 'utf8')
    assert.equal(distDecl, srcDecl)
    assert.match(srcDecl, /from\s+['"]velite['"]/)
  })
})

describe('@archwayai/cms-core 1.1.0 subpath helpers', () => {
  it('validates, generates, deduplicates, and pins content IDs', () => {
    assert.equal(CONTENT_TYPE_NAME_RE.test('docs'), true)
    assert.equal(CONTENT_TYPE_NAME_RE.test('1bad'), false)
    assert.equal(CONTENT_TYPE_NAME_MAX, 40)
    assert.equal(isContentId('posts:getting-started'), true)
    assert.equal(isContentId('bad id'), false)
    assert.equal(contentIdProblem('posts:getting-started', 'posts'), null)
    assert.notEqual(contentIdProblem('docs:getting-started', 'posts'), null)

    const generated = generateContentId('docs', 'Hello World!')
    assert.equal(generated, 'docs:hello-world')
    assert.equal(uniqueContentId(generated, new Set([generated])), 'docs:hello-world-2')

    const raw = '---\ntitle: Hello\n---\n\nBody.\n'
    assert.equal(pinnedContentIdOf(raw), null)
    const pinned = pinContentId(raw, 'docs', 'hello')
    assert.equal(pinnedContentIdOf(pinned), 'docs:hello')
    assert.equal(pinContentId(pinned, 'docs', 'renamed'), pinned)
  })

  it('validates ReviewRejectionEvent payloads without throwing', () => {
    assert.ok(REVIEW_REJECTION_REASONS.includes('duplicate'))
    assert.equal(isValidReviewRejectionReason('off-topic'), true)
    assert.equal(isValidReviewRejectionReason('unknown'), false)
    assert.deepEqual(
      validateReviewRejectionEvent({
        runId: 'run-1',
        slug: 'draft-1',
        type: 'posts',
        reason: 'duplicate',
        note: 'Already covered.',
        at: '2026-12-12T12:00:00.000Z',
      }),
      []
    )
    assert.ok(validateReviewRejectionEvent(null).length > 0)
    assert.ok(validateReviewRejectionEvent({ runId: '', at: '2026' }).length >= 4)
  })

  it('derives dateModified and lastModified safely without throwing on invalid input', () => {
    assert.equal(dateModifiedOf('2026-01-15', '2026-03-01'), '2026-03-01')
    assert.equal(dateModifiedOf('2026-01-15', '2025-12-01'), '2026-01-15')
    assert.equal(dateModifiedOf('2026-01-15', 'not-a-date'), '2026-01-15')
    assert.equal(dateModifiedOf('not-a-date', 'also-not'), 'not-a-date')

    assert.deepEqual(lastModifiedOf('2026-05-01', undefined), {
      lastModified: '2026-05-01',
      lastModifiedSource: 'frontmatter',
    })
    assert.deepEqual(
      lastModifiedOf(undefined, '/tmp/file.mdx', () => '2026-04-12'),
      {
        lastModified: '2026-04-12',
        lastModifiedSource: 'git',
      }
    )
    assert.deepEqual(
      lastModifiedOf(undefined, '/tmp/file.mdx', () => undefined),
      { lastModifiedSource: 'none' }
    )
  })

  it('classifies base-owned and extra frontmatter keys consistently', () => {
    assert.equal(BASE_OWNED_FRONTMATTER_KEYS.has('title'), true)
    assert.equal(BASE_OWNED_FRONTMATTER_KEYS.has('category'), true)
    assert.equal(PAGE_OWNED_FRONTMATTER_KEYS.has('category'), false)
    assert.equal(PAGE_OWNED_FRONTMATTER_KEYS.has('updatedAt'), false)
    assert.deepEqual(extraFrontmatter({ title: 'T', section: 'Guide', order: 1 }), {
      section: 'Guide',
    })
    assert.equal(topLevelFrontmatterKeyOf('"contentId": docs:intro'), 'contentId')
    assert.equal(topLevelFrontmatterKeyOf('  indented: value'), null)
  })

  it('exports the same ContentApiError constructor from ./content-api-error and ./content-api', () => {
    assert.equal(ContentApiError, ReexportedContentApiError)
    const err = new ContentApiError('GITHUB_UNAVAILABLE', 'unreachable')
    assert.equal(mapContentApiErrorStatus(err), 503)
    assert.equal(mapContentApiErrorStatus(new ContentApiError('DOCUMENT_NOT_FOUND', 'missing')), 404)
  })
})

describe('@archwayai/cms-core 1.2.0 requireContentId option', () => {
  const articleFrontmatter = {
    title: 'Legacy post',
    description: 'Migrated article without a pinned contentId yet.',
    date: '2026-01-15',
    author: 'Editorial Team',
  }
  const pageFrontmatter = {
    title: 'Legacy page',
    description: 'Migrated page without a pinned contentId yet.',
  }

  function makeStoredDetail(fields: Record<string, unknown> = {}): ContentDocumentDetail {
    return {
      collection: 'posts',
      slug: 'legacy-post',
      title: 'Legacy post',
      description: 'A sufficiently descriptive summary for the publish gate lint check.',
      draft: true,
      permalink: '/blog/legacy-post',
      date: '2026-01-15',
      storedDates: { date: '2026-01-15' },
      body: 'Hello world from a migrated document.',
      author: 'Editorial Team',
      tags: ['guides'],
      fields,
    }
  }

  it('requires contentId by default in validateBaseFrontmatter and allows omission when requireContentId is false', () => {
    const defaultArticleIssues = validateBaseFrontmatter('article', articleFrontmatter, {
      typeName: 'posts',
    })
    assert.ok(
      defaultArticleIssues.some((i) => i.path === 'contentId'),
      'default article validation must still require contentId'
    )

    const defaultPageIssues = validateBaseFrontmatter('page', pageFrontmatter, {
      typeName: 'pages',
    })
    assert.ok(
      defaultPageIssues.some((i) => i.path === 'contentId'),
      'default page validation must still require contentId'
    )

    assert.deepEqual(
      validateBaseFrontmatter('article', articleFrontmatter, {
        typeName: 'posts',
        requireContentId: false,
      }),
      []
    )
    assert.deepEqual(
      validateBaseFrontmatter('page', pageFrontmatter, {
        typeName: 'pages',
        requireContentId: false,
      }),
      []
    )
    assert.deepEqual(
      validateBaseFrontmatter(
        'article',
        { ...articleFrontmatter, contentId: 'posts:legacy-post' },
        { typeName: 'posts', requireContentId: false }
      ),
      []
    )
  })

  it('still validates format and <type>: prefix when contentId is present and requireContentId is false', () => {
    for (const badValue of ['docs:wrong-prefix', 'Bad Id', '', null, 123]) {
      const issues = validateBaseFrontmatter(
        'article',
        { ...articleFrontmatter, contentId: badValue },
        { typeName: 'posts', requireContentId: false }
      )
      assert.ok(
        issues.some((i) => i.path === 'contentId'),
        `expected contentId rejection for ${JSON.stringify(badValue)}`
      )
    }
  })

  it('configures Velite collection schemas via buildContentCollections({ requireContentId })', () => {
    const strictCols = buildContentCollections() as Record<
      string,
      { schema: { _def: { schema: { shape: Record<string, { safeParse: (v: unknown) => { success: boolean } }> } } } }
    >
    const legacyCols = buildContentCollections({ requireContentId: false }) as Record<
      string,
      { schema: { _def: { schema: { shape: Record<string, { safeParse: (v: unknown) => { success: boolean } }> } } } }
    >

    for (const col of ['posts', 'pages'] as const) {
      assert.equal(strictCols[col].schema._def.schema.shape.contentId.safeParse(undefined).success, false)
      assert.equal(legacyCols[col].schema._def.schema.shape.contentId.safeParse(undefined).success, true)
      assert.equal(legacyCols[col].schema._def.schema.shape.contentId.safeParse(`${col}:ok`).success, true)
      assert.equal(legacyCols[col].schema._def.schema.shape.contentId.safeParse('').success, false)
      assert.equal(legacyCols[col].schema._def.schema.shape.contentId.safeParse('Bad Id').success, false)
    }
  })

  it('aligns buildGateDoc and gatePublish with requireContentId: false while keeping invalid-id checks', () => {
    const missingIdDetail = makeStoredDetail({})
    const defaultDoc = buildGateDoc(missingIdDetail, BUILTIN_CONTENT_TYPES)
    assert.ok(
      defaultDoc.schemaIssues?.some((i) => i.path === 'contentId'),
      'default buildGateDoc must reject stored doc missing contentId'
    )
    const defaultGate = gatePublish(missingIdDetail, 'posts', [])
    assert.equal(defaultGate.ok, false)

    const optionalDoc = buildGateDoc(missingIdDetail, BUILTIN_CONTENT_TYPES, undefined, {
      requireContentId: false,
    })
    assert.equal(
      optionalDoc.schemaIssues?.some((i) => i.path === 'contentId') ?? false,
      false,
      'requireContentId: false must allow absent contentId'
    )
    const optionalGate = gatePublish(
      missingIdDetail,
      'posts',
      [],
      undefined,
      undefined,
      BUILTIN_CONTENT_TYPES,
      undefined,
      undefined,
      { requireContentId: false }
    )
    assert.equal(optionalGate.ok, true)

    for (const badValue of ['docs:wrong-prefix', 'Bad Id', '', null]) {
      const badDoc = buildGateDoc(
        makeStoredDetail({ contentId: badValue }),
        BUILTIN_CONTENT_TYPES,
        undefined,
        { requireContentId: false }
      )
      assert.ok(
        badDoc.schemaIssues?.some((i) => i.path === 'contentId'),
        `buildGateDoc must still reject invalid contentId ${JSON.stringify(badValue)}`
      )
    }

    const validDoc = buildGateDoc(
      makeStoredDetail({ contentId: 'posts:legacy-post' }),
      BUILTIN_CONTENT_TYPES,
      undefined,
      { requireContentId: false }
    )
    assert.equal(validDoc.schemaIssues?.some((i) => i.path === 'contentId') ?? false, false)

    // Synthesized documents (no storedDates) still reject explicitly supplied invalid contentIds
    // while keeping absent contentId allowed (the writer pins or preserves ids on save).
    const synthesizedDetail = { ...makeStoredDetail({}), storedDates: undefined }
    assert.equal(
      buildGateDoc(synthesizedDetail, BUILTIN_CONTENT_TYPES).schemaIssues?.some(
        (i) => i.path === 'contentId'
      ) ?? false,
      false
    )
    for (const badValue of ['docs:wrong-prefix', 'Bad Id', '', null, 123]) {
      const badSynth = buildGateDoc(
        { ...makeStoredDetail({ contentId: badValue }), storedDates: undefined },
        BUILTIN_CONTENT_TYPES,
        undefined,
        { requireContentId: false }
      )
      assert.ok(
        badSynth.schemaIssues?.some((i) => i.path === 'contentId'),
        `synthesized buildGateDoc must still reject invalid contentId ${JSON.stringify(badValue)}`
      )
    }
  })
})

describe('@archwayai/cms-core internal safety invariants', () => {
  it('relativePathFor enforces both slugProblem and assertContained', () => {
    const source = stripComments(readFileSync(join(LIB_DIR, 'content-layout.ts'), 'utf8'))
    const start = source.indexOf('export function relativePathFor')
    assert.ok(start > -1)
    const rest = source.slice(start + 1)
    const end = rest.indexOf('\nexport function')
    const body = end === -1 ? rest : rest.slice(0, end)
    assert.match(body, /slugProblem\(/)
    assert.match(body, /assertContained\(/)
  })

  it('content-tree derives POSIX slugs explicitly and filters before downloading sources', () => {
    const source = stripComments(readFileSync(join(LIB_DIR, 'content-tree.ts'), 'utf8'))
    assert.match(source, /addressableSlugFromPath\([^)]*posixPath\)/)
    assert.doesNotMatch(
      source,
      /(?:addressableSlugFromPath|slugFromPath)\(\s*[A-Za-z_$][\w$]*\s*\)/
    )
    const fn = source.slice(
      source.indexOf('export async function readCollectionSources'),
      source.indexOf('export interface TreeSummary')
    )
    assert.ok(fn.length > 0)
    const filterAt = fn.indexOf('treeSlug(')
    const fetchAt = fn.indexOf('readAllSources(')
    assert.ok(filterAt >= 0 && fetchAt > filterAt)
  })

  it('content-draft-preview uses dateModifiedOf and createContentReader (never createContentApiService)', () => {
    const source = stripComments(readFileSync(join(LIB_DIR, 'content-draft-preview.ts'), 'utf8'))
    assert.doesNotMatch(source, /toISOString\(\)/)
    assert.match(source, /dateModifiedOf\(/)
    assert.match(source, /createContentReader\s*\(/)
    assert.doesNotMatch(source, /createContentApiService\s*\(/)
  })

  it('resolveContentType and its local wrappers are never caught inside try blocks', () => {
    // Prove the AST detector catches braces inside strings AND indirect wrapper calls.
    const synthetic = `
      function wrap(ts: unknown[], n: string) { return resolveContentType(ts, n) }
      try { const note = "}"; resolveContentType([], 'posts') } catch {}
      try { wrap([], 'posts') } catch {}
    `
    assert.equal(findTryWrappedCalls(synthetic, 'synthetic.ts', 'resolveContentType').length, 2)

    for (const file of ['content-api.ts', 'content-tree.ts', 'content-writer.ts']) {
      const source = readFileSync(join(LIB_DIR, file), 'utf8')
      const hits = findTryWrappedCalls(source, file, 'resolveContentType')
      assert.deepEqual(hits, [], `${file} catches resolveContentType or a wrapper: ${hits.join(', ')}`)
    }
  })

  it('content-writer refuses visibility:"internal" types fail-closed across all mutation methods without falling back or calling GitHub', async () => {
    const internalPosts: ContentTypeDescriptor = {
      ...BUILTIN_CONTENT_TYPES[0],
      visibility: 'internal',
    } as ContentTypeDescriptor
    const internalRunbooks: ContentTypeDescriptor = {
      name: 'runbooks',
      label: 'Runbook',
      dir: 'runbooks',
      routeBase: '/runbooks',
      base: 'page',
      visibility: 'internal',
    } as ContentTypeDescriptor

    const root = mkdtempSync(join(tmpdir(), 'cms-core-internal-writer-'))
    try {
      const localWriter = createContentWriter({
        provider: 'local',
        contentRoot: root,
        environment: 'development',
        contentTypes: [internalPosts, internalRunbooks],
      })
      let fetchCalls = 0
      const githubWriter = createContentWriter({
        provider: 'github',
        github: { repo: 'o/r', token: 't', branch: 'content', deployBranch: 'main' },
        contentTypes: [internalPosts, internalRunbooks],
        fetchImpl: (async () => {
          fetchCalls += 1
          throw new Error('network must not be reached for refused internal type')
        }) as unknown as typeof fetch,
      })

      for (const writer of [localWriter, githubWriter]) {
        for (const collection of ['posts', 'runbooks']) {
          await assert.rejects(
            () =>
              writer.updateDocument({
                collection,
                slug: 'secret-doc',
                title: 'Secret',
                description: 'Internal document that must fail closed.',
                content: 'Body',
                date: '2026-12-12',
                author: 'Author',
                tags: ['a'],
                draft: true,
              }),
            /does not support/
          )
          await assert.rejects(
            () => writer.publishDocument({ collection, slug: 'secret-doc' }),
            /does not support/
          )
          await assert.rejects(
            () =>
              writer.deleteDocument({
                collection,
                slug: 'secret-doc',
                version: 'v1',
                reason: 'other',
              }),
            /does not support/
          )
          await assert.rejects(
            () =>
              writer.setReviewNote({
                collection,
                slug: 'secret-doc',
                version: 'v1',
                note: { note: 'Needs edits', by: 'actor', at: '2026-12-12T00:00:00.000Z' },
              }),
            /does not support/
          )
        }
      }
      assert.equal(fetchCalls, 0, 'GitHub writer must refuse internal types before any network call')

      // Compatibility: an empty registry still resolves built-in 'pages' (and reports missing file, not unknown type).
      const emptyRegWriter = createContentWriter({
        provider: 'local',
        contentRoot: root,
        environment: 'development',
        contentTypes: [],
      })
      await assert.rejects(
        () => emptyRegWriter.publishDocument({ collection: 'pages', slug: 'missing-page' }),
        { code: 'DOCUMENT_NOT_FOUND' }
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
