// Zero-third-party-dependency CLI for Archway Content (`archway-cms`), sharing the exact
// tool registry, validation, and two-key Decision Card draft-write gate as the MCP server.
import { readFileSync } from 'node:fs'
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
import { CmsMcpServer, MCP_SERVER_VERSION } from './mcp-server.ts'
import {
  createCmsTools,
  isToolResultFailure,
  resolveGitHubConfigFromEnv,
  type CmsToolContext,
} from './tools.ts'

export interface CliIo {
  stdin: Readable
  stdout: Writable
  stderr: Writable
  env: Record<string, string | undefined>
  cwd?: string
  fetchImpl?: typeof fetch
  now?: () => Date
}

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

Global flags:
  --content-root <dir>    Local content directory (default: env CMS_CONTENT_ROOT or <cwd>/content)
  --types-file <path>     JSON file of ContentTypeDescriptor[] (default: env CMS_CONTENT_TYPES_FILE)
  --provider <mode>       local | github (default: env CONTENT_WRITER_PROVIDER or local)
  --pretty                Pretty-print JSON output
  --confirm               Confirm a Decision Card draft write (also requires CMS_MCP_ALLOW_WRITES=1)
  -h, --help              Show this help
  -v, --version           Print version
`

function assertSafeRelativeDir(dir: unknown, name: unknown): void {
  if (typeof dir !== 'string' || !dir.trim()) {
    throw new Error(`Content types: dir must be a non-empty relative path (for "${String(name)}").`)
  }
  const trimmed = dir.trim()
  if (trimmed.startsWith('/') || trimmed.includes('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error(`Content types: dir "${dir}" for "${String(name)}" must be a relative POSIX path inside contentRoot.`)
  }
  const segments = trimmed.split('/')
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw new Error(`Content types: dir "${dir}" for "${String(name)}" must not contain ".", "..", or empty segments.`)
  }
}

export function loadContentTypesFromFile(filePath: string): ResolvedContentType[] {
  const raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
  if (!Array.isArray(raw)) {
    throw new Error(`Content types file "${filePath}" must contain a JSON array of ContentTypeDescriptor objects.`)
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
  const rawProvider =
    overrides.provider?.trim() || env.CONTENT_WRITER_PROVIDER?.trim() || 'local'
  if (rawProvider !== 'local' && rawProvider !== 'github') {
    throw new Error(`Unsupported provider "${rawProvider}": expected "local" or "github".`)
  }
  const typesFile = overrides.typesFile?.trim() || env.CMS_CONTENT_TYPES_FILE?.trim()
  const contentTypes = typesFile
    ? loadContentTypesFromFile(resolve(cwd, typesFile))
    : validateContentTypes(BUILTIN_CONTENT_TYPES)

  // Resolve GitHub repository/branch/auth settings strictly from the supplied `env`
  // (never falling back to ambient process.env) when GitHub config is present.
  let github: Required<GitHubContentWriterConfig> | undefined = overrides.github
  if (rawProvider === 'github' && !github && env.GITHUB_CONTENT_REPO?.trim()) {
    github = resolveGitHubConfigFromEnv(env)
  }

  return {
    contentRoot,
    provider: rawProvider,
    contentTypes,
    allowWrites: env.CMS_MCP_ALLOW_WRITES === '1',
    env,
    ...(github ? { github } : {}),
    fetchImpl: overrides.fetchImpl,
    now: overrides.now,
  }
}

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
        pretty: { type: 'boolean', default: false },
        confirm: { type: 'boolean', default: false },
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
    io.stderr.write(`${(e as Error).message}\nRun 'archway-cms --help' for usage.\n`)
    return 2
  }

  const { values, positionals } = parsed
  if (values.version) {
    io.stdout.write(`${MCP_SERVER_VERSION}\n`)
    return 0
  }
  if (values.help || positionals.length === 0) {
    io.stdout.write(HELP)
    return 0
  }

  const cmd = positionals[0]
  let ctx: CmsToolContext
  try {
    ctx = buildContextFromEnv(io.env, {
      contentRoot: values['content-root'],
      typesFile: values['types-file'],
      provider: values.provider as 'local' | 'github' | undefined,
      cwd: io.cwd,
      fetchImpl: io.fetchImpl,
      now: io.now,
    })
  } catch (e) {
    io.stderr.write(`${(e as Error).message}\n`)
    return 2
  }

  if (cmd === 'mcp') {
    const server = new CmsMcpServer({ ctx })
    await server.serveStdio(io.stdin, io.stdout)
    return 0
  }

  const tools = createCmsTools()
  const emit = (data: unknown) => {
    io.stdout.write(`${JSON.stringify(data, null, values.pretty ? 2 : 0)}\n`)
  }

  const invoke = async (toolName: string, rawArgs: Record<string, unknown>): Promise<number> => {
    const tool = tools.get(toolName)
    if (!tool) {
      io.stderr.write(`unknown tool: ${toolName}\n`)
      return 2
    }
    // Null-prototype map preserves own keys (including `"__proto__"`) without prototype mutation
    // so `rejectUnknownKeys` sees and rejects every untrusted key deterministically.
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
      io.stderr.write(`invalid arguments: ${check.issues.join('; ')}\n`)
      return 2
    }
    const res = await tool.execute(check.data, ctx)
    emit(res)
    return isToolResultFailure(res) ? 1 : 0
  }

  const readInputFile = (filePath: string): string =>
    readFileSync(resolve(io.cwd ?? process.cwd(), filePath), 'utf8')

  const parseJsonInput = (raw: string, label: string): { ok: true; value: unknown } | { ok: false } => {
    try {
      return { ok: true, value: JSON.parse(raw) as unknown }
    } catch (e) {
      io.stderr.write(`invalid ${label}: ${(e as Error).message}\n`)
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
      case 'types':
        return await invoke('cms_list_types', {})

      case 'list':
        return await invoke('cms_list_documents', {
          collection: positionals[1],
          status: values.status,
          query: values.query,
          limit: numArg(values.limit),
        })

      case 'get':
        return await invoke('cms_get_document', {
          collection: positionals[1],
          slug: positionals[2],
          contentKey: values['content-key'],
        })

      case 'search':
        return await invoke('cms_search', {
          query: positionals.slice(1).join(' ').trim() || undefined,
          collections: csvArg(values.collections),
          includeDrafts: values['include-drafts'],
          maxPerGroup: numArg(values['max-per-group']),
        })

      case 'nav':
        return await invoke('cms_build_docs_nav', {
          collection: positionals[1],
          groupBy: values['group-by'],
          routeBase: values['route-base'],
          groupOrder: values['group-order'],
        })

      case 'llms':
        return await invoke('cms_build_llms_txt', {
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

      case 'lint': {
        const body = values['body-file'] ? readInputFile(values['body-file']) : values.body
        return await invoke('cms_lint_draft', {
          collection: values.collection,
          title: values.title,
          description: values.description,
          body,
          checkCorpus: !values['no-corpus'],
        })
      }

      case 'blocks': {
        const sub = positionals[1]
        if (sub === 'parse') {
          const mdx = values.file ? readInputFile(values.file) : values.mdx
          return await invoke('cms_parse_mdx_blocks', { mdx })
        }
        if (sub === 'serialize') {
          const rawJson = values.file ? readInputFile(values.file) : values['blocks-json']
          if (!rawJson) {
            io.stderr.write('Usage: archway-cms blocks serialize (--blocks-json JSON|--file PATH)\n')
            return 2
          }
          const parsedBlocks = parseJsonInput(rawJson, 'blocks JSON')
          if (!parsedBlocks.ok) return 2
          return await invoke('cms_serialize_mdx_blocks', { blocks: parsedBlocks.value })
        }
        io.stderr.write('Usage: archway-cms blocks <parse|serialize> ...\n')
        return 2
      }

      case 'draft': {
        const sub = positionals[1]
        if (sub !== 'create' && sub !== 'update') {
          io.stderr.write(
            'Usage: archway-cms draft <create|update> (--input-file PATH|--input-json JSON) [--confirm]\n'
          )
          return 2
        }
        const rawJson = values['input-file']
          ? readInputFile(values['input-file'])
          : values['input-json']
        if (!rawJson) {
          io.stderr.write('Provide --input-file PATH or --input-json JSON.\n')
          return 2
        }
        const parsedPayload = parseJsonInput(rawJson, 'draft JSON')
        if (!parsedPayload.ok) return 2
        const payload = parsedPayload.value
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          io.stderr.write('Draft input must be a JSON object.\n')
          return 2
        }
        // SECURITY: Untrusted draft JSON must NEVER bypass the explicit CLI `--confirm` flag.
        const merged: Record<string, unknown> = Object.create(null)
        for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
          Object.defineProperty(merged, k, {
            value: v,
            enumerable: true,
            writable: true,
            configurable: true,
          })
        }
        Object.defineProperty(merged, 'confirm', {
          value: values.confirm === true,
          enumerable: true,
          writable: true,
          configurable: true,
        })
        return await invoke(sub === 'create' ? 'cms_create_draft' : 'cms_update_draft', merged)
      }

      default:
        io.stderr.write(`unknown command: ${cmd}\nRun 'archway-cms --help' for usage.\n`)
        return 2
    }
  } catch (e) {
    io.stderr.write(`${(e as Error).message}\n`)
    return 1
  }
}
