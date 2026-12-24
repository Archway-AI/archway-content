import { parsePodUri, planIngest, type IngestRejectReason, type KbChunkDraft, type KbDocumentMeta, type PodKinds } from '@archwayai/kb-contract'
import { validateMdx } from '@archwayai/mdx-blocks'
import { parse as parseYaml } from 'yaml'
import { byteLength, forbiddenLink, podLinksIn, sha256Hex } from './guards.ts'
import { withTenant, type KbPool, type OrgId, type Queryable } from './pg-session.ts'
import { podKindsIn } from './pods.ts'

export const DEFAULT_LAW_BUDGET_BYTES = 50 * 1024 * 1024

/** One file merged to main, relative to the kb root: `<pod>/<law|evidence>/<path>`. */
export interface KbSourceFile {
  path: string
  source: string
}

export interface IndexOptions {
  /** Chunk body bytes an org may store across all its documents. */
  budgetBytes?: number
}

export type IndexResult =
  | { path: string; status: 'indexed'; document_id: string; content_sha256: string; chunks: number }
  | { path: string; status: 'unchanged'; document_id: string; content_sha256: string }
  | { path: string; status: 'quarantined'; reason: IngestRejectReason; detail: string; content_sha256: string }
  | { path: string; status: 'skipped'; reason: 'already_quarantined'; content_sha256: string }

type Reject = { reason: IngestRejectReason; detail: string }
type Accepted = { sourceUri: string; pod: string; meta: KbDocumentMeta; chunks: KbChunkDraft[]; links: string[] }

const SEALED_SEGMENT = /^(personal|private|identity|me)$/i
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

const SEALED: Reject = { reason: 'personal_path', detail: 'personal, private and identity paths are never indexed' }

/** Maps a repository path to its pod:// URI, or rejects a path the indexer must never read. */
function locate(path: string): { sourceUri: string; pod: string } | Reject {
  const segments = path.split('/')
  if (segments.some((s) => SEALED_SEGMENT.test(s)) || segments[0].startsWith('personal-')) return SEALED
  const uri = parsePodUri(`pod://${path}`)
  return uri.ok ? { sourceUri: `pod://${path}`, pod: uri.value.pod } : { reason: 'malformed', detail: 'path is not <pod>/<law|evidence>/<lowercase path>' }
}

/** Plans one file against the org's registered pod kinds. */
async function plan(file: KbSourceFile, sourceUri: string, pod: string, podKinds: PodKinds): Promise<Accepted | Reject> {
  if (podKinds[pod] === 'personal') return SEALED
  const fm = FRONTMATTER.exec(file.source)
  if (!fm) return { reason: 'malformed', detail: 'missing YAML frontmatter' }
  let meta: unknown
  try {
    meta = parseYaml(fm[1])
  } catch {
    return { reason: 'malformed', detail: 'frontmatter is not valid YAML' }
  }
  const body = file.source.slice(fm[0].length)
  const ingest = await planIngest({ sourceUri, meta, body, podKinds }, { isQuarantined: () => false })
  if (ingest.kind === 'quarantine') return { reason: ingest.reason, detail: ingest.detail }
  if (ingest.kind !== 'accept') throw new Error('unreachable: the ledger is checked before planning')
  if (file.path.endsWith('.mdx') && !validateMdx(body).ok) return { reason: 'malformed', detail: 'body is not valid MDX' }
  const links = podLinksIn(body)
  if (forbiddenLink(sourceUri, links, podKinds)) return { reason: 'pod_boundary', detail: 'body links across a forbidden pod boundary' }
  return { sourceUri, pod, meta: ingest.document, chunks: ingest.chunks, links }
}

const UPSERT_DOCUMENT = `
INSERT INTO kb.kb_law_documents (id, pod_id, path, title, tldr, answers, aliases, type, lifecycle, lane, authority, scope,
  clearance, valid_from, valid_until, supersedes, superseded_by, governs_contracts, governs_symbols, evidence_refs, content_sha256)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
ON CONFLICT (id) DO UPDATE SET pod_id = EXCLUDED.pod_id, path = EXCLUDED.path, title = EXCLUDED.title, tldr = EXCLUDED.tldr,
  answers = EXCLUDED.answers, aliases = EXCLUDED.aliases, type = EXCLUDED.type, lifecycle = EXCLUDED.lifecycle,
  lane = EXCLUDED.lane, authority = EXCLUDED.authority, scope = EXCLUDED.scope, clearance = EXCLUDED.clearance,
  valid_from = EXCLUDED.valid_from, valid_until = EXCLUDED.valid_until, supersedes = EXCLUDED.supersedes,
  superseded_by = EXCLUDED.superseded_by, governs_contracts = EXCLUDED.governs_contracts,
  governs_symbols = EXCLUDED.governs_symbols, evidence_refs = EXCLUDED.evidence_refs,
  content_sha256 = EXCLUDED.content_sha256, updated_at = now()
WHERE kb_law_documents.pod_id = EXCLUDED.pod_id AND kb_law_documents.lane = EXCLUDED.lane
  AND kb_law_documents.path = EXCLUDED.path
RETURNING id`

