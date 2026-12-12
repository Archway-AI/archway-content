export type VInline = {
  text: string
  bold?: boolean
  italic?: boolean
  code?: boolean
  href?: string
}

export type VBlock =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; inline: VInline[] }
  | { kind: 'paragraph'; inline: VInline[] }
  | { kind: 'bulletItem' | 'numberedItem'; inline: VInline[] }
  | { kind: 'quote'; inline: VInline[] }
  | { kind: 'code'; language: string; text: string }
  | { kind: 'image'; src: string; alt: string; title?: string; href?: string }
  | { kind: 'divider' }
  | { kind: 'callout'; calloutType: string; title: string; inline: VInline[] }
  | { kind: 'pullquote'; author: string; inline: VInline[] }
  | { kind: 'figure'; src: string; alt: string; caption: string; width: string; height: string }
  | { kind: 'video'; url: string }
  | { kind: 'rawMdx'; text: string }

export interface MdxValidation {
  ok: boolean
  errors?: string[]
}
