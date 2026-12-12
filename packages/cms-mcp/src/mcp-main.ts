#!/usr/bin/env node
import { buildContextFromEnv } from './cli.ts'
import { CmsMcpServer } from './mcp-server.ts'

const ctx = buildContextFromEnv(process.env)
const server = new CmsMcpServer({ ctx })
await server.serveStdio(process.stdin, process.stdout)