const INSERT_CHUNKS = `
INSERT INTO kb.kb_law_chunks (document_id, lane, ord, heading_path, breadcrumb, anchor, body)
SELECT $1, $2, x.ord, ARRAY(SELECT jsonb_array_elements_text(x.heading_path)), x.breadcrumb, x.anchor, x.body
FROM jsonb_to_recordset($3::jsonb) AS x(ord int, heading_path jsonb, breadcrumb text, anchor text, body text)`

const INSERT_EDGES = `
INSERT INTO kb.kb_edges (src_document_id, dst_uri, kind)
SELECT $1, x.dst_uri, x.kind FROM jsonb_to_recordset($2::jsonb) AS x(dst_uri text, kind text)
ON CONFLICT DO NOTHING`

const OWNER = 'SELECT pod_id, lane, path, content_sha256 FROM kb.kb_law_documents WHERE id = $1'

/** Writes one accepted document, its chunks and edges. Runs inside the caller's tenant transaction. */
async function write(tx: Queryable, doc: Accepted, sha: string, budget: number): Promise<IndexResult | Reject> {
  const { meta } = doc
  const pod = await tx.query('SELECT slug FROM kb.kb_pods WHERE id = $1', [meta.pod_id])
  if (pod.rows[0]?.slug !== doc.pod) return { reason: 'pod_boundary', detail: 'pod_id is not the pod named by the path' }

  // An id belongs to one file: its pod, lane and path. Another file that
  // reuses it is refused, so it can neither move nor overwrite that document.
  const existing = (await tx.query(OWNER, [meta.id])).rows[0]
  if (existing && existing.pod_id !== meta.pod_id) return { reason: 'pod_boundary', detail: 'id already belongs to a document in another pod' }
  if (existing && (existing.lane !== meta.lane || existing.path !== meta.path)) {
    return { reason: 'malformed', detail: 'id already belongs to a document at another lane or path' }
  }
  if (existing?.content_sha256 === sha) return { path: '', status: 'unchanged', document_id: meta.id, content_sha256: sha }

  // A document may only supersede one in its own pod and lane.
  if (meta.supersedes !== null) {
    const target = (await tx.query(OWNER, [meta.supersedes])).rows[0]
    if (!target) return { reason: 'malformed', detail: 'supersedes names no document in this org' }
    if (target.pod_id !== meta.pod_id) return { reason: 'pod_boundary', detail: 'supersedes names a document in another pod' }
    if (target.lane !== meta.lane) return { reason: 'malformed', detail: 'supersedes names a document in another lane' }
  }

  const used = await tx.query('SELECT coalesce(sum(octet_length(body)), 0)::bigint AS n FROM kb.kb_law_chunks WHERE document_id <> $1', [meta.id])
  const adding = doc.chunks.reduce((n, c) => n + byteLength(c.body), 0)
  if (Number(used.rows[0].n) + adding > budget) {
    return { reason: 'oversized', detail: `org law budget of ${budget} bytes would be exceeded` }
  }

  // A new active version cannot share its path with the active one it
  // supersedes, and superseded_by must name an existing row: write it as a
  // draft, retire the old version, then activate.
  const staged = meta.supersedes !== null && meta.lifecycle === 'active'
  const upserted = await tx.query(UPSERT_DOCUMENT, [
    meta.id, meta.pod_id, meta.path, meta.title, meta.tldr, meta.answers, meta.aliases, meta.type,
    staged ? 'draft' : meta.lifecycle, meta.lane, meta.authority, meta.scope, meta.clearance, meta.valid_from,
    meta.valid_until, meta.supersedes, meta.superseded_by, meta.governs_contracts, meta.governs_symbols,
    meta.evidence_refs, sha,
  ])
  if (upserted.rows.length !== 1) return { reason: 'malformed', detail: 'id already belongs to another document' }
  if (staged) {
    const retired = await tx.query(
      `UPDATE kb.kb_law_documents SET lifecycle = 'superseded', superseded_by = $1, updated_at = now()
       WHERE id = $2 AND pod_id = $3 AND lane = $4 RETURNING id`,
      [meta.id, meta.supersedes, meta.pod_id, meta.lane]
    )
    if (retired.rows.length !== 1) return { reason: 'malformed', detail: 'supersedes names no document in this pod and lane' }
    await tx.query(`UPDATE kb.kb_law_documents SET lifecycle = 'active' WHERE id = $1`, [meta.id])
  }

  await tx.query('DELETE FROM kb.kb_law_chunks WHERE document_id = $1', [meta.id])
  await tx.query(INSERT_CHUNKS, [meta.id, meta.lane, JSON.stringify(doc.chunks)])
  await tx.query('DELETE FROM kb.kb_edges WHERE src_document_id = $1', [meta.id])
  const edges = [
    ...meta.evidence_refs.map((dst_uri) => ({ dst_uri, kind: 'evidence' })),
    ...doc.links.map((dst_uri) => ({ dst_uri, kind: 'cites' })),
  ]
  await tx.query(INSERT_EDGES, [meta.id, JSON.stringify(edges)])
  return { path: '', status: 'indexed', document_id: meta.id, content_sha256: sha, chunks: doc.chunks.length }
}

