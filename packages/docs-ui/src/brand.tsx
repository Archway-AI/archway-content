import type { CSSProperties } from 'react'

/**
 * `@archwayai/docs-ui/brand`: the Archway mark (Refined A) and product letter glyphs, as raw
 * path data plus two small renderers that return an `<svg>` (so either fits the `mark` slot of
 * `DsBrandMark`).
 *
 * Trademark notice (Apache-2.0 §6): the source code is licensed under Apache-2.0; the Archway
 * name, Refined A mark, and product glyphs remain trademarks of Archway AI and are not granted
 * by the Apache-2.0 license.
 *
 * Colour: nothing here names a colour value. The glyph strokes and the mark fill are
 * `currentColor`; the tile reads the host's product accent role and the glyph on it the accent's
 * label role, each with the docs-ui alias as its fallback. A consuming product sets
 * `--ds-product-accent` and `--ds-product-accent-label` in its own theme preset per mode.
 */

/** Every mark and glyph is drawn in a 32 by 32 box. */
export const BRAND_BOX = 32
export const BRAND_VIEW_BOX = `0 0 ${BRAND_BOX} ${BRAND_BOX}`

/** Refined A: one filled path (two sub-paths), even-odd not needed. */
export const ARCHWAY_MARK_PATH = 'M13 4h6l9 24h-6L15 10l-3 8-3-7ZM8 13l6 15H8L4 19Z'

/** Glyph stroke geometry, in the glyph's own 32 box. The glyphs are stroked, never filled. */
export const GLYPH_STROKE_WIDTH = 4.75
export const GLYPH_STROKE_LINEJOIN = 'bevel'
export const GLYPH_STROKE_LINECAP = 'butt'
/** The tile's corner radius, in the 32 box. */
export const GLYPH_TILE_RADIUS = 7.5
/** On a tile the letter is scaled to 66% of the box ... */
export const GLYPH_TILE_SCALE = 0.66
/** ... and centred: (32 - 32 * 0.66) / 2 = 5.44 on each axis (rounded, so the transform
 *  attribute carries no float noise). */
export const GLYPH_TILE_OFFSET =
  Math.round(((BRAND_BOX - BRAND_BOX * GLYPH_TILE_SCALE) / 2) * 1000) / 1000
/** At this rendered size (px) and below a glyph uses its `small` path. */
export const GLYPH_SMALL_MAX_PX = 20

export const PRODUCT_GLYPH_LETTERS = ['S', 'B', 'C', 'M', 'P', 'D'] as const
export type ProductGlyphLetter = (typeof PRODUCT_GLYPH_LETTERS)[number]
export type ProductGlyphVariant = 'detail' | 'small'
/** `auto` picks the variant from `size` (productGlyphVariant); `detail` or `small` forces it. */
export type ProductGlyphVariantChoice = 'auto' | ProductGlyphVariant

/** Path data per letter. The `small` path (20px and below) is identical to `detail` for S and C;
 *  for B, P and D it closes the bowl back to the stem at x=7; for M it uses tighter shoulders. */
export const PRODUCT_GLYPH_PATHS: Readonly<
  Record<ProductGlyphLetter, Readonly<Record<ProductGlyphVariant, string>>>
> = {
  S: { detail: 'M25 6H11L6 11v3l5 4h9l6 5-5 5H6', small: 'M25 6H11L6 11v3l5 4h9l6 5-5 5H6' },
  B: {
    detail: 'M7 28V4h12l6 4v4l-5 4H7 M7 16h14l5 5v3l-5 4H11',
    small: 'M7 28V4h12l6 4v4l-5 4H7 M7 16h14l5 5v3l-5 4H7',
  },
  C: { detail: 'M25 7H13l-7 6v9l7 6h12', small: 'M25 7H13l-7 6v9l7 6h12' },
  M: { detail: 'M6 28V7l3-3 5.5 10h3l5.5-10 3 3v21', small: 'M6 28V6l2-2 6.5 12h3l6.5-12 2 2v22' },
  P: { detail: 'M7 28V4h13l6 6v5l-7 5H11', small: 'M7 28V4h13l6 6v5l-7 5H7' },
  D: { detail: 'M7 28V4h11l8 8v9l-7 7H11', small: 'M7 28V4h11l8 8v9l-7 7H7' },
}

