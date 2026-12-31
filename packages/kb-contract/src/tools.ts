import { z } from 'zod'
import {
  Clearance,
  DeclineCode,
  DocType,
  EdgeKind,
  Intent,
  IsoDateTime,
  KB_CONTRACT_VERSION,
  KbDocumentMeta,
  Lane,
  Lifecycle,
  PodKind,
  PodSlug,
  PodUri,
  Scope,
  Uuidv7,
  kbRegistry,
} from './envelope.ts'

// The caller's org, principal, scopes and clearance come from the
// authenticated session, never from tool input: an agent cannot widen its own
// view by asking. Only the debug route accepts a lens, to simulate a narrower one.

function reg<T extends z.ZodType>(schema: T, id: string, description?: string): T {
  kbRegistry.add(schema as z.ZodType, { id, ...(description ? { description } : {}) })
  return schema
}

const DocRef = reg(z.union([Uuidv7, PodUri]), 'DocRef', 'A document id (UUIDv7) or its pod:// URI.')
const AsOf = IsoDateTime.optional().describe('Read the knowledge base as it stood at this instant. Defaults to now.')
const Contract = z.literal(KB_CONTRACT_VERSION)

export const KbSearchInput = reg(
  z.strictObject({
    query: z.string().trim().min(1).max(1000),
    intent: Intent.default('both'),
    as_of: AsOf,
    pods: z.array(PodSlug).max(20).optional(),
    types: z.array(DocType).max(20).optional(),
    limit: z.int().min(1).max(50).default(10),
  }),
  'KbSearchInput'
)

export const KbSearchHit = reg(
  z.strictObject({
    document_id: Uuidv7,
    chunk_id: Uuidv7,
    uri: PodUri,
    title: z.string(),
    breadcrumb: z.string(),
    anchor: z.string(),
    snippet: z.string(),
    lane: Lane,
    lifecycle: Lifecycle,
    score: z.number(),
  }),
  'KbSearchHit'
)

/**
 * A Layer 2/3 item (agent commitments, weather, Action Ledger receipts) the
 * host injects next to Layer 1 law. The facade strips tool receipts and raw
 * stdout from `text` and drops any item that carries a secret.
 */
export const KbSupplement = reg(
  z.strictObject({
    layer: z.union([z.literal(2), z.literal(3)]),
    source: z.string().min(1).max(64),
    id: z.string().min(1).max(200),
    text: z.string().max(8000),
  }),
  'KbSupplement'
)

export const KbSearchOutput = reg(
  z.strictObject({
    contract: Contract,
    as_of: IsoDateTime,
    hits: z.array(KbSearchHit),
    supplements: z.array(KbSupplement),
  }),
  'KbSearchOutput'
)

export const KbReadInput = reg(
  z.strictObject({
    ref: DocRef,
    as_of: AsOf,
    anchor: z.string().max(200).optional().describe('Return only this section.'),
  }),
  'KbReadInput'
)

export const KbSection = reg(
  z.strictObject({ chunk_id: Uuidv7, ord: z.int().min(0), breadcrumb: z.string(), anchor: z.string(), body: z.string() }),
  'KbSection'
)

export const KbReadOutput = reg(
  z.strictObject({
    contract: Contract,
    uri: PodUri,
    content_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    document: KbDocumentMeta,
    sections: z.array(KbSection),
  }),
  'KbReadOutput'
)

export const KbContextInput = reg(
  z.strictObject({
    task: z.string().trim().min(1).max(4000),
    intent: Intent.default('law'),
    as_of: AsOf,
    token_budget: z.int().min(256).max(32_000).default(4000),
    governs_contracts: z.array(z.string().min(1).max(200)).max(50).optional(),
    governs_symbols: z.array(z.string().min(1).max(200)).max(50).optional(),
  }),
  'KbContextInput'
)

export const KbContextItem = reg(
  z.strictObject({
    document_id: Uuidv7,
    chunk_id: Uuidv7,
    uri: PodUri,
    breadcrumb: z.string(),
    lane: Lane,
    text: z.string(),
    why: z.enum(['governs_contract', 'governs_symbol', 'search']),
  }),
  'KbContextItem'
)

export const KbContextOutput = reg(
  z.strictObject({
    contract: Contract,
    hydration_id: Uuidv7,
    as_of: IsoDateTime,
    token_budget: z.int(),
    tokens_used: z.int().min(0),
    items: z.array(KbContextItem),
    supplements: z.array(KbSupplement),
  }),
  'KbContextOutput'
)

export const KbProposeUpdateInput = reg(
  z.strictObject({
    target: DocRef.optional().describe('The document to change. Omit to propose a new document.'),
    title: z.string().trim().min(1).max(300).optional(),
    proposed_markdown: z.string().min(1).max(262_144),
    rationale: z.string().trim().min(1).max(4000),
    evidence_refs: z.array(PodUri).max(100).default([]),
    decline_code: DeclineCode.optional().describe('The Action Ledger decline that prompted this proposal, if any.'),
    confirm: z
      .boolean()
      .optional()
      .describe('Second key of the two-key gate. Set true only after a human approved the Decision Card; the server must also run with CMS_MCP_ALLOW_WRITES=1.'),
  }),
  'KbProposeUpdateInput'
)

export const ProposalStatus = reg(z.enum(['open', 'accepted', 'declined', 'withdrawn']), 'ProposalStatus')

/** The cms-mcp Decision Card a human reviews before the proposal is written. */
export const KbDecisionCard = reg(
  z.looseObject({
    id: z.string(),
    action: z.string(),
    title: z.string(),
    summary: z.string(),
    risk: z.enum(['low', 'medium', 'high']),
    how_to_approve: z.string(),
  }),
  'KbDecisionCard'
)