const isReject = (r: object): r is Reject => 'reason' in r && !('status' in r)

/** Thrown inside the tenant transaction so a refused document rolls back every write it made. */
class Refused extends Error {
  readonly reject: Reject
  constructor(reject: Reject) {
    super(reject.detail)
    this.reject = reject
  }
}

/** Integrity, data and RLS errors mean the database refused this document; anything else is an outage. */
function refusedByDatabase(err: unknown): Reject | null {
  const code = (err as { code?: unknown })?.code
  if (typeof code !== 'string' || !/^(22|23)|^42501$/.test(code)) return null
  const constraint = (err as { constraint?: unknown }).constraint
  return { reason: 'malformed', detail: `database rejected the document: ${code}${typeof constraint === 'string' ? ` ${constraint}` : ''}` }
}

async function indexOne(pool: KbPool, org: OrgId, file: KbSourceFile, budget: number): Promise<IndexResult> {
  const sha = sha256Hex(file.source)
  const located = locate(file.path)
  const sourceUri = 'sourceUri' in located ? located.sourceUri : file.path.slice(0, 2048) || '(empty path)'

  let outcome: IndexResult | Reject
  try {
    outcome = await withTenant(pool, org, async (tx) => {
      // One indexer at a time per org keeps the budget check honest.
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext('kb-index:' || $1))`, [org])
      const seen = await tx.query('SELECT 1 FROM kb.kb_ingest_quarantine WHERE source_uri = $1 AND content_sha256 = $2', [sourceUri, sha])
      if (seen.rows.length > 0) return { path: file.path, status: 'skipped', reason: 'already_quarantined', content_sha256: sha } as const
      if (!('sourceUri' in located)) return located
      const planned = await plan(file, sourceUri, located.pod, await podKindsIn(tx))
      if (isReject(planned)) return planned
      const written = await write(tx, planned, sha, budget)
      if (isReject(written)) throw new Refused(written)
      return written
    })
  } catch (err) {
    const refused = err instanceof Refused ? err.reject : refusedByDatabase(err)
    if (!refused) throw err
    outcome = refused
  }
  if (!isReject(outcome)) return { ...outcome, path: file.path }

  const detail = outcome.detail.slice(0, 1000)
  await withTenant(pool, org, (tx) =>
    tx.query(
      `INSERT INTO kb.kb_ingest_quarantine (source_uri, content_sha256, reason, detail, byte_size)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (org_id, source_uri, content_sha256) DO NOTHING`,
      [sourceUri, sha, outcome.reason, detail, byteLength(file.source)]
    )
  )
  return { path: file.path, status: 'quarantined', reason: outcome.reason, detail, content_sha256: sha }
}

/**
 * Indexes files merged to main for one org. Each file commits or quarantines
 * on its own, so one bad file never blocks the rest. A quarantined
 * (source, hash) pair is terminal: re-running skips it.
 */
export async function indexKbFiles(
  pool: KbPool,
  org: OrgId,
  files: readonly KbSourceFile[],
  { budgetBytes = DEFAULT_LAW_BUDGET_BYTES }: IndexOptions = {}
): Promise<IndexResult[]> {
  const results: IndexResult[] = []
  for (const file of files) results.push(await indexOne(pool, org, file, budgetBytes))
  return results
}
