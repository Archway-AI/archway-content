'use client'

import type { ComponentType } from 'react'
import type { DsSearchDialogBody } from './DsSearchDialogBody.js'

export type SearchBodyComponent = ComponentType<Parameters<typeof DsSearchDialogBody>[0]>

export type SearchBodyLoaderState =
  | { status: 'idle'; Component: null }
  | { status: 'loading'; Component: null }
  | { status: 'ready'; Component: SearchBodyComponent }
  | { status: 'error'; Component: null }

const IDLE_STATE: SearchBodyLoaderState = { status: 'idle', Component: null }
let bodyState: SearchBodyLoaderState = IDLE_STATE
let bodyPromise: Promise<SearchBodyLoaderState> | null = null
const listeners = /* @__PURE__ */ new Set<() => void>()

function emit(): void {
  for (const listener of [...listeners]) listener()
}

export function ensureSearchDialogBodyLoaded({
  retry = false,
}: { retry?: boolean } = {}): Promise<SearchBodyLoaderState> {
  if (bodyState.status === 'ready') {
    return Promise.resolve(bodyState)
  }
  if (bodyPromise) {
    return bodyPromise
  }
  if (bodyState.status === 'error' && !retry) {
    return Promise.resolve(bodyState)
  }
  bodyState = { status: 'loading', Component: null }
  emit()
  bodyPromise = import('./DsSearchDialogBody.js')
    .then((mod) => {
      bodyState = { status: 'ready', Component: mod.DsSearchDialogBody }
      return bodyState
    })
    .catch(() => {
      bodyState = { status: 'error', Component: null }
      return bodyState
    })
    .finally(() => {
      bodyPromise = null
      emit()
    })
  return bodyPromise
}

export function subscribeSearchDialogBody(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getSearchDialogBodySnapshot(): SearchBodyLoaderState {
  return bodyState
}

export function getServerSearchDialogBodySnapshot(): SearchBodyLoaderState {
  return IDLE_STATE
}
