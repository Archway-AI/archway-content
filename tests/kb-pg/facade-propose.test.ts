import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { DECLINE_CODES } from '../../packages/kb-contract/src/index.ts'
import { createKbTools, indexKbFiles, parseTenantSession } from '../../packages/kb-pg-facade/src/index.ts'
import { fakeSecrets } from '../kb-fixtures.ts'
import { ORG_A, connect, count, facadeDatabase, kbFile, session } from './facade-fixtures.ts'
import { psql } from './pg.ts'

const db = 'kb_facade_propose'
const orgA = parseTenantSession(session(ORG_A)).org

const policy = kbFile({ path: 'policies/refunds.md', body: '# Refunds\n\nWithin 30 days.' })
const callout = kbFile({ path: 'policies/escalation.mdx', body: '# Escalation\n\n<Callout>Page on-call.</Callout>' })
const acme = kbFile({ pod: 'client-acme', path: 'policies/acme.md', body: '# Acme\n\nAcme terms.' })
const hidden = kbFile({ path: 'policies/margins.md', clearance: 'restricted', body: '# Margins\n\nSecret margins.' })

const base = { proposed_markdown: '# Refunds\n\nWithin 45 days.', rationale: 'Policy changed in Q3.' }

describe('kb-pg-facade: kb_propose_update two-key gate', () => {
  const pool = connect(db)
  const writable = createKbTools({ pool, allowWrites: true, env: { CMS_MCP_ALLOW_WRITES: '1' } })
  const readOnly = createKbTools({ pool, allowWrites: false, env: { CMS_MCP_ALLOW_WRITES: '1' } })
  const lawSnapshot = () => psql(`SELECT md5(string_agg(d::text, '|' ORDER BY d.id)) FROM kb.kb_law_documents d`, { db, user: 'kb_owner', org: ORG_A })[0][0]
  const proposals = () => count(db, `SELECT count(*) FROM kb.kb_proposals`)
  let law = ''

  before(async () => {
    facadeDatabase(db)
    for (const r of await indexKbFiles(pool, orgA, [policy, callout, acme, hidden])) assert.equal(r.status, 'indexed')
    law = lawSnapshot()
  })
  after(() => {
    assert.equal(lawSnapshot(), law, 'kb_propose_update never mutates kb_law_documents')
    return pool.end()
  })

  it('returns a Decision Card and writes nothing without confirm: true', async () => {
    const r = await writable.kb_propose_update(session(ORG_A), { ...base, target: policy.id })
    assert.ok(r.ok, JSON.stringify(r))
    assert.equal(r.value.gate, 'proposal_required')
    assert.equal(r.value.proposal_id, null)
    assert.equal(r.value.decision_card?.action, 'kb.propose_update')
    assert.match(String(r.value.decision_card?.how_to_approve), /confirm=true/)
    assert.equal(proposals(), 0)
  })

  it('refuses confirm: true while CMS_MCP_ALLOW_WRITES is off', async () => {
    const r = await readOnly.kb_propose_update(session(ORG_A), { ...base, target: policy.id, confirm: true })
    assert.ok(r.ok)
    assert.equal(r.value.gate, 'writes_disabled')
    assert.ok(r.value.decision_card)
    assert.equal(proposals(), 0)
  })

  it('writes one open proposal when both keys turn, and leaves the law untouched', async () => {
    const r = await writable.kb_propose_update(session(ORG_A), { ...base, target: policy.id, confirm: true, evidence_refs: ['pod://archway/evidence/tickets/t-1.md'] })
    assert.ok(r.ok, JSON.stringify(r))
    assert.deepEqual({ ...r.value, proposal_id: typeof r.value.proposal_id }, {
      contract: 'archway.kb.v1',
      gate: 'written',
      proposal_id: 'string',
      status: 'open',
      decline_code: null,
      decision_card: null,
    })
    const [row] = psql(`SELECT status, target_document_id, proposed_by FROM kb.kb_proposals WHERE id = '${r.value.proposal_id}'`, {
      db,
      user: 'kb_owner',
      org: ORG_A,
    })
    assert.deepEqual(row, ['open', policy.id, 'agent:support-bot'])
    assert.equal(lawSnapshot(), law)
  })

  it('accepts exactly the five Action Ledger decline codes', async () => {
    for (const code of DECLINE_CODES) {
      const r = await writable.kb_propose_update(session(ORG_A), { ...base, decline_code: code, confirm: true })
      assert.ok(r.ok && r.value.gate === 'written', code)
      const rationale = psql(`SELECT replace(rationale, E'\\n', ' ') FROM kb.kb_proposals WHERE id = '${r.ok && r.value.proposal_id}'`, { db, user: 'kb_owner', org: ORG_A })
      assert.match(rationale[0][0], new RegExp(`Decline-Code: ${code}$`))
    }
    for (const code of ['wrong_tone', 'MISSING_BUSINESS_RULE', 'other', '']) {
      const r = await writable.kb_propose_update(session(ORG_A), { ...base, decline_code: code, confirm: true })
      assert.equal(!r.ok && r.error.code, 'invalid_input', code)
    }
  })

  const secrets = fakeSecrets()
  const rejected: Array<[string, Record<string, unknown>]> = [
    ['a secret in the markdown', { ...base, proposed_markdown: `# Deploy\n\nToken ${secrets.aws_access_key}` }],
    ['a secret in the rationale', { ...base, rationale: `Found ${secrets.slack_token} in the log` }],
    ['a home path in the title', { ...base, title: 'See /Users/sam/notes' }],
    ['a reverse evidence_ref from a client document', { ...base, target: acme.id, evidence_refs: ['pod://archway/law/policies/refunds.md'] }],
    ['a reverse body link from a client document', { ...base, target: acme.id, proposed_markdown: '# Acme\n\nSee pod://personal-sam/law/diary.md' }],
    ['a link into a pod outside the lens', { ...base, evidence_refs: ['pod://personal-sam/law/diary.md'] }],
    ['invalid MDX for an .mdx document', { ...base, target: callout.id, proposed_markdown: '# Escalation\n\n<Callout>never closed' }],
    ['invalid MDX for a new document', { ...base, proposed_markdown: '# New\n\n<Callout>never closed' }],
  ]
  for (const [name, input] of rejected) {
    it(`rejects ${name} before the gate, confirmed or not`, async () => {
      for (const confirm of [undefined, true]) {
        const r = await writable.kb_propose_update(session(ORG_A), { ...input, ...(confirm ? { confirm } : {}) })
        assert.equal(!r.ok && r.error.code, 'rejected', JSON.stringify(r))
      }
      assert.equal(proposals(), 6)
    })
  }

  it('skips MDX parsing for a plain Markdown target', async () => {
    const r = await writable.kb_propose_update(session(ORG_A), { ...base, target: policy.id, proposed_markdown: '# Refunds\n\nUse {braces} and <angles freely.', confirm: true })
    assert.ok(r.ok && r.value.gate === 'written', JSON.stringify(r))
  })

  it('answers not_found for a target outside the lens, like kb_read', async () => {
    const r = await writable.kb_propose_update(session(ORG_A, { max_clearance: 'confidential' }), { ...base, target: hidden.id, confirm: true })
    const missing = await writable.kb_read(session(ORG_A), { ref: '019b4a2e-7c1d-7a3b-8f00-ffffffffffff' })
    assert.equal(JSON.stringify(r), JSON.stringify(missing))
  })
})