/** The tile's default fill and the default colour of the glyph drawn on it. */
export const PRODUCT_TILE_FILL = 'var(--ds-product-accent, var(--ds-accent))'
export const PRODUCT_TILE_LABEL = 'var(--ds-product-accent-label, var(--ds-cta-label))'

/** Which path a glyph rendered at `size` px uses. */
export function productGlyphVariant(size: number): ProductGlyphVariant {
  return size <= GLYPH_SMALL_MAX_PX ? 'small' : 'detail'
}

/** `title` names the image; without one the svg is decorative (`aria-hidden`), which is right in
 *  the `mark` slot of `DsBrandMark`, where the product name is already written beside it. */
function a11y(title: string | undefined) {
  return title
    ? ({ role: 'img', 'aria-label': title } as const)
    : ({ 'aria-hidden': true, focusable: 'false' } as const)
}

export interface ArchwayMarkProps {
  /** Rendered width and height in px. Default 32. */
  size?: number
  /** Accessible name. Omit when the mark is decorative (the default). */
  title?: string
  className?: string
  style?: CSSProperties
}

/** The Archway mark, filled with `currentColor`. */
export function ArchwayMark({ size = BRAND_BOX, title, className, style }: ArchwayMarkProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={BRAND_VIEW_BOX}
      width={size}
      height={size}
      className={className}
      style={style}
      data-ds-brand-mark="archway"
      {...a11y(title)}
    >
      {title ? <title>{title}</title> : null}
      <path d={ARCHWAY_MARK_PATH} fill="currentColor" />
    </svg>
  )
}

export interface ProductGlyphProps {
  letter: ProductGlyphLetter
  /** Rendered width and height in px. Default 32. At 20 and below the `small` path is used. */
  size?: number
  /** Draw the rounded tile behind the letter (default). `false` draws the bare letter at full box
   *  size in `currentColor`. */
  tile?: boolean
  /** Which path to draw. `auto` (default) follows `size`. Pass `small` or `detail` when CSS, not
   *  `size`, decides the rendered size: in the `mark` slot of `DsBrandMark` the svg is drawn at 60%
   *  of the tile (12px at `sm`, 19.2px at `md`, 28.8px at `lg`), whatever `size` says. */
  variant?: ProductGlyphVariantChoice
  /** Accessible name. Omit when the glyph is decorative (the default). */
  title?: string
  className?: string
  style?: CSSProperties
}

/** A product letter glyph: stroked, never filled, on the product accent tile by default. */
export function ProductGlyph({
  letter,
  size = BRAND_BOX,
  tile = true,
  variant: choice = 'auto',
  title,
  className,
  style,
}: ProductGlyphProps) {
  // An own key only: a plain index would let 'constructor', 'toString' or '__proto__' through.
  if (!Object.hasOwn(PRODUCT_GLYPH_PATHS, letter))
    throw new Error(`ProductGlyph: unknown letter "${String(letter)}"`)
  const paths = PRODUCT_GLYPH_PATHS[letter]
  const variant = choice === 'auto' ? productGlyphVariant(size) : choice
  if (variant !== 'detail' && variant !== 'small')
    throw new Error(`ProductGlyph: unknown variant "${String(choice)}"`)
  const glyph = (
    <path
      d={paths[variant]}
      fill="none"
      stroke="currentColor"
      strokeWidth={GLYPH_STROKE_WIDTH}
      strokeLinejoin={GLYPH_STROKE_LINEJOIN}
      strokeLinecap={GLYPH_STROKE_LINECAP}
    />
  )
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={BRAND_VIEW_BOX}
      width={size}
      height={size}
      className={className}
      style={tile ? { color: PRODUCT_TILE_LABEL, ...style } : style}
      data-ds-brand-glyph={letter}
      data-ds-brand-variant={variant}
      {...a11y(title)}
    >
      {title ? <title>{title}</title> : null}
      {tile ? (
        <>
          <rect
            width={BRAND_BOX}
            height={BRAND_BOX}
            rx={GLYPH_TILE_RADIUS}
            style={{ fill: PRODUCT_TILE_FILL }}
          />
          <g
            transform={`translate(${GLYPH_TILE_OFFSET} ${GLYPH_TILE_OFFSET}) scale(${GLYPH_TILE_SCALE})`}
          >
            {glyph}
          </g>
        </>
      ) : (
        glyph
      )}
    </svg>
  )
}
