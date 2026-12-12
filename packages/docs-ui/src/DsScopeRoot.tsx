'use client'

import type { CSSProperties, ReactNode, Ref } from 'react'
import { useDsTheme } from './DsThemeProvider.js'
import {
  DsPortalContainerContext,
  DsScopePortalContext,
  useDsPortalContainerStore,
} from './DsPortalContainer.js'

/**
 * The whole `data-ds-*` namespace is docs-ui's: its scope and portal markers AND its live styling
 * hooks (e.g. `data-ds-overflow`, `data-ds-scroll-anchor`), so a caller can set none of them
 * Denying all data-ds-* and standard HTML attrs prevents styling hook leaks.
 */
const RESERVED_PREFIX = /^data-ds(?:[-._:]|$)/
/**
 * Lower-case HTML data attribute names: letters, digits, `-`, `_`, `.`, `:`.
 * Uppercase is invalid in a data attribute name (and would mismatch on hydrate); whitespace, quotes,
 * `=`, `>`, `/` and the like are never a safe attribute name.
 */
const DATA_ATTR = /^data-[a-z0-9._:-]+$/

/** Attributes stamped on the portal root: `data-*` only, never docs-ui's `data-ds-*`. */
export type DsPortalRootAttributes = Readonly<Record<`data-${string}`, string>>

/**
 * @internal Exported for docs-ui's own tests; not part of the supported API. The attributes
 * DsScopeRoot stamps on its portal root (gap 3, dossier-shell §14.6): valid lower-case `data-*`
 * names with string values, never a `data-ds-*` one.
 */
export function portalScopeAttributes(
  scope: DsPortalRootAttributes | undefined
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(scope ?? {}))
    if (DATA_ATTR.test(name) && !RESERVED_PREFIX.test(name) && typeof value === 'string')
      out[name] = value
  return out
}

export function DsScopeRoot({
  className,
  surface,
  style,
  children,
  scopeRef,
  portalScope,
}: {
  className?: string
  surface?: string
  /** Inline style for the surface element itself (a host's scoped custom properties). */
  style?: CSSProperties
  children: ReactNode
  scopeRef?: Ref<HTMLDivElement>
  /**
   * Attributes for the PORTAL root (gap 3): a unit whose menus, tooltips and sheets portal out of
   * its own root gives them the same scope, e.g. `{ 'data-archway-shell': '' }`. data-* only.
   */
  portalScope?: DsPortalRootAttributes
}) {
  const { theme, mode } = useDsTheme()
  // A stable store, not state: the context value must not change during hydration
  // (DsPortalContainer.tsx explains why).
  const [portal, portalRef] = useDsPortalContainerStore()

  return (
    <>
      <span
        data-ds-scroll-anchor=""
        aria-hidden="true"
        style={{
          position: 'absolute',
          width: 1,
          height: 1,
          overflow: 'hidden',
          pointerEvents: 'none',
        }}
      />
      <div
        ref={scopeRef}
        data-ds-root=""
        data-ds-theme={theme}
        data-ds-mode={mode}
        style={{ display: 'contents' }}
      >
        <div className={className} data-ds-surface={surface} style={style}>
          <DsPortalContainerContext.Provider value={portal}>
            <DsScopePortalContext.Provider value={portal}>{children}</DsScopePortalContext.Provider>
          </DsPortalContainerContext.Provider>
        </div>
        <div
          {...portalScopeAttributes(portalScope)}
          data-ds-portal-root=""
          ref={portalRef}
          style={{ display: 'contents' }}
        />
      </div>
    </>
  )
}
