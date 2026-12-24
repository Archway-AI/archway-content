// The synthetic corpus both PG 18 benchmarks search: a Zipf vocabulary,
// two-term headings and ten sections per document, seeded through RLS as the
// schema owner. Deterministic for a given seed value.
import { lit, psql } from './pg.ts'

export const CHUNKS_PER_DOC = 10

export const QUERIES = [
  'refund window for annual subscription',
  'chargeback escalation process',
  'how long do we retain customer data',
  'vendor procurement approval threshold',
  'password rotation policy',
  'incident severity and outage communication',
  'travel expense reimbursement limits',
  'contract renewal notice period',
  'privacy deletion request deadline',
  'warranty exception for damaged shipping',
  'discount approval for enterprise pricing',
  'backup encryption key access',
  'onboarding checklist for new hires',
  'overtime payroll holiday rules',
  'audit evidence export',
  'cancelation fee',
  'reimbursment receipts',
  'escalaton matrix',
  'subscripton downgrade',
  'complience review',
]

export const DOMAIN_WORDS = `refund window annual subscription chargeback escalation process retain customer data vendor
procurement approval threshold password rotation policy incident severity outage communication travel expense
reimbursement limit contract renewal notice period privacy deletion request deadline warranty exception damaged
shipping discount enterprise pricing backup encryption key access onboarding checklist hire overtime payroll holiday
rule audit evidence export cancellation fee receipt matrix downgrade compliance review invoice liability retention
security owner manager region tax credit dispute portal agent ticket priority response target uptime credit
quarter fiscal budget forecast headcount laptop device stipend remote office lease insurance claim`
  .split(/\s+/)
  .filter(Boolean)

const STOPWORDS = `the of and to a in is that for it as with be on not this by are or at from but have an they
which you were all we there when your can more if will each about how up out them then she many some so these would`
  .split(/\s+/)
  .filter(Boolean)

/**
 * A Zipf-ranked vocabulary of about 5,000 terms: stopwords take the top ranks
 * (to_tsvector drops them), domain terms are spread through the mid-frequency
 * band, and deterministic pseudo-words fill the long tail, as in real prose.
 */
export function zipfVocabulary(size = 5000): string[] {
  let x = 0x9e3779b9
  const next = () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32)
  const pseudo = () => Array.from({ length: 4 + Math.floor(next() * 7) }, () => 'bcdfghjklmnprstvwaeiou'[Math.floor(next() * 22)]).join('')
  const vocab = [...STOPWORDS]
  let domain = 0
  while (vocab.length < size) {
    const rank = vocab.length - STOPWORDS.length
    vocab.push(rank % 45 === 0 && domain < DOMAIN_WORDS.length ? DOMAIN_WORDS[domain++] : pseudo())
  }
  return vocab
}

export function seed(db: string, org: string, docs: number, seedValue: number): void {
  const words = `ARRAY[${DOMAIN_WORDS.map(lit).join(',')}]`
  const vocab = `ARRAY[${zipfVocabulary().map(lit).join(',')}]`
  // Headings: two domain terms; the salt keeps the subquery correlated so each row draws anew.
  const phrase = (n: number, salt: string) =>
    `(SELECT string_agg(initcap(w[1 + floor(random() * cardinality(w))::int]), ' ')
      FROM generate_series(1, ${n} + 0 * length(${salt})) AS t, (SELECT ${words} AS w) AS v)`
  psql(
    `SELECT setseed(${seedValue});
     INSERT INTO kb.kb_law_documents (pod_id, path, title, type, lifecycle, lane, authority, content_sha256)
     SELECT p.id, format('bench/doc-%s.md', lpad(g::text, 5, '0')), ${phrase(2, 'g::text')} || ' policy', 'policy',
            CASE WHEN g % 20 = 0 THEN 'retired' WHEN g % 20 = 1 THEN 'draft' ELSE 'active' END,
            CASE WHEN g % 5 = 0 THEN 'evidence' ELSE 'law' END, 'role:bench', md5(g::text) || md5(g::text)
     FROM generate_series(1, ${docs}) AS g, kb.kb_pods p WHERE p.slug = 'archway';
     INSERT INTO kb.kb_law_chunks (document_id, lane, ord, heading_path, breadcrumb, anchor, body)
     SELECT d.id, d.lane, s, ARRAY[d.title, h.heading], d.title || ' > ' || h.heading, 'section-' || s,
            (SELECT string_agg(w[least(cardinality(w), floor(exp(random() * ln(cardinality(w))))::int)], ' ')
             FROM generate_series(1, 60 + (s % 3) * 20 + 0 * length(d.path)) AS t, (SELECT ${vocab} AS w) AS v)
     FROM kb.kb_law_documents d, generate_series(0, ${CHUNKS_PER_DOC - 1}) AS s,
          LATERAL (SELECT ${phrase(2, 'd.path || s')} AS heading) AS h;`,
    { db, user: 'kb_owner', org }
  )
}

export const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
export const stats = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b)
  return { n: s.length, p50: percentile(s, 50), p95: percentile(s, 95), p99: percentile(s, 99), min: s[0], max: s[s.length - 1] }
}
