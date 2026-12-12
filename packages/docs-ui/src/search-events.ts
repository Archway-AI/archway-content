export const DS_SEARCH_EVENT = 'ds:search'
export const DS_SEARCH_CLICK_EVENT = 'ds:search-click'

export interface DsSearchEventDetail {
  searchId: string
  query: string
  resultCount: number
}

export interface DsSearchClickEventDetail {
  searchId: string
  query: string

  url: string
  contentId?: string

  position: number
}

export function newSignalId(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
  return `${prefix}_${random}`.slice(0, 64)
}

export type DsSearchSignal =
  | { type: typeof DS_SEARCH_EVENT; detail: DsSearchEventDetail }
  | { type: typeof DS_SEARCH_CLICK_EVENT; detail: DsSearchClickEventDetail }
export type DsSearchSignalHandler = (signal: DsSearchSignal) => void
