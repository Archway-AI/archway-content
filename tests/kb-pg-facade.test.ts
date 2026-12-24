import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  createKbTools,
  registerKbTools,
  stripReceipts,
  type KbPool,
  type KbToolConfig,
  type Queryable,
  type TenantSession,
} from '../packages/kb-pg-facade/src/index.ts'
import { fakeSecrets } from './kb-fixtures.ts'

const ORG = '019b4a2e-0000-7000-8000-00000000000a'
const SESSION = {
  org: ORG,
  lens: { principal: 'agent:test', pods: ['archway'], scopes: ['company'], max_clearance: 'general' },
} as TenantSession
const MCP_TOOLS = JSON.parse(readFileSync(resolve(import.meta.dirname, '../packages/kb-contract/schema/mcp-tools.json'), 'utf8'))

/** A pool that answers by statement shape, so service-layer behavior can be checked without a server. */
function stubPool(answer: (sql: string) => unknown[]): KbPool {
  const client: Queryable & { release(): void } = {
    query: async (sql: string) => ({ rows: /^(BEGIN|COMMIT|ROLLBACK)$/.test(sql) ? [] : sql.includes('set_config') ? [{ safe: true }] : answer(sql) }),
    release: () => {},
  }
  return { connect: async () => client }
}

const DOC_ROW = {
  id: '019b4a2e-7c1d-7a3b-8f00-000000000001',
  pod_id: '019b4a2e-7c1d-7a3b-8f00-0000000000aa',
  path: 'policies/refunds.md',
  title: 'Refund policy',
  tldr: '',
  answers: [],
  aliases: [],
  type: 'policy',
  lifecycle: 'active',
  lane: 'law',
  authority: 'role:support',
  scope: 'company',
  clearance: 'general',
  valid_from: null,
  valid_until: null,
  supersedes: null,
  superseded_by: null,
  governs_contracts: [],
  governs_symbols: [],
  evidence_refs: [],
  content_sha256: 'a'.repeat(64),
  slug: 'archway',
}

describe('kb-pg-facade: MCP registration', () => {
  function register(resolveSession: (extra: unknown) => unknown = () => SESSION) {
    const registered: Array<{ name: string; config: KbToolConfig; handler: (args: unknown, extra: unknown) => Promise<any> }> = []
    const pool = stubPool(() => [])
    registerKbTools({ registerTool: (name, config, handler) => registered.push({ name, config, handler }) }, {
      pool,
      allowWrites: false,
      resolveSession: resolveSession as never,
    })
    return registered
  }

  it('registers exactly the four contract tools, verbatim from mcp-tools.json', () => {
    const registered = register()
    assert.deepEqual(
      registered.map(({ name, config }) => ({ name, ...config })),
      MCP_TOOLS
    )
  })

  it('answers a call with structuredContent that matches the tool result', async () => {
    const search = register().find((t) => t.name === 'kb_search')!
    const result = await search.handler({ query: 'refunds' }, {})
    assert.equal(result.isError, undefined)
    assert.deepEqual(result.structuredContent.hits, [])
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
  })

  it('fails closed when the host cannot name a valid tenant session', async () => {
    const bad = [
      () => {
        throw new Error('no token')
      },
      () => ({ ...SESSION, org: 'not-a-uuid' }),
      () => ({ org: ORG }),
    ]
    for (const resolveSession of bad) {
      const read = register(resolveSession).find((t) => t.name === 'kb_read')!
      const result = await read.handler({ ref: DOC_ROW.id }, {})
      assert.equal(result.isError, true)
      assert.equal(result.structuredContent, undefined)
      assert.match(result.content[0].text, /unauthenticated/)
    }
  })

  it('reports invalid input as a tool error', async () => {
    const propose = register().find((t) => t.name === 'kb_propose_update')!
    const result = await propose.handler({ proposed_markdown: 'x', rationale: 'y', decline_code: 'nope' }, {})
    assert.equal(result.isError, true)
    assert.match(result.content[0].text, /invalid_input/)
  })
})

