'use client'

import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import type { DsTheme } from './theme.js'

interface DsThemeContextValue {
  theme: DsTheme

  setTheme: (theme: DsTheme) => void
  ready: boolean

  canSwitch: boolean

  mode?: 'light' | 'dark'

  hrefFor: (href: string) => string
}

const DsThemeContext = /* @__PURE__ */ createContext<DsThemeContextValue | null>(null)

const identity = (href: string) => href

export function DsThemeProvider({
  children,
  theme: controlledTheme,
  defaultTheme = 'neutral',
  onThemeChange,
  canSwitch = false,
  mode,
  hrefFor: hrefForProp,
}: {
  children: React.ReactNode

  theme?: DsTheme
  defaultTheme?: DsTheme
  onThemeChange?: (theme: DsTheme) => void
  canSwitch?: boolean
  mode?: 'light' | 'dark'

  hrefFor?: (href: string) => string
}) {
  const parent = useContext(DsThemeContext)
  const hrefFor = hrefForProp ?? parent?.hrefFor ?? identity
  const [uncontrolledTheme, setUncontrolledTheme] = useState<DsTheme>(defaultTheme)
  const theme = controlledTheme ?? uncontrolledTheme

  const setTheme = useCallback(
    (next: DsTheme) => {
      if (!canSwitch) return
      if (onThemeChange) onThemeChange(next)
      else setUncontrolledTheme(next)
    },
    [canSwitch, onThemeChange]
  )

  const value = useMemo(
    () => ({ theme, setTheme, ready: true, canSwitch, mode, hrefFor }),
    [theme, setTheme, canSwitch, mode, hrefFor]
  )

  return <DsThemeContext.Provider value={value}>{children}</DsThemeContext.Provider>
}

export function useDsTheme(): DsThemeContextValue {
  const ctx = useContext(DsThemeContext)
  if (!ctx) throw new Error('useDsTheme must be used inside <DsThemeProvider>')
  return ctx
}
