// Shared setup for the kb-pg-facade suites. Pods are provisioned by the
// schema owner, as in production; the facade itself only ever connects as
// kb_runtime, a NOSUPERUSER NOBYPASSRLS login that inherits kb_app.
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import type { KbPool, PrincipalLens, TenantSession } from '../../packages/kb-pg-facade/src/index.ts'
import { ORG_A, ORG_B, freshDatabase, psql } from './pg.ts'

const requireFromFacade = createRequire(resolve(import.meta.dirname, '../../packages/kb-pg-facade/package.json'))
const pg = requireFromFacade('pg') as typeof import('pg')

export { ORG_A, ORG_B }

export const POD_IDS = {
  archway: '019b4a2e-7c1d-7a3b-8f00-0000000000aa',
  'client-acme': '019b4a2e-7c1d-7a3b-8f00-0000000000ac',
  'client-globex': '019b4a2e-7c1d-7a3b-8f00-0000000000ad',
  'personal-sam': '019b4a2e-7c1d-7a3b-8f00-0000000000ae',
} as const
export const ORG_B_ARCHWAY_POD = '019b4a2e-7c1d-7a3b-8f00-0000000000ba'
const POD_KINDS: Record<keyof typeof POD_IDS, string> = {
  archway: 'primary',
  'client-acme': 'shared',
  'client-globex': 'shared',
  'personal-sam': 'personal',
}

export type PoolRole = 'kb_runtime' | 'kb_owner' | 'postgres'

export function connect(db: string, user: PoolRole = 'kb_runtime'): KbPool & { end(): Promise<void> } {
  return new pg.Pool({ host: process.env.KB_PGHOST, port: Number(process.env.KB_PGPORT), database: db, user, max: 4 })
}

/** Fresh database with org A's four pods and org B's archway pod, each with an explicit kind. */
export function facadeDatabase(db: string): void {
  freshDatabase(db)
  const pods = Object.entries(POD_IDS)
    .map(([slug, id]) => `('${id}', '${slug}', '${POD_KINDS[slug as keyof typeof POD_IDS]}', '${slug}')`)
    .join(', ')
  psql(`INSERT INTO kb.kb_pods (id, slug, kind, title) VALUES ${pods}`, { db, user: 'kb_owner', org: ORG_A })
  psql(`INSERT INTO kb.kb_pods (id, slug, kind, title) VALUES ('${ORG_B_ARCHWAY_POD}', 'archway', 'primary', 'Archway B')`, {
    db,
    user: 'kb_owner',
    org: ORG_B,
  })
}

export const FULL_LENS: PrincipalLens = {
  principal: 'agent:support-bot',
  pods: ['archway', 'client-acme', 'client-globex'],
  scopes: ['company', 'team:support'],
  max_clearance: 'restricted',
}

export const session = (org: string, lens: Partial<PrincipalLens> = {}): TenantSession =>
  ({ org, lens: { ...FULL_LENS, ...lens } }) as TenantSession

let seq = 0
/** A fresh UUIDv7 with a recognizable prefix, unique within the run. */
export function uuid7(): string {
  seq += 1
  return `019b4a2e-7c1d-7a3b-8f00-${seq.toString(16).padStart(12, '0')}`
}

export interface DocSpec {
  /** A fixture pod, or any registered slug together with its podId. */
  pod?: keyof typeof POD_IDS | (string & {})
  podId?: string
  lane?: 'law' | 'evidence'
  path: string
  title?: string
  body: string
  id?: string
  lifecycle?: string
  scope?: string
  clearance?: string
  validFrom?: string | null
  validUntil?: string | null
  supersedes?: string | null
  supersededBy?: string | null
  evidenceRefs?: string[]
  governsContracts?: string[]
  governsSymbols?: string[]
  type?: string
}

/** A repository file under the kb root: `<pod>/<lane>/<path>` with YAML frontmatter. */
export function kbFile(spec: DocSpec): { path: string; source: string; id: string } {
  const pod = spec.pod ?? 'archway'
  const lane = spec.lane ?? 'law'
  const id = spec.id ?? uuid7()
  const meta = {
    id,
    pod_id: spec.podId ?? POD_IDS[pod as keyof typeof POD_IDS],
    path: spec.path,
    title: spec.title ?? `Doc ${spec.path}`,
    tldr: '',
    answers: [],
    aliases: [],
    type: spec.type ?? 'policy',
    lifecycle: spec.lifecycle ?? 'active',
    lane,
    authority: 'role:head-of-support',
    scope: spec.scope ?? 'company',
    clearance: spec.clearance ?? 'general',
    valid_from: spec.validFrom ?? null,
    valid_until: spec.validUntil ?? null,
    supersedes: spec.supersedes ?? null,
    superseded_by: spec.supersededBy ?? null,
    governs_contracts: spec.governsContracts ?? [],
    governs_symbols: spec.governsSymbols ?? [],
    evidence_refs: spec.evidenceRefs ?? [],
  }
  const yaml = Object.entries(meta)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join('\n')
  return { path: `${pod}/${lane}/${spec.path}`, source: `---\n${yaml}\n---\n${spec.body}\n`, id }
}

export const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

export const count = (db: string, sql: string, org: string | null = ORG_A) =>
  Number(psql(sql, { db, user: 'kb_owner', org })[0]?.[0] ?? 'NaN')
