import { execFileSync } from 'node:child_process'
import { dirname } from 'node:path'
import { isParseableDate } from './content-types.ts'

/**
 * `lastModified` for page-base documents (docs, kb, pages): the authored
 * `updatedAt` when present, else the date of the last git commit that touched
 * the file, else nothing.
 *
 * Page-base types have no publish `date`, so without this a content-health
 * view has no staleness signal at all. The source is recorded alongside the
 * value so a report can tell an editor's claim from a commit timestamp.
 *
 * Git is consulted only in a FULL clone. In a shallow clone (CI, most deploy
 * builders) every file older than the clone depth reports the boundary
 * commit's date — a confident, wrong answer — so a shallow repo yields `none`
 * rather than that. Build-time only: the runtime projection has no git, and
 * uses `updatedAt` alone.
 */
export type LastModifiedSource = 'frontmatter' | 'git' | 'none'

export interface LastModified {
  lastModified?: string
  lastModifiedSource: LastModifiedSource
}

export type GitDateLookup = (filePath: string) => string | undefined

let shallowByRepo: Map<string, boolean> | undefined

function run(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

/** `YYYY-MM-DD` of the last commit touching `filePath`, or undefined. Never throws. */
export const gitLastModified: GitDateLookup = (filePath) => {
  const cwd = dirname(filePath)
  try {
    shallowByRepo ??= new Map()
    const top = run(['rev-parse', '--show-toplevel'], cwd).trim()
    if (!shallowByRepo.has(top)) {
      shallowByRepo.set(top, run(['rev-parse', '--is-shallow-repository'], cwd).trim() === 'true')
    }
    if (shallowByRepo.get(top)) return undefined
    const out = run(['log', '-1', '--format=%cs', '--', filePath], cwd).trim()
    return /^\d{4}-\d{2}-\d{2}$/.test(out) ? out : undefined
  } catch {
    return undefined
  }
}

export function lastModifiedOf(
  updatedAt: unknown,
  filePath: string | undefined,
  lookup: GitDateLookup = gitLastModified
): LastModified {
  if (typeof updatedAt === 'string' && isParseableDate(updatedAt)) {
    return {
      lastModified: new Date(updatedAt).toISOString().slice(0, 10),
      lastModifiedSource: 'frontmatter',
    }
  }
  const fromGit = filePath ? lookup(filePath) : undefined
  return fromGit
    ? { lastModified: fromGit, lastModifiedSource: 'git' }
    : { lastModifiedSource: 'none' }
}
