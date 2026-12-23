// Zero-third-party-dependency Agent-Native CLI for Archway Content (`archway-cms`),
// sharing the exact tool registry, validation, Estate Config-as-Code v1 engine,
// agent pack verifier, and two-key Decision Card write gates with the MCP server.
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { parseArgs } from 'node:util'
import {
  BUILTIN_CONTENT_TYPES,
  validateContentTypes,
  type ContentTypeDescriptor,
  type ResolvedContentType,
} from '@archwayai/cms-core/content-types'
import type { GitHubContentWriterConfig } from '@archwayai/cms-core/content-writer'
import { auditContentPermissions, verifyContentAgentPack } from './agent-pack.ts'
import {
  CONTENT_CONFIG_SCHEMA_ID,
  CONTENT_CONFIG_SCHEMA_VERSION,
  ContentConfigError,
  canonicalizeJsonValue,
  getContentConfigJsonSchema,
  hasControlChar,
  hasLoneSurrogate,
  scanStringForRawSecrets,
} from './config-v1.ts'
import { CmsMcpServer, MCP_SERVER_NAME, MCP_SERVER_VERSION } from './mcp-server.ts'
import {
  createCmsTools,
  isToolResultFailure,
  resolveGitHubConfigFromEnv,
  type CmsToolContext,
} from './tools.ts'

export const CLI_ENVELOPE_SCHEMA_VERSION = '1' as const

export const CLI_EXIT_CODES = {
  OK: 0,
  ERROR: 1,
  DRIFT: 2,
  USAGE: 2,
  AUTH: 3,
  NOT_FOUND: 4,
  CONFLICT: 5,
  INTERNAL: 10,
} as const

export type CliExitCode = (typeof CLI_EXIT_CODES)[keyof typeof CLI_EXIT_CODES]

export interface CliIo {
  stdin: Readable
  stdout: Writable
  stderr: Writable
  env: Record<string, string | undefined>
  cwd?: string
  fetchImpl?: typeof fetch
  now?: () => Date
}

export interface CliErrorEnvelope {
  readonly schema_version: typeof CLI_ENVELOPE_SCHEMA_VERSION
  readonly error: {
    readonly code: string
    readonly message: string
    readonly retryable: boolean
    readonly request_id: string | null
    readonly details?: unknown
  }
}

export interface CliVersionEnvelope {
  readonly schema_version: typeof CLI_ENVELOPE_SCHEMA_VERSION
  readonly version: string
  readonly package: string
  readonly config_schema: typeof CONTENT_CONFIG_SCHEMA_ID
  readonly config_schema_version: typeof CONTENT_CONFIG_SCHEMA_VERSION
}

export interface CliInvocationLogEntry {
  readonly schema_version: typeof CLI_ENVELOPE_SCHEMA_VERSION
  readonly invocation_id: string
  readonly tool_call_id: string | null
  readonly command: string
  readonly ok: boolean
  readonly exit_code: number
  readonly duration_ms: number
  readonly dry_run: boolean
  readonly mutated: boolean
  readonly recorded_at: string
}

export interface WriteCliInvocationLogResult {
  readonly written: boolean
  readonly target: 'none' | 'stderr' | 'file'
  readonly entry: CliInvocationLogEntry
}

const ALLOWED_CLI_LOG_COMMANDS: ReadonlySet<string> = new Set([
  'version',
  'help',
  'mcp',
  'types',
  'list',
  'get',
  'search',
  'nav',
  'llms',
  'lint',
  'blocks parse',
  'blocks serialize',
  'draft create',
  'draft update',
  'config schema',
  'config export',
  'config validate',
  'config diff',
  'config drift',
  'config apply',
  'permissions audit',
  'pack verify',
])

