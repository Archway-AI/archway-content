// Thin psql driver for the PG 18 suite. scripts/kb-pg18-suite.sh owns the
// cluster and exports KB_PGHOST / KB_PGPORT / KB_PGBIN.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const HOST = process.env.KB_PGHOST
const PORT = process.env.KB_PGPORT
const BIN = process.env.KB_PGBIN ?? '/usr/lib/postgresql/18/bin'
if (!HOST || !PORT) throw new Error('run through scripts/kb-pg18-suite.sh')

export const SQL_DIR = resolve(import.meta.dirname, '../../packages/kb-contract/sql')
export const sqlFile = (name: string) => readFileSync(resolve(SQL_DIR, name), 'utf8')

export const ORG_A = '019b4a2e-0000-7000-8000-00000000000a'
export const ORG_B = '019b4a2e-0000-7000-8000-00000000000b'

export class PgError extends Error {
  readonly sqlstate: string
  constructor(sqlstate: string, message: string) {
    super(message)
    this.sqlstate = sqlstate
  }
}

export interface PsqlOptions {
  db: string
  user?: 'postgres' | 'kb_owner' | 'kb_runtime'
  /** Sets app.org_id for the session. `null` leaves it unset. */
  org?: string | null
}

/** Runs SQL in one session and returns psql's raw stdout. */
export function psqlRaw(sql: string, { db, user = 'kb_runtime', org = null }: PsqlOptions): string {
  const prelude = org === null ? '' : `SET app.org_id = ${lit(org)};\n`
  try {
    return execFileSync(
      `${BIN}/psql`,
      ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-h', HOST!, '-p', PORT!, '-U', user, '-d', db, '-f', '-'],
      { input: prelude + sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }
    )
  } catch (err: any) {
    const stderr = String(err.stderr ?? '')
    const m = /ERROR:\s+([0-9A-Z]{5}):\s*(.*)/.exec(stderr)
    throw new PgError(m?.[1] ?? 'XXXXX', m?.[2] ?? stderr)
  }
}

/** Runs SQL and returns stdout and stderr, where psql prints server LOG messages. */
export function psqlWithLog(sql: string, user: PsqlOptions['user'], db: string): { stdout: string; stderr: string } {
  const r = spawnSync(`${BIN}/psql`, ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-h', HOST!, '-p', PORT!, '-U', user!, '-d', db, '-f', '-'], {
    input: sql,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (r.status !== 0) throw new PgError('XXXXX', r.stderr)
  return { stdout: r.stdout, stderr: r.stderr }
}

/** Runs SQL and returns rows as arrays of text cells (`|`-separated by psql -At). */
export function psql(sql: string, opts: PsqlOptions): string[][] {
  return psqlRaw(sql, opts)
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => l.split('|'))
}

export const scalar = (sql: string, opts: PsqlOptions) => psql(sql, opts)[0]?.[0]

export function lit(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

export const textArray = (values: readonly string[]) => `ARRAY[${values.map(lit).join(',')}]::text[]`

/**
 * Creates a fresh database owned by the non-superuser kb_owner, applies the
 * core migration as that owner, the optional halfvec migration, and the role
 * script as a DBA would. Also ensures a kb_runtime login role inheriting kb_app.
 */
export function freshDatabase(db: string): void {
  psql(
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kb_owner') THEN
         CREATE ROLE kb_owner LOGIN NOSUPERUSER NOBYPASSRLS; END IF;
     END $$;
     DROP DATABASE IF EXISTS ${db};
     CREATE DATABASE ${db} OWNER kb_owner;`,
    { db: 'postgres', user: 'postgres' }
  )
  psql(sqlFile('0001_kb_core.sql'), { db, user: 'kb_owner' })
  psql(sqlFile('0002_kb_optional_halfvec.sql'), { db, user: 'kb_owner' })
  psql(
    `${sqlFile('setup-kb-app-role.sql')}
     DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kb_runtime') THEN
         CREATE ROLE kb_runtime LOGIN NOSUPERUSER NOBYPASSRLS INHERIT IN ROLE kb_app; END IF;
     END $$;`,
    { db, user: 'postgres' }
  )
}

export const KB_TABLES = [
  'kb_pods',
  'kb_law_documents',
  'kb_law_chunks',
  'kb_edges',
  'kb_ingest_quarantine',
  'kb_proposals',
  'kb_retrieval_events',
  'kb_hydrations',
] as const

/** One row in every tenant table for `org`, written through RLS as the owner. */
export function seedOrg(db: string, org: string): void {
  psql(
    `INSERT INTO kb.kb_pods (slug, kind, title) VALUES
       ('archway', 'primary', 'Archway'), ('client-acme', 'shared', 'Acme'), ('client-globex', 'shared', 'Globex'),
       ('personal-sam', 'personal', 'Sam');
     INSERT INTO kb.kb_law_documents (pod_id, path, title, type, lifecycle, lane, authority, content_sha256)
       SELECT id, 'policies/refunds.md', 'Refund policy', 'policy', 'active', 'law', 'role:support', repeat('a', 64)
       FROM kb.kb_pods WHERE slug = 'archway';
     INSERT INTO kb.kb_law_chunks (document_id, lane, ord, heading_path, breadcrumb, anchor, body)
       SELECT id, 'law', 0, ARRAY['Refunds'], 'Refunds', 'refunds', 'Refunds are allowed within 30 days.'
       FROM kb.kb_law_documents;
     INSERT INTO kb.kb_edges (src_document_id, dst_uri, kind)
       SELECT id, 'pod://client-acme/evidence/tickets/t-1.md', 'evidence' FROM kb.kb_law_documents;
     INSERT INTO kb.kb_ingest_quarantine (source_uri, content_sha256, reason, detail, byte_size)
       VALUES ('pod://archway/law/broken.md', repeat('b', 64), 'malformed', 'invalid metadata fields: lifecycle', 10);
     INSERT INTO kb.kb_proposals (target_document_id, proposed_by, proposed_markdown, rationale)
       SELECT id, 'agent:support-bot', '# Refunds\\n\\nWithin 45 days.', 'Policy changed in Q3.' FROM kb.kb_law_documents;
     INSERT INTO kb.kb_retrieval_events (tool, principal, intent, query, as_of, latency_ms)
       VALUES ('kb_search', 'agent:support-bot', 'law', 'refund window', now(), 7);
     INSERT INTO kb.kb_hydrations (principal, task, intent, as_of, token_budget, tokens_used)
       VALUES ('agent:support-bot', 'Answer a refund request', 'law', now(), 4000, 900);`,
    { db, user: 'kb_owner', org }
  )
}
