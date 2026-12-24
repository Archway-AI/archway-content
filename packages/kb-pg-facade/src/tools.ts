import {
  KB_CONTRACT_VERSION,
  KbContextInput,
  KbContextOutput,
  KbProposeUpdateInput,
  KbProposeUpdateOutput,
  KbReadInput,
  KbReadOutput,
  KbSearchInput,
  KbSearchOutput,
  KbSupplement,
  ingestViolation,
  parsePodUri,
  type Intent,
  type PodKinds,
} from '@archwayai/kb-contract'
import { buildDecisionCard, gateWrite } from '@archwayai/cms-mcp'
import { validateMdx } from '@archwayai/mdx-blocks'
import type { z } from 'zod'
import { byteLength, forbiddenLink, podLinksIn } from './guards.ts'
import { lensParams, withTenant, type KbPool, type PrincipalLens, type Queryable, type TenantSession } from './pg-session.ts'
import { podKindsIn } from './pods.ts'

type Supplement = z.output<typeof KbSupplement>
type SearchOutput = z.output<typeof KbSearchOutput>
type ReadOutput = z.output<typeof KbReadOutput>
type ContextOutput = z.output<typeof KbContextOutput>
type ProposeInput = z.output<typeof KbProposeUpdateInput>
type ProposeOutput = z.output<typeof KbProposeUpdateOutput>

export type ToolError = { code: 'invalid_input' | 'not_found' | 'rejected'; message: string }
export type ToolResult<T> = { ok: true; value: T } | { ok: false; error: ToolError }

export interface KbSupplementDraft {
  layer: 2 | 3
  source: string
  id: string
  text: string
}

export interface Layer23Request {
  session: TenantSession
  tool: 'kb_search' | 'kb_context'
  query: string
  intent: Intent
  as_of: string
}

/** The host's Layer 2/3 source: agent commitments, weather, Action Ledger receipts. */
export interface Layer23Provider {
  fetch(request: Layer23Request): Promise<readonly KbSupplementDraft[]>
}

export interface KbFacadeDeps {
  pool: KbPool
  /** The host can turn writes off. It cannot turn them on without CMS_MCP_ALLOW_WRITES=1. */
  allowWrites?: boolean
  /** Where CMS_MCP_ALLOW_WRITES is read; defaults to process.env. */
  env?: Readonly<Record<string, string | undefined>>
  layer23?: Layer23Provider
  now?: () => Date
}

export const allowWritesFromEnv = (env: Readonly<Record<string, string | undefined>> = process.env): boolean =>
  env.CMS_MCP_ALLOW_WRITES === '1'

export const MAX_CHUNKS_PER_DOCUMENT = 2
/** kb_context output, serialized, stays strictly under this many bytes. */
export const MAX_CONTEXT_BYTES = 32 * 1024
const SEARCH_POOL = 50
const SNIPPET_CHARS = 280

// Denied and nonexistent are one answer, so a caller cannot probe for documents outside its view.
const NOT_FOUND: ToolResult<never> = Object.freeze({
  ok: false,
  error: Object.freeze({ code: 'not_found', message: 'No document matches this reference in your view.' }),
}) as ToolResult<never>

const ok = <T>(value: T): ToolResult<T> => ({ ok: true, value })

function invalid(error: z.ZodError): ToolResult<never> {
  const fields = [...new Set(error.issues.map((i) => i.path.join('.') || '(root)'))]
  return { ok: false, error: { code: 'invalid_input', message: `invalid fields: ${fields.join(', ')}` } }
}

const uriOf = (row: { slug: string; lane: string; path: string }) => `pod://${row.slug}/${row.lane}/${row.path}`

/** Text that would put a secret or a home path into a telemetry table is logged as a placeholder. */
const loggable = (text: string) => (ingestViolation(text) ? '[redacted]' : text)

// ---- Layer 2/3 supplements ----

