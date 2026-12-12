/**
 * Shared `rehype-pretty-code` configuration — the SINGLE source of truth for
 * code-block syntax highlighting across the project.
 *
 * Imported by both:
 *  - `velite.config.mjs` (build-time `markdown.rehypePlugins`) — the published
 *    post pipeline, and
 *  - `lib/mdx-runtime-render.ts` callers (on-demand draft preview) — so a draft
 *    rendered at request time highlights code blocks identically to the
 *    published render. Keeping one config here prevents the two paths drifting.
 */
import rehypeSlug from 'rehype-slug'
import rehypePrettyCode from 'rehype-pretty-code'
import type { PluggableList } from 'unified'

/** Theme + background options applied to every highlighted code block. */
export const prettyCodeOptions = {
  theme: {
    dark: 'github-dark-dimmed',
    light: 'github-light',
  },
  keepBackground: false,
} as const

/** The rehype plugin list shared by the Velite build and runtime preview. */
/**
 * rehype-slug MUST come first.
 *
 * Velite's `toc: s.toc()` emits anchors (#install, #what-you-get) derived
 * with github-slugger, but nothing in the pipeline was adding matching `id`
 * attributes to the headings — so every rendered heading had id="" and the
 * table of contents linked to targets that did not exist. It looked correct
 * and navigated nowhere, and scroll tracking exited immediately because it
 * found no elements to observe.
 *
 * rehype-slug uses github-slugger too, so the ids it generates match the
 * anchors velite already recorded.
 */
export const veliteRehypePlugins: PluggableList = [
  rehypeSlug,
  [rehypePrettyCode, prettyCodeOptions],
]
