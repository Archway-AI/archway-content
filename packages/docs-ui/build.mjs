import { build } from 'esbuild'
import { readdir, mkdir, readFile, writeFile, rename, rm, mkdtemp } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
async function files(dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await files(path)))
    else out.push(path)
  }
  return out
}

/** Watch builds stage complete outputs and replace files atomically; only the
 * explicit initial/release build removes dist. Failed compilation keeps the
 * previous watch output available. */
export async function buildDocs(root, { clean = false, previous = new Set() } = {}) {
  const dist = join(root, 'dist')
  if (clean) await rm(dist, { recursive: true, force: true })
  const entries = (await readdir(join(root, 'src')))
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => join(root, 'src', name))
  const js = await build({
    entryPoints: entries,
    outdir: dist,
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    bundle: false,
    // `neutral`, not esbuild's default `browser`: the browser platform inlines
    // process.env.NODE_ENV as "development" (no minify), which shipped dev-only behaviour to every
    // dist consumer's production build. The consumer's bundler defines NODE_ENV instead.
    // tests/lib/docs-ui-dist-node-env.test.ts pins this.
    platform: 'neutral',
    write: false,
  })
  const types = await mkdtemp(join(tmpdir(), 'docs-ui-types-'))
  const outputs = new Map()
  try {
    execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '--outDir', types], {
      cwd: root,
      stdio: 'inherit',
    })
    for (const file of js.outputFiles) outputs.set(relative(dist, file.path), file.contents)
    for (const file of await files(types)) outputs.set(relative(types, file), await readFile(file))
    for (const file of await files(join(root, 'styles')))
      outputs.set(relative(join(root, 'styles'), file), await readFile(file))
    const names = [...outputs.keys()].sort(
      (a, b) =>
        Number(a === 'index.js' || a === 'index.d.ts' || a === 'styles.css') -
        Number(b === 'index.js' || b === 'index.d.ts' || b === 'styles.css')
    )
    for (const name of names) {
      const target = join(dist, name)
      await mkdir(dirname(target), { recursive: true })
      const pending = target + `.pending-${process.pid}`
      await writeFile(pending, outputs.get(name))
      await rename(pending, target)
    }
    for (const name of previous) if (!outputs.has(name)) await rm(join(dist, name), { force: true })
    return new Set(outputs.keys())
  } finally {
    await rm(types, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await buildDocs(process.cwd(), { clean: true })
