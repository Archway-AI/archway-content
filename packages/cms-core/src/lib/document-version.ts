import { createHash } from 'node:crypto'

/**
 * A stored document's version for optimistic concurrency (Studio Review "Discard", S5b): the
 * sha256 of its text. The reader stamps it on every document it reads (`storedVersion`); the
 * writer recomputes it before a delete and refuses a mismatch.
 */
export function documentVersion(source: string): string {
  return createHash('sha256').update(source, 'utf8').digest('hex')
}

/**
 * The version of a stored document's BODY (a review note's `bodyVersion`), from
 * the RAW file: its frontmatter (LF or CRLF) is stripped exactly once, here, at the file
 * boundary. Never from an already-extracted body: stripping again would swallow a body that
 * itself opens with a `---` block and hide a change inside it.
 */
export function sourceBodyVersion(source: string): string {
  return documentVersion(source.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, ''))
}
