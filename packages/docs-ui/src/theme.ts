export const DS_THEMES = [
  'neutral',
  'archway',
  'paper',
  'ink',
  'mono',
  'plat',
  'press',
  'console',
] as const
export type DsTheme = string
export type DsBuiltinTheme = (typeof DS_THEMES)[number]

export const DS_THEME_MODES: Record<DsBuiltinTheme, readonly ('light' | 'dark')[]> = {
  neutral: ['light', 'dark'],
  archway: ['light', 'dark'],
  paper: ['light'],
  ink: ['dark'],
  mono: ['light', 'dark'],
  plat: ['light'],
  press: ['dark'],
  console: ['light', 'dark'],
}

export const DS_THEME_LABELS: Record<DsBuiltinTheme, string> = {
  neutral: 'Neutral',
  archway: 'Archway',
  paper: 'Paper',
  ink: 'Ink',
  mono: 'Mono',
  plat: 'Plat',
  press: 'Press',
  console: 'Console',
}

export function isDsTheme(value: unknown): value is DsBuiltinTheme {
  return typeof value === 'string' && (DS_THEMES as readonly string[]).includes(value)
}

export const DS_THEME_FONTS: Record<DsBuiltinTheme, readonly string[]> = {
  neutral: ['geist-sans', 'geist-mono'],
  archway: ['instrument-serif', 'instrument-sans', 'geist-mono'],
  paper: ['instrument-sans', 'geist-mono'],
  ink: ['instrument-sans', 'geist-mono'],
  mono: ['geist-sans', 'geist-mono'],
  plat: ['instrument-serif', 'geist-sans', 'geist-mono'],
  press: ['geist-sans', 'geist-mono'],
  console: ['geist-sans', 'geist-mono'],
}

export interface DsThemeDefinition {
  name: string
  modes: readonly ('light' | 'dark')[]
  fonts: readonly string[]
  schemaVersion: 1
}

export function defineDsTheme(definition: DsThemeDefinition): DsThemeDefinition {
  if (definition.schemaVersion !== 1) throw new Error('Unsupported docs theme schemaVersion')
  if (!/^[a-z][a-z0-9-]*$/.test(definition.name)) throw new Error('Invalid docs theme name')
  if (
    !definition.modes.length ||
    definition.modes.some((mode) => mode !== 'light' && mode !== 'dark')
  )
    throw new Error('Docs theme needs a supported mode')
  return Object.freeze({
    ...definition,
    modes: Object.freeze([...definition.modes]),
    fonts: Object.freeze([...definition.fonts]),
  })
}

export function assertDsThemeFonts(theme: DsThemeDefinition, available: readonly string[]): void {
  const missing = theme.fonts.filter((font) => !available.includes(font))
  if (missing.length)
    throw new Error(`Docs theme ${theme.name} requires font variables: ${missing.join(', ')}`)
}
