// Human-in-the-Loop Decision Card proposal envelope & two-key draft-write safety gate.
// Structured so agent proposals render consistently across web UIs, chat surfaces, or CLI
// before any disk or GitHub commit occurs.
import { randomUUID } from 'node:crypto'

export type DecisionRisk = 'low' | 'medium' | 'high'

export interface DecisionCard<P = Record<string, unknown>> {
  id: string
  category: 'content'
  action: string
  title: string
  summary: string
  risk: DecisionRisk
  provider: 'local' | 'github'
  content_root: string
  impact: Record<string, unknown>
  preview?: Record<string, unknown>
  payload: P
  how_to_approve: string
}

export type DecisionProposalResult<P = Record<string, unknown>> =
  | { status: 'proposal_required'; decision_card: DecisionCard<P> }
  | { status: 'writes_disabled'; message: string; decision_card: DecisionCard<P> }

export function buildDecisionCard<P extends Record<string, unknown>>(
  input: Omit<DecisionCard<P>, 'id' | 'category' | 'how_to_approve'> & {
    how_to_approve?: string
  }
): DecisionCard<P> {
  const { how_to_approve, ...rest } = input
  return {
    id: `dec_${randomUUID().slice(0, 12)}`,
    category: 'content',
    ...rest,
    how_to_approve:
      how_to_approve ??
      'Review the decision_card summary, impact, and lint preview. Re-invoke with confirm=true (and CMS_MCP_ALLOW_WRITES=1 enabled in the MCP server/CLI environment) to write this draft. Publishing remains a separate human-gated action.',
  }
}

/**
 * Enforces the two-key write gate:
 *   1. `confirm !== true` -> returns a structured Decision Card proposal (zero side effects).
 *   2. `confirm === true` without `allowWrites` -> refuses cleanly with `writes_disabled` + the Decision Card.
 *   3. Only when BOTH `confirm === true` AND `allowWrites === true` does it return `null` (cleared to write).
 */
export function gateWrite<P extends Record<string, unknown>>(
  confirm: boolean | undefined,
  allowWrites: boolean,
  card: DecisionCard<P>,
  writesDisabledMessage?: string
): DecisionProposalResult<P> | null {
  if (confirm !== true) {
    return { status: 'proposal_required', decision_card: card }
  }
  if (!allowWrites) {
    return {
      status: 'writes_disabled',
      message:
        writesDisabledMessage ??
        'Draft writes are disabled. Set CMS_MCP_ALLOW_WRITES=1 after human approval to execute this Decision Card.',
      decision_card: card,
    }
  }
  return null
}
