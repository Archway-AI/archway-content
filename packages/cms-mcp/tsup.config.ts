import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts', 'src/cli-main.ts', 'src/mcp-main.ts'],
  outDir: 'dist',
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  splitting: true,
  dts: { entry: ['src/index.ts'] },
  sourcemap: true,
  clean: true,
  external: [/^@archwayai\/cms-core(?:\/.*)?$/, '@archwayai/mdx-blocks'],
})