const HELP = `archway-cms v${MCP_SERVER_VERSION} — Agent-first CLI & MCP server for Archway Content

Usage:
  archway-cms mcp                                              Start MCP JSON-RPC 2.0 stdio server
  archway-cms types                                            List active validated content types
  archway-cms list <collection>                                List documents [--status draft|scheduled|published] [--query Q] [--limit N]
  archway-cms get <collection> <slug>                          Fetch full document by slug (or --content-key KEY)
  archway-cms search <query>                                   Search across collections [--collections a,b] [--include-drafts] [--max-per-group N]
  archway-cms nav <collection>                                 Build two-level docs/help nav [--group-by section] [--route-base /docs] [--group-order first-seen|min-order]
  archway-cms llms                                             Build /llms.txt --site-name NAME --site-description DESC --site-url URL [--collections a,b] [--twin-prefix /md] [--full]
  archway-cms lint                                             Lint MDX draft --title T --description D (--body MDX|--body-file PATH) [--collection posts] [--no-corpus]
  archway-cms blocks parse (--mdx MDX|--file PATH)             Parse MDX into lossless VBlock[] JSON
  archway-cms blocks serialize (--blocks-json JSON|--file PATH) Serialize VBlock[] JSON back to MDX
  archway-cms draft create (--input-file PATH|--input-json JSON) [--confirm]  Propose (or with --confirm + CMS_MCP_ALLOW_WRITES=1, write) a new DRAFT
  archway-cms draft update (--input-file PATH|--input-json JSON) [--confirm]  Propose/update an existing DRAFT by contentKey

  archway-cms config schema                                    Emit Draft 2020-12 JSON Schema for archway.content.config.v1
  archway-cms config export [--root DIR] [--out PATH]          Export effective repository config as canonical archway.content.config.v1 JSON
  archway-cms config validate <file> [--overlay <file>]        Validate config JSON + optional overlay offline (zero side effects)
  archway-cms config diff <file> [--root DIR] [--overlay <file>] [--prune]  Diff repo state against desired config with risk & plan_hash
  archway-cms config drift <file> [--root DIR] [--overlay <file>] [--prune] Exit 0 when in sync, exit 2 when drift detected, exit 1 on error
  archway-cms config apply <file> [--root DIR] [--overlay <file>] [--dry-run] [--confirm] [--plan-hash HASH] [--expected-revision REV] [--idempotency-key KEY] [--prune]
  archway-cms permissions audit <permissions.json> [--mcp <mcp.json>] [--manifest <archway.manifest.json>]
  archway-cms pack verify <dir>                                Verify checksum-pinned agent pack (zero symlinks, permissions, SKILL.md, evals)

Global flags:
  --content-root <dir>    Local content directory (default: env CMS_CONTENT_ROOT or <cwd>/content)
  --root <dir>            Repository root directory for config commands
  --types-file <path>     JSON file of ContentTypeDescriptor[] (default: env CMS_CONTENT_TYPES_FILE)
  --provider <mode>       local | github (default: env CONTENT_WRITER_PROVIDER or local)
  --json                  Emit structured versioned JSON envelopes (including --version --json and errors)
  --compact               Emit single-line compact JSON (formatting only; never drops fields)
  --pretty                Pretty-print JSON output
  --dry-run               Preview only with zero disk writes (invocation log emitted to stderr only)
  --confirm               Confirm a Decision Card write (also requires CMS_MCP_ALLOW_WRITES=1)
  -h, --help              Show this help
  -v, --version           Print version (use --version --json for structured envelope)
`

export function formatCliVersionEnvelope(): CliVersionEnvelope {
  return {
    schema_version: CLI_ENVELOPE_SCHEMA_VERSION,
    version: MCP_SERVER_VERSION,
    package: MCP_SERVER_NAME,
    config_schema: CONTENT_CONFIG_SCHEMA_ID,
    config_schema_version: CONTENT_CONFIG_SCHEMA_VERSION,
  }
}

export function formatCliErrorEnvelope(input: {
  readonly code: string
  readonly message: string
  readonly retryable?: boolean
  readonly request_id?: string | null
  readonly details?: unknown
}): CliErrorEnvelope {
  let safeDetails: unknown = undefined
  if (input.details !== undefined) {
    try {
      safeDetails = canonicalizeJsonValue(input.details)
    } catch {
      safeDetails = undefined
    }
  }
  return {
    schema_version: CLI_ENVELOPE_SCHEMA_VERSION,
    error: {
      code: input.code,
      message: input.message,
      retryable: input.retryable === true,
      request_id: input.request_id ?? null,
      ...(safeDetails !== undefined ? { details: safeDetails } : {}),
    },
  }
}

function sanitizeLogIdentifier(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 256) return null
  if (hasControlChar(trimmed) || hasLoneSurrogate(trimmed)) return null
  if (scanStringForRawSecrets(trimmed) !== null) return null
  return trimmed
}

function sanitizeAllowlistedCommand(command: string): string {
  const normalized = command.trim().replace(/\s+/g, ' ')
  return ALLOWED_CLI_LOG_COMMANDS.has(normalized) ? normalized : 'unknown'
}

function encodeSafeJsonLine(obj: unknown): string {
  return `${JSON.stringify(obj)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')}\n`
}

/**
 * Emits a hardened local CLI invocation log line honoring `ARCHWAY_CLI_LOG_PATH` and
 * `AGENT_TOOL_CALL_ID`. Never logs raw CLI flags, file paths, or secrets.
 * - Allowlisted command names only (unknown commands recorded as `"unknown"`).
 * - Dry-run invocations are emitted strictly to `stderr` with `mutated: false`, never touching `ARCHWAY_CLI_LOG_PATH`.
 * - Live writes open `ARCHWAY_CLI_LOG_PATH` atomically with `O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK` (`0o600`)
 *   and check `fstatSync(fd).isFile()` so symlinks, FIFOs, sockets, and directories are rejected.
 */
