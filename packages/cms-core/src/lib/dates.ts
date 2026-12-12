import { isParseableDate } from './content-types.ts'

/**
 * `dateModified` — `max(updatedAt ?? date, date)` as `YYYY-MM-DD` — shared by
 * the Velite transform and the draft preview so the rule has one owner.
 *
 * It must not throw on a value that is not a date. Without `--strict`, Velite
 * records the bad field as an issue and still hands it to the transform, and
 * `new Date(NaN).toISOString()` aborted the whole build naming no file. An
 * unparseable value is skipped instead; with nothing valid, the raw `date`
 * comes back for the schema to report.
 */
export function dateModifiedOf(date: string, updatedAt?: string): string {
  const valid = [date, updatedAt].filter(isParseableDate).map((v) => Date.parse(v))
  if (valid.length === 0) return date || updatedAt || ''
  return new Date(Math.max(...valid)).toISOString().slice(0, 10)
}
