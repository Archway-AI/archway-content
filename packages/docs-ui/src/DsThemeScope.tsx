'use client'

import { useEffect, useRef, type ReactNode } from 'react'
import { DsThemeProvider } from './DsThemeProvider.js'
import { DsScopeRoot } from './DsScopeRoot.js'
import {
  assertDsThemeFonts,
  defineDsTheme,
  DS_THEME_FONTS,
  DS_THEME_MODES,
  type DsThemeDefinition,
  isDsTheme,
} from './theme.js'

export function DsThemeScope({
  theme = 'neutral',
  mode,
  availableFonts,
  children,
  className,
}: {
  theme?: string | DsThemeDefinition
  mode?: 'light' | 'dark'
  availableFonts: readonly string[]
  children: ReactNode
  className?: string
}) {
  if (typeof theme === 'string' && !isDsTheme(theme))
    throw new Error(`Unknown built-in docs theme: ${theme}`)
  const definition =
    typeof theme === 'string'
      ? defineDsTheme({
          name: theme,
          schemaVersion: 1,
          modes: DS_THEME_MODES[theme] ?? ['light', 'dark'],
          fonts: DS_THEME_FONTS[theme] ?? [],
        })
      : defineDsTheme(theme)
  assertDsThemeFonts(definition, availableFonts)
  const resolvedMode = mode ?? definition.modes[0]
  if (!definition.modes.includes(resolvedMode))
    throw new Error(`Docs theme ${definition.name} does not support mode ${resolvedMode}`)
  const scopeRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!scopeRef.current) return
    const style = getComputedStyle(scopeRef.current)
    const missing = definition.fonts.filter(
      (font) => !style.getPropertyValue(`--font-${font}`).trim()
    )
    if (missing.length)
      throw new Error(
        `Docs theme ${definition.name} missing font CSS variables: ${missing.join(', ')}`
      )
  }, [definition])
  return (
    <DsThemeProvider theme={definition.name} mode={resolvedMode}>
      <DsScopeRoot className={className} scopeRef={scopeRef}>
        {children}
      </DsScopeRoot>
    </DsThemeProvider>
  )
}
