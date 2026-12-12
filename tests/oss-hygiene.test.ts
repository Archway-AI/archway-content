import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DS_THEMES } from '../packages/docs-ui/dist/theme.js'

const ROOT = resolve(import.meta.dirname, '..')

const FORBIDDEN_PATTERNS = [
  /@archway-ai\//,
  /npm\.pkg\.github\.com/i,
  /\/Users\/[a-zA-Z0-9._-]+/,
  /\/home\/[a-zA-Z0-9._-]+/,
  /Projects\/worktrees/i,
  /\b(CLAUDE\.md|AGENTS\.md)\b/,
  /docs\/superpowers|docs\/plans/i,
  /\bds-chrome\.css\b/,
  /\(owner note\)|DEC row \d+/i,
  /\b(ghp_|gho_|github_pat_|sk_live_)[A-Za-z0-9_]+/,
  /BEGIN [A-Z ]*PRIVATE KEY/,
]

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, acc)
    else acc.push(full)
  }
  return acc
}

describe('OSS clean-room hygiene invariants', () => {
  it('contains zero client names, internal tickets, or private scope references across packages', () => {
    const files = walk(resolve(ROOT, 'packages'))
    assert.ok(files.length > 50)
    for (const file of files) {
      const content = readFileSync(file, 'utf8')
      for (const re of FORBIDDEN_PATTERNS) {
        assert.equal(re.test(content), false, `Forbidden pattern ${re} found in ${file}`)
      }
    }
  })

  it('keeps themes/*.css and ds-themes.css aligned 1:1 with DS_THEMES', () => {
    const themeDir = resolve(ROOT, 'packages/docs-ui/styles/themes')
    const themeFiles = readdirSync(themeDir)
      .filter((f) => f.endsWith('.css'))
      .map((f) => f.replace(/\.css$/, ''))
      .sort()
    assert.deepEqual(themeFiles, [...DS_THEMES].sort())

    const combined = readFileSync(resolve(ROOT, 'packages/docs-ui/styles/ds-themes.css'), 'utf8')
    for (const theme of DS_THEMES) {
      assert.ok(
        combined.includes(`[data-ds-theme='${theme}']`),
        `ds-themes.css missing selector for built-in theme "${theme}"`
      )
    }
  })

  it('ships Apache-2.0 LICENSE, NOTICE, and README.md at repo root and in every package', () => {
    const pkgDirs = readdirSync(resolve(ROOT, 'packages'), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
    assert.ok(pkgDirs.length >= 4)

    const required = [
      'LICENSE',
      'NOTICE',
      'README.md',
      ...pkgDirs.flatMap((dir) => [
        `packages/${dir}/LICENSE`,
        `packages/${dir}/NOTICE`,
        `packages/${dir}/README.md`,
      ]),
    ]
    for (const rel of required) {
      assert.equal(existsSync(resolve(ROOT, rel)), true, `missing required legal/doc file: ${rel}`)
    }
  })
})
