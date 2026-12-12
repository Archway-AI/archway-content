/**
 * Runtime MDX compilation for on-demand draft preview.
 *
 * Compiles raw MDX (e.g. a draft fetched from the content branch at request
 * time) to the SAME `code` string shape that Velite emits at build time, so the
 * existing `MDXContent` client component (`new Function(code)(jsxRuntime)`) can
 * render it with the project's component registry — no separate render path.
 *
 * Uses `@mdx-js/mdx` `compile` (pure remark/rehype), NOT `mdx-bundler`/esbuild,
 * so there is no native binary to resolve at runtime in serverless deployments.
 * Validated end-to-end (compile → execute → render).
 */
import { compile } from '@mdx-js/mdx'
import remarkGfm from 'remark-gfm'

export interface CompileMdxOptions {
  /** Extra remark plugins appended after remark-gfm (e.g. to match Velite fidelity). */
  remarkPlugins?: import('unified').PluggableList
  /**
   * Rehype plugins applied to the compiled hast (e.g. `veliteRehypePlugins` from
   * `lib/mdx-pretty-code.ts` for code-block syntax-highlighting parity with the
   * published Velite pipeline).
   */
  rehypePlugins?: import('unified').PluggableList
}

/**
 * Compile MDX source to function-body `code` runnable via
 * `new Function(code)({ ...reactJsxRuntime })` → `{ default: Component }`,
 * identical to how `MDXContent` runs Velite's compiled output.
 */
export async function compileMdxToCode(
  source: string,
  options?: CompileMdxOptions
): Promise<string> {
  const compiled = await compile(source, {
    outputFormat: 'function-body',
    development: false,
    remarkPlugins: [remarkGfm, ...(options?.remarkPlugins ?? [])],
    rehypePlugins: [...(options?.rehypePlugins ?? [])],
  })
  return String(compiled)
}