export function writeCliInvocationLog(input: {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly command: string
  readonly ok: boolean
  readonly exitCode: number
  readonly durationMs: number
  readonly dryRun: boolean
  readonly mutated: boolean
  readonly stderr?: Pick<Writable, 'write'>
  readonly invocationId?: string
  readonly now?: () => Date
}): WriteCliInvocationLogResult {
  const durationMs =
    typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
      ? Math.max(0, Math.round(input.durationMs))
      : 0
  const entry: CliInvocationLogEntry = {
    schema_version: CLI_ENVELOPE_SCHEMA_VERSION,
    invocation_id: sanitizeLogIdentifier(input.invocationId) ?? randomUUID(),
    tool_call_id: sanitizeLogIdentifier(input.env.AGENT_TOOL_CALL_ID),
    command: sanitizeAllowlistedCommand(input.command),
    ok: input.ok,
    exit_code: input.exitCode,
    duration_ms: durationMs,
    dry_run: input.dryRun,
    mutated: input.dryRun ? false : input.mutated === true,
    recorded_at: (input.now ?? (() => new Date()))().toISOString(),
  }

  const logPath = input.env.ARCHWAY_CLI_LOG_PATH?.trim()
  if (!logPath || hasControlChar(logPath) || hasLoneSurrogate(logPath)) {
    return { written: false, target: 'none', entry }
  }

  const line = encodeSafeJsonLine(entry)
  if (input.dryRun) {
    if (input.stderr) {
      input.stderr.write(line)
      return { written: true, target: 'stderr', entry }
    }
    return { written: false, target: 'stderr', entry }
  }

  const noFollowFlag = fsConstants.O_NOFOLLOW ?? 0
  const nonBlockFlag = fsConstants.O_NONBLOCK ?? 0
  const flags =
    fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT | noFollowFlag | nonBlockFlag

  let fd: number | null = null
  try {
    fd = openSync(logPath, flags, 0o600)
    const st = fstatSync(fd)
    if (!st.isFile()) return { written: false, target: 'file', entry }
    writeSync(fd, line, null, 'utf8')
    return { written: true, target: 'file', entry }
  } catch {
    return { written: false, target: 'file', entry }
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        /* ignore */
      }
    }
  }
}

function assertSafeRelativeDir(dir: unknown, name: unknown): void {
  if (typeof dir !== 'string' || !dir.trim()) {
    throw new Error(`Content types: dir must be a non-empty relative path (for "${String(name)}").`)
  }
  const trimmed = dir.trim()
  if (trimmed.startsWith('/') || trimmed.includes('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error(
      `Content types: dir "${dir}" for "${String(name)}" must be a relative POSIX path inside contentRoot.`
    )
  }
  const segments = trimmed.split('/')
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw new Error(
      `Content types: dir "${dir}" for "${String(name)}" must not contain ".", "..", or empty segments.`
    )
  }
}

export function loadContentTypesFromFile(filePath: string): ResolvedContentType[] {
  const raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
  if (!Array.isArray(raw)) {
    throw new Error(
      `Content types file "${filePath}" must contain a JSON array of ContentTypeDescriptor objects.`
    )
  }
  for (const entry of raw) {
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      assertSafeRelativeDir(
        (entry as Record<string, unknown>).dir,
        (entry as Record<string, unknown>).name
      )
    }
  }
  return validateContentTypes(raw as ContentTypeDescriptor[])
}

export function buildContextFromEnv(
  env: Record<string, string | undefined>,
  overrides: {
    contentRoot?: string
    repoRoot?: string
    typesFile?: string
    provider?: 'local' | 'github'
    github?: Required<GitHubContentWriterConfig>
    cwd?: string
    fetchImpl?: typeof fetch
    now?: () => Date
  } = {}
): CmsToolContext {
  const cwd = overrides.cwd ?? process.cwd()
  const rawRoot =
    overrides.contentRoot?.trim() || env.CMS_CONTENT_ROOT?.trim() || join(cwd, 'content')
  const contentRoot = resolve(cwd, rawRoot)
  const repoRoot = overrides.repoRoot?.trim() ? resolve(cwd, overrides.repoRoot.trim()) : undefined
  const rawProvider =
    overrides.provider?.trim() || env.CONTENT_WRITER_PROVIDER?.trim() || 'local'
  if (rawProvider !== 'local' && rawProvider !== 'github') {
    throw new Error(`Unsupported provider "${rawProvider}": expected "local" or "github".`)
  }
  const typesFile = overrides.typesFile?.trim() || env.CMS_CONTENT_TYPES_FILE?.trim()
  const contentTypes = typesFile
    ? loadContentTypesFromFile(resolve(cwd, typesFile))
    : validateContentTypes(BUILTIN_CONTENT_TYPES)

  let github: Required<GitHubContentWriterConfig> | undefined = overrides.github
  if (rawProvider === 'github' && !github && env.GITHUB_CONTENT_REPO?.trim()) {
    github = resolveGitHubConfigFromEnv(env)
  }

  return {
    contentRoot,
    ...(repoRoot ? { repoRoot } : {}),
    provider: rawProvider,
    contentTypes,
    allowWrites: env.CMS_MCP_ALLOW_WRITES === '1',
    env,
    ...(github ? { github } : {}),
    fetchImpl: overrides.fetchImpl,
    now: overrides.now,
  }
}

