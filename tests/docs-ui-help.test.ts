import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement as h, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  HelpCategoryGrid,
  HelpHero,
  HelpIntentRow,
  HelpSearchField,
  HelpSection,
  HelpSupport,
} from '../packages/docs-ui/dist/help.js'
import * as root from '../packages/docs-ui/dist/index.js'
import { DsSearchProvider } from '../packages/docs-ui/dist/search-provider.js'

const DIST_DIR = resolve(import.meta.dirname, '../packages/docs-ui/dist')

/** DsSearchProvider enables its triggers only once it has an index loader. */
const withSearch = (child: ReactNode, enabled = true) =>
  h(DsSearchProvider, { loadIndex: enabled ? async () => [] : undefined, children: child })

/** Depth-first search of a rendered (not mounted) element tree by class name. */
function findByClass(node: ReactNode, cls: string): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findByClass(child, cls)
      if (hit) return hit
    }
    return null
  }
  if (!isValidElement<Record<string, unknown>>(node)) return null
  const className = node.props.className
  if (typeof className === 'string' && className.split(' ').includes(cls)) return node
  return findByClass(node.props.children as ReactNode, cls)
}

describe('@archwayai/docs-ui/help', () => {
  it('exports all six components from the ./help subpath and the root barrel', () => {
    for (const [name, component] of Object.entries({
      HelpHero,
      HelpIntentRow,
      HelpCategoryGrid,
      HelpSearchField,
      HelpSection,
      HelpSupport,
    })) {
      assert.equal(typeof component, 'function', `${name} missing from ./help`)
      assert.equal((root as Record<string, unknown>)[name], component, `${name} missing from root`)
    }
    const manifest = JSON.parse(readFileSync(resolve(DIST_DIR, '../package.json'), 'utf8')) as {
      exports: Record<string, unknown>
    }
    assert.deepEqual(manifest.exports['./help'], {
      types: './dist/help.d.ts',
      import: './dist/help.js',
    })
    assert.match(readFileSync(resolve(DIST_DIR, 'help.d.ts'), 'utf8'), /HelpSupport/)
  })

  it('HelpHero renders a labelled band with slots and no brand-specific copy', () => {
    const html = renderToStaticMarkup(
      withSearch(
        h(HelpHero, {
          eyebrow: 'Help center',
          brand: 'Acme',
          title: 'How can we help?',
          dek: 'Answers from the Acme team.',
          meta: [{ label: 'Response time', value: 'Under a day' }],
          watermark: h('svg', { viewBox: '0 0 1 1' }),
          className: 'tenant-hero',
        })
      )
    )
    const labelledBy = html.match(
      /<section class="ds-help-hero tenant-hero" aria-labelledby="([^"]+)"/
    )
    assert.ok(labelledBy, html)
    assert.ok(
      html.includes(`<h1 id="${labelledBy[1]}" class="ds-help-hero__title">How can we help?</h1>`)
    )
    assert.ok(html.includes('<div class="ds-help-hero__ghost" aria-hidden="true"><svg'))
    assert.ok(html.includes('<dt>Response time</dt><dd>Under a day</dd>'))
    assert.ok(
      html.includes('class="ds-help-search"'),
      'default search slot renders HelpSearchField'
    )
    assert.equal(/archway|magic ?story/i.test(html), false)

    const noSearch = renderToStaticMarkup(h(HelpHero, { title: 'Help', search: false }))
    assert.equal(noSearch.includes('ds-help-hero__search'), false)
    assert.equal(noSearch.includes('ds-help-hero__rule'), false)

    const custom = renderToStaticMarkup(
      h(HelpHero, { title: 'Help', search: h('input', { 'aria-label': 'Search docs' }) })
    )
    assert.ok(
      custom.includes('<div class="ds-help-hero__search"><input aria-label="Search docs"/></div>')
    )
  })

  it('HelpSearchField is a dialog trigger wired to DsSearchProvider', () => {
    const html = renderToStaticMarkup(
      withSearch(h(HelpSearchField, { placeholder: 'Search Acme help', className: 'x' }))
    )
    assert.match(html, /^<button type="button" class="ds-help-search x" data-ds-search-trigger=""/)
    assert.ok(html.includes('aria-haspopup="dialog"'))
    assert.ok(html.includes('aria-expanded="false"'))
    assert.ok(html.includes('<span class="ds-help-search__label">Search Acme help</span>'))
    assert.ok(html.includes('<kbd class="ds-help-search__kbd" aria-hidden="true">⌘K</kbd>'))
    assert.ok(html.includes('<span class="ds-sr-only">(Ctrl+K or Cmd+K)</span>'))

    const disabled = renderToStaticMarkup(withSearch(h(HelpSearchField), false))
    assert.ok(disabled.includes('disabled=""'))
    assert.equal(disabled.includes('ds-help-search__kbd'), false)

    assert.throws(() => renderToStaticMarkup(h(HelpSearchField)), /within a DsSearchProvider/)
  })

  it('HelpIntentRow links internally or externally, with optional quotes', () => {
    const html = renderToStaticMarkup(
      h(HelpIntentRow, { label: 'I need to change my plan', href: '/support/plans', quoted: true })
    )
    assert.ok(html.includes('href="/support/plans"'))
    assert.ok(html.includes('class="ds-help-intent ds-unstyled"'))
    assert.ok(
      html.includes('<span class="ds-help-intent__label">“I need to change my plan”</span>')
    )
    assert.ok(html.includes('<span class="ds-help-intent__glyph" aria-hidden="true">'))

    const plain = renderToStaticMarkup(
      h(HelpIntentRow, { label: 'Billing', href: 'https://acme.test/billing', external: true })
    )
    assert.ok(plain.includes('target="_blank" rel="noreferrer"'))
    assert.ok(plain.includes('<span class="ds-help-intent__label">Billing</span>'))
  })

  it('HelpCategoryGrid renders labelled aria-pressed toggles over DsCardGrid', () => {
    const items = [
      { title: 'Billing', description: '12 articles', href: '/kb/billing' },
      { title: 'Account', href: '/kb/account' },
    ]
    const html = renderToStaticMarkup(
      h(HelpCategoryGrid, {
        items,
        columns: 3,
        defaultLayout: 'rows',
        labels: { group: 'Layout', rows: 'Rows' },
      })
    )
    assert.ok(html.includes('<div class="ds-help-toggle" role="group" aria-label="Layout">'))
    assert.ok(html.includes('aria-pressed="false">Grid</button>'))
    assert.ok(html.includes('aria-pressed="true">Rows</button>'))
    assert.ok(html.includes('class="ds-cards ds-help-categories" data-ds-card-layout="rows"'))
    assert.ok(html.includes('href="/kb/billing"'))

    const bare = renderToStaticMarkup(
      h(HelpCategoryGrid, { items, toggle: false, variant: 'hairline', className: 'tenant' })
    )
    assert.equal(bare.includes('ds-help-toggle'), false)
    assert.ok(
      bare.includes('class="ds-cards ds-help-categories tenant" data-ds-card-layout="grid"')
    )
    assert.ok(bare.includes('data-ds-card-columns="2"'))
    assert.ok(bare.includes('data-ds-card-variant="hairline"'))
  })

  it('HelpSection labels itself by its heading only when it has one', () => {
    const html = renderToStaticMarkup(
      h(HelpSection, {
        id: 'categories',
        eyebrow: 'Browse',
        title: 'Get more information',
        headingLevel: 3,
        dek: 'Pick a topic.',
        aside: h('button', { type: 'button' }, 'Toggle'),
        children: h('p', null, 'body'),
      })
    )
    const labelledBy = html.match(
      /<section id="categories" class="ds-help-section" aria-labelledby="([^"]+)"/
    )
    assert.ok(labelledBy, html)
    assert.ok(
      html.includes(
        `<h3 id="${labelledBy[1]}" class="ds-help-section__title">Get more information</h3>`
      )
    )
    assert.ok(html.includes('<p class="ds-help-eyebrow">Browse</p>'))
    assert.ok(html.includes('<p class="ds-help-dek">Pick a topic.</p>'))
    assert.ok(html.includes('<button type="button">Toggle</button></div><p>body</p>'))

    const untitled = renderToStaticMarkup(h(HelpSection, { children: h('p', null, 'body') }))
    assert.equal(untitled, '<section class="ds-help-section"><p>body</p></section>')
  })

  it('HelpSupport escalates through a link, a callback, or both', () => {
    const link = renderToStaticMarkup(
      h(HelpSupport, {
        href: 'mailto:support@acme.test',
        actionLabel: 'Email us',
        lede: 'Still stuck?',
        meta: 'Mon–Fri, 9–5',
        secondary: h('a', { href: '/status' }, 'System status'),
      })
    )
    assert.ok(link.includes('<p class="ds-help-support__lede">Still stuck?</p>'))
    assert.ok(
      link.includes('<a class="ds-help-button" href="mailto:support@acme.test">Email us</a>')
    )
    assert.ok(
      link.includes(
        '<a href="/status">System status</a><span class="ds-help-meta">Mon–Fri, 9–5</span>'
      )
    )
    assert.equal(link.includes('aria-haspopup'), false)

    const external = renderToStaticMarkup(
      h(HelpSupport, { href: 'https://acme.test/contact', external: true })
    )
    assert.ok(external.includes('target="_blank" rel="noreferrer">Contact support</a>'))
    assert.equal(external.includes('ds-help-support__lede'), false)

    const calls: string[] = []
    const button = HelpSupport({
      onEscalate: () => calls.push('button'),
      opensDialog: true,
      actionLabel: 'Chat with us',
    })
    const control = findByClass(button, 'ds-help-button')
    assert.ok(control)
    assert.equal(control.type, 'button')
    assert.equal(control.props.type, 'button')
    assert.equal(control.props['aria-haspopup'], 'dialog')
    ;(control.props.onClick as (e: unknown) => void)({})
    assert.deepEqual(calls, ['button'])
    assert.ok(
      renderToStaticMarkup(button).includes(
        '<button type="button" class="ds-help-button ds-help-button--action" aria-haspopup="dialog">Chat with us</button>'
      )
    )

    let prevented = false
    const enhanced = HelpSupport({
      href: '/contact',
      opensDialog: true,
      onEscalate: (event) => event.preventDefault(),
    })
    const anchor = findByClass(enhanced, 'ds-help-button')
    assert.ok(anchor)
    assert.equal(anchor.type, 'a')
    assert.equal(anchor.props.href, '/contact')
    assert.equal(anchor.props['aria-haspopup'], 'dialog')
    ;(anchor.props.onClick as (e: unknown) => void)({ preventDefault: () => (prevented = true) })
    assert.equal(prevented, true)
  })

  it('styles every help class with --ds-* tokens only', () => {
    const css = readFileSync(resolve(DIST_DIR, 'ds-help.css'), 'utf8')
    assert.ok(
      readFileSync(resolve(DIST_DIR, 'styles.css'), 'utf8').includes("@import './ds-help.css'")
    )
    for (const cls of [
      '.ds-help-eyebrow',
      '.ds-help-dek',
      '.ds-help-meta',
      '.ds-help-section__title',
      'button.ds-help-button--action',
      ".ds-help-toggle__btn[aria-pressed='true']",
      '.ds-help-search:focus-visible',
    ]) {
      assert.ok(css.includes(cls), `ds-help.css missing ${cls}`)
    }
    assert.equal(
      /\bbutton\.ds-help-button(?![-\w])/.test(css),
      false,
      'ds-help.css must not alter existing button.ds-help-button consumers'
    )
    const declarations = css.replace(/\/\*[\s\S]*?\*\//g, '')
    assert.equal(
      /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(declarations),
      false,
      'raw colour in ds-help.css'
    )
    for (const selector of declarations.match(/^[^{}@\s][^{}]*(?=\{)/gm) ?? []) {
      for (const part of selector.split(',')) {
        assert.match(part.trim(), /\.ds-|^(from|to|\d+%)$/, `unscoped selector: ${part.trim()}`)
      }
    }
  })
})
