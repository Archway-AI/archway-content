import type { Post, FaqEntry } from '../../types/content.ts'
import type { FaqDescriptor } from './types.ts'

export type { FaqEntry }

/**
 * The ONE canonical normalizer for raw frontmatter `faq` entries: trim `q`/`a`
 * and drop any entry missing a non-empty `q` or `a`. Called by the Velite
 * transform AND any other reader so trim/drop rules never diverge (R13). Robust
 * to junk input (non-array, wrong value types) → returns `[]`.
 */
export function normalizeFaqEntries(raw: unknown): FaqEntry[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const out: FaqEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const q =
      typeof (item as Record<string, unknown>).q === 'string'
        ? ((item as Record<string, unknown>).q as string).trim()
        : ''
    const a =
      typeof (item as Record<string, unknown>).a === 'string'
        ? ((item as Record<string, unknown>).a as string).trim()
        : ''
    if (q && a) {
      out.push({ q, a })
    }
  }
  return out
}

/**
 * The single drift-free selection rule: frontmatter `faq` wins when present &
 * non-empty; otherwise fall back to body-extracted `geo.faqs`. `FaqDescriptor`
 * ({ question, answer }) is the JSON-LD interchange shape (getFaqSchema is
 * untouched).
 */
export function resolvePostFaqs(post: Pick<Post, 'faq' | 'geo'>): FaqDescriptor[] {
  const fm = post.faq ?? []
  if (fm.length > 0) {
    return fm.map((e) => ({ question: e.q, answer: e.a }))
  }
  return post.geo?.faqs ?? []
}

/**
 * The single source-of-truth predicate for BOTH the JSON-LD source and the
 * render decision (R13 — no predicate drift). `fromFrontmatter` is true only
 * when frontmatter `faq` is the selected source, which is exactly when the
 * app should render `<FaqSection>` (body `<FAQ>` already paints inline).
 */
export function faqRenderSource(post: Pick<Post, 'faq' | 'geo'>): {
  descriptors: FaqDescriptor[]
  fromFrontmatter: boolean
} {
  const fromFrontmatter = (post.faq?.length ?? 0) > 0
  return { descriptors: resolvePostFaqs(post), fromFrontmatter }
}
