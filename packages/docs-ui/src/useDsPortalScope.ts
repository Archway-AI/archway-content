'use client'

import { useDsScopePortalContainer } from './DsPortalContainer.js'

export type DsPortalContainerTarget = Element | DocumentFragment | null | undefined

export interface DsPortalScope {
  container: DsPortalContainerTarget
}

export function useDsPortalScope(explicitContainer: DsPortalContainerTarget): DsPortalScope {
  const scopedContainer = useDsScopePortalContainer()
  return { container: explicitContainer ?? scopedContainer ?? undefined }
}