const RECEIPTS_MARKER = /tool receipts\s*:/i
const RECEIPTS_HEADING = /^\s{0,3}#{1,6}\s+tool receipts\b/i
const HEADING = /^\s{0,3}#{1,6}\s/
const RAW_STREAM = /^\s*(\[(stdout|stderr)\]|(stdout|stderr)\s*:)/i

/**
 * Drops raw stdout/stderr lines and every `Tool receipts` block. A block
 * starts at a `Tool receipts:` marker anywhere in a line (the text before it
 * is kept) or at a `Tool receipts` heading, and runs, blank lines included,
 * to the next other heading or the end of the text.
 */
export function stripReceipts(text: string): string {
  const kept: string[] = []
  let inReceipts = false
  for (const line of text.split(/\r?\n/)) {
    const marker = RECEIPTS_MARKER.exec(line)
    if (marker || RECEIPTS_HEADING.test(line)) {
      const before = marker ? line.slice(0, marker.index).trimEnd() : ''
      if (!inReceipts && before && !RAW_STREAM.test(before)) kept.push(before)
      inReceipts = true
    } else if (inReceipts && !HEADING.test(line)) continue
    else {
      inReceipts = false
      if (!RAW_STREAM.test(line)) kept.push(line)
    }
  }
  return kept.join('\n').trim()
}

/** The supplement as the caller may see it, or null when it carries a secret or breaks the contract. */
export function sanitizeSupplement(draft: KbSupplementDraft): Supplement | null {
  const text = stripReceipts(String(draft.text ?? '')).slice(0, 8000)
  if ([text, draft.source, draft.id].some((s) => ingestViolation(String(s ?? '')))) return null
  const parsed = KbSupplement.safeParse({ ...draft, text })
  return parsed.success ? parsed.data : null
}

async function supplementsFor(provider: Layer23Provider | undefined, request: Layer23Request): Promise<Supplement[]> {
  if (!provider) return []
  let drafts: readonly KbSupplementDraft[]
  try {
    drafts = await provider.fetch(request)
  } catch {
    // Layer 2/3 enrich Layer 1; an outage there returns law without supplements.
    return []
  }
  return drafts.map(sanitizeSupplement).filter((s): s is Supplement => s !== null)
}

// ---- Layer 1 retrieval ----

interface SearchRow {
  chunk_id: string
  document_id: string
  score: number
  breadcrumb: string
  anchor: string
  body: string
  title: string
  lane: 'law' | 'evidence'
  lifecycle: 'active'
  path: string
  slug: string
}

// kb.search_chunks() ranks ids under the lens's clearance, scopes, pods and
// types, so those filters apply before its top 50. The pod slugs resolve to
// ids through RLS; no match is an empty array, never NULL (NULL means any pod).
// The lateral lookup reads text through RLS and re-checks the whole lens.
// LATERAL with LIMIT 1 (c.id is the key) keeps it to one primary-key probe
// per hit; a plain or flattened join trusts the function's default 1000-row
// estimate and hashes every chunk in the org.
const SEARCH_SQL = `
SELECT s.chunk_id, s.document_id, s.rrf::float8 AS score, x.*
FROM kb.search_chunks($1, $2, $3::timestamptz, $4, $5::text[], ${SEARCH_POOL},
  (SELECT coalesce(array_agg(id), '{}') FROM kb.kb_pods WHERE slug = ANY ($6::text[])), $8::text[]) AS s
CROSS JOIN LATERAL (
  SELECT c.breadcrumb, c.anchor, c.body, d.title, d.lane, d.lifecycle, d.path, p.slug
  FROM kb.kb_law_chunks c
  JOIN kb.kb_law_documents d ON d.id = c.document_id
  JOIN kb.kb_pods p ON p.id = d.pod_id
  WHERE c.id = s.chunk_id AND p.slug = ANY ($6::text[]) AND d.clearance = ANY ($7::text[]) AND d.scope = ANY ($5::text[])
    AND ($8::text[] IS NULL OR d.type = ANY ($8::text[]))
  LIMIT 1
) AS x
ORDER BY s.rrf DESC, s.chunk_id`