describe('kb-pg-facade: kb_read refuses secrets on read', () => {
  it('answers not_found when a stored section carries a raw secret', async () => {
    const leak = fakeSecrets().github_token
    const sections = (body: string) => [{ chunk_id: '019b4a2e-7c1d-7a3b-8f00-000000000002', ord: 0, breadcrumb: 'Refunds', anchor: 'refunds', body }]
    const read = (body: string) =>
      createKbTools({ pool: stubPool((sql) => (sql.includes('kb_law_chunks') ? sections(body) : [DOC_ROW])), allowWrites: false }).kb_read(SESSION, {
        ref: DOC_ROW.id,
      })
    const clean = await read('Refunds within 30 days.')
    assert.ok(clean.ok, JSON.stringify(clean))
    const dirty = await read(`Push with ${leak}.`)
    assert.deepEqual(dirty, { ok: false, error: { code: 'not_found', message: 'No document matches this reference in your view.' } })
    assert.ok(!JSON.stringify(dirty).includes(leak))
  })
})

const SEARCH_ROW = (chunk: number, body: string) => ({
  chunk_id: `019b4a2e-7c1d-7a3b-8f00-0000000001${chunk.toString(16).padStart(2, '0')}`,
  document_id: `019b4a2e-7c1d-7a3b-8f00-0000000002${chunk.toString(16).padStart(2, '0')}`,
  score: 0.03,
  breadcrumb: 'Refunds',
  anchor: 'refunds',
  body,
  title: 'Refund policy',
  lane: 'law',
  lifecycle: 'active',
  path: `policies/refunds-${chunk}.md`,
  slug: 'archway',
})

describe('kb-pg-facade: kb_search and kb_context refuse secrets on read, like kb_read', () => {
  const leak = fakeSecrets().github_token
  const rows = [SEARCH_ROW(1, 'Refunds within 30 days.'), SEARCH_ROW(2, `Refunds: push with ${leak}.`), SEARCH_ROW(3, 'Refunds go to /home/sam/refunds.txt')]
  const tools = () =>
    createKbTools({
      pool: stubPool((sql) => (sql.includes('search_chunks') ? rows : sql.includes('kb_hydrations') ? [{ id: '019b4a2e-7c1d-7a3b-8f00-0000000003ff' }] : [])),
      allowWrites: false,
    })

  it('kb_search drops a hit whose served text carries a secret or a home path', async () => {
    const r = await tools().kb_search(SESSION, { query: 'refunds' })
    assert.ok(r.ok, JSON.stringify(r))
    assert.deepEqual(r.value.hits.map((h) => h.chunk_id), [rows[0].chunk_id])
    assert.ok(!JSON.stringify(r).includes(leak))
  })

  it('kb_context drops an item whose served text carries a secret or a home path', async () => {
    const r = await tools().kb_context(SESSION, { task: 'refunds' })
    assert.ok(r.ok, JSON.stringify(r))
    assert.deepEqual(r.value.items.map((i) => i.chunk_id), [rows[0].chunk_id])
    assert.ok(!JSON.stringify(r).includes(leak))
  })
})

describe('kb-pg-facade: stripReceipts', () => {
  const cases: Array<[string, string, string]> = [
    ['a receipts marker in the middle of a line', 'Summary. Tool receipts: rcpt-1', 'Summary.'],
    ['a lower-case marker mid-line', 'Done; tool receipts: rcpt-9 ok', 'Done;'],
    [
      'receipt lines after a blank line, up to the next heading',
      'Intro.\nTool receipts:\n- rcpt-1\n\n- rcpt-2\n\n  rcpt-3 ok\n## Next steps\nCall back Friday.',
      'Intro.\n## Next steps\nCall back Friday.',
    ],
    ['receipt lines after a blank line, to the end', 'Weather ok.\nTool receipts:\n  call 1\n\n  call 2\n\nstill a receipt', 'Weather ok.'],
    ['a receipts heading block', '## Tool receipts\n- r1\n\n- r2\n# Done\nShipped.', '# Done\nShipped.'],
    ['raw stdout and stderr lines outside a receipts block', 'Ship.\nstdout: {"raw":true}\n[stderr] warn\nLater.', 'Ship.\nLater.'],
  ]
  for (const [name, input, expected] of cases) {
    it(`strips ${name}`, () => {
      assert.equal(stripReceipts(input), expected)
    })
  }
})

