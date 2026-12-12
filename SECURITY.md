# Security Policy

## Reporting a Vulnerability

Please report security issues privately rather than opening a public GitHub issue:

- **GitHub Private Vulnerability Reporting:** Use _Security → Advisories → Report a vulnerability_ on `Archway-AI/archway-content`.
- **Email:** `security@archwayai.com`

We aim to acknowledge reports within 2 business days and provide a remediation timeline once reproduced.

## Security-Sensitive Invariants

- **Draft-only agent persistence (`@archwayai/cms-core`):** GitHub persistence refuses operations when `GITHUB_CONTENT_BRANCH` equals the deploy branch, keeping publishing human-gated.
- **No leaked underlying GitHub/API error details:** Public errors use fixed messages rather than interpolating raw upstream responses or tokens.
- **Scoped portal & CSS isolation (`@archwayai/docs-ui`):** `DsScopeRoot` rejects caller `data-ds-*` and standard HTML attributes on `portalScope` and confines all tokens beneath `.ds-surface` and `[data-ds-root]`.
- **Optional cloud adapters:** `@vercel/blob` and `@vercel/oidc` are optional peers loaded lazily only when a host explicitly enables the Vercel Blob store adapter.
