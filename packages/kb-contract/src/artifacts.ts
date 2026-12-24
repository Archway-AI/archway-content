import { z } from 'zod'
import { KB_CONTRACT_VERSION, kbRegistry } from './envelope.ts'
import { KB_MCP_TOOLS } from './tools.ts'

type Json = Record<string, unknown>

/** Every registered schema as a component, with refs rooted at `base`. */
function components(base: string): Record<string, Json> {
  const { schemas } = z.toJSONSchema(kbRegistry, { io: 'input', uri: (id) => `${base}${id}` }) as {
    schemas: Record<string, Json>
  }
  return Object.fromEntries(
    Object.entries(schemas)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, { $schema: _s, $id: _i, ...rest }]) => [id, rest])
  )
}

function standalone(schema: z.ZodType): Json {
  const { $schema: _s, ...rest } = z.toJSONSchema(schema, { io: 'input', metadata: z.registry() }) as Json
  return rest
}

const ref = (id: string) => ({ $ref: `#/components/schemas/${id}` })
const json = (id: string) => ({ content: { 'application/json': { schema: ref(id) } } })
const errors = {
  '400': { description: 'Invalid request', ...json('KbError') },
  '401': { description: 'Missing or invalid credentials', ...json('KbError') },
  '404': { description: 'Not found in the caller view', ...json('KbError') },
}
const ok = (id: string) => ({ '200': { description: 'OK', ...json(id) }, ...errors })
const idParam = { name: 'id', in: 'path', required: true, schema: ref('Uuidv7') }
const asOfParam = { name: 'as_of', in: 'query', required: false, schema: { type: 'string', format: 'date-time' } }

function openApi(): Json {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Archway KB HTTP API',
      version: KB_CONTRACT_VERSION,
      description:
        'Tenancy, principal and clearance come from the bearer token. Every read is filtered by row-level security on org_id.',
    },
    security: [{ bearerAuth: [] }],
    paths: {
      '/v1/kb/search': {
        post: { operationId: 'search', requestBody: { required: true, ...json('KbSearchInput') }, responses: ok('KbSearchOutput') },
      },
      '/v1/kb/debug/search': {
        post: {
          operationId: 'debugSearch',
          description: 'Per-stage scores (BM25, trigram, dense, RRF, rerank) and an optional principal lens.',
          requestBody: { required: true, ...json('DebugSearchRequest') },
          responses: ok('DebugSearchResponse'),
        },
      },
      '/v1/kb/docs/{id}': {
        get: { operationId: 'readDocument', parameters: [idParam, asOfParam], responses: ok('KbReadOutput') },
      },
      '/v1/kb/bases': { get: { operationId: 'listBases', responses: ok('KbBasesResponse') } },
      '/v1/kb/graph/{id}': {
        get: {
          operationId: 'documentGraph',
          parameters: [
            idParam,
            { name: 'depth', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 3, default: 1 } },
          ],
          responses: ok('KbGraphResponse'),
        },
      },
      '/v1/kb/hydrate': {
        post: { operationId: 'hydrate', requestBody: { required: true, ...json('KbContextInput') }, responses: ok('KbContextOutput') },
      },
      '/v1/kb/proposals': {
        get: {
          operationId: 'listProposals',
          parameters: [
            { name: 'status', in: 'query', required: false, schema: ref('ProposalStatus') },
            { name: 'cursor', in: 'query', required: false, schema: { type: 'string' } },
          ],
          responses: ok('KbProposalList'),
        },
        post: {
          operationId: 'createProposal',
          requestBody: { required: true, ...json('KbProposeUpdateInput') },
          responses: { '201': { description: 'Created', ...json('KbProposeUpdateOutput') }, ...errors },
        },
      },
      '/v1/kb/proposals/{id}/decision': {
        post: {
          operationId: 'decideProposal',
          parameters: [idParam],
          requestBody: { required: true, ...json('ProposalDecision') },
          responses: { ...ok('KbProposal'), '409': { description: 'Proposal already decided', ...json('KbError') } },
        },
      },
    },
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
      schemas: components('#/components/schemas/'),
    },
  }
}

/** File name -> JSON value for every generated file under schema/. */
export function buildKbArtifacts(): Record<string, unknown> {
  return {
    'kb-v1.schema.json': {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $id: 'https://schemas.archwayai.com/kb/v1/kb-v1.schema.json',
      title: KB_CONTRACT_VERSION,
      $defs: components('#/$defs/'),
    },
    'mcp-tools.json': KB_MCP_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: standalone(t.input),
      outputSchema: standalone(t.output),
      annotations: t.annotations,
    })),
    'openapi-kb-v1.json': openApi(),
  }
}