async function searchChunks(
  tx: Queryable,
  lens: PrincipalLens,
  q: { query: string; intent: Intent; as_of: string; pods: readonly string[]; types?: readonly string[] }
): Promise<SearchRow[]> {
  if (q.pods.length === 0) return []
  const { clearances, scopes } = lensParams(lens)
  const { rows } = await tx.query(SEARCH_SQL, [q.query, q.intent, q.as_of, lens.max_clearance, scopes, q.pods, clearances, q.types ?? null])
  const perDoc = new Map<string, number>()
  return (rows as SearchRow[]).filter((r) => {
    if (ingestViolation([r.title, r.breadcrumb, r.body].join('\n'))) return false
    const n = perDoc.get(r.document_id) ?? 0
    perDoc.set(r.document_id, n + 1)
    return n < MAX_CHUNKS_PER_DOCUMENT
  })
}

const READ_SQL = `
SELECT d.id, d.pod_id, d.path, d.title, d.tldr, d.answers, d.aliases, d.type, d.lifecycle, d.lane, d.authority, d.scope,
       d.clearance, d.valid_from, d.valid_until, d.supersedes, d.superseded_by, d.governs_contracts, d.governs_symbols,
       d.evidence_refs, d.content_sha256, p.slug
FROM kb.kb_law_documents d JOIN kb.kb_pods p ON p.id = d.pod_id
WHERE CASE WHEN $1::uuid IS NOT NULL THEN d.id = $1::uuid
           ELSE p.slug = $2 AND d.lane = $3 AND d.path = $4 AND d.lifecycle = 'active' END
  AND p.slug = ANY ($5::text[]) AND d.clearance = ANY ($6::text[]) AND d.scope = ANY ($7::text[])
  AND (d.valid_from IS NULL OR d.valid_from <= $8::timestamptz) AND (d.valid_until IS NULL OR d.valid_until > $8::timestamptz)
LIMIT 1`

const SECTIONS_SQL = `
SELECT id AS chunk_id, ord, breadcrumb, anchor, body FROM kb.kb_law_chunks
WHERE document_id = $1 AND ($2::text IS NULL OR anchor = $2) ORDER BY ord`

const iso = (v: Date | null) => (v === null ? null : v.toISOString())

/** Resolves a UUIDv7 or pod:// reference to the one document the lens may see at `as_of`, or null. */
export async function findDocument(tx: Queryable, lens: PrincipalLens, ref: string, as_of: string) {
  const uri = ref.startsWith('pod://') ? parsePodUri(ref) : null
  if (uri && !uri.ok) return null
  const { clearances, scopes, pods } = lensParams(lens)
  const at = uri?.ok ? uri.value : null
  const { rows } = await tx.query(READ_SQL, [at ? null : ref, at?.pod ?? null, at?.lane ?? null, at?.path ?? null, pods, clearances, scopes, as_of])
  return (rows[0] as Record<string, any> | undefined) ?? null
}

const GOVERNING_SQL = `
SELECT c.id AS chunk_id, d.id AS document_id, c.breadcrumb, c.body, d.lane, d.path, p.slug,
       d.governs_contracts && $1::text[] AS by_contract
FROM kb.kb_law_documents d
JOIN kb.kb_pods p ON p.id = d.pod_id
JOIN kb.kb_law_chunks c ON c.document_id = d.id
WHERE d.lifecycle = 'active' AND ($2 = 'both' OR d.lane = $2)
  AND (d.governs_contracts && $1::text[] OR d.governs_symbols && $3::text[])
  AND p.slug = ANY ($4::text[]) AND d.clearance = ANY ($5::text[]) AND d.scope = ANY ($6::text[])
  AND (d.valid_from IS NULL OR d.valid_from <= $7::timestamptz) AND (d.valid_until IS NULL OR d.valid_until > $7::timestamptz)
ORDER BY by_contract DESC, d.id, c.ord
LIMIT 200`

