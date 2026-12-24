import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  DECLINE_CODES,
  KB_PATH_RE,
  PERSONAL_PATH_PATTERNS,
  POD_SLUG_RE,
  POD_URI_RE,
  RAW_SECRET_PATTERNS,
  SCOPE_RE,
  KB_CONTRACT_VERSION,
  KbDocumentMeta,
  breadcrumbOf,
  buildKbArtifacts,
  checkPodLink,
  chunkSections,
  findPersonalPath,
  findRawSecret,
  ingestViolation,
  parsePodUri,
  planIngest,
} from '../packages/kb-contract/src/index.ts'
import { fakeSecrets, validMeta } from './kb-fixtures.ts'

const PKG = resolve(import.meta.dirname, '../packages/kb-contract')
const cases = JSON.parse(readFileSync(resolve(PKG, 'fixtures/boundary-cases.json'), 'utf8'))

describe('kb-contract: document envelope', () => {
  it('accepts a complete archway.kb.v1 document and names the contract version', () => {
    assert.equal(KB_CONTRACT_VERSION, 'archway.kb.v1')
    const parsed = KbDocumentMeta.safeParse(validMeta())
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues))
  })

  it('canonicalizes uppercase UUIDs to lowercase', () => {
    const meta = validMeta()
    const parsed = KbDocumentMeta.parse({ ...meta, id: meta.id.toUpperCase() })
    assert.equal(parsed.id, meta.id)
  })

  it('rejects a non-v7 id, unknown keys, and out-of-enum lifecycle/lane/clearance', () => {
    const meta = validMeta()
    const bad = [
      { ...meta, id: '0b5f4c4e-1d2a-4c3b-8a9d-123456789abc' },
      { ...meta, owner: 'someone' },
      { ...meta, lifecycle: 'archived' },
      { ...meta, lane: 'rumor' },
      { ...meta, clearance: 'secret' },
      { ...meta, scope: 'team:' },
      { ...meta, scope: 'org:acme' },
      { ...meta, path: '/etc/passwd' },
      { ...meta, path: 'a/../b.md' },
    ]
    for (const input of bad) {
      assert.equal(KbDocumentMeta.safeParse(input).success, false, JSON.stringify(input))
    }
  })

  it('enforces lifecycle/supersession and validity-window invariants', () => {
    const meta = validMeta()
    const successor = '019b4a2e-7c1d-7f00-8a00-000000000099'
    assert.equal(KbDocumentMeta.safeParse({ ...meta, lifecycle: 'superseded' }).success, false)
    assert.equal(
      KbDocumentMeta.safeParse({ ...meta, lifecycle: 'superseded', superseded_by: successor })
        .success,
      true
    )
    assert.equal(KbDocumentMeta.safeParse({ ...meta, superseded_by: successor }).success, false)
    assert.equal(KbDocumentMeta.safeParse({ ...meta, supersedes: meta.id }).success, false)
    assert.equal(
      KbDocumentMeta.safeParse({
        ...meta,
        valid_from: '2026-06-01T00:00:00Z',
        valid_until: '2026-01-01T00:00:00Z',
      }).success,
      false
    )
  })

  it('exposes exactly the five Action Ledger decline codes', () => {
    assert.deepEqual(
      [...DECLINE_CODES],
      ['missing_business_rule', 'wrong_judgment', 'wrong_tone_or_creative', 'bad_or_stale_data', 'timing_only']
    )
  })
})

describe('kb-contract: pod:// URIs and the one-way boundary', () => {
  it('parses every fixture URI to the expected verdict', () => {
    for (const { uri, valid } of cases.uris) {
      assert.equal(parsePodUri(uri).ok, valid, uri)
    }
    const ok = parsePodUri('pod://client-acme/evidence/tickets/t-1.md')
    assert.deepEqual(ok, {
      ok: true,
      value: { pod: 'client-acme', podKind: 'client', lane: 'evidence', path: 'tickets/t-1.md' },
    })
  })

  it('allows archway -> client and same-pod links, rejects every other direction fail-closed', () => {
    for (const { src, dst, allowed } of cases.links) {
      assert.equal(checkPodLink(src, dst).ok, allowed, `${src} -> ${dst}`)
    }
  })
})