/**
 * gate is `written` only when both keys turned: proposal_id and status are
 * then set and decision_card is null. Otherwise nothing was written and the
 * Decision Card explains what would be.
 */
export const KbProposeUpdateOutput = reg(
  z.strictObject({
    contract: Contract,
    gate: z.enum(['written', 'proposal_required', 'writes_disabled']),
    proposal_id: Uuidv7.nullable(),
    status: ProposalStatus.nullable(),
    decline_code: DeclineCode.nullable().describe('Set only when status is declined.'),
    decision_card: KbDecisionCard.nullable(),
  }),
  'KbProposeUpdateOutput'
)

// Reads only append telemetry, so they are read-only and idempotent to the caller.
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const

export const KB_MCP_TOOLS = [
  {
    name: 'kb_search',
    description: 'Search the knowledge base. Returns ranked sections with their pod:// URIs.',
    input: KbSearchInput,
    output: KbSearchOutput,
    annotations: READ,
  },
  {
    name: 'kb_read',
    description: 'Read one document, or one section of it, by id or pod:// URI.',
    input: KbReadInput,
    output: KbReadOutput,
    annotations: READ,
  },
  {
    name: 'kb_context',
    description: 'Assemble the law and evidence that govern a task, within a token budget.',
    input: KbContextInput,
    output: KbContextOutput,
    annotations: READ,
  },
  {
    name: 'kb_propose_update',
    description:
      'Propose a new document or a change. Returns a Decision Card unless confirm=true and the server allows writes. A human accepts or declines the proposal with a decline code.',
    input: KbProposeUpdateInput,
    output: KbProposeUpdateOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
] as const

// ---- HTTP-only shapes (Knowledge Studio) ----

export const PrincipalLens = reg(
  z.strictObject({ principal: z.string().min(1).max(200), scopes: z.array(Scope).min(1).max(50), clearance: Clearance }),
  'PrincipalLens',
  'Simulate retrieval as this principal. The server clamps it to the caller own view.'
)

const StageScore = reg(z.strictObject({ rank: z.int().min(1), score: z.number() }), 'StageScore')

export const DebugSearchRequest = reg(KbSearchInput.extend({ lens: PrincipalLens.optional() }), 'DebugSearchRequest')

export const DebugSearchHit = reg(
  KbSearchHit.extend({
    stages: z.strictObject({
      bm25: StageScore.nullable(),
      trigram: StageScore.nullable(),
      dense: StageScore.nullable().describe('null when no embedding index is installed.'),
      rrf: StageScore,
      rerank: StageScore.nullable(),
    }),
  }),
  'DebugSearchHit'
)

export const DebugSearchResponse = reg(
  z.strictObject({
    contract: Contract,
    as_of: IsoDateTime,
    lens: PrincipalLens,
    hits: z.array(DebugSearchHit),
    filtered: z.strictObject({
      clearance: z.int().min(0),
      scope: z.int().min(0),
      lifecycle: z.int().min(0),
      validity: z.int().min(0),
    }),
  }),
  'DebugSearchResponse'
)

export const KbBase = reg(
  z.strictObject({
    id: Uuidv7,
    slug: PodSlug,
    kind: PodKind,
    title: z.string().min(1).max(300),
    description: z.string().max(500).default(''),
    group: z.string().min(1).max(100).nullable().optional().describe('A local label such as Clients. Null or absent when unset.'),
    document_count: z.number().int().nonnegative(),
  }),
  'KbBase'
)
export const KbBasesResponse = reg(z.strictObject({ contract: Contract, bases: z.array(KbBase) }), 'KbBasesResponse')

export const KbGraphNode = reg(
  z.strictObject({ id: Uuidv7, uri: PodUri, title: z.string(), lane: Lane, lifecycle: Lifecycle }),
  'KbGraphNode'
)
export const KbGraphEdge = reg(
  z.strictObject({ src_document_id: Uuidv7, src_uri: PodUri, dst_uri: PodUri, kind: EdgeKind }),
  'KbGraphEdge'
)
export const KbGraphResponse = reg(
  z.strictObject({ contract: Contract, root: Uuidv7, nodes: z.array(KbGraphNode), edges: z.array(KbGraphEdge) }),
  'KbGraphResponse'
)

export const KbProposal = reg(
  z.strictObject({
    id: Uuidv7,
    target_document_id: Uuidv7.nullable(),
    proposed_by: z.string(),
    title: z.string().nullable(),
    proposed_markdown: z.string(),
    rationale: z.string(),
    evidence_refs: z.array(PodUri),
    status: ProposalStatus,
    decline_code: DeclineCode.nullable(),
    decided_by: z.string().nullable(),
    decided_at: IsoDateTime.nullable(),
    created_at: IsoDateTime,
  }),
  'KbProposal'
)
export const KbProposalList = reg(
  z.strictObject({ contract: Contract, proposals: z.array(KbProposal), next_cursor: z.string().nullable() }),
  'KbProposalList'
)

/** A decline always carries one of the five Action Ledger codes; an accept never does. */
export const ProposalDecision = reg(
  z.discriminatedUnion('decision', [
    z.strictObject({ decision: z.literal('accept'), note: z.string().max(2000).optional() }),
    z.strictObject({ decision: z.literal('decline'), decline_code: DeclineCode, note: z.string().max(2000).optional() }),
  ]),
  'ProposalDecision'
)

export const KbError = reg(
  z.strictObject({ error: z.strictObject({ code: z.string(), message: z.string() }) }),
  'KbError'
)
