import type { ComponentType, SVGProps } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Copy,
  FileText,
  Gift,
  History,
  Info,
  LifeBuoy,
  Lightbulb,
  Mail,
  Menu,
  MessageSquare,
  Moon,
  OctagonAlert,
  Package,
  Palette,
  PenLine,
  Plug,
  Repeat,
  Rss,
  Scale,
  Search,
  Sun,
  TriangleAlert,
  WandSparkles,
  X,
} from 'lucide-react'

function categorySlug(label: string): string {
  return label
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export type LucideGlyph = ComponentType<SVGProps<SVGSVGElement> & { size?: number | string }>

export type DsIconSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl'

export interface DsIconSizeSpec {
  px: number

  stroke: number

  pairsWith: string
}

export const DS_ICON_SIZES: Record<DsIconSize, DsIconSizeSpec> = {
  xs: {
    px: 14,
    stroke: 1.5,
    pairsWith: 'eyebrow 12 · meta 13 · caption 13 — breadcrumb chevrons, meta glyphs',
  },
  sm: {
    px: 16,
    stroke: 1.5,
    pairsWith: 'body 16 · body-sm 14 — inline, buttons, callout head, sidebar leaf',
  },
  md: {
    px: 20,
    stroke: 1.5,
    pairsWith: 'h4 18 · h3 22 — mdx Card, header actions, consumer sidebar group',
  },
  lg: {
    px: 24,
    stroke: 1.5,
    pairsWith: 'h2 28 · card title 16/600 — hub rows and grids',
  },
  xl: {
    px: 32,
    stroke: 1.75,
    pairsWith: 'h1 40 · display — intent tiles only, inside a 48px ground',
  },
}

export type DsIconGroup = 'surface' | 'help-category' | 'agent' | 'status' | 'chrome'

export interface DsIconEntry {
  glyph: LucideGlyph
  group: DsIconGroup

  note: string
}

export const DS_ICON_REGISTRY = {
  docs: { glyph: BookOpen, group: 'surface', note: 'Reference you read; open book.' },
  changelog: { glyph: History, group: 'surface', note: 'Time-ordered releases.' },
  help: { glyph: LifeBuoy, group: 'surface', note: 'Support, not reading.' },
  blog: { glyph: PenLine, group: 'surface', note: 'Authored, not generated.' },
  comparisons: { glyph: Scale, group: 'surface', note: 'X versus Y, weighed.' },
  themes: { glyph: Palette, group: 'surface', note: 'Brand on one contract.' },

  personalisation: {
    glyph: WandSparkles,
    group: 'help-category',
    note: 'The child becomes the hero.',
  },
  'orders-and-delivery': {
    glyph: Package,
    group: 'help-category',
    note: 'A parcel, not a truck: the reader asks "where is my order", not "how do you ship".',
  },
  gifting: { glyph: Gift, group: 'help-category', note: 'Universal.' },
  subscriptions: {
    glyph: Repeat,
    group: 'help-category',
    note: 'Recurring, not a credit card: the card is billing, the loop is the promise.',
  },

  'llms-txt': { glyph: Bot, group: 'agent', note: 'The reader is a model.' },
  'markdown-twin': { glyph: FileText, group: 'agent', note: 'Same page, as source.' },
  search: { glyph: Search, group: 'agent', note: 'Also the ⌘K trigger.' },
  mcp: { glyph: Plug, group: 'agent', note: 'A connector, not a cable.' },

  info: {
    glyph: Info,
    group: 'status',
    note: 'Note and Info share it; the label tells them apart.',
  },
  tip: { glyph: Lightbulb, group: 'status', note: 'success tone' },
  success: { glyph: CircleCheck, group: 'status', note: 'success tone' },
  warning: { glyph: TriangleAlert, group: 'status', note: 'warning tone' },
  danger: { glyph: OctagonAlert, group: 'status', note: 'danger tone' },

  external: {
    glyph: ArrowUpRight,
    group: 'chrome',
    note: 'Leaves the site. The ↗ on Mintlify tabs.',
  },
  copy: { glyph: Copy, group: 'chrome', note: 'Copy page / code.' },
  next: {
    glyph: ChevronRight,
    group: 'chrome',
    note: 'Breadcrumb separator, nav disclosure, pager.',
  },
  expand: { glyph: ChevronDown, group: 'chrome', note: 'Accordion, select.' },
  back: { glyph: ArrowLeft, group: 'chrome', note: 'Pager previous.' },
  forward: { glyph: ArrowRight, group: 'chrome', note: 'Pager next, card CTA.' },
  close: { glyph: X, group: 'chrome', note: 'Dismiss.' },
  menu: { glyph: Menu, group: 'chrome', note: 'Mobile nav sheet.' },
  check: { glyph: Check, group: 'chrome', note: 'Selected, copied.' },
  'theme-light': { glyph: Sun, group: 'chrome', note: 'Mode toggle.' },
  'theme-dark': { glyph: Moon, group: 'chrome', note: 'Mode toggle.' },
  feedback: { glyph: MessageSquare, group: 'chrome', note: '"Was this helpful?"' },
  support: { glyph: Mail, group: 'chrome', note: 'Human escalation — the consumer header pill.' },
  rss: { glyph: Rss, group: 'chrome', note: 'Changelog and blog feeds.' },
} as const satisfies Record<string, DsIconEntry>

export type DsIconConcept = keyof typeof DS_ICON_REGISTRY

export const DS_ICON_CONCEPTS = /* @__PURE__ */ Object.keys(DS_ICON_REGISTRY) as DsIconConcept[]

export const DS_ICON_GROUPS: Record<DsIconGroup, string> = {
  surface: 'Content surfaces',
  'help-category': 'Help categories',
  agent: 'Agent-readable',
  status: 'Status (callouts)',
  chrome: 'Chrome affordances',
}

export function isDsIconConcept(name: unknown): name is DsIconConcept {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(DS_ICON_REGISTRY, name)
}

export function resolveDsIconConcept(name: string | undefined | null): LucideGlyph | null {
  if (!name) return null
  const key = name.trim()
  if (isDsIconConcept(key)) return DS_ICON_REGISTRY[key].glyph
  warnUnknownDsIconConcept(name)
  return null
}

export function warnUnknownDsIconConcept(name: string | undefined | null): void {
  if (process.env.NODE_ENV === 'production') return
  console.warn(
    `[ds-icons] "${name}" is not an icon concept. Callers name a concept (e.g. "subscriptions"), not a glyph (e.g. "credit-card"). Registered: ${DS_ICON_CONCEPTS.join(', ')}.`
  )
}

export function helpCategoryIcon(label: string): DsIconConcept | null {
  const slug = categorySlug(label)
  return isDsIconConcept(slug) && DS_ICON_REGISTRY[slug].group === 'help-category' ? slug : null
}