describe('kb-contract: ingestion guard', () => {
  it('detects each raw secret shape without returning the secret value', () => {
    for (const [kind, secret] of Object.entries(fakeSecrets())) {
      const found = findRawSecret(`before ${secret} after`)
      assert.equal(found, kind, kind)
    }
    assert.equal(findRawSecret('rotate the api key monthly; never paste it here'), null)
  })

  it('detects personal filesystem paths', () => {
    for (const text of ['see /Users/sam/notes.md', 'at /home/sam/x', 'C:\\Users\\sam\\x', '~/secrets']) {
      assert.equal(findPersonalPath(text), true, text)
    }
    assert.equal(findPersonalPath('see policies/refunds.md, docs/home/intro.md and /v1/kb/docs'), false)
  })

  it('ingestViolation reports the first violation code in a fixed order', () => {
    assert.equal(ingestViolation('plain body'), null)
    assert.equal(ingestViolation(`token ${fakeSecrets().github_token}`), 'raw_secret')
    assert.equal(ingestViolation('copied from /home/sam/kb'), 'personal_path')
  })

  it('accepts a clean document and returns deterministic section chunks', async () => {
    const meta = validMeta()
    const plan = await planIngest(
      { sourceUri: 'pod://archway/law/policies/refunds.md', meta, body: '# Refunds\n\nWithin 30 days.\n' },
      { isQuarantined: () => false }
    )
    assert.equal(plan.kind, 'accept')
    if (plan.kind !== 'accept') return
    assert.equal(plan.document.id, meta.id)
    assert.equal(plan.chunks.length, 1)
    assert.match(plan.sha256, /^[0-9a-f]{64}$/)
  })

  it('quarantines malformed, oversized, secret-bearing, personal-path and boundary-crossing input', async () => {
    const meta = validMeta()
    const uri = 'pod://archway/law/policies/refunds.md'
    const never = { isQuarantined: () => false }
    const expectations: Array<[string, Parameters<typeof planIngest>[0]]> = [
      ['malformed', { sourceUri: uri, meta: { ...meta, lifecycle: 'nope' }, body: 'x' }],
      ['malformed', { sourceUri: 'pod://archway/law/other.md', meta, body: 'x' }],
      ['malformed', { sourceUri: 'not-a-uri', meta, body: 'x' }],
      ['oversized', { sourceUri: uri, meta, body: 'a'.repeat(262_145) }],
      ['oversized', { sourceUri: uri, meta, body: `# One\n\n${'b'.repeat(40_000)}` }],
      ['raw_secret', { sourceUri: uri, meta, body: `key: ${fakeSecrets().aws_access_key}` }],
      ['personal_path', { sourceUri: uri, meta, body: 'exported from /Users/sam/Desktop' }],
      [
        'pod_boundary',
        {
          sourceUri: 'pod://client-acme/law/policies/refunds.md',
          meta: { ...meta, evidence_refs: ['pod://archway/law/secret-pricing.md'] },
          body: 'x',
        },
      ],
      [
        'pod_boundary',
        { sourceUri: uri, meta: { ...meta, scope: 'personal:sam' }, body: 'x' },
      ],
    ]
    for (const [reason, input] of expectations) {
      const plan = await planIngest(input, never)
      assert.equal(plan.kind, 'quarantine', reason)
      if (plan.kind !== 'quarantine') continue
      assert.equal(plan.reason, reason)
      assert.equal(plan.detail.includes(fakeSecrets().aws_access_key), false)
    }
  })

  it('never re-attempts a payload that is already quarantined (one strike)', async () => {
    const seen = new Set<string>()
    const input = { sourceUri: 'pod://archway/law/x.md', meta: { bad: true }, body: 'x' }
    const ledger = { isQuarantined: (uri: string, sha: string) => seen.has(`${uri}|${sha}`) }
    const first = await planIngest(input, ledger)
    assert.equal(first.kind, 'quarantine')
    if (first.kind !== 'quarantine') return
    seen.add(`${input.sourceUri}|${first.sha256}`)
    const second = await planIngest(input, ledger)
    assert.deepEqual(second, { kind: 'skip', reason: 'already_quarantined', sha256: first.sha256 })
  })
})

