// Synthetic fixtures only. Fake secrets are assembled at runtime so no
// secret-shaped literal ever lands in the repository.

export function validMeta() {
  return {
    id: '019b4a2e-7c1d-7a3b-8f00-000000000001',
    pod_id: '019b4a2e-7c1d-7a3b-8f00-0000000000aa',
    path: 'policies/refunds.md',
    title: 'Refund policy',
    tldr: 'Refunds are allowed within 30 days of delivery.',
    answers: ['Can a customer get a refund after 30 days?'],
    aliases: ['returns policy'],
    type: 'policy',
    lifecycle: 'active',
    lane: 'law',
    authority: 'role:head-of-support',
    scope: 'company',
    clearance: 'general',
    valid_from: '2026-01-01T00:00:00Z',
    valid_until: null,
    supersedes: null,
    superseded_by: null,
    governs_contracts: ['refund.request.v1'],
    governs_symbols: ['RefundService.approve'],
    evidence_refs: ['pod://archway/evidence/tickets/t-100.md'],
  }
}

const alnum = (n: number, seed = 'Ab3') => seed.repeat(Math.ceil(n / seed.length)).slice(0, n)

export function fakeSecrets(): Record<string, string> {
  return {
    private_key: ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' '),
    github_token: 'gh' + 'p_' + alnum(36),
    aws_access_key: 'AK' + 'IA' + 'Q'.repeat(16),
    slack_token: 'xo' + 'xb-' + '1234567890-abcdefghij',
    stripe_key: 's' + 'k_li' + 've_' + alnum(24),
    api_key: 's' + 'k-ant-' + alnum(32),
    jwt: 'ey' + 'J' + alnum(16) + '.ey' + 'J' + alnum(16) + '.' + alnum(16),
    url_credentials: 'postgres://' + 'app' + ':' + 'hunter' + '2@db.internal/kb',
  }
}
