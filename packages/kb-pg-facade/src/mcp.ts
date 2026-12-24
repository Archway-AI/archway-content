import MCP_TOOLS from '@archwayai/kb-contract/schema/mcp-tools.json' with { type: 'json' }
import { parseTenantSession, type TenantSession } from './pg-session.ts'
import { createKbTools, type KbFacadeDeps, type ToolError } from './tools.ts'

export const KB_TOOL_NAMES = ['kb_search', 'kb_read', 'kb_context', 'kb_propose_update'] as const
export type KbToolName = (typeof KB_TOOL_NAMES)[number]

export interface CallToolResult {
  content: Array<{ type: 'text'; text: string }>
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

/** One entry of mcp-tools.json minus its name: JSON Schemas and annotations, as published. */
export interface KbToolConfig {
  description: string
  inputSchema: Record<string, unknown>
  outputSchema: Record<string, unknown>
  annotations: Record<string, boolean>
}

/** The registration surface the host's MCP server exposes; adapt an SDK server to it in a few lines. */
export interface KbToolServer {
  registerTool(name: KbToolName, config: KbToolConfig, handler: (args: unknown, extra: unknown) => Promise<CallToolResult>): unknown
}

export interface RegisterKbToolsDeps extends KbFacadeDeps {
  /** The caller's org and lens from the host's authenticated request. Throw when there is none. */
  resolveSession(extra: unknown): TenantSession | Promise<TenantSession>
}

const errorResult = (error: ToolError | { code: 'unauthenticated'; message: string }): CallToolResult => ({
  isError: true,
  content: [{ type: 'text', text: JSON.stringify({ error }) }],
})

const UNAUTHENTICATED = { code: 'unauthenticated', message: 'No valid tenant session for this request.' } as const

/** Registers the four kb_* tools, and only those, exactly as mcp-tools.json declares them. */
export function registerKbTools(server: KbToolServer, deps: RegisterKbToolsDeps): void {
  const tools = createKbTools(deps)
  for (const { name, ...config } of MCP_TOOLS as Array<KbToolConfig & { name: KbToolName }>) {
    const run = tools[name] as (session: TenantSession, args: unknown) => ReturnType<(typeof tools)[KbToolName]>
    server.registerTool(name, config, async (args, extra) => {
      let session: TenantSession
      try {
        session = parseTenantSession(await deps.resolveSession(extra))
      } catch {
        return errorResult(UNAUTHENTICATED)
      }
      const result = await run(session, args)
      if (!result.ok) return errorResult(result.error)
      const value = result.value as Record<string, unknown>
      return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value }
    })
  }
}
