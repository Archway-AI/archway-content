import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import {
  createKbTools,
  ensurePod,
  indexKbFiles,
  lensForPrincipal,
  parseTenantSession,
  type KbPodRow,
} from '../../packages/kb-pg-facade/src/index.ts'
import { ORG_A, ORG_B, connect, count, facadeDatabase, kbFile, session } from './facade-fixtures.ts'
import { lit, psql } from './pg.ts'

const db = 'kb_facade_pods'
const orgA = parseTenantSession(session(ORG_A)).org
const orgB = parseTenantSession(session(ORG_B)).org
const ask = { principal: 'agent:support-bot', scopes: ['company'], max_clearance: 'restricted' } as const

describe('kb-pg-facade: neutral pods with registered kinds', () => {
  const pool = connect(db)
  const provisioner = connect(db, 'kb_owner')
  const tools = createKbTools({ pool, env: {} })
  const pods: Record<string, KbPodRow> = {}
  const file = (pod: string, spec: Omit<Parameters<typeof kbFile>[0], 'pod' | 'podId'>) => kbFile({ ...spec, pod, podId: pods[pod].id })

  before(async () => {
    facadeDatabase(db)
    pods['magic-story'] = await ensurePod(provisioner, orgA, {
      slug: 'magic-story',
      kind: 'primary',
      title: 'Magic Story',
      description: 'Brand law',
      group: 'Clients',
    })
    pods['shopify-docs'] = await ensurePod(provisioner, orgA, { slug: 'shopify-docs', title: 'Shopify docs' })
    pods['hgv-cdp'] = await ensurePod(provisioner, orgA, { slug: 'hgv-cdp', title: 'HGV CDP', group: 'Clients' })
    pods['personal-mike'] = await ensurePod(provisioner, orgA, { slug: 'personal-mike', title: 'Mike' })
    pods['mike-notes'] = await ensurePod(provisioner, orgA, { slug: 'mike-notes', kind: 'personal', title: 'Mike notes' })
  })
  after(async () => {
    await pool.end()
    await provisioner.end()
  })

  it('ensurePod stores an explicit kind, or the inferred one, with description and group', () => {
    const shape = Object.fromEntries(Object.entries(pods).map(([slug, p]) => [slug, [p.slug, p.kind, p.title, p.description, p.group]]))
    assert.deepEqual(shape, {
      'magic-story': ['magic-story', 'primary', 'Magic Story', 'Brand law', 'Clients'],
      'shopify-docs': ['shopify-docs', 'shared', 'Shopify docs', '', null],
      'hgv-cdp': ['hgv-cdp', 'shared', 'HGV CDP', '', 'Clients'],
      'personal-mike': ['personal-mike', 'personal', 'Mike', '', null],
      'mike-notes': ['mike-notes', 'personal', 'Mike notes', '', null],
    })
    assert.deepEqual(
      psql(`SELECT kind, description, coalesce(pod_group, '-') FROM kb.kb_pods WHERE slug = 'magic-story'`, { db, org: ORG_A }),
      [['primary', 'Brand law', 'Clients']]
    )
  })

  it('ensurePod is idempotent and converges an existing pod to the spec', async () => {
    const before = count(db, `SELECT count(*) FROM kb.kb_pods`)
    const again = await ensurePod(provisioner, orgA, { slug: 'magic-story', kind: 'primary', title: 'Magic Story', description: 'Brand law', group: 'Clients' })
    assert.deepEqual(again, pods['magic-story'])
    const renamed = await ensurePod(provisioner, orgA, { slug: 'hgv-cdp', title: 'HGV Customer Data', group: null })
    assert.deepEqual([renamed.id, renamed.title, renamed.group, renamed.kind], [pods['hgv-cdp'].id, 'HGV Customer Data', null, 'shared'])
    assert.equal(count(db, `SELECT count(*) FROM kb.kb_pods`), before)
  })

  it('ensurePod keeps stored values the spec leaves out, so a refresh never unseals a personal pod', async () => {
    const notes = await ensurePod(provisioner, orgA, { slug: 'mike-notes', title: 'Mike notes v2' })
    assert.deepEqual([notes.id, notes.kind, notes.title], [pods['mike-notes'].id, 'personal', 'Mike notes v2'])
    const brand = await ensurePod(provisioner, orgA, { slug: 'magic-story', title: 'Magic Story' })
    assert.deepEqual([brand.kind, brand.description, brand.group], ['primary', 'Brand law', 'Clients'])
    const demoted = await ensurePod(provisioner, orgA, { slug: 'archway', kind: 'shared', title: 'archway' })
    assert.equal(demoted.kind, 'shared')
    assert.equal((await ensurePod(provisioner, orgA, { slug: 'archway', title: 'archway' })).kind, 'shared', 'no silent re-promotion')
    assert.equal((await ensurePod(provisioner, orgA, { slug: 'archway', kind: 'primary', title: 'archway' })).kind, 'primary')
  })

  it('ensurePod refuses bad specs before the database, and the runtime role cannot provision', async () => {
    for (const spec of [
      { slug: 'Magic-Story', title: 'x' },
      { slug: 'client-', title: 'x' },
      { slug: 'ok', title: 'x', kind: 'client' },
      { slug: 'ok', title: '' },
      { slug: 'ok', title: 'x', group: '' },
      { slug: 'ok', title: 'x', description: 'd'.repeat(501) },
    ]) {
      await assert.rejects(ensurePod(provisioner, orgA, spec as never), { name: 'ZodError' }, JSON.stringify(spec))
    }
    await assert.rejects(ensurePod(pool, orgA, { slug: 'sneaky', title: 'Sneaky' }), { code: '42501' })
    assert.equal(count(db, `SELECT count(*) FROM kb.kb_pods WHERE slug IN ('ok', 'sneaky')`), 0)
  })

  it('keeps kinds per org: org B registering magic-story gets its own row and kind', async () => {
    const b = await ensurePod(provisioner, orgB, { slug: 'magic-story', title: 'Magic Story B' })
    assert.equal(b.kind, 'shared')
    assert.notEqual(b.id, pods['magic-story'].id)
    assert.equal(psql(`SELECT kind FROM kb.kb_pods WHERE slug = 'magic-story'`, { db, org: ORG_A })[0][0], 'primary')
  })

  it("lensForPrincipal: '*' selects primary and shared pods and never a personal pod unless named", async () => {
    const all = await lensForPrincipal(pool, orgA, { ...ask, pods: ['*'] })
    assert.deepEqual(all.pods, ['archway', 'client-acme', 'client-globex', 'hgv-cdp', 'magic-story', 'shopify-docs'])
    assert.deepEqual(all, { ...ask, scopes: ['company'], pods: all.pods })
    const withMike = await lensForPrincipal(pool, orgA, { ...ask, pods: ['*', 'personal-mike'] })
    assert.deepEqual(withMike.pods, ['archway', 'client-acme', 'client-globex', 'hgv-cdp', 'magic-story', 'personal-mike', 'shopify-docs'])
    const named = await lensForPrincipal(pool, orgA, { ...ask, pods: ['magic-story', 'mike-notes', 'not-registered'] })
    assert.deepEqual(named.pods, ['magic-story', 'mike-notes'], 'only registered pods, and a personal pod when named')
    const b = await lensForPrincipal(pool, orgB, { ...ask, pods: ['*', 'personal-mike'] })
    assert.deepEqual(b.pods, ['archway', 'magic-story'], 'never another org pods')
    await assert.rejects(lensForPrincipal(pool, orgA, { ...ask, pods: ['not-registered'] }), 'a lens with no pod fails closed')
    await assert.rejects(lensForPrincipal(pool, orgA, { ...ask, pods: ['Bad Slug'] as never }), { name: 'ZodError' })
  })

  const brand = () =>
    file('magic-story', {
      path: 'brand/voice.md',
      body: '# Voice\n\nFollow pod://shopify-docs/law/api/orders.md for order wording.',
      evidenceRefs: ['pod://hgv-cdp/evidence/segments/q3.md'],
    })
  let brandFile: ReturnType<typeof kbFile>

  it('indexes primary -> shared links and edges by the registered kinds', async () => {
    brandFile = brand()
    const orders = file('shopify-docs', { path: 'api/orders.md', body: '# Orders\n\nOrders sync hourly.' })
    const results = await indexKbFiles(pool, orgA, [brandFile, orders])
    assert.deepEqual(results.map((r) => r.status), ['indexed', 'indexed'])
    assert.deepEqual(
      psql(`SELECT src_uri, dst_uri, kind FROM kb.kb_edges WHERE src_document_id = '${brandFile.id}' ORDER BY dst_uri`, { db, org: ORG_A }),
      [
        ['pod://magic-story/law/brand/voice.md', 'pod://hgv-cdp/evidence/segments/q3.md', 'evidence'],
        ['pod://magic-story/law/brand/voice.md', 'pod://shopify-docs/law/api/orders.md', 'cites'],
      ]
    )
  })

  const refused: Array<[string, () => ReturnType<typeof kbFile>, string]> = [
    ['shared -> primary', () => file('shopify-docs', { path: 'api/brand.md', body: '# B\n\nSee pod://magic-story/law/brand/voice.md.' }), 'pod_boundary'],
    [
      'shared -> shared evidence',
      () => file('hgv-cdp', { lane: 'evidence', path: 'segments/q4.md', body: '# Q4\n\nx', evidenceRefs: ['pod://shopify-docs/law/api/orders.md'] }),
      'pod_boundary',
    ],
    ['primary -> personal-*', () => file('magic-story', { path: 'brand/mike.md', body: '# M\n\nSee pod://personal-mike/law/diary.md.' }), 'pod_boundary'],
    ['primary -> a pod registered personal', () => file('magic-story', { path: 'brand/notes.md', body: '# N\n\nSee pod://mike-notes/law/a.md.' }), 'pod_boundary'],
    ['a file in a pod registered personal', () => file('mike-notes', { path: 'diary.md', body: '# D\n\nx' }), 'personal_path'],
  ]
  for (const [name, make, reason] of refused) {
    it(`quarantines ${name} as ${reason} and writes no document or edge`, async () => {
      const f = make()
      const edges = count(db, `SELECT count(*) FROM kb.kb_edges`)
      const [r] = await indexKbFiles(pool, orgA, [f])
      assert.equal(r.status === 'quarantined' && r.reason, reason, JSON.stringify(r))
      assert.equal(count(db, `SELECT count(*) FROM kb.kb_law_documents WHERE id = '${f.id}'`), 0)
      assert.equal(count(db, `SELECT count(*) FROM kb.kb_edges`), edges)
    })
  }

  it("kb_search with a '*' lens never returns a personal pod document; naming the pod does", async () => {
    psql(
      `WITH d AS (INSERT INTO kb.kb_law_documents (pod_id, path, title, type, lifecycle, lane, authority, content_sha256)
         VALUES ('${pods['personal-mike'].id}', 'diary.md', 'Diary', 'note', 'active', 'law', 'role:mike', repeat('a', 64)) RETURNING id)
       INSERT INTO kb.kb_law_chunks (document_id, lane, ord, heading_path, breadcrumb, anchor, body)
       SELECT id, 'law', 0, ARRAY['Voice'], 'Voice', 'voice', ${lit('Private voice notes about order wording.')} FROM d`,
      { db, user: 'kb_owner', org: ORG_A }
    )
    const search = async (pods: Array<string>) => {
      const lens = await lensForPrincipal(pool, orgA, { ...ask, pods })
      const r = await tools.kb_search({ org: orgA, lens }, { query: 'voice order wording' })
      assert.ok(r.ok, JSON.stringify(r))
      return [...new Set(r.value.hits.map((h) => h.uri.split('/')[2]))].sort()
    }
    const wildcard = await search(['*'])
    assert.ok(wildcard.includes('magic-story'), JSON.stringify(wildcard))
    assert.equal(wildcard.includes('personal-mike'), false, JSON.stringify(wildcard))
    const named = await search(['*', 'personal-mike'])
    assert.ok(named.includes('personal-mike') && named.includes('magic-story'), JSON.stringify(named))
  })

  it('kb_propose_update judges links from the target by the registered kinds', async () => {
    const lens = await lensForPrincipal(pool, orgA, { ...ask, pods: ['*'] })
    const propose = (target: string, refs: string[]) =>
      tools.kb_propose_update({ org: orgA, lens }, { target, proposed_markdown: '# Voice\n\nNew.', rationale: 'Refresh.', evidence_refs: refs })
    const allowed = await propose(brandFile.id, ['pod://shopify-docs/law/api/orders.md'])
    assert.equal(allowed.ok && allowed.value.gate, 'proposal_required', JSON.stringify(allowed))
    const orders = psql(`SELECT id FROM kb.kb_law_documents WHERE path = 'api/orders.md'`, { db, org: ORG_A })[0][0]
    for (const [target, ref] of [
      [orders, 'pod://magic-story/law/brand/voice.md'],
      [orders, 'pod://hgv-cdp/evidence/segments/q3.md'],
      [brandFile.id, 'pod://personal-mike/law/diary.md'],
    ]) {
      const r = await propose(target, [ref])
      assert.equal(!r.ok && r.error.code, 'rejected', `${target} -> ${ref}`)
    }
  })
})