type ContextItem = ContextOutput['items'][number]

/**
 * Greedy fill: Layer 1 items first, then supplements, each kept only if the
 * whole serialized output stays under MAX_CONTEXT_BYTES and its token
 * estimate (bytes / 4, rounded up) stays within the budget.
 */
type ContextBase = Omit<ContextOutput, 'items' | 'supplements' | 'tokens_used'>

function fitContext(base: ContextBase, items: ContextItem[], supplements: Supplement[]) {
  const sizeOf = (v: unknown) => byteLength(JSON.stringify(v))
  // Placeholders as wide as any real value keep the size an upper bound.
  let bytes = sizeOf({ ...base, tokens_used: base.token_budget, items: [], supplements: [] })
  let tokens = 0
  const take = <T>(candidates: T[]): T[] =>
    candidates.filter((c) => {
      const b = sizeOf(c) + 1
      const t = Math.ceil(b / 4)
      if (bytes + b >= MAX_CONTEXT_BYTES || tokens + t > base.token_budget) return false
      bytes += b
      tokens += t
      return true
    })
  const keptItems = take(items)
  const keptSupplements = take(supplements)
  return { items: keptItems, supplements: keptSupplements, tokens_used: tokens }
}

const HOW_TO_APPROVE =
  'Review the proposed markdown, rationale and evidence. Re-invoke with confirm=true (and CMS_MCP_ALLOW_WRITES=1 enabled on the server) to file it as an open proposal. A human then accepts or declines it; kb_law_documents changes only on accept.'

/** Why a proposal may not be filed at all, checked before the gate so a dry run reports it too. */
function proposalViolation(
  input: ProposeInput,
  targetUri: string | null,
  targetPath: string | null,
  lens: PrincipalLens,
  kinds: PodKinds
): string | null {
  const verdict = ingestViolation([input.title ?? '', input.proposed_markdown, input.rationale].join('\n'))
  if (verdict) return `${verdict}: the proposal text contains a ${verdict === 'raw_secret' ? 'secret' : 'home-directory path'}`
  const links = [...input.evidence_refs, ...podLinksIn(input.proposed_markdown)]
  const crossing = targetUri
    ? forbiddenLink(targetUri, links, kinds)
    : (links.find((l) => {
        const uri = parsePodUri(l)
        return !uri.ok || !lens.pods.includes(uri.value.pod)
      }) ?? null)
  if (crossing) return 'pod_boundary: a link crosses a forbidden pod boundary or leaves your pods'
  if (!targetPath?.endsWith('.md') && !validateMdx(input.proposed_markdown).ok) return 'malformed: proposed_markdown is not valid MDX'
  return null
}

