import { isSameOrBeforeToday } from './search.ts'

export type StudioStatus = 'draft' | 'scheduled' | 'published'

export function getStudioStatus(
  input: { draft?: boolean; date?: string },
  now: Date = new Date()
): StudioStatus {
  if (input.draft) return 'draft'
  // The site gate's own rule (a calendar day, on the server's day), so a Studio list never
  // says Published for a post the site still hides, or the reverse.
  if (input.date && !isSameOrBeforeToday(input.date, now)) return 'scheduled'
  return 'published'
}

export const STATUS_LABEL: Record<StudioStatus, string> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  published: 'Published',
}
