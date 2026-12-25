// Spec-compliant, zero-third-party-dependency Model Context Protocol (MCP) JSON-RPC 2.0 stdio server.
// Implements initialize, notifications/initialized, ping, tools/list, tools/call, resources/list, and resources/read.
import type { Readable, Writable } from 'node:stream'
import { createCmsTools, isToolResultFailure, type CmsToolContext, type CmsToolDefinition } from './tools.ts'
import { buildEditorialComponentManifest } from './block-ast.ts'
import { getContentConfigJsonSchema } from './config-v1.ts'
import { coerceSingleLevelJsonArgs } from './schema.ts'
import { CMS_COMPONENTS } from './vocabulary.ts'

export const MCP_SERVER_NAME = '@archwayai/cms-mcp'
export const MCP_SERVER_VERSION = '1.0.2'
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'] as const
const MAX_LINE_BYTES = 1024 * 1024

type JsonRpcId = string | number | null
interface JsonRpcRequest {
  jsonrpc: string
  id?: JsonRpcId
  method: string
  params?: Record<string, unknown>
}

export interface CmsMcpServerOptions {
  ctx: CmsToolContext
  tools?: Map<string, CmsToolDefinition<any>>
  serverName?: string
  serverVersion?: string
}

export class CmsMcpServer {
  private readonly ctx: CmsToolContext
  private readonly tools: Map<string, CmsToolDefinition<any>>
  private readonly serverName: string
  private readonly serverVersion: string

  constructor(opts: CmsMcpServerOptions) {
    this.ctx = opts.ctx
    this.tools = opts.tools ?? createCmsTools()
    this.serverName = opts.serverName ?? MCP_SERVER_NAME
    this.serverVersion = opts.serverVersion ?? MCP_SERVER_VERSION
  }