export function createKbTools(deps: KbFacadeDeps) {
  const now = deps.now ?? (() => new Date())
  const allowWrites = allowWritesFromEnv(deps.env) && deps.allowWrites !== false

  return {
    async kb_search(session: TenantSession, raw: unknown): Promise<ToolResult<SearchOutput>> {
      const parsed = KbSearchInput.safeParse(raw)
      if (!parsed.success) return invalid(parsed.error)
      const input = parsed.data
      const { org, lens } = session
      const as_of = input.as_of ?? now().toISOString()
      const pods = input.pods ? input.pods.filter((p) => lens.pods.includes(p)) : lens.pods
      const started = performance.now()
      const [hits, supplements] = await Promise.all([
        withTenant(deps.pool, org, async (tx) => {
          const rows = await searchChunks(tx, lens, { query: input.query, intent: input.intent, as_of, pods, types: input.types })
          const hits = rows.slice(0, input.limit).map((r) => ({
            document_id: r.document_id,
            chunk_id: r.chunk_id,
            uri: uriOf(r),
            title: r.title,
            breadcrumb: r.breadcrumb,
            anchor: r.anchor,
            snippet: r.body.slice(0, SNIPPET_CHARS),
            lane: r.lane,
            lifecycle: r.lifecycle,
            score: r.score,
          }))
          await tx.query(
            `INSERT INTO kb.kb_retrieval_events (tool, principal, intent, query, as_of, result_chunk_ids, latency_ms)
             VALUES ('kb_search', $1, $2, $3, $4, $5::uuid[], $6)`,
            [lens.principal, input.intent, loggable(input.query), as_of, hits.map((h) => h.chunk_id), Math.round(performance.now() - started)]
          )
          return hits
        }),
        supplementsFor(deps.layer23, { session, tool: 'kb_search', query: input.query, intent: input.intent, as_of }),
      ])
      return ok(KbSearchOutput.parse({ contract: KB_CONTRACT_VERSION, as_of, hits, supplements }))
    },

    async kb_read(session: TenantSession, raw: unknown): Promise<ToolResult<ReadOutput>> {
      const parsed = KbReadInput.safeParse(raw)
      if (!parsed.success) return invalid(parsed.error)
      const input = parsed.data
      const as_of = input.as_of ?? now().toISOString()
      return withTenant(deps.pool, session.org, async (tx) => {
        const d = await findDocument(tx, session.lens, input.ref, as_of)
        if (!d) return NOT_FOUND
        const { rows: sections } = await tx.query(SECTIONS_SQL, [d.id, input.anchor ?? null])
        if (input.anchor !== undefined && sections.length === 0) return NOT_FOUND
        // The schema refuses secrets on write; refuse them on read too, in
        // case a row predates a pattern or arrived around the facade.
        const served = [d.title, d.tldr, ...d.answers, ...d.aliases, ...sections.flatMap((s) => [s.breadcrumb, s.body])].join('\n')
        if (ingestViolation(served)) return NOT_FOUND
        return ok(
          KbReadOutput.parse({
            contract: KB_CONTRACT_VERSION,
            uri: uriOf(d as { slug: string; lane: string; path: string }),
            content_sha256: d.content_sha256,
            document: {
              id: d.id, pod_id: d.pod_id, path: d.path, title: d.title, tldr: d.tldr, answers: d.answers, aliases: d.aliases,
              type: d.type, lifecycle: d.lifecycle, lane: d.lane, authority: d.authority, scope: d.scope, clearance: d.clearance,
              valid_from: iso(d.valid_from), valid_until: iso(d.valid_until), supersedes: d.supersedes,
              superseded_by: d.superseded_by, governs_contracts: d.governs_contracts, governs_symbols: d.governs_symbols,
              evidence_refs: d.evidence_refs,
            },
            sections,
          })
        )
      })
    },

    async kb_context(session: TenantSession, raw: unknown): Promise<ToolResult<ContextOutput>> {
      const parsed = KbContextInput.safeParse(raw)
      if (!parsed.success) return invalid(parsed.error)
      const input = parsed.data
      const { org, lens } = session
      const as_of = input.as_of ?? now().toISOString()
      const contracts = input.governs_contracts ?? []
      const symbols = input.governs_symbols ?? []
      const supplementsP = supplementsFor(deps.layer23, { session, tool: 'kb_context', query: input.task, intent: input.intent, as_of })
      const [result] = await Promise.all([
        withTenant(deps.pool, org, async (tx) => {
          const { clearances, scopes, pods } = lensParams(lens)
          const governing =
            contracts.length + symbols.length === 0
              ? []
              : (await tx.query(GOVERNING_SQL, [contracts, input.intent, symbols, pods, clearances, scopes, as_of])).rows.filter(
                  (g) => !ingestViolation([g.breadcrumb, g.body].join('\n'))
                )
          const searched = await searchChunks(tx, lens, { query: input.task, intent: input.intent, as_of, pods })
          const seen = new Set<string>()
          const candidates: ContextItem[] = []
          for (const [r, why] of [
            ...governing.map((g) => [g, g.by_contract ? 'governs_contract' : 'governs_symbol'] as const),
            ...searched.map((s) => [s, 'search'] as const),
          ]) {
            if (seen.has(r.chunk_id)) continue
            seen.add(r.chunk_id)
            candidates.push({ document_id: r.document_id, chunk_id: r.chunk_id, uri: uriOf(r), breadcrumb: r.breadcrumb, lane: r.lane, text: r.body, why })
          }
          const base: ContextBase = {
            contract: KB_CONTRACT_VERSION,
            hydration_id: '00000000-0000-7000-8000-000000000000',
            as_of,
            token_budget: input.token_budget,
          }
          const fitted = fitContext(base, candidates, await supplementsP)
          const { rows } = await tx.query(
            `INSERT INTO kb.kb_hydrations (principal, task, intent, as_of, token_budget, tokens_used, chunk_ids)
             VALUES ($1, $2, $3, $4, $5, $6, $7::uuid[]) RETURNING id`,
            [lens.principal, loggable(input.task), input.intent, as_of, input.token_budget, fitted.tokens_used, fitted.items.map((i) => i.chunk_id)]
          )
          return { ...base, hydration_id: rows[0].id as string, ...fitted }
        }),
        supplementsP,
      ])
      return ok(KbContextOutput.parse(result))
    },

    async kb_propose_update(session: TenantSession, raw: unknown): Promise<ToolResult<ProposeOutput>> {
      const parsed = KbProposeUpdateInput.safeParse(raw)
      if (!parsed.success) return invalid(parsed.error)
      const { confirm, decline_code, ...input } = parsed.data
      // An open row cannot carry decline_code (that column records a human
      // decline), so the motivating code travels as a trailer.
      const rationale = decline_code ? `${input.rationale}\n\nDecline-Code: ${decline_code}` : input.rationale
      if (rationale.length > 4000) return { ok: false, error: { code: 'invalid_input', message: 'invalid fields: rationale' } }
      const { lens } = session
      return withTenant(deps.pool, session.org, async (tx) => {
        const target = input.target ? await findDocument(tx, lens, input.target, now().toISOString()) : null
        if (input.target && !target) return NOT_FOUND
        const targetUri = target ? uriOf(target as { slug: string; lane: string; path: string }) : null
        const violation = proposalViolation(input, targetUri, target?.path ?? null, lens, await podKindsIn(tx))
        if (violation) return { ok: false, error: { code: 'rejected', message: violation } }

        const card = buildDecisionCard({
          action: 'kb.propose_update',
          title: input.title ?? (targetUri ? `Change ${targetUri}` : 'New knowledge base document'),
          summary: `${lens.principal} proposes ${targetUri ? `a change to ${targetUri}` : 'a new document'}: ${input.rationale.slice(0, 200)}`,
          risk: 'low',
          provider: 'local',
          content_root: targetUri ?? 'kb',
          impact: { target: targetUri, evidence_refs: input.evidence_refs.length, bytes: byteLength(input.proposed_markdown), law_documents_changed: 0 },
          payload: { ...input, rationale, ...(decline_code ? { decline_code } : {}) },
          how_to_approve: HOW_TO_APPROVE,
        })
        const gated = gateWrite(confirm, allowWrites, card)
        if (gated) {
          return ok(
            KbProposeUpdateOutput.parse({
              contract: KB_CONTRACT_VERSION,
              gate: gated.status,
              proposal_id: null,
              status: null,
              decline_code: null,
              decision_card: card,
            })
          )
        }
        const { rows } = await tx.query(
          `INSERT INTO kb.kb_proposals (target_document_id, proposed_by, title, proposed_markdown, rationale, evidence_refs)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, status, decline_code`,
          [target?.id ?? null, lens.principal, input.title ?? null, input.proposed_markdown, rationale, input.evidence_refs]
        )
        return ok(
          KbProposeUpdateOutput.parse({
            contract: KB_CONTRACT_VERSION,
            gate: 'written',
            proposal_id: rows[0].id,
            status: rows[0].status,
            decline_code: rows[0].decline_code,
            decision_card: null,
          })
        )
      })
    },
  }
}

export type KbTools = ReturnType<typeof createKbTools>
