import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig } from 'tsup'

// rollup-plugin-dts (tsup's `dts` step) does NOT expand globs the way esbuild
// expands the JS `entry`, so the declaration entry list is materialized here.
function collectTs(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) collectTs(p, acc)
    // NOT `.d.ts`: a hand-written declaration is not a build entry. Left in,
    // tsup compiled `content-schema.d.ts` AS SOURCE and emitted
    // `content-schema.d.js` + `content-schema.d.d.ts` into the published
    // tarball — artifacts that mean nothing and that no export maps to.
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) acc.push(p)
  }
  return acc
}
const dtsEntry = ['src/index.ts', 'src/types/content.ts', ...collectTs('src/lib')]

/**
 * Builds the publishable `dist/` artifact for `@archwayai/cms-core`.
 *
 * The MONOREPO consumes `./src` directly (TypeScript — raw-Node type stripping
 * for `node --test`, Next `transpilePackages` for the app, `bundler` module
 * resolution for `tsc`). This build exists for the PUBLISHED tarball only:
 * `publishConfig.exports` re-points every subpath at the compiled `dist/`.
 *
 * `bundle: true` + `splitting: true` lets esbuild resolve the `.ts`-extension
 * relative imports and rewrite them to the emitted `.js`, while sharing common
 * chunks across the many entry points. Runtime deps stay external (declared in
 * `dependencies`) so the tarball ships source-of-truth versions, not a vendored
 * copy. The entry list mirrors the `exports` subpaths so each importable module
 * has a matching `dist/` file.
 */
export default defineConfig({
  entry: [
    'src/index.ts',
    'src/types/content.ts',
    'src/lib/**/*.ts',
    '!src/lib/**/*.d.ts',
    'src/lib/**/*.mjs',
  ],
  outDir: 'dist',
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  splitting: true,
  // Emit JS for every entry (incl. the `.mjs` schema builder), but generate `.d.ts`
  // only for the TypeScript entries. `content-schema.mjs` returns Velite's deeply
  // inferred Zod schema type, which TS cannot serialize into a declaration without
  // leaking Velite's private internals (TS9006/TS4094). So `./schema` ships the
  // HAND-WRITTEN `src/lib/content-schema.d.ts` instead, copied after tsup by the
  // package's `build`/`prepublishOnly` scripts (tsup's dts step runs after
  // `onSuccess`, so a copy there was lost). Without it
  // a TypeScript consumer got an untyped module, and the corrected `isodate`
  // type (#178) never reached anyone who installs the package.
  dts: { entry: dtsEntry },

  sourcemap: true,
  clean: true,
  // Runtime + type-only deps stay external; the package.json declares them.
  external: [
    '@mdx-js/mdx',
    '@vercel/blob',
    '@vercel/oidc',
    'mdast',
    'mdast-util-mdx-jsx',
    'rehype-pretty-code',
    'rehype-slug',
    'remark-gfm',
    'remark-mdx',
    'remark-parse',
    'unified',
    'velite',
    'yaml',
  ],
})