  /** Handles one parsed JSON-RPC 2.0 message and returns the response object, or `null` for notifications. */
  async handleMessage(raw: unknown): Promise<Record<string, unknown> | null> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }
    }
    const msg = raw as JsonRpcRequest
    const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined
    const validId =
      !hasId ||
      typeof msg.id === 'string' ||
      (typeof msg.id === 'number' && Number.isFinite(msg.id))
    const id: JsonRpcId = hasId && validId ? msg.id! : null
    const validParams =
      msg.params === undefined ||
      (typeof msg.params === 'object' && msg.params !== null && !Array.isArray(msg.params))

    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || !validId || (!hasId && !validParams)) {
      return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } }
    }

    // Valid JSON-RPC 2.0 notifications (no `id`) must never receive a response per spec.
    if (!hasId) return null

    const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result })
    const err = (code: number, message: string, data?: unknown) => ({
      jsonrpc: '2.0',
      id,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    })

    if (!validParams) {
      return err(-32602, 'Invalid params: expected object')
    }
    const params = msg.params ?? {}

    switch (msg.method) {
      case 'initialize': {
        const requested =
          typeof params.protocolVersion === 'string' ? params.protocolVersion : undefined
        const protocolVersion =
          requested && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
            ? requested
            : SUPPORTED_PROTOCOL_VERSIONS[0]
        return ok({
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: { name: this.serverName, version: this.serverVersion },
        })
      }

      case 'ping':
        return ok({})

      case 'tools/list': {
        const tools = [...this.tools.values()].map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: t.annotations,
        }))
        return ok({ tools })
      }

      case 'tools/call': {
        const name = typeof params.name === 'string' ? params.name : ''
        const tool = this.tools.get(name)
        if (!tool) return err(-32602, `Unknown tool: ${name}`)
        const rawArguments = Object.hasOwn(params, 'arguments') && params.arguments !== undefined
          ? params.arguments
          : {}
        const coercedArgs = coerceSingleLevelJsonArgs(rawArguments, tool.inputSchema)
        if (!coercedArgs.ok) {
          return ok({
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  { error: 'invalid_arguments', issues: coercedArgs.issues },
                  null,
                  2
                ),
              },
            ],
          })
        }
        const parsedArgs = tool.validate(coercedArgs.data)
        if (!parsedArgs.ok) {
          return ok({
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  { error: 'invalid_arguments', issues: parsedArgs.issues },
                  null,
                  2
                ),
              },
            ],
          })
        }
        try {
          const data = await tool.execute(parsedArgs.data, this.ctx)
          return ok({
            ...(isToolResultFailure(data) ? { isError: true } : {}),
            content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
            structuredContent:
              data && typeof data === 'object' && !Array.isArray(data) ? data : { result: data },
          })
        } catch (e) {
          const message = e instanceof Error ? e.message : 'tool execution failed'
          const code =
            e && typeof e === 'object' && 'code' in e && typeof (e as { code?: unknown }).code === 'string'
              ? (e as { code: string }).code
              : undefined
          return ok({
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify({ error: message, ...(code ? { code } : {}) }, null, 2),
              },
            ],
          })
        }
      }

      case 'resources/list':
        return ok({
          resources: [
            {
              uri: 'archway://cms/content-types',
              name: 'Active Content Types',
              description:
                'Validated content-type registry (built-in posts/pages plus configured custom types) with dirs, routeBases, bases, and surfaces.',
              mimeType: 'application/json',
            },
            {
              uri: 'archway://cms/components',
              name: 'MDX Component Vocabulary',
              description:
                'Standard MDX component signatures and usage guidance, including which components are modeled losslessly by @archwayai/mdx-blocks.',
              mimeType: 'application/json',
            },
            {
              uri: 'archway://content/config/schema',
              name: 'Archway Content Config v1 Schema',
              description:
                'Draft 2020-12 JSON Schema for archway.content.config.v1 declarative repository configuration.',
              mimeType: 'application/json',
            },
            {
              uri: 'archway://cms/block-ast-manifest',
              name: 'Block AST Editorial Component Manifest',
              description:
                'Editorial archway-component-manifest/1 catalog covering versioned MDX VBlock components, custom CMS components, and default archway-brand-kit/1 tokens.',
              mimeType: 'application/json',
            },
          ],
        })

      case 'resources/read': {
        const uri = typeof params.uri === 'string' ? params.uri : ''
        if (uri === 'archway://cms/content-types') {
          const payload = {
            provider: this.ctx.provider,
            contentTypes: this.ctx.contentTypes.map((t) => ({
              name: t.name,
              label: t.label,
              dir: t.dir,
              routeBase: t.routeBase,
              base: typeof t.base === 'string' ? t.base : 'raw',
              surfaces: t.surfaces,
              ...(t.studio ? { studio: t.studio } : {}),
            })),
          }
          return ok({
            contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(payload, null, 2) }],
          })
        }
        if (uri === 'archway://cms/components') {
          return ok({
            contents: [
              { uri, mimeType: 'application/json', text: JSON.stringify(CMS_COMPONENTS, null, 2) },
            ],
          })
        }
        if (uri === 'archway://content/config/schema') {
          return ok({
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(getContentConfigJsonSchema(), null, 2),
              },
            ],
          })
        }
        if (uri === 'archway://cms/block-ast-manifest') {
          return ok({
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(buildEditorialComponentManifest(), null, 2),
              },
            ],
          })
        }
        return err(-32002, `Resource not found: ${uri}`)
      }

      default:
        return err(-32601, `Method not found: ${msg.method}`)
    }
  }

  /** Attaches newline-delimited JSON-RPC 2.0 framing to `input`/`output` streams and resolves cleanly on EOF. */
  serveStdio(input: Readable, output: Writable): Promise<void> {
    return new Promise<void>((resolve) => {
      let buffer = ''
      let bufferBytes = 0
      let chain = Promise.resolve()
      let closed = false

      const enqueue = (fn: () => Promise<void> | void) => {
        chain = chain.then(fn).catch(() => {
          /* keep stdio queue alive on broken-pipe / write failures */
        })
      }

      const writeLine = (obj: Record<string, unknown>) => {
        if (closed || output.destroyed || output.writableEnded) return
        try {
          output.write(`${JSON.stringify(obj)}\n`)
        } catch {
          closed = true
        }
      }

      const processLine = async (line: string) => {
        const trimmed = line.trim()
        if (!trimmed) return
        let parsed: unknown
        try {
          parsed = JSON.parse(trimmed)
        } catch {
          writeLine({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
          return
        }
        try {
          const reply = await this.handleMessage(parsed)
          if (reply) writeLine(reply)
        } catch (e) {
          const message = e instanceof Error ? e.message : 'Internal error'
          writeLine({ jsonrpc: '2.0', id: null, error: { code: -32603, message } })
        }
      }

      let oversized = false
      input.setEncoding('utf8')
      input.on('data', (chunk: string) => {
        if (oversized) {
          const nl = chunk.indexOf('\n')
          if (nl < 0) return
          oversized = false
          buffer = chunk.slice(nl + 1)
          bufferBytes = Buffer.byteLength(buffer, 'utf8')
        } else {
          buffer += chunk
          bufferBytes += Buffer.byteLength(chunk, 'utf8')
        }

        for (;;) {
          const nl = buffer.indexOf('\n')
          if (nl < 0) {
            if (bufferBytes > MAX_LINE_BYTES) {
              oversized = true
              buffer = ''
              bufferBytes = 0
              enqueue(() => {
                writeLine({
                  jsonrpc: '2.0',
                  id: null,
                  error: { code: -32600, message: 'Message exceeds 1 MiB limit' },
                })
              })
            }
            break
          }
          const line = buffer.slice(0, nl)
          buffer = buffer.slice(nl + 1)
          const lineBytes = Buffer.byteLength(line, 'utf8')
          bufferBytes = Math.max(0, bufferBytes - lineBytes - 1)
          if (lineBytes > MAX_LINE_BYTES) {
            enqueue(() => {
              writeLine({
                jsonrpc: '2.0',
                id: null,
                error: { code: -32600, message: 'Message exceeds 1 MiB limit' },
              })
            })
            continue
          }
          enqueue(() => processLine(line))
        }
      })

      let finished = false
      const finish = () => {
        if (finished) return
        finished = true
        const tail = buffer
        buffer = ''
        bufferBytes = 0
        chain = chain
          .then(() => (!oversized && tail.trim() ? processLine(tail) : undefined))
          .catch(() => undefined)
          .finally(() => resolve())
      }

      input.on('error', finish)
      output.on('error', () => {
        closed = true
        finish()
      })
      input.on('end', finish)
      input.on('close', finish)
    })
  }
}