describe('kb-pg-facade: kb_propose_update needs CMS_MCP_ALLOW_WRITES=1, allowWrites and confirm', () => {
  const PROPOSAL = { proposed_markdown: '# Refunds\n\nWithin 45 days.', rationale: 'Policy changed in Q3.', confirm: true }

  async function propose(deps: { allowWrites?: boolean; env?: Record<string, string | undefined> }, input: Record<string, unknown> = PROPOSAL) {
    const statements: string[] = []
    const pool = stubPool((sql) => {
      statements.push(sql)
      return sql.includes('kb_proposals') ? [{ id: '019b4a2e-7c1d-7a3b-8f00-0000000004aa', status: 'open', decline_code: null }] : []
    })
    const registered: Array<{ name: string; handler: (args: unknown, extra: unknown) => Promise<any> }> = []
    registerKbTools({ registerTool: (name, _config, handler) => registered.push({ name, handler }) }, {
      pool,
      ...deps,
      resolveSession: () => SESSION,
    } as never)
    const result = await registered.find((t) => t.name === 'kb_propose_update')!.handler(input, {})
    return { gate: result.structuredContent?.gate, wrote: statements.some((s) => /INSERT INTO kb\.kb_proposals/.test(s)) }
  }

  const saved = process.env.CMS_MCP_ALLOW_WRITES

  it('refuses allowWrites: true alone when the env key is off', async () => {
    assert.deepEqual(await propose({ allowWrites: true, env: {} }), { gate: 'writes_disabled', wrote: false })
    assert.deepEqual(await propose({ allowWrites: true, env: { CMS_MCP_ALLOW_WRITES: 'true' } }), { gate: 'writes_disabled', wrote: false })
  })

  it('reads process.env by default', async () => {
    try {
      delete process.env.CMS_MCP_ALLOW_WRITES
      assert.deepEqual(await propose({ allowWrites: true }), { gate: 'writes_disabled', wrote: false })
      process.env.CMS_MCP_ALLOW_WRITES = '1'
      assert.deepEqual(await propose({ allowWrites: true }), { gate: 'written', wrote: true })
    } finally {
      if (saved === undefined) delete process.env.CMS_MCP_ALLOW_WRITES
      else process.env.CMS_MCP_ALLOW_WRITES = saved
    }
  })

  it('refuses when the host passes allowWrites: false, even with the env key on', async () => {
    assert.deepEqual(await propose({ allowWrites: false, env: { CMS_MCP_ALLOW_WRITES: '1' } }), { gate: 'writes_disabled', wrote: false })
  })

  it('returns the Decision Card without confirm: true, even with both keys on', async () => {
    assert.deepEqual(await propose({ allowWrites: true, env: { CMS_MCP_ALLOW_WRITES: '1' } }, { ...PROPOSAL, confirm: false }), {
      gate: 'proposal_required',
      wrote: false,
    })
  })

  it('writes when the env key, allowWrites and confirm all agree', async () => {
    assert.deepEqual(await propose({ allowWrites: true, env: { CMS_MCP_ALLOW_WRITES: '1' } }), { gate: 'written', wrote: true })
    assert.deepEqual(await propose({ env: { CMS_MCP_ALLOW_WRITES: '1' } }), { gate: 'written', wrote: true })
  })
})
