import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'

const ROOT = resolve(import.meta.dirname, '..')
const QUICKSTART_DIR = resolve(ROOT, 'examples/quickstart')
const CLI_BIN = resolve(ROOT, 'packages/cms-mcp/dist/cli-main.js')

describe('examples/quickstart and MCP Registry metadata', () => {
  it('validates packages/cms-mcp/server.json against MCP Registry 2025-12-11 rules and package.json mcpName', () => {
    const serverJson = JSON.parse(
      readFileSync(resolve(ROOT, 'packages/cms-mcp/server.json'), 'utf8')
    )
    const pkgJson = JSON.parse(
      readFileSync(resolve(ROOT, 'packages/cms-mcp/package.json'), 'utf8')
    )

    assert.equal(
      serverJson.$schema,
      'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json'
    )
    assert.match(serverJson.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/)
    assert.equal(serverJson.name, pkgJson.mcpName)
    assert.equal(serverJson.version, pkgJson.version)
    assert.ok(serverJson.description.length >= 1 && serverJson.description.length <= 100)
    assert.equal(serverJson.repository.source, 'github')
    assert.equal(serverJson.repository.url, 'https://github.com/Archway-AI/archway-content')
    assert.equal(serverJson.repository.subfolder, 'packages/cms-mcp')
    assert.equal(serverJson.packages.length, 1)
    assert.equal(serverJson.packages[0].registryType, 'npm')
    assert.equal(serverJson.packages[0].identifier, pkgJson.name)
    assert.equal(serverJson.packages[0].version, pkgJson.version)
    assert.equal(serverJson.packages[0].transport.type, 'stdio')
    assert.equal(pkgJson.publishConfig.bin['cms-mcp'], './dist/mcp-main.js')
  })

  it('runs archway-cms CLI commands cleanly against examples/quickstart content', () => {
    const commonArgs = [
      '--content-root',
      resolve(QUICKSTART_DIR, 'content'),
      '--types-file',
      resolve(QUICKSTART_DIR, 'content-types.json'),
    ]

    const typesOut = JSON.parse(
      execFileSync(process.execPath, [CLI_BIN, 'types', ...commonArgs], { encoding: 'utf8' })
    )
    assert.deepEqual(
      typesOut.contentTypes.map((t: { name: string }) => t.name),
      ['posts', 'pages', 'docs']
    )

    const navOut = JSON.parse(
      execFileSync(
        process.execPath,
        [CLI_BIN, 'nav', 'docs', ...commonArgs, '--group-by', 'section', '--route-base', '/docs'],
        { encoding: 'utf8' }
      )
    )
    assert.equal(navOut.groups.length, 1)
    assert.equal(navOut.groups[0].label, 'Guides')
    assert.deepEqual(
      navOut.groups[0].items.map((i: { href: string }) => i.href),
      ['/docs/getting-started', '/docs/agent-safety']
    )

    const searchOut = JSON.parse(
      execFileSync(process.execPath, [CLI_BIN, 'search', 'Decision Cards', ...commonArgs], {
        encoding: 'utf8',
      })
    )
    assert.equal(searchOut.indexedCount, 4)
    assert.ok(searchOut.totalMatches >= 1)
    assert.equal(searchOut.groups[0].matches[0].url, '/docs/agent-safety')

    const mcpJson = JSON.parse(readFileSync(resolve(QUICKSTART_DIR, 'mcp.json'), 'utf8'))
    assert.equal(mcpJson.mcpServers['archway-cms'].command, 'npx')
    assert.ok(mcpJson.mcpServers['archway-cms'].args.includes('--content-root'))
    assert.ok(mcpJson.mcpServers['archway-cms'].args.includes('--types-file'))
  })

  it('executes examples/quickstart/demo.mjs end-to-end against built workspace packages', () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'archway-quickstart-'))
    try {
      cpSync(QUICKSTART_DIR, sandbox, { recursive: true })
      const scopeDir = join(sandbox, 'node_modules', '@archwayai')
      mkdirSync(scopeDir, { recursive: true })
      for (const pkgName of ['cms-core', 'mdx-blocks', 'cms-mcp']) {
        const srcPkgDir = resolve(ROOT, 'packages', pkgName)
        const dstPkgDir = join(scopeDir, pkgName)
        mkdirSync(dstPkgDir, { recursive: true })
        const manifest = JSON.parse(readFileSync(join(srcPkgDir, 'package.json'), 'utf8'))
        const publishedManifest = {
          ...manifest,
          ...(manifest.publishConfig?.exports ? { exports: manifest.publishConfig.exports } : {}),
          ...(manifest.publishConfig?.bin ? { bin: manifest.publishConfig.bin } : {}),
        }
        writeFileSync(join(dstPkgDir, 'package.json'), JSON.stringify(publishedManifest, null, 2))
        symlinkSync(join(srcPkgDir, 'dist'), join(dstPkgDir, 'dist'), 'dir')
        if (existsSync(join(srcPkgDir, 'node_modules'))) {
          symlinkSync(join(srcPkgDir, 'node_modules'), join(dstPkgDir, 'node_modules'), 'dir')
        }
      }
      const raw = execFileSync(process.execPath, [join(sandbox, 'demo.mjs')], {
        cwd: sandbox,
        encoding: 'utf8',
      })
      const result = JSON.parse(raw)
      assert.deepEqual(result.collections, ['posts', 'pages', 'docs'])
      assert.equal(result.nextAfterGettingStarted, '/docs/agent-safety')
      assert.ok(result.searchHitsForDecisionCards.includes('/docs/agent-safety'))
      assert.ok(result.llmsLineCount >= 8)
      assert.equal(result.lintOk, true)
      assert.ok(result.mdxBlocksCount >= 3)
      assert.equal(result.mdxValid, true)
    } finally {
      rmSync(sandbox, { recursive: true, force: true })
    }
  })
})