function mapConfigErrorToExitCode(code: string): CliExitCode {
  switch (code) {
    case 'FILE_NOT_FOUND':
    case 'PACK_DIR_NOT_FOUND':
      return CLI_EXIT_CODES.NOT_FOUND
    case 'REVISION_CONFLICT':
    case 'PLAN_HASH_CONFLICT':
    case 'IDEMPOTENCY_CONFLICT':
    case 'PRECONDITION_REQUIRED':
    case 'INVALID_PRECONDITION':
      return CLI_EXIT_CODES.CONFLICT
    default:
      return CLI_EXIT_CODES.ERROR
  }
}

function readJsonFileRegular(absPath: string, label: string): unknown {
  const noFollowFlag = fsConstants.O_NOFOLLOW ?? 0
  const nonBlockFlag = fsConstants.O_NONBLOCK ?? 0
  let fd: number
  try {
    fd = openSync(absPath, fsConstants.O_RDONLY | noFollowFlag | nonBlockFlag)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOENT') {
      throw new ContentConfigError('FILE_NOT_FOUND', `${label} not found: ${absPath}`, label)
    }
    if (code === 'ELOOP' || code === 'EMLINK') {
      throw new ContentConfigError(
        'SYMLINK_FORBIDDEN',
        `${label} must not be a symbolic link: ${absPath}`,
        label
      )
    }
    throw new ContentConfigError(
      'UNSUPPORTED_FILE_TYPE',
      `Cannot open ${label} (${code ?? 'IO_ERROR'}).`,
      label
    )
  }
  let text: string
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) {
      throw new ContentConfigError('UNSUPPORTED_FILE_TYPE', `${label} is not a regular file.`, label)
    }
    text = readFileSync(fd, 'utf8')
  } finally {
    try {
      closeSync(fd)
    } catch {
      /* ignore */
    }
  }
  try {
    return JSON.parse(text) as unknown
  } catch (err) {
    throw new ContentConfigError(
      'INVALID_CONFIG',
      `Invalid JSON in ${label}: ${(err as Error).message}`,
      label
    )
  }
}

function writeOutFileNoFollow(absPath: string, content: string): void {
  const noFollowFlag = fsConstants.O_NOFOLLOW ?? 0
  const nonBlockFlag = fsConstants.O_NONBLOCK ?? 0
  let fd: number
  try {
    fd = openSync(
      absPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | noFollowFlag | nonBlockFlag,
      0o644
    )
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ELOOP' || code === 'EMLINK') {
      throw new ContentConfigError(
        'SYMLINK_FORBIDDEN',
        `Refusing to write to symbolic link "${absPath}".`,
        'out'
      )
    }
    throw new ContentConfigError(
      'INVALID_CONFIG',
      `Cannot open output file "${absPath}" (${code ?? 'IO_ERROR'}).`,
      'out'
    )
  }
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) {
      throw new ContentConfigError(
        'UNSUPPORTED_FILE_TYPE',
        `Output target "${absPath}" is not a regular file.`,
        'out'
      )
    }
    writeSync(fd, content, null, 'utf8')
  } finally {
    try {
      closeSync(fd)
    } catch {
      /* ignore */
    }
  }
}

const CLI_STRING_FLAGS: ReadonlySet<string> = new Set([
  '--root',
  '--out',
  '--overlay',
  '--plan-hash',
  '--expected-revision',
  '--idempotency-key',
  '--mcp',
  '--manifest',
  '--content-root',
  '--types-file',
  '--provider',
  '--status',
  '--query',
  '--limit',
  '--content-key',
  '--collections',
  '--max-per-group',
  '--group-by',
  '--route-base',
  '--group-order',
  '--site-name',
  '--site-description',
  '--site-url',
  '--twin-prefix',
  '--collection',
  '--title',
  '--description',
  '--body',
  '--body-file',
  '--mdx',
  '--file',
  '--blocks-json',
  '--input-file',
  '--input-json',
])