describe('kb-contract: section chunks', () => {
  it('splits on H1-H3 outside code fences with a deterministic breadcrumb', () => {
    const md = [
      'Preamble line.',
      '# Refunds',
      'Intro.',
      '## Eligibility',
      'Within 30 days.',
      '```md',
      '# not a heading',
      '```',
      '#### Deep detail stays in body',
      '### Exceptions',
      'Final sale items.',
      '## Eligibility',
      'Duplicate heading.',
      '# Shipping',
      '',
    ].join('\n')
    const chunks = chunkSections(md)
    assert.deepEqual(
      chunks.map((c) => [c.ord, c.breadcrumb, c.anchor]),
      [
        [0, '', ''],
        [1, 'Refunds', 'refunds'],
        [2, 'Refunds > Eligibility', 'eligibility'],
        [3, 'Refunds > Eligibility > Exceptions', 'exceptions'],
        [4, 'Refunds > Eligibility', 'eligibility-1'],
      ]
    )
    assert.match(chunks[2].body, /# not a heading/)
    assert.match(chunks[2].body, /#### Deep detail/)
    assert.deepEqual(chunks[3].heading_path, ['Refunds', 'Eligibility', 'Exceptions'])
    assert.equal(breadcrumbOf(['A', 'B']), 'A > B')
    assert.deepEqual(chunkSections(md), chunks)
  })
})

describe('kb-contract: generated JSON artifacts', () => {
  const artifacts = buildKbArtifacts()

  it('committed schema files match the Zod source byte-for-byte (zero drift)', () => {
    for (const [file, value] of Object.entries(artifacts)) {
      const committed = readFileSync(resolve(PKG, 'schema', file), 'utf8')
      assert.equal(committed, `${JSON.stringify(value, null, 2)}\n`, `${file} is stale: run pnpm --filter @archwayai/kb-contract generate`)
    }
  })

  it('declares exactly the four MCP tools with intent, as_of and decline codes', () => {
    const tools = artifacts['mcp-tools.json'] as Array<Record<string, any>>
    assert.deepEqual(
      tools.map((t) => t.name),
      ['kb_search', 'kb_read', 'kb_context', 'kb_propose_update']
    )
    for (const name of ['kb_search', 'kb_context']) {
      const input = tools.find((t) => t.name === name)!.inputSchema
      assert.deepEqual(input.properties.intent.enum, ['law', 'evidence', 'both'])
      assert.equal(input.properties.as_of.format, 'date-time')
    }
    const propose = JSON.stringify(tools.find((t) => t.name === 'kb_propose_update'))
    for (const code of DECLINE_CODES) assert.ok(propose.includes(code), code)
    for (const t of tools) {
      assert.equal(t.inputSchema.type, 'object')
      assert.equal(t.inputSchema.additionalProperties, false, `${t.name} input must be closed`)
      assert.equal(JSON.stringify(t.inputSchema).includes('clearance'), false, `${t.name} must not let callers assert clearance`)
    }
  })

  it('carries the two-key gate, decline code, content hash and Layer 2/3 supplements', () => {
    const tools = artifacts['mcp-tools.json'] as Array<Record<string, any>>
    const tool = (name: string) => tools.find((t) => t.name === name)!
    const propose = tool('kb_propose_update')
    assert.equal(propose.inputSchema.properties.confirm.type, 'boolean')
    assert.deepEqual(propose.inputSchema.properties.decline_code.enum, [...DECLINE_CODES])
    assert.deepEqual(propose.outputSchema.properties.gate.enum, ['written', 'proposal_required', 'writes_disabled'])
    assert.ok(tool('kb_read').outputSchema.required.includes('content_sha256'))
    for (const name of ['kb_search', 'kb_context']) assert.ok(tool(name).outputSchema.required.includes('supplements'), name)
    assert.deepEqual(
      tools.map((t) => [t.name, t.annotations.readOnlyHint, t.annotations.destructiveHint, t.annotations.idempotentHint]),
      [
        ['kb_search', true, false, true],
        ['kb_read', true, false, true],
        ['kb_context', true, false, true],
        ['kb_propose_update', false, false, false],
      ]
    )
  })

  it('OpenAPI 3.1 document covers every Keystone Studio route with resolvable refs', () => {
    const doc = artifacts['openapi-kb-v1.json'] as Record<string, any>
    assert.equal(doc.openapi, '3.1.0')
    const routes = Object.entries(doc.paths).flatMap(([path, ops]) =>
      Object.keys(ops as object).map((m) => `${m.toUpperCase()} ${path}`)
    )
    assert.deepEqual(routes.sort(), [
      'GET /v1/kb/bases',
      'GET /v1/kb/docs/{id}',
      'GET /v1/kb/graph/{id}',
      'GET /v1/kb/proposals',
      'POST /v1/kb/debug/search',
      'POST /v1/kb/hydrate',
      'POST /v1/kb/proposals',
      'POST /v1/kb/proposals/{id}/decision',
      'POST /v1/kb/search',
    ])
    const refs = [...JSON.stringify(doc).matchAll(/"\$ref":"#\/components\/schemas\/([A-Za-z0-9]+)"/g)].map((m) => m[1])
    assert.ok(refs.length > 10)
    for (const ref of refs) assert.ok(doc.components.schemas[ref], `dangling $ref ${ref}`)
    const hit = doc.components.schemas.DebugSearchHit
    for (const stage of ['bm25', 'dense', 'rrf', 'rerank']) {
      assert.ok(hit.properties.stages.properties[stage], `debug hit missing ${stage} stage`)
    }
    assert.ok(doc.components.schemas.DebugSearchRequest.properties.lens, 'debug search needs a principal lens')
  })
})

describe('kb-contract: SQL files', () => {
  const sql = (name: string) => readFileSync(resolve(PKG, 'sql', name), 'utf8')
  const core = sql('0001_kb_core.sql')

  it('0001_kb_core.sql copies every TypeScript regex verbatim (no drift)', () => {
    const sources = [
      POD_URI_RE,
      POD_SLUG_RE,
      KB_PATH_RE,
      SCOPE_RE,
      ...RAW_SECRET_PATTERNS.map(([, re]) => re),
      ...PERSONAL_PATH_PATTERNS,
    ]
    for (const re of sources) assert.ok(core.includes(`'${re}'`), `0001_kb_core.sql is missing ${re}`)
  })

  it('stays inside the budget: under 300 lines and exactly eight tables', () => {
    assert.ok(core.split('\n').length < 300, 'core DDL must stay under 300 lines')
    const tables = [...core.matchAll(/^CREATE TABLE kb\.(\w+)/gm)].map((m) => m[1])
    assert.deepEqual(tables, [
      'kb_pods',
      'kb_law_documents',
      'kb_law_chunks',
      'kb_edges',
      'kb_ingest_quarantine',
      'kb_proposals',
      'kb_retrieval_events',
      'kb_hydrations',
    ])
    const extensions = [...core.matchAll(/CREATE EXTENSION (?:IF NOT EXISTS )?(\w+)/g)].map((m) => m[1])
    assert.deepEqual(extensions, ['pg_trgm'], 'core uses no extension beyond contrib pg_trgm')
  })
})
