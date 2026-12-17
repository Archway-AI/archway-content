'use client'

import { createContext, useContext, useState, useSyncExternalStore } from 'react'

/**
 * Where a scope's portals mount: its `[data-ds-portal-root]` element, held in a STABLE store.
 *
 * The contexts carry the store, never the element. The element only exists after the portal
 * root's ref attaches, i.e. after the provider has committed. If the context VALUE changed from
 * null to the element at that point, React would propagate the change into every Suspense
 * boundary below that is still dehydrated (a streamed loading.tsx boundary), and a dehydrated
 * boundary that receives a context change cannot hydrate: React discards its server DOM and
 * client-renders it instead. A store keeps the context value identical for the provider's whole
 * life; consumers read the element through useSyncExternalStore, whose server snapshot is null
 * (matching the server render), and only a consumer that has already hydrated re-renders when
 * the element arrives.
 */
export interface DsPortalContainerStore {
  /** The current portal root, or null before the ref attaches and after it detaches. */
  get(): HTMLElement | null
  /**
   * Record the portal root. Call it only from a ref callback or an effect, never during render.
   * A no-op when the element is unchanged, so subscribers are notified only on a real change.
   */
  set(el: HTMLElement | null): void
  subscribe(onChange: () => void): () => void
}

export function createDsPortalContainerStore(): DsPortalContainerStore {
  let current: HTMLElement | null = null
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set: (el) => {
      if (el === current) return
      current = el
      for (const listener of [...listeners]) listener()
    },
    subscribe: (onChange) => {
      listeners.add(onChange)
      return () => {
        listeners.delete(onChange)
      }
    },
  }
}

/** No provider: there is no portal root, so the container is always null. */
const NO_CONTAINER: DsPortalContainerStore = {
  get: () => null,
  set: () => {},
  subscribe: () => () => {},
}

const serverSnapshot = (): HTMLElement | null => null

function isDsPortalContainerStore(value: unknown): value is DsPortalContainerStore {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Partial<Record<keyof DsPortalContainerStore, unknown>>
  return (
    typeof v.get === 'function' && typeof v.set === 'function' && typeof v.subscribe === 'function'
  )
}

function describeValue(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value !== 'object') return typeof value
  const name = (value as { constructor?: { name?: unknown } }).constructor?.name
  return typeof name === 'string' && name !== '' && name !== 'Object' ? name : 'a plain object'
}

/**
 * The context value as a store. A host still on the pre-0.3.0 API provides the ELEMENT (or null)
 * straight into the context; in development that throws with the migration, instead of failing
 * later as an opaque `store.subscribe is not a function`. In production a non-store reads as "no
 * portal root" (the same as no provider), so a stale host degrades to portalling onto
 * document.body rather than crashing the page. The dist keeps the `process.env.NODE_ENV` read
 * (build.mjs uses esbuild's `neutral` platform, which does not inline it), so the consumer's own
 * bundler picks the branch: it throws in their development build and degrades in production.
 * tests/lib/docs-ui-dist-node-env.test.ts pins that the read survives into dist.
 */
function asStore(value: unknown): DsPortalContainerStore {
  if (isDsPortalContainerStore(value)) return value
  if (process.env.NODE_ENV !== 'production')
    throw new Error(
      `@archwayai/docs-ui 0.3.0: DsPortalContainerContext and DsScopePortalContext carry a ` +
        `DsPortalContainerStore, not the portal element (got ${describeValue(value)}). ` +
        `Migrate the provider: const [portal, portalRef] = useDsPortalContainerStore(); ` +
        `provide value={portal} and pass ref={portalRef} to the [data-ds-portal-root] element.`
    )
  return NO_CONTAINER
}

function useStoreElement(value: DsPortalContainerStore): HTMLElement | null {
  const store = asStore(value)
  return useSyncExternalStore(store.subscribe, store.get, serverSnapshot)
}

/** The portal root's ref callback: writes the element into the store (null on unmount). */
export type DsPortalRootRef = (el: HTMLElement | null) => void

/**
 * A portal-root store created once for the calling component's lifetime, and the ref callback
 * that writes it. Provide the store through DsPortalContainerContext (and DsScopePortalContext
 * for a DS scope) and pass the ref callback as the portal root's `ref`:
 *
 *   const [portal, portalRef] = useDsPortalContainerStore()
 *   <DsPortalContainerContext.Provider value={portal}>{children}</DsPortalContainerContext.Provider>
 *   <div data-ds-portal-root="" ref={portalRef} />
 */
export function useDsPortalContainerStore(): readonly [DsPortalContainerStore, DsPortalRootRef] {
  const [pair] = useState(() => {
    const store = createDsPortalContainerStore()
    return [store, store.set] as const
  })
  return pair
}

export const DsPortalContainerContext =
  /* @__PURE__ */ createContext<DsPortalContainerStore>(NO_CONTAINER)

/**
 * The element this returns is null on the server and through hydration, and becomes the portal
 * root only once the root's ref has attached. Pass it ONLY to a portal (`container=` on a Radix
 * Portal, or createPortal), never into the props of a subtree that contains a Suspense boundary.
 * The null -> element change is a prop change, and a prop change reaching a Suspense boundary that
 * is still dehydrated (a streamed loading.tsx) makes React discard its server DOM and client-render
 * it: the same defect the store exists to prevent, just moved from context into props. A portal
 * has no server markup to hydrate, so it is the one safe place for the late value.
 */
export function useDsPortalContainer(): HTMLElement | null {
  return useStoreElement(useContext(DsPortalContainerContext))
}

export const DsScopePortalContext =
  /* @__PURE__ */ createContext<DsPortalContainerStore>(NO_CONTAINER)

export function useDsScopePortalContainer(): HTMLElement | null {
  return useStoreElement(useContext(DsScopePortalContext))
}
