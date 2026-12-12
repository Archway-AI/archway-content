import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts'],
  outDir: 'dist',
  format: ['esm'],
  target: 'node22',
  platform: 'neutral',
  splitting: false,
  dts: true,
  sourcemap: true,
  clean: true,
  external: [
    'mdast',
    'mdast-util-gfm',
    'mdast-util-mdx',
    'mdast-util-mdx-jsx',
    'mdast-util-to-markdown',
    'remark-gfm',
    'remark-mdx',
    'remark-parse',
    'unified',
  ],
})