function extractLeadingCommandTokens(argv: readonly string[]): readonly string[] {
  const tokens: string[] = []
  let afterDoubleDash = false
  for (let i = 0; i < argv.length && tokens.length < 2; i += 1) {
    const arg = argv[i]
    if (arg === undefined) continue
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true
      continue
    }
    if (!afterDoubleDash && arg.startsWith('-') && arg !== '-') {
      const eqIdx = arg.indexOf('=')
      if (eqIdx === -1 && CLI_STRING_FLAGS.has(arg)) {
        i += 1
      }
      continue
    }
    tokens.push(arg)
  }
  return tokens
}

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  const startedAt = Date.now()
  const cwd = io.cwd ?? process.cwd()
  const [leadCmd, leadSub] = extractLeadingCommandTokens(argv)
  const isEstateCommand =
    leadCmd === 'config' || leadCmd === 'permissions' || leadCmd === 'pack'
  const earlyDryRun =
    argv.some((a) => a === '--dry-run' || a === '--dry-run=true') ||
    (leadCmd === 'config' &&
      leadSub === 'apply' &&
      !argv.some((a) => a === '--confirm' || a === '--confirm=true'))

  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
        json: { type: 'boolean', default: false },
        compact: { type: 'boolean', default: false },
        pretty: { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        confirm: { type: 'boolean', default: false },
        prune: { type: 'boolean', default: false },
        root: { type: 'string' },
        out: { type: 'string' },
        overlay: { type: 'string' },
        'plan-hash': { type: 'string' },
        'expected-revision': { type: 'string' },
        'idempotency-key': { type: 'string' },
        mcp: { type: 'string' },
        manifest: { type: 'string' },
        'content-root': { type: 'string' },
        'types-file': { type: 'string' },
        provider: { type: 'string' },
        status: { type: 'string' },
        query: { type: 'string' },
        limit: { type: 'string' },
        'content-key': { type: 'string' },
        collections: { type: 'string' },
        'include-drafts': { type: 'boolean', default: false },
        'max-per-group': { type: 'string' },
        'group-by': { type: 'string' },
        'route-base': { type: 'string' },
        'group-order': { type: 'string' },
        'site-name': { type: 'string' },
        'site-description': { type: 'string' },
        'site-url': { type: 'string' },
        'twin-prefix': { type: 'string' },
        full: { type: 'boolean', default: false },
        collection: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string' },
        body: { type: 'string' },
        'body-file': { type: 'string' },
        'no-corpus': { type: 'boolean', default: false },
        mdx: { type: 'string' },
        file: { type: 'string' },
        'blocks-json': { type: 'string' },
        'input-file': { type: 'string' },
        'input-json': { type: 'string' },
      },
    })
  } catch (e) {
    const wantsJson = argv.includes('--json') || isEstateCommand
    const msg = (e as Error).message
    const errExitCode = isEstateCommand ? CLI_EXIT_CODES.ERROR : CLI_EXIT_CODES.USAGE
    if (wantsJson) {
      io.stderr.write(
        `${JSON.stringify(formatCliErrorEnvelope({ code: 'INVALID_USAGE', message: msg }))}\n`
      )
    } else {
      io.stderr.write(`${msg}\nRun 'archway-cms --help' for usage.\n`)
    }
    writeCliInvocationLog({
      env: io.env,
      command: isEstateCommand ? `${leadCmd ?? ''} ${leadSub ?? ''}`.trim() : 'unknown',
      ok: false,
      exitCode: errExitCode,
      durationMs: Date.now() - startedAt,
      dryRun: earlyDryRun,
      mutated: false,
      stderr: io.stderr,
      now: io.now,
    })
    return errExitCode
  }

  const { values, positionals } = parsed
  const indent = values.compact ? 0 : values.pretty ? 2 : 0
  const emit = (data: unknown) => {
    io.stdout.write(`${JSON.stringify(data, null, indent)}\n`)
  }
  const emitError = (code: string, message: string, structured: boolean, details?: unknown) => {
    if (structured || values.json) {
      io.stderr.write(
        `${JSON.stringify(formatCliErrorEnvelope({ code, message, details }), null, indent)}\n`
      )
    } else {
      io.stderr.write(`${message}\n`)
    }
  }

  let logCommand = 'unknown'
  let logDryRun = earlyDryRun || values['dry-run'] === true
  let logMutated = false

  const finish = (exitCode: number): number => {
    writeCliInvocationLog({
      env: io.env,
      command: logCommand,
      ok: exitCode === 0,
      exitCode,
      durationMs: Date.now() - startedAt,
      dryRun: logDryRun,
      mutated: logMutated,
      stderr: io.stderr,
      now: io.now,
    })
    return exitCode
  }

  if (values.version) {
    logCommand = 'version'
    if (values.json) {
      emit(formatCliVersionEnvelope())
    } else {
      io.stdout.write(`${MCP_SERVER_VERSION}\n`)
    }
    return finish(CLI_EXIT_CODES.OK)
  }
  if (values.help || positionals.length === 0) {
    logCommand = 'help'
    io.stdout.write(HELP)
    return finish(CLI_EXIT_CODES.OK)
  }

  const cmd = positionals[0]!
  const sub = positionals[1]
  const cmdIsEstate = cmd === 'config' || cmd === 'permissions' || cmd === 'pack'
  const usageExitCode = cmdIsEstate ? CLI_EXIT_CODES.ERROR : CLI_EXIT_CODES.USAGE
  logCommand =
    cmd === 'blocks' || cmd === 'draft' || cmd === 'config' || cmd === 'permissions' || cmd === 'pack'
      ? `${cmd} ${sub ?? ''}`.trim()
      : cmd
  if (cmd === 'config' && sub === 'apply') {
    logDryRun = values['dry-run'] === true || values.confirm !== true
  }

  // Offline / repo-local commands that do not require contentRoot/typesFile construction
  if (cmd === 'permissions') {
    if (sub !== 'audit' || !positionals[2]) {
      emitError(
        'INVALID_USAGE',
        'Usage: archway-cms permissions audit <permissions.json> [--mcp <mcp.json>] [--manifest <archway.manifest.json>]',
        true
      )
      return finish(usageExitCode)
    }
    const auditRes = auditContentPermissions(resolve(cwd, positionals[2]), {
      ...(values.mcp ? { mcpPath: resolve(cwd, values.mcp) } : {}),
      ...(values.manifest ? { manifestPath: resolve(cwd, values.manifest) } : {}),
    })
    emit(auditRes)
    if (auditRes.ok) return finish(CLI_EXIT_CODES.OK)
    const isNotFound = auditRes.findings.some(
      (f) => f.code === 'FILE_NOT_FOUND' || f.code === 'MISSING_PACK_FILE'
    )
    return finish(isNotFound ? CLI_EXIT_CODES.NOT_FOUND : CLI_EXIT_CODES.ERROR)
  }

  if (cmd === 'pack') {
    if (sub !== 'verify' || !positionals[2]) {
      emitError('INVALID_USAGE', 'Usage: archway-cms pack verify <dir>', true)
      return finish(usageExitCode)
    }
    const verifyRes = verifyContentAgentPack(resolve(cwd, positionals[2]))
    emit(verifyRes)
    if (verifyRes.ok) return finish(CLI_EXIT_CODES.OK)
    const isNotFound = verifyRes.findings.some((f) => f.code === 'PACK_DIR_NOT_FOUND')
    return finish(isNotFound ? CLI_EXIT_CODES.NOT_FOUND : CLI_EXIT_CODES.ERROR)
  }

  if (cmd === 'config' && sub === 'schema') {
    emit(getContentConfigJsonSchema())
    return finish(CLI_EXIT_CODES.OK)
  }

  let ctx: CmsToolContext
  try {
    ctx = buildContextFromEnv(io.env, {
      contentRoot: values['content-root'],
      repoRoot: values.root ?? cwd,
      typesFile: values['types-file'],
      provider: values.provider as 'local' | 'github' | undefined,
      cwd,
      fetchImpl: io.fetchImpl,
      now: io.now,
    })
  } catch (e) {
    emitError('INVALID_CONTEXT', (e as Error).message, cmdIsEstate)
    return finish(usageExitCode)
  }

  if (cmd === 'mcp') {
    const server = new CmsMcpServer({ ctx })
    await server.serveStdio(io.stdin, io.stdout)
    return finish(CLI_EXIT_CODES.OK)
  }

  const tools = createCmsTools()

  const invokeTool = async (
    toolName: string,
    rawArgs: Record<string, unknown>,
    { emitResult = true, structuredErrors = false }: { emitResult?: boolean; structuredErrors?: boolean } = {}
  ): Promise<{ readonly exitCode: number; readonly result?: unknown }> => {
    const tool = tools.get(toolName)
    if (!tool) {
      emitError('UNKNOWN_TOOL', `unknown tool: ${toolName}`, structuredErrors)
      return { exitCode: usageExitCode }
    }
    const cleanArgs: Record<string, unknown> = Object.create(null)
    for (const [k, v] of Object.entries(rawArgs)) {
      if (v !== undefined) {
        Object.defineProperty(cleanArgs, k, {
          value: v,
          enumerable: true,
          writable: true,
          configurable: true,
        })
      }
    }
    const check = tool.validate(cleanArgs)
    if (!check.ok) {
      emitError('INVALID_ARGUMENTS', `invalid arguments: ${check.issues.join('; ')}`, structuredErrors, check.issues)
      return { exitCode: usageExitCode }
    }
    const res = await tool.execute(check.data, ctx)
    if (emitResult) emit(res)
    return {
      exitCode: isToolResultFailure(res) ? CLI_EXIT_CODES.ERROR : CLI_EXIT_CODES.OK,
      result: res,
    }
  }

  const readInputFile = (filePath: string): string => readFileSync(resolve(cwd, filePath), 'utf8')

  const parseJsonInput = (
    raw: string,
    label: string
  ): { ok: true; value: unknown } | { ok: false } => {
    try {
      return { ok: true, value: JSON.parse(raw) as unknown }
    } catch (e) {
      emitError('INVALID_JSON', `invalid ${label}: ${(e as Error).message}`, false)
      return { ok: false }
    }
  }

  const numArg = (raw: string | undefined): number | undefined =>
    raw !== undefined ? Number(raw) : undefined

  const csvArg = (raw: string | undefined): string[] | undefined =>
    raw !== undefined
      ? raw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined

  try {
    switch (cmd) {
      case 'config': {
        switch (sub) {
          case 'export': {
            const { exitCode, result } = await invokeTool(
              'cms_config_export',
              {},
              { emitResult: false, structuredErrors: true }
            )
            if (exitCode !== 0 || !result || typeof result !== 'object') {
              return finish(exitCode)
            }
            const exported = result as {
              schema: string
              schema_version: string
              revision: string
              content_sha256: string
              config: unknown
            }
            if (values.out) {
              const outAbs = resolve(cwd, values.out)
              if (values['dry-run'] === true) {
                emit({
                  ok: true,
                  dry_run: true,
                  would_write: outAbs,
                  schema: exported.schema,
                  schema_version: exported.schema_version,
                  revision: exported.revision,
                  content_sha256: exported.content_sha256,
                })
                return finish(CLI_EXIT_CODES.OK)
              }
              const formatted = `${JSON.stringify(exported.config, null, values.compact ? 0 : 2)}\n`
              writeOutFileNoFollow(outAbs, formatted)
              logMutated = true
              emit({
                ok: true,
                out: outAbs,
                schema: exported.schema,
                schema_version: exported.schema_version,
                revision: exported.revision,
                content_sha256: exported.content_sha256,
              })
            } else {
              emit(exported.config)
            }
            return finish(CLI_EXIT_CODES.OK)
          }

          case 'validate': {
            const fileArg = positionals[2]
            if (!fileArg) {
              emitError(
                'INVALID_USAGE',
                'Usage: archway-cms config validate <file> [--overlay <file>]',
                true
              )
              return finish(usageExitCode)
            }
            const cfg = readJsonFileRegular(resolve(cwd, fileArg), 'config file')
            const overlay = values.overlay
              ? readJsonFileRegular(resolve(cwd, values.overlay), 'overlay file')
              : undefined
            const { exitCode } = await invokeTool(
              'cms_config_validate',
              { config: cfg, ...(overlay !== undefined ? { overlay } : {}) },
              { structuredErrors: true }
            )
            return finish(exitCode)
          }

          case 'diff':
          case 'drift': {
            const fileArg = positionals[2]
            if (!fileArg) {
              emitError(
                'INVALID_USAGE',
                `Usage: archway-cms config ${sub} <file> [--root DIR] [--overlay <file>] [--prune]`,
                true
              )
              return finish(usageExitCode)
            }
            const cfg = readJsonFileRegular(resolve(cwd, fileArg), 'config file')
            const overlay = values.overlay
              ? readJsonFileRegular(resolve(cwd, values.overlay), 'overlay file')
              : undefined
            const { exitCode, result } = await invokeTool(
              'cms_config_diff',
              {
                config: cfg,
                ...(overlay !== undefined ? { overlay } : {}),
                prune: values.prune === true,
              },
              { structuredErrors: true }
            )
            if (exitCode !== 0) return finish(exitCode)
            if (
              sub === 'drift' &&
              result &&
              typeof result === 'object' &&
              (result as { in_sync?: boolean }).in_sync === false
            ) {
              return finish(CLI_EXIT_CODES.DRIFT)
            }
            return finish(CLI_EXIT_CODES.OK)
          }

          case 'apply': {
            // Safe-by-default: --dry-run always wins, and missing --confirm stays dry-run preview.
            const effectiveDryRun = values['dry-run'] === true || values.confirm !== true
            logDryRun = effectiveDryRun
            const fileArg = positionals[2]
            if (!fileArg) {
              emitError(
                'INVALID_USAGE',
                'Usage: archway-cms config apply <file> [--root DIR] [--overlay <file>] [--dry-run] [--confirm] [--plan-hash HASH] [--expected-revision REV] [--idempotency-key KEY] [--prune]',
                true
              )
              return finish(usageExitCode)
            }
            const cfg = readJsonFileRegular(resolve(cwd, fileArg), 'config file')
            const overlay = values.overlay
              ? readJsonFileRegular(resolve(cwd, values.overlay), 'overlay file')
              : undefined
            const { exitCode, result } = await invokeTool(
              'cms_config_apply',
              {
                config: cfg,
                ...(overlay !== undefined ? { overlay } : {}),
                dry_run: effectiveDryRun,
                prune: values.prune === true,
                confirm: values.confirm === true && values['dry-run'] !== true,
                ...(values['expected-revision'] !== undefined
                  ? { expected_revision: values['expected-revision'] }
                  : {}),
                ...(values['plan-hash'] !== undefined ? { plan_hash: values['plan-hash'] } : {}),
                ...(values['idempotency-key'] !== undefined
                  ? { idempotency_key: values['idempotency-key'] }
                  : {}),
              },
              { structuredErrors: true }
            )
            if (
              exitCode === 0 &&
              result &&
              typeof result === 'object' &&
              (result as { applied?: boolean }).applied === true &&
              (result as { idempotent_replay?: boolean }).idempotent_replay !== true
            ) {
              logMutated = true
            }
            return finish(exitCode)
          }

          default:
            emitError(
              'INVALID_USAGE',
              'Usage: archway-cms config <schema|export|validate|diff|drift|apply> ...',
              true
            )
            return finish(usageExitCode)
        }
      }

      case 'types':
        return finish((await invokeTool('cms_list_types', {})).exitCode)

      case 'list':
        return finish(
          (
            await invokeTool('cms_list_documents', {
              collection: positionals[1],
              status: values.status,
              query: values.query,
              limit: numArg(values.limit),
            })
          ).exitCode
        )

      case 'get':
        return finish(
          (
            await invokeTool('cms_get_document', {
              collection: positionals[1],
              slug: positionals[2],
              contentKey: values['content-key'],
            })
          ).exitCode
        )

      case 'search':
        return finish(
          (
            await invokeTool('cms_search', {
              query: positionals.slice(1).join(' ').trim() || undefined,
              collections: csvArg(values.collections),
              includeDrafts: values['include-drafts'],
              maxPerGroup: numArg(values['max-per-group']),
            })
          ).exitCode
        )

      case 'nav':
        return finish(
          (
            await invokeTool('cms_build_docs_nav', {
              collection: positionals[1],
              groupBy: values['group-by'],
              routeBase: values['route-base'],
              groupOrder: values['group-order'],
            })
          ).exitCode
        )

      case 'llms':
        return finish(
          (
            await invokeTool('cms_build_llms_txt', {
              site: {
                name: values['site-name'],
                description: values['site-description'],
                url: values['site-url'],
              },
              collections: csvArg(values.collections),
              twinPrefix: values['twin-prefix'],
              includeFull: values.full,
              includeDrafts: values['include-drafts'],
            })
          ).exitCode
        )

      case 'lint': {
        const body = values['body-file'] ? readInputFile(values['body-file']) : values.body
        return finish(
          (
            await invokeTool('cms_lint_draft', {
              collection: values.collection,
              title: values.title,
              description: values.description,
              body,
              checkCorpus: !values['no-corpus'],
            })
          ).exitCode
        )
      }

      case 'blocks': {
        if (sub === 'parse') {
          const mdx = values.file ? readInputFile(values.file) : values.mdx
          return finish((await invokeTool('cms_parse_mdx_blocks', { mdx })).exitCode)
        }
        if (sub === 'serialize') {
          const rawJson = values.file ? readInputFile(values.file) : values['blocks-json']
          if (!rawJson) {
            emitError(
              'INVALID_USAGE',
              'Usage: archway-cms blocks serialize (--blocks-json JSON|--file PATH)',
              false
            )
            return finish(CLI_EXIT_CODES.USAGE)
          }
          const parsedBlocks = parseJsonInput(rawJson, 'blocks JSON')
          if (!parsedBlocks.ok) return finish(CLI_EXIT_CODES.USAGE)
          return finish(
            (await invokeTool('cms_serialize_mdx_blocks', { blocks: parsedBlocks.value })).exitCode
          )
        }
        emitError('INVALID_USAGE', 'Usage: archway-cms blocks <parse|serialize> ...', false)
        return finish(CLI_EXIT_CODES.USAGE)
      }

      case 'draft': {
        if (sub !== 'create' && sub !== 'update') {
          emitError(
            'INVALID_USAGE',
            'Usage: archway-cms draft <create|update> (--input-file PATH|--input-json JSON) [--confirm]',
            false
          )
          return finish(CLI_EXIT_CODES.USAGE)
        }
        const rawJson = values['input-file']
          ? readInputFile(values['input-file'])
          : values['input-json']
        if (!rawJson) {
          emitError('INVALID_USAGE', 'Provide --input-file PATH or --input-json JSON.', false)
          return finish(CLI_EXIT_CODES.USAGE)
        }
        const parsedPayload = parseJsonInput(rawJson, 'draft JSON')
        if (!parsedPayload.ok) return finish(CLI_EXIT_CODES.USAGE)
        const payload = parsedPayload.value
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          emitError('INVALID_USAGE', 'Draft input must be a JSON object.', false)
          return finish(CLI_EXIT_CODES.USAGE)
        }
        const merged: Record<string, unknown> = Object.create(null)
        for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
          Object.defineProperty(merged, k, {
            value: v,
            enumerable: true,
            writable: true,
            configurable: true,
          })
        }
        const effectiveConfirm = values.confirm === true && values['dry-run'] !== true
        logDryRun = !effectiveConfirm
        Object.defineProperty(merged, 'confirm', {
          value: effectiveConfirm,
          enumerable: true,
          writable: true,
          configurable: true,
        })
        const { exitCode, result } = await invokeTool(
          sub === 'create' ? 'cms_create_draft' : 'cms_update_draft',
          merged
        )
        if (
          exitCode === 0 &&
          result &&
          typeof result === 'object' &&
          (result as { status?: string }).status === 'written'
        ) {
          logMutated = true
        }
        return finish(exitCode)
      }

      default:
        emitError(
          'UNKNOWN_COMMAND',
          `unknown command: ${cmd}\nRun 'archway-cms --help' for usage.`,
          false
        )
        return finish(CLI_EXIT_CODES.USAGE)
    }
  } catch (e) {
    if (e instanceof ContentConfigError) {
      const code = mapConfigErrorToExitCode(e.code)
      emitError(e.code, e.message, true, e.details)
      return finish(code)
    }
    const err = e as NodeJS.ErrnoException
    if (err?.code === 'ENOENT') {
      emitError('FILE_NOT_FOUND', err.message, cmd === 'config')
      return finish(CLI_EXIT_CODES.NOT_FOUND)
    }
    emitError('RUNTIME_ERROR', (e as Error).message, cmd === 'config')
    return finish(CLI_EXIT_CODES.ERROR)
  }
}
