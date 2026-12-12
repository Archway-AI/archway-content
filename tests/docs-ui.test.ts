import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  DS_THEMES,
  DS_THEME_FONTS,
  DS_THEME_LABELS,
  DS_THEME_MODES,
  assertDsThemeFonts,
  defineDsTheme,
  isDsTheme,
} from '../packages/docs-ui/dist/theme.js'
import {
  ARCHWAY_MARK_PATH,
  BRAND_BOX,
  PRODUCT_GLYPH_LETTERS,
  productGlyphVariant,
} from '../packages/docs-ui/dist/brand.js'
import {
  dsDataTableConfirmCopy,
  dsDataTablePageRange,
  dsDataTableReduce,
} from '../packages/docs-ui/dist/dsDataTableModel.js'

const DIST_DIR = resolve(import.meta.dirname, '../packages/docs-ui/dist')

describe('@archwayai/docs-ui', () => {
  it('ships exactly the 8 sanitized public built-in themes and validates custom themes', () => {
    assert.deepEqual(
      [...DS_THEMES],
      ['neutral', 'archway', 'paper', 'ink', 'mono', 'plat', 'press', 'console']
    )
    assert.equal(isDsTheme('mono'), true)
    assert.equal(DS_THEME_LABELS.mono, 'Mono')
    assert.deepEqual(DS_THEME_MODES.mono, ['light', 'dark'])
    assert.deepEqual(DS_THEME_FONTS.mono, ['geist-sans', 'geist-mono'])

    // Unknown or unregistered theme names are rejected by built-in type guards
    assert.equal(isDsTheme('unknown-brand'), false)
    assert.equal(isDsTheme('custom-theme'), false)
    assert.equal(isDsTheme(''), false)

    const custom = defineDsTheme({
      name: 'acme',
      modes: ['light', 'dark'],
      fonts: ['geist-sans', 'geist-mono'],
      schemaVersion: 1,
    })
    assert.equal(custom.name, 'acme')
    assert.doesNotThrow(() => assertDsThemeFonts(custom, ['geist-sans', 'geist-mono']))
    assert.throws(() => assertDsThemeFonts(custom, ['geist-sans']), /requires font variables/)
  })

  it('exports brand geometry and variant helper cleanly', () => {
    assert.equal(BRAND_BOX, 32)
    assert.ok(ARCHWAY_MARK_PATH.startsWith('M13 4'))
    assert.deepEqual([...PRODUCT_GLYPH_LETTERS], ['S', 'B', 'C', 'M', 'P', 'D'])
    assert.equal(productGlyphVariant(16), 'small')
    assert.equal(productGlyphVariant(24), 'detail')
  })

  it('drives pure DsDataTable state transitions, page ranges, and confirmation copy', () => {
    const initial = {
      sorting: [],
      search: '',
      filters: {},
      pageIndex: 0,
      selection: { row1: true },
      selectionCleared: false,
    }
    const searched = dsDataTableReduce(initial, { type: 'search', search: 'archway' }, { server: true })
    assert.equal(searched.state.search, 'archway')
    assert.equal(searched.state.selectionCleared, true)
    assert.equal(searched.effects[0]?.type, 'query')

    assert.equal(
      dsDataTablePageRange({ pageIndex: 0, pageSize: 20, rowsOnPage: 20, totalRows: 45 }).visible,
      '1–20 of 45'
    )
    assert.equal(
      dsDataTablePageRange({ pageIndex: 0, pageSize: 20, rowsOnPage: 0, totalRows: 0 }).visible,
      'No rows'
    )

    const copy = dsDataTableConfirmCopy('Remove', { noun: { one: 'member', other: 'members' } }, 2)
    assert.equal(copy.title, 'Remove 2 members?')
    assert.ok(copy.description.includes("You can't undo this."))
  })

  it('keeps icons.js free of @archwayai/cms-core runtime imports and preserves NODE_ENV in dist', () => {
    const iconsJs = readFileSync(resolve(DIST_DIR, 'icons.js'), 'utf8')
    assert.equal(iconsJs.includes('cms-core'), false)

    const dsIconJs = readFileSync(resolve(DIST_DIR, 'DsIcon.js'), 'utf8')
    assert.ok(
      dsIconJs.includes('process.env.NODE_ENV'),
      'DsIcon.js must leave process.env.NODE_ENV for the consumer bundler (esbuild platform: neutral)'
    )
    assert.equal(dsIconJs.includes('"development" === "development"'), false)
  })

  it('ships only the exact 8 built-in theme stylesheets and omits unexported app-shell artifacts', () => {
    for (const forbidden of [
      'DsAppShell.js',
      'DsShellMenus.js',
      'chrome.js',
      'chromeModel.js',
      'chromeTypes.js',
      'ds-chrome.css',
    ]) {
      assert.equal(existsSync(resolve(DIST_DIR, forbidden)), false, `unexpected dist file: ${forbidden}`)
    }
    const shippedThemes = readdirSync(resolve(DIST_DIR, 'themes'))
      .filter((file) => file.endsWith('.css'))
      .sort()
    assert.deepEqual(shippedThemes, [
      'archway.css',
      'console.css',
      'ink.css',
      'mono.css',
      'neutral.css',
      'paper.css',
      'plat.css',
      'press.css',
    ])
  })
})
