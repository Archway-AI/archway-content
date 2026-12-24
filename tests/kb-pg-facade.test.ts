import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  createKbTools,
  registerKbTools,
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
