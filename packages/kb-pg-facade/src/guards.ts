import { createHash } from 'node:crypto'
import { checkPodLink, type PodKinds } from '@archwayai/kb-contract'

export const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

export const byteLength = (text: string): number => Buffer.byteLength(text, 'utf8')

const POD_LINK = /pod:\/\/[^\s<>()[\]{}"'`|\\]+/g

/** Every distinct pod:// link written in a body, without trailing punctuation. */
export function podLinksIn(text: string): string[] {
  return [...new Set([...text.matchAll(POD_LINK)].map((m) => m[0].replace(/[.,;:!?]+$/, '')))]
}

/** The first link that `srcUri` may not point to under the org's pod kinds: malformed, or across a forbidden boundary. */
export function forbiddenLink(srcUri: string, links: readonly string[], kinds: PodKinds): string | null {
  return links.find((link) => !checkPodLink(srcUri, link, kinds).ok) ?? null
}
