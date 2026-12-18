import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, it } from 'node:test'
import {
  CLI_EXIT_CODES,
  CONTENT_CONFIG_SCHEMA_ID,
  CmsMcpServer,
  ContentConfigError,
  RawSecretError,
  applyRepoConfigV1,
  assertNoRawSecrets,
  auditContentPermissions,
  auditContentPermissionsDocument,
  buildContentAgentPackManifest,
  buildContentConfigEnvelope,
  buildContextFromEnv,
  canonicalJsonStringify,
  createCmsTools,
  diffContentConfigV1,
  exportRepoConfigV1,
  getContentConfigJsonSchema,
  mergeContentConfigOverlay,
  parseSkillFrontmatter,
  resolveContainedPath,
  runCli,
  scanForRawSecrets,
  scanStringForRawSecrets,
  validateContentConfigV1,
  verifyContentAgentPack,
  writeCliInvocationLog,
} from '../packages/cms-mcp/src/index.ts'

const ROOT = resolve(import.meta.dirname, '..')
const PACK_DIR = resolve(ROOT, 'agent-pack')
const BASE_FIXTURE_PATH = resolve(PACK_DIR, 'content/config.example.json')
const OVERLAY_FIXTURE_PATH = resolve(PACK_DIR, 'content/overlays/staging.example.json')

const BASE_FIXTURE = JSON.parse(readFileSync(BASE_FIXTURE_PATH, 'utf8'))
const OVERLAY_FIXTURE = JSON.parse(readFileSync(OVERLAY_FIXTURE_PATH, 'utf8'))

async function execCli(
  argv: string[],
  opts: { cwd: string; env?: Record<string, string | undefined>; now?: () => Date }
) {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const outChunks: string[] = []
  const errChunks: string[] = []
  stdout.on('data', (c) => outChunks.push(String(c)))
  stderr.on('data', (c) => errChunks.push(String(c)))
  const code = await runCli(argv, {
    stdin: new PassThrough(),
    stdout,
    stderr,
    env: opts.env ?? {},
    cwd: opts.cwd,
    now: opts.now ?? (() => new Date('2026-12-18T12:00:00.000Z')),
  })
  return { code, stdout: outChunks.join(''), stderr: errChunks.join('') }
}

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function buildDynamicVendorSecret(kind: 'gh' | 'stripe' | 'pem' | 'aws' | 'slack'): string {
  if (kind === 'gh') return ['g', 'hp', '_'].join('') + 'A1b2C3d4E5f6G7h8I9j0K1l2'
  if (kind === 'stripe') return ['s', 'k', '_', 'live', '_'].join('') + '1234567890abcdef1234'
  if (kind === 'pem') {
    return [['-----', 'BEGIN '].join(''), ['PRIVATE', 'KEY-----'].join(' ')].join('')
  }
  if (kind === 'aws') return ['A', 'K', 'I', 'A'].join('') + 'IOSFODNN7EXAMPLE'
  return ['x', 'ox', 'b-'].join('') + '123456789012-abcdefghijkl'
}

describe('archway.content.config.v1 — Estate Config-as-Code & Agent Pack', () => {
  it('verifies the committed self-contained checksum-pinned agent-pack/ cleanly', () => {
    const res = verifyContentAgentPack(PACK_DIR)
    assert.equal(res.ok, true, `pack verify failed: ${JSON.stringify(res.findings)}`)
    assert.equal(res.checked_files, 8)
    assert.equal(res.manifest?.schema, 'archway.agent-pack.v1')
    assert.equal(res.manifest?.service, 'archway-content')
    assert.equal(res.manifest?.config_schema, CONTENT_CONFIG_SCHEMA_ID)
    assert.equal(res.manifest?.no_symlinks, true)
    assert.equal(res.eval_summary.total, 9)
    assert.equal(res.eval_summary.passed, 9)
    assert.equal(res.eval_summary.failed, 0)

    const permRes = auditContentPermissions(resolve(PACK_DIR, 'permissions.json'), {
      mcpPath: resolve(PACK_DIR, 'mcp.json'),
      manifestPath: resolve(PACK_DIR, 'archway.manifest.json'),
    })
    assert.equal(permRes.ok, true, `permissions audit failed: ${JSON.stringify(permRes.findings)}`)
    assert.equal(permRes.checked_tools, 15)

    // Explicitly documents HTTP API / DB multi-tenant surfaces as N/A
    const guideText = readFileSync(resolve(PACK_DIR, ['AGENTS', 'md'].join('.')), 'utf8')
    assert.match(guideText, /N\/A — stateless Git-native toolkit/)
  })

  it('proves the SAME fixture across JSON+overlay, archway-cms CLI, and archway-cms-mcp stdio MCP (round-trip, partial edit, drift, rollback)', async () => {
    const repoJson = makeTempDir('archway-cfg-json-')
    const repoCli = makeTempDir('archway-cfg-cli-')
    const repoMcp = makeTempDir('archway-cfg-mcp-')
    try {
      // 1. JSON + overlay engine surface
      const mergedFixture = mergeContentConfigOverlay(BASE_FIXTURE, OVERLAY_FIXTURE)
      const validated = validateContentConfigV1(mergedFixture, { verifyDeclaredHash: false })
      assert.equal(validated.ok, true)
      assert.ok(validated.envelope && validated.content_sha256)

      const emptyExport = exportRepoConfigV1(repoJson)
      const firstPlan = diffContentConfigV1(emptyExport.envelope, validated.envelope)
      assert.equal(firstPlan.in_sync, false)
      assert.equal(firstPlan.has_changes, true)

      const applied = applyRepoConfigV1(repoJson, BASE_FIXTURE, {
        overlay: OVERLAY_FIXTURE,
        dryRun: false,
        expectedRevision: emptyExport.revision,
        planHash: firstPlan.plan_hash,
        idempotencyKey: 'json-apply-1',
      })
      assert.equal(applied.applied, true)
      assert.equal(applied.after_content_sha256, validated.content_sha256)

      // Round-trip: export after apply yields identical content_sha256 & empty second diff
      const reExported = exportRepoConfigV1(repoJson)
      assert.equal(reExported.content_sha256, validated.content_sha256)
      const secondPlan = diffContentConfigV1(reExported.envelope, validated.envelope)
      assert.equal(secondPlan.in_sync, true)
      assert.equal(secondPlan.has_changes, false)

      // Partial edit preserves all unmentioned settings (site, content_types, taxonomy, providers, surfaces)
      const partialTheme = {
        schema: CONTENT_CONFIG_SCHEMA_ID,
        schema_version: '1',
        resources: {
          theme: { preset: 'ink', surface_mode: 'dark' },
        },
      }
      const partialValid = validateContentConfigV1(partialTheme)
      assert.equal(partialValid.ok, true)
      const partialPlan = diffContentConfigV1(reExported.envelope, partialValid.envelope!)
      assert.equal(partialPlan.summary.update, 1)
      assert.equal(partialPlan.summary.delete, 0)

      const partialApplied = applyRepoConfigV1(repoJson, partialTheme, {
        dryRun: false,
        expectedRevision: reExported.revision,
        planHash: partialPlan.plan_hash,
      })
      assert.equal(partialApplied.effective_config.resources.theme?.preset, 'ink')
      assert.equal(
        partialApplied.effective_config.resources.site?.base_url,
        'https://staging-docs.northwind-example.test'
      )
      assert.equal(partialApplied.effective_config.resources.content_types?.length, 3)
      assert.equal(partialApplied.effective_config.resources.taxonomy?.hubs?.length, 2)

      // Rollback via rollback_snapshot restores pre-partial content_sha256 identically
      assert.ok(partialApplied.rollback_snapshot)
      const afterPartialExport = exportRepoConfigV1(repoJson)
      const rollbackPlan = diffContentConfigV1(
        afterPartialExport.envelope,
        partialApplied.rollback_snapshot!,
        { prune: true }
      )
      const rolledBack = applyRepoConfigV1(repoJson, partialApplied.rollback_snapshot!, {
        dryRun: false,
        prune: true,
        expectedRevision: afterPartialExport.revision,
        planHash: rollbackPlan.plan_hash,
      })
      assert.equal(rolledBack.after_content_sha256, reExported.content_sha256)
      assert.equal(exportRepoConfigV1(repoJson).content_sha256, reExported.content_sha256)

      // 2. CLI (`archway-cms`) surface with the exact same fixture
      const verJson = await execCli(['--version', '--json', '--compact'], { cwd: repoCli })
      assert.equal(verJson.code, 0)
      assert.equal(verJson.stdout.trim().includes('\n'), false)
      const verObj = JSON.parse(verJson.stdout)
      assert.equal(verObj.schema_version, '1')
      assert.equal(verObj.config_schema, CONTENT_CONFIG_SCHEMA_ID)

      const schemaOut = await execCli(['config', 'schema', '--compact'], { cwd: repoCli })
      assert.equal(schemaOut.code, 0)
      const schemaObj = JSON.parse(schemaOut.stdout)
      assert.deepEqual(schemaObj, getContentConfigJsonSchema())
      assert.equal(schemaObj.$schema, 'https://json-schema.org/draft/2020-12/schema')
      assert.equal(schemaObj['x-archway-capabilities'].http_api, 'not_applicable_stateless_toolkit')

      const cliValidate = await execCli(
        ['config', 'validate', BASE_FIXTURE_PATH, '--overlay', OVERLAY_FIXTURE_PATH],
        { cwd: repoCli }
      )
      assert.equal(cliValidate.code, 0)
      assert.equal(JSON.parse(cliValidate.stdout).content_sha256, validated.content_sha256)

      // Drift on clean repo exits 2
      const driftBefore = await execCli(
        ['config', 'drift', BASE_FIXTURE_PATH, '--overlay', OVERLAY_FIXTURE_PATH, '--root', repoCli],
        { cwd: repoCli }
      )
      assert.equal(driftBefore.code, CLI_EXIT_CODES.DRIFT)
      const driftBeforeJson = JSON.parse(driftBefore.stdout)
      assert.equal(driftBeforeJson.in_sync, false)

      // Dry-run default (no --confirm) previews Decision Card with zero writes
      const cliDryRun = await execCli(
        ['config', 'apply', BASE_FIXTURE_PATH, '--overlay', OVERLAY_FIXTURE_PATH, '--root', repoCli],
        { cwd: repoCli, env: { CMS_MCP_ALLOW_WRITES: '1' } }
      )
      assert.equal(cliDryRun.code, 0)
      const dryRunPayload = JSON.parse(cliDryRun.stdout)
      assert.equal(dryRunPayload.status, 'dry_run')
      assert.equal(dryRunPayload.applied, false)
      assert.ok(dryRunPayload.decision_card?.impact?.plan_hash)
      assert.equal(existsSync(join(repoCli, '.archway/content.config.json')), false)

      // --confirm without CMS_MCP_ALLOW_WRITES=1 refuses with exit 1 & writes_disabled
      const cliWritesDisabled = await execCli(
        [
          'config',
          'apply',
          BASE_FIXTURE_PATH,
          '--overlay',
          OVERLAY_FIXTURE_PATH,
          '--root',
          repoCli,
          '--confirm',
          '--expected-revision',
          driftBeforeJson.base_revision,
          '--plan-hash',
          driftBeforeJson.plan_hash,
        ],
        { cwd: repoCli }
      )
      assert.equal(cliWritesDisabled.code, 1)
      assert.equal(JSON.parse(cliWritesDisabled.stdout).status, 'writes_disabled')

      // Live apply with --confirm + CMS_MCP_ALLOW_WRITES=1 + preconditions succeeds
      const cliLive = await execCli(
        [
          'config',
          'apply',
          BASE_FIXTURE_PATH,
          '--overlay',
          OVERLAY_FIXTURE_PATH,
          '--root',
          repoCli,
          '--confirm',
          '--expected-revision',
          driftBeforeJson.base_revision,
          '--plan-hash',
          driftBeforeJson.plan_hash,
          '--idempotency-key',
          'cli-apply-1',
        ],
        { cwd: repoCli, env: { CMS_MCP_ALLOW_WRITES: '1' } }
      )
      assert.equal(cliLive.code, 0, cliLive.stderr)
      const cliLiveJson = JSON.parse(cliLive.stdout)
      assert.equal(cliLiveJson.status, 'applied')
      assert.equal(cliLiveJson.after_content_sha256, validated.content_sha256)

      // CLI config export matches exact same content_sha256 and drift exits 0
      const exportedOutFile = join(repoCli, 'exported.json')
      const cliExport = await execCli(
        ['config', 'export', '--root', repoCli, '--out', exportedOutFile],
        { cwd: repoCli }
      )
      assert.equal(cliExport.code, 0)
      assert.equal(JSON.parse(cliExport.stdout).content_sha256, validated.content_sha256)
      assert.equal(
        JSON.parse(readFileSync(exportedOutFile, 'utf8')).content_sha256,
        validated.content_sha256
      )

      const driftClean = await execCli(
        ['config', 'drift', BASE_FIXTURE_PATH, '--overlay', OVERLAY_FIXTURE_PATH, '--root', repoCli],
        { cwd: repoCli }
      )
      assert.equal(driftClean.code, 0)
      assert.equal(JSON.parse(driftClean.stdout).in_sync, true)

      // Modifying content-types.json causes CLI config drift to exit 2
      const mutatedTypes = JSON.parse(readFileSync(join(repoCli, 'content-types.json'), 'utf8'))
      mutatedTypes[0].label = 'Modified Post Label'
      writeFileSync(join(repoCli, 'content-types.json'), JSON.stringify(mutatedTypes, null, 2))
      const driftMutated = await execCli(
        ['config', 'drift', BASE_FIXTURE_PATH, '--overlay', OVERLAY_FIXTURE_PATH, '--root', repoCli],
        { cwd: repoCli }
      )
      assert.equal(driftMutated.code, CLI_EXIT_CODES.DRIFT)

      // Export on examples/quickstart works out-of-the-box
      const qsExport = await execCli(['config', 'export', '--root', resolve(ROOT, 'examples/quickstart')], {
        cwd: ROOT,
      })
      assert.equal(qsExport.code, 0)
      const qsDoc = JSON.parse(qsExport.stdout)
      assert.equal(qsDoc.schema, CONTENT_CONFIG_SCHEMA_ID)
      assert.deepEqual(
        qsDoc.resources.content_types.map((t: { id: string }) => t.id),
        ['posts', 'pages', 'docs']
      )

      // 3. MCP (`CmsMcpServer` over stdio) surface with the exact same fixture
      const makeMcpServer = (allowWrites: boolean) =>
        new CmsMcpServer({
          ctx: buildContextFromEnv(allowWrites ? { CMS_MCP_ALLOW_WRITES: '1' } : {}, {
            cwd: repoMcp,
            repoRoot: repoMcp,
            now: () => new Date('2026-12-18T12:00:00.000Z'),
          }),
        })

      const roServer = makeMcpServer(false)
      const resRead = (await roServer.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'resources/read',
        params: { uri: 'archway://content/config/schema' },
      })) as any
      assert.equal(
        JSON.parse(resRead.result.contents[0].text).$id,
        'https://schemas.archwayai.com/config/archway.content.config.v1.json'
      )

      const mcpExportBefore = (await roServer.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'cms_config_export', arguments: {} },
      })) as any
      const mcpBeforeRev = mcpExportBefore.result.structuredContent.revision

      const mcpVal = (await roServer.handleMessage({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'cms_config_validate',
          arguments: { config: BASE_FIXTURE, overlay: OVERLAY_FIXTURE },
        },
      })) as any
      assert.equal(mcpVal.result.structuredContent.content_sha256, validated.content_sha256)

      const mcpDiff = (await roServer.handleMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'cms_config_diff',
          arguments: { config: BASE_FIXTURE, overlay: OVERLAY_FIXTURE },
        },
      })) as any
      const mcpPlanHash = mcpDiff.result.structuredContent.plan_hash
      assert.equal(mcpDiff.result.structuredContent.in_sync, false)

      // Default dry_run: true returns Decision Card with zero writes
      const mcpDry = (await roServer.handleMessage({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'cms_config_apply',
          arguments: { config: BASE_FIXTURE, overlay: OVERLAY_FIXTURE },
        },
      })) as any
      assert.equal(mcpDry.result.structuredContent.status, 'dry_run')
      assert.equal(mcpDry.result.structuredContent.applied, false)

      // dry_run: false without confirm -> proposal_required
      const mcpProp = (await roServer.handleMessage({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'cms_config_apply',
          arguments: {
            config: BASE_FIXTURE,
            overlay: OVERLAY_FIXTURE,
            dry_run: false,
            expected_revision: mcpBeforeRev,
            plan_hash: mcpPlanHash,
          },
        },
      })) as any
      assert.equal(mcpProp.result.structuredContent.status, 'proposal_required')

      // dry_run: false + confirm: true on read-only server -> writes_disabled
      const mcpBlocked = (await roServer.handleMessage({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'cms_config_apply',
          arguments: {
            config: BASE_FIXTURE,
            overlay: OVERLAY_FIXTURE,
            dry_run: false,
            confirm: true,
            expected_revision: mcpBeforeRev,
            plan_hash: mcpPlanHash,
          },
        },
      })) as any
      assert.equal(mcpBlocked.result.isError, true)
      assert.equal(mcpBlocked.result.structuredContent.status, 'writes_disabled')

      // Live apply on write-enabled MCP server succeeds with exact same content_sha256
      const rwServer = makeMcpServer(true)
      const mcpApplied = (await rwServer.handleMessage({
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: {
          name: 'cms_config_apply',
          arguments: {
            config: BASE_FIXTURE,
            overlay: OVERLAY_FIXTURE,
            dry_run: false,
            confirm: true,
            expected_revision: mcpBeforeRev,
            plan_hash: mcpPlanHash,
            idempotency_key: 'mcp-apply-1',
          },
        },
      })) as any
      assert.equal(mcpApplied.result.isError, undefined)
      assert.equal(mcpApplied.result.structuredContent.status, 'applied')
      assert.equal(mcpApplied.result.structuredContent.after_content_sha256, validated.content_sha256)

      // Re-export & second diff via MCP confirm zero drift and identical hash across all 3 surfaces
      const mcpExportAfter = (await rwServer.handleMessage({
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: { name: 'cms_config_export', arguments: {} },
      })) as any
      assert.equal(mcpExportAfter.result.structuredContent.content_sha256, validated.content_sha256)

      const mcpSecondDiff = (await rwServer.handleMessage({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'cms_config_diff',
          arguments: { config: BASE_FIXTURE, overlay: OVERLAY_FIXTURE },
        },
      })) as any
      assert.equal(mcpSecondDiff.result.structuredContent.in_sync, true)

      // Unknown outer tool argument rejected strictly on all 4 MCP config tools
      for (const toolName of [
        'cms_config_export',
        'cms_config_validate',
        'cms_config_diff',
        'cms_config_apply',
      ]) {
        const badArgReply = (await roServer.handleMessage({
          jsonrpc: '2.0',
          id: 99,
          method: 'tools/call',
          params: { name: toolName, arguments: { config: BASE_FIXTURE, unknown_arg: 1 } },
        })) as any
        assert.equal(badArgReply.result.isError, true, `${toolName} accepted unknown argument`)
      }
    } finally {
      rmSync(repoJson, { recursive: true, force: true })
      rmSync(repoCli, { recursive: true, force: true })
      rmSync(repoMcp, { recursive: true, force: true })
    }
  })

  it('enforces fail-closed preconditions, stale plan/revision conflicts, and durable idempotency replay vs conflict even on dry_run: true', async () => {
    const repo = makeTempDir('archway-cfg-precond-')
    try {
      const initial = exportRepoConfigV1(repo)
      const validBase = validateContentConfigV1(BASE_FIXTURE)
      assert.equal(validBase.ok, true)
      const plan = diffContentConfigV1(initial.envelope, validBase.envelope!)

      // 1. Reject blank, whitespace, quoted-empty, and wildcard preconditions
      for (const badToken of ['', '   ', '""', "''", '*', 'cfg_abc\n']) {
        assert.throws(
          () =>
            applyRepoConfigV1(repo, BASE_FIXTURE, {
              dryRun: true,
              expectedRevision: badToken,
            }),
          (err: unknown) => err instanceof ContentConfigError && err.code === 'INVALID_PRECONDITION'
        )
        assert.throws(
          () =>
            applyRepoConfigV1(repo, BASE_FIXTURE, {
              dryRun: true,
              planHash: badToken,
            }),
          (err: unknown) => err instanceof ContentConfigError && err.code === 'INVALID_PRECONDITION'
        )
        assert.throws(
          () =>
            applyRepoConfigV1(repo, BASE_FIXTURE, {
              dryRun: true,
              idempotencyKey: badToken,
            }),
          (err: unknown) => err instanceof ContentConfigError && err.code === 'INVALID_PRECONDITION'
        )
      }

      // 2. Live apply requires BOTH expectedRevision and planHash
      assert.throws(
        () =>
          applyRepoConfigV1(repo, BASE_FIXTURE, {
            dryRun: false,
            planHash: plan.plan_hash,
          }),
        (err: unknown) => err instanceof ContentConfigError && err.code === 'PRECONDITION_REQUIRED'
      )
      assert.throws(
        () =>
          applyRepoConfigV1(repo, BASE_FIXTURE, {
            dryRun: false,
            expectedRevision: initial.revision,
          }),
        (err: unknown) => err instanceof ContentConfigError && err.code === 'PRECONDITION_REQUIRED'
      )

      // 3. Stale expectedRevision & mismatched planHash return typed conflicts (CLI exit 5)
      const staleRevRes = await execCli(
        [
          'config',
          'apply',
          BASE_FIXTURE_PATH,
          '--root',
          repo,
          '--confirm',
          '--expected-revision',
          'cfg_0000000000000000',
          '--plan-hash',
          plan.plan_hash,
        ],
        { cwd: repo, env: { CMS_MCP_ALLOW_WRITES: '1' } }
      )
      assert.equal(staleRevRes.code, CLI_EXIT_CODES.CONFLICT)
      assert.equal(JSON.parse(staleRevRes.stderr).error.code, 'REVISION_CONFLICT')

      const badHashRes = await execCli(
        [
          'config',
          'apply',
          BASE_FIXTURE_PATH,
          '--root',
          repo,
          '--confirm',
          '--expected-revision',
          initial.revision,
          '--plan-hash',
          `sha256:${'0'.repeat(64)}`,
        ],
        { cwd: repo, env: { CMS_MCP_ALLOW_WRITES: '1' } }
      )
      assert.equal(badHashRes.code, CLI_EXIT_CODES.CONFLICT)
      assert.equal(JSON.parse(badHashRes.stderr).error.code, 'PLAN_HASH_CONFLICT')

      // 4. Execute live apply with idempotency key -> durable 0o600 receipt ledger created
      const receipt = applyRepoConfigV1(repo, BASE_FIXTURE, {
        dryRun: false,
        expectedRevision: initial.revision,
        planHash: plan.plan_hash,
        idempotencyKey: 'idem-key-1',
      })
      assert.equal(receipt.applied, true)
      assert.equal(receipt.idempotent_replay, false)
      const ledgerPath = join(repo, '.archway/config-apply-receipts.json')
      assert.equal(statSync(ledgerPath).mode & 0o777, 0o600)

      // 5. Exact replay succeeds EVEN AFTER repo revision moved (live AND dry_run: true)
      const replayLive = applyRepoConfigV1(repo, BASE_FIXTURE, {
        dryRun: false,
        expectedRevision: initial.revision,
        planHash: plan.plan_hash,
        idempotencyKey: 'idem-key-1',
      })
      assert.equal(replayLive.idempotent_replay, true)
      assert.equal(replayLive.receipt_id, receipt.receipt_id)

      const replayDry = applyRepoConfigV1(repo, BASE_FIXTURE, {
        dryRun: true,
        idempotencyKey: 'idem-key-1',
      })
      assert.equal(replayDry.idempotent_replay, true)
      assert.equal(replayDry.receipt_id, receipt.receipt_id)

      // 6. Conflicting payload on SAME idempotency key throws IDEMPOTENCY_CONFLICT EVEN ON dry_run: true!
      assert.throws(
        () =>
          applyRepoConfigV1(repo, BASE_FIXTURE, {
            overlay: OVERLAY_FIXTURE,
            dryRun: true,
            idempotencyKey: 'idem-key-1',
          }),
        (err: unknown) => err instanceof ContentConfigError && err.code === 'IDEMPOTENCY_CONFLICT'
      )

      const conflictCli = await execCli(
        [
          'config',
          'apply',
          BASE_FIXTURE_PATH,
          '--overlay',
          OVERLAY_FIXTURE_PATH,
          '--root',
          repo,
          '--dry-run',
          '--idempotency-key',
          'idem-key-1',
        ],
        { cwd: repo }
      )
      assert.equal(conflictCli.code, CLI_EXIT_CODES.CONFLICT)
      assert.equal(JSON.parse(conflictCli.stderr).error.code, 'IDEMPOTENCY_CONFLICT')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('blocks adversarial config inputs (unknown keys, prototype pollution, hybrid $secretRef, raw secrets, SSRF, UUIDs, sparse arrays, getters) while preserving English copy', () => {
    // 1. Unknown outer & inner keys rejected (never silently stripped)
    const unknownOuter = validateContentConfigV1({
      schema: CONTENT_CONFIG_SCHEMA_ID,
      schema_version: '1',
      extra_field: 'nope',
      resources: { theme: { preset: 'archway' } },
    })
    assert.equal(unknownOuter.ok, false)
    assert.ok(unknownOuter.issues.some((i) => i.code === 'UNKNOWN_KEY'))

    const unknownInner = validateContentConfigV1({
      schema: CONTENT_CONFIG_SCHEMA_ID,
      schema_version: '1',
      resources: { theme: { preset: 'archway', rogue_token: '123' } },
    })
    assert.equal(unknownInner.ok, false)
    assert.ok(unknownInner.issues.some((i) => i.code === 'UNKNOWN_KEY'))

    // 2. Tampered content_sha256 rejected
    const tampered = { ...BASE_FIXTURE, content_sha256: 'a'.repeat(64) }
    const tamperedRes = validateContentConfigV1(tampered)
    assert.equal(tamperedRes.ok, false)
    assert.ok(tamperedRes.issues.some((i) => i.code === 'HASH_MISMATCH'))

    // 3. Prototype pollution via JSON.parse & overlay rejected without mutating Object.prototype
    const protoDoc = JSON.parse(
      '{"schema":"archway.content.config.v1","schema_version":"1","resources":{"__proto__":{"polluted":true},"theme":{"preset":"archway"}}}'
    )
    const protoRes = validateContentConfigV1(protoDoc)
    assert.equal(protoRes.ok, false)
    assert.ok(protoRes.issues.some((i) => i.code === 'FORBIDDEN_KEY'))
    assert.equal(({} as Record<string, unknown>).polluted, undefined)

    const protoOverlay = JSON.parse('{"resources":{"constructor":{"prototype":{"x":1}}}}')
    assert.throws(
      () => mergeContentConfigOverlay(BASE_FIXTURE, protoOverlay),
      (err: unknown) => err instanceof ContentConfigError && err.code === 'FORBIDDEN_KEY'
    )

    // 4. Getters, sparse arrays, lone surrogates, non-finite numbers rejected
    const withGetter: Record<string, unknown> = {
      schema: CONTENT_CONFIG_SCHEMA_ID,
      schema_version: '1',
      resources: {},
    }
    Object.defineProperty(withGetter.resources, 'theme', {
      enumerable: true,
      get: () => ({ preset: 'archway' }),
    })
    assert.equal(validateContentConfigV1(withGetter).ok, false)

    // eslint-disable-next-line no-sparse-arrays
    const sparse = [1, , 3]
    assert.throws(() => canonicalJsonStringify({ a: sparse }))
    assert.throws(() => canonicalJsonStringify({ bad: '\uD800' }))
    assert.throws(() => canonicalJsonStringify({ bad: Number.NaN }))

    // 5. Hybrid / malformed $secretRef rejected
    for (const badRef of [
      { $secretRef: 'env:OK', extra: 'hybrid' },
      { $secretRef: 'file:etc/passwd' },
      { $secretRef: 'env:../ESCAPE' },
      { $secretRef: `env:${buildDynamicVendorSecret('gh')}` },
    ]) {
      assert.throws(
        () => assertNoRawSecrets({ providers: { github: { token_ref: badRef } } }),
        (err: unknown) => err instanceof RawSecretError
      )
    }

    // 6. Dynamically constructed raw vendor secrets + multi-scheme URL creds rejected
    for (const secret of [
      buildDynamicVendorSecret('gh'),
      buildDynamicVendorSecret('stripe'),
      buildDynamicVendorSecret('pem'),
      buildDynamicVendorSecret('aws'),
      buildDynamicVendorSecret('slack'),
      'postgres://admin:supersecret@db.northwind-example.test/content',
      'Authorization: Bearer synthetic_token_1234567890',
    ]) {
      assert.throws(
        () => assertNoRawSecrets({ note: secret }),
        (err: unknown) => err instanceof RawSecretError
      )
    }

    // 7. Ordinary English copy ("Basic Guide", "Basic Typography") does NOT false-positive
    const englishCopy = validateContentConfigV1({
      schema: CONTENT_CONFIG_SCHEMA_ID,
      schema_version: '1',
      resources: {
        site: {
          name: 'Basic Guide & Basic Typography',
          description: 'Basic Configuration and Bearer of plain editorial updates.',
          base_url: 'https://docs.northwind-example.test',
        },
      },
    })
    assert.equal(englishCopy.ok, true)

    // 8. SSRF URLs rejected
    for (const badUrl of [
      'http://docs.northwind-example.test',
      'https://127.0.0.1/docs',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5',
      'https://[::1]/docs',
      'https://localhost/docs',
      'https://internal.local/docs',
      'https://docs.northwind-example.test:8443',
      'https://docs.northwind-example.test?token=abc',
      'https://user:pass@docs.northwind-example.test',
    ]) {
      const r = validateContentConfigV1({
        schema: CONTENT_CONFIG_SCHEMA_ID,
        schema_version: '1',
        resources: { site: { name: 'Docs', base_url: badUrl } },
      })
      assert.equal(r.ok, false, `SSRF URL was accepted: ${badUrl}`)
    }

    // 9. Raw UUID rejected on portable keys
    const uuidRes = validateContentConfigV1({
      schema: CONTENT_CONFIG_SCHEMA_ID,
      schema_version: '1',
      resources: {
        taxonomy: {
          categories: [
            {
              slug: '550e8400-e29b-41d4-a716-446655440000',
              name: 'UUID Cat',
              description: 'Should fail.',
            },
          ],
        },
      },
    })
    assert.equal(uuidRes.ok, false)
    assert.ok(uuidRes.issues.some((i) => i.code === 'PORTABLE_KEY_REQUIRED'))

    // 10. Duplicate keys in overlay rejected & $secretRef replaced atomically
    assert.throws(
      () =>
        mergeContentConfigOverlay(BASE_FIXTURE, {
          resources: {
            taxonomy: {
              tags: [
                { slug: 'dup', label: 'A' },
                { slug: 'dup', label: 'B' },
              ],
            },
          },
        }),
      (err: unknown) => err instanceof ContentConfigError && err.code === 'DUPLICATE_KEY'
    )

    const replacedRef = mergeContentConfigOverlay(BASE_FIXTURE, {
      resources: {
        providers: {
          github: {
            token_ref: { $secretRef: 'custody:GITHUB_STAGING_TOKEN' },
          },
        },
      },
    })
    const replacedVal = validateContentConfigV1(replacedRef, { verifyDeclaredHash: false })
    assert.equal(replacedVal.ok, true)
    assert.deepEqual(replacedVal.envelope?.resources.providers?.github?.token_ref, {
      $secretRef: 'custody:GITHUB_STAGING_TOKEN',
    })

    // 11. Risk rules flag site.base_url change & provider change as high risk
    const beforeEnv = buildContentConfigEnvelope(BASE_FIXTURE.resources)
    const afterEnv = validateContentConfigV1(
      mergeContentConfigOverlay(BASE_FIXTURE, {
        resources: {
          site: { base_url: 'https://new-docs.northwind-example.test' },
          providers: { github: { branch: 'content-v2' } },
        },
      }),
      { verifyDeclaredHash: false }
    ).envelope!
    const riskPlan = diffContentConfigV1(beforeEnv, afterEnv)
    assert.equal(riskPlan.risk.level, 'high')
    assert.ok(riskPlan.risk.reasons.some((r) => r.includes('site.base_url')))
    assert.ok(riskPlan.risk.reasons.some((r) => r.includes('providers.github')))
  })

  it('blocks filesystem attacks (path traversal, symlinks, dangling symlinks, FIFOs, case-colliding manifest), shadowed permissions, zero-indented SKILL.md YAML, and dry-run log leaks', async () => {
    const work = makeTempDir('archway-pack-sec-')
    try {
      // 1. Repo path traversal & symlink containment
      const repoDir = join(work, 'repo')
      mkdirSync(repoDir, { recursive: true })
      for (const badRel of ['../escape.json', '/etc/passwd', 'a\\b', '.archway/../x']) {
        assert.throws(
          () => resolveContainedPath(repoDir, badRel),
          (err: unknown) =>
            err instanceof ContentConfigError && err.code === 'PATH_TRAVERSAL_FORBIDDEN'
        )
      }
      const outside = join(work, 'outside.json')
      writeFileSync(outside, '[]')
      symlinkSync(outside, join(repoDir, 'content-types.json'))
      assert.throws(
        () => exportRepoConfigV1(repoDir),
        (err: unknown) => err instanceof ContentConfigError && err.code === 'SYMLINK_FORBIDDEN'
      )

      // 2. Agent pack: symlink file, dangling symlink, FIFO, undeclared file, case-colliding manifest, unknown eval kind
      const clonePack = (name: string) => {
        const dir = join(work, name)
        cpSync(PACK_DIR, dir, { recursive: true })
        return dir
      }

      // Symlink file inside pack
      const pSym = clonePack('pack-sym')
      symlinkSync(outside, join(pSym, 'content/evil-link.json'))
      const pSymRes = verifyContentAgentPack(pSym)
      assert.equal(pSymRes.ok, false)
      assert.ok(pSymRes.findings.some((f) => f.code === 'SYMLINK_FORBIDDEN'))

      // Dangling symlink inside pack
      const pDangle = clonePack('pack-dangle')
      symlinkSync(join(work, 'does-not-exist'), join(pDangle, 'dangling.txt'))
      const pDangleRes = verifyContentAgentPack(pDangle)
      assert.equal(pDangleRes.ok, false)
      assert.ok(pDangleRes.findings.some((f) => f.code === 'SYMLINK_FORBIDDEN'))

      // FIFO inside pack must fail fast with UNSUPPORTED_FILE_TYPE (never hang)
      const pFifo = clonePack('pack-fifo')
      execFileSync('mkfifo', [join(pFifo, 'pipe.fifo')])
      const pFifoRes = verifyContentAgentPack(pFifo)
      assert.equal(pFifoRes.ok, false)
      assert.ok(pFifoRes.findings.some((f) => f.code === 'UNSUPPORTED_FILE_TYPE'))

      // Undeclared file
      const pExtra = clonePack('pack-extra')
      writeFileSync(join(pExtra, 'smuggled.txt'), 'unverified')
      const pExtraRes = verifyContentAgentPack(pExtra)
      assert.equal(pExtraRes.ok, false)
      assert.ok(pExtraRes.findings.some((f) => f.code === 'UNDECLARED_PACK_FILE'))

      // Case-colliding manifest filename (works on both case-insensitive macOS APFS and case-sensitive Linux)
      const pCase = clonePack('pack-case')
      const tmpMan = join(pCase, 'tmp-man.json')
      renameSync(join(pCase, 'archway.manifest.json'), tmpMan)
      renameSync(tmpMan, join(pCase, 'ARCHWAY.MANIFEST.JSON'))
      const pCaseRes = verifyContentAgentPack(pCase)
      assert.equal(pCaseRes.ok, false)
      assert.ok(pCaseRes.findings.some((f) => f.code === 'INVALID_MANIFEST'))

      // Unknown eval kind rejected
      const pEval = clonePack('pack-unknown-eval')
      writeFileSync(
        join(pEval, 'content/evals/config-pack-evals.json'),
        JSON.stringify(
          {
            schema: 'archway.agent-pack-evals.v1',
            cases: [{ id: 'bogus', kind: 'unrecognized_kind' }],
          },
          null,
          2
        )
      )
      buildContentAgentPackManifest(pEval, { version: '1.0.2', write: true })
      const pEvalRes = verifyContentAgentPack(pEval)
      assert.equal(pEvalRes.ok, false)
      assert.ok(pEvalRes.findings.some((f) => f.code === 'UNKNOWN_EVAL_KIND'))

      // 3. Shadowed permission aliases & unsafe mcp.json
      const shadowedPolicy = auditContentPermissionsDocument({
        schema: 'archway.permissions.v1',
        defaultPolicy: 'deny',
        default_policy: 'allow',
        allow: ['cms_config_export', 'cms_config_apply'],
        requireApproval: {
          cms_config_apply: true,
          cms_create_draft: true,
          cms_update_draft: true,
        },
        approval_gates: {
          cms_config_apply: false,
        },
        limits: {
          allowPruneWithoutExplicitFlag: false,
          forbidSelfApproval: true,
          requirePlanHashOnConfigApply: true,
        },
      })
      assert.equal(shadowedPolicy.ok, false)
      assert.ok(shadowedPolicy.findings.some((f) => f.code === 'DEFAULT_POLICY_NOT_DENY'))
      assert.ok(shadowedPolicy.findings.some((f) => f.code === 'CONFLICTING_APPROVAL_GATE'))

      const missingLimits = auditContentPermissionsDocument({
        schema: 'archway.permissions.v1',
        defaultPolicy: 'deny',
        allow: ['cms_config_export'],
        requireApproval: {
          cms_config_apply: true,
          cms_create_draft: true,
          cms_update_draft: true,
        },
      })
      assert.equal(missingLimits.ok, false)
      assert.ok(missingLimits.findings.some((f) => f.code === 'MISSING_LIMITS'))

      // Unsafe mcp.json checks: headers, args (--token=, --confirm), http:// URL, secret query param
      const badMcpAudit = auditContentPermissionsDocument(
        {
          schema: 'archway.permissions.v1',
          defaultPolicy: 'deny',
          allow: ['cms_config_export', 'cms_config_apply'],
          requireApproval: {
            cms_config_apply: true,
            cms_create_draft: true,
            cms_update_draft: true,
          },
          limits: {
            allowPruneWithoutExplicitFlag: false,
            forbidSelfApproval: true,
            requirePlanHashOnConfigApply: true,
          },
        },
        {
          mcpConfig: {
            schema: 'archway.mcp-wiring.v1',
            mcpServers: {
              bad: {
                command: 'archway-cms-mcp',
                args: ['--confirm', '--token=literal_bad_token'],
                url: 'http://docs.northwind-example.test/mcp?api_key=raw_val',
                headers: { Authorization: 'Bearer literal_header_val' },
                env: { CMS_MCP_ALLOW_WRITES: '1', GITHUB_CONTENT_TOKEN: 'raw_env_val' },
              },
            },
          },
        }
      )
      assert.equal(badMcpAudit.ok, false)
      const mcpCodes = new Set(badMcpAudit.findings.map((f) => f.code))
      assert.ok(mcpCodes.has('MCP_WRITES_ENABLED_BY_DEFAULT'))
      assert.ok(mcpCodes.has('MCP_ENV_PLACEHOLDER_REQUIRED'))
      assert.ok(mcpCodes.has('MCP_HEADER_PLACEHOLDER_REQUIRED'))
      assert.ok(mcpCodes.has('RAW_SECRET_IN_MCP'))
      assert.ok(mcpCodes.has('INSECURE_MCP_URL'))

      // CLI permissions audit & pack verify exit codes (0 clean, 1 findings, 4 not found)
      const cliPermOk = await execCli(
        [
          'permissions',
          'audit',
          resolve(PACK_DIR, 'permissions.json'),
          '--mcp',
          resolve(PACK_DIR, 'mcp.json'),
          '--manifest',
          resolve(PACK_DIR, 'archway.manifest.json'),
        ],
        { cwd: ROOT }
      )
      assert.equal(cliPermOk.code, 0)
      assert.equal(JSON.parse(cliPermOk.stdout).ok, true)

      const cliPackOk = await execCli(['pack', 'verify', PACK_DIR], { cwd: ROOT })
      assert.equal(cliPackOk.code, 0)
      assert.equal(JSON.parse(cliPackOk.stdout).ok, true)

      const cliPackMissing = await execCli(['pack', 'verify', join(work, 'no-such-pack')], {
        cwd: ROOT,
      })
      assert.equal(cliPackMissing.code, CLI_EXIT_CODES.NOT_FOUND)

      // 4. SKILL.md frontmatter parser: zero-indented YAML block list, indented list, inline list, __proto__ guard
      const zeroIndentSkill = parseSkillFrontmatter(
        [
          '---',
          'name: zero-indent-skill',
          'description: Supports zero-indented YAML block lists safely.',
          'allowed-tools:',
          '- cms_config_export',
          '- cms_config_validate',
          '---',
          '',
          '# Body',
        ].join('\n')
      )
      assert.equal(zeroIndentSkill.ok, true)
      if (zeroIndentSkill.ok) {
        assert.deepEqual(zeroIndentSkill.allowedTools, ['cms_config_export', 'cms_config_validate'])
      }

      const protoSkill = parseSkillFrontmatter(
        ['---', 'name: bad', 'description: bad', '__proto__: polluted', 'allowed-tools: cms_config_export', '---'].join('\n')
      )
      assert.equal(protoSkill.ok, false)
      assert.equal(({} as Record<string, unknown>).polluted, undefined)

      // 5. Hardened CLI invocation logging (dry-run stderr-only isolation, 0o600, O_NOFOLLOW, Unicode sanitization)
      const logFile = join(work, 'cli-invocations.jsonl')
      const cleanRepo = join(work, 'clean-log-repo')
      mkdirSync(cleanRepo, { recursive: true })

      // Dry-run MUST NOT create logFile; emits JSONL entry strictly to stderr with mutated: false
      const dryRunCli = await execCli(
        ['config', 'apply', BASE_FIXTURE_PATH, '--root', cleanRepo, '--dry-run'],
        {
          cwd: cleanRepo,
          env: {
            ARCHWAY_CLI_LOG_PATH: logFile,
            AGENT_TOOL_CALL_ID: 'call_dry_123',
          },
        }
      )
      assert.equal(dryRunCli.code, 0)
      assert.equal(existsSync(logFile), false)
      const dryLogEntry = JSON.parse(dryRunCli.stderr.trim())
      assert.equal(dryLogEntry.command, 'config apply')
      assert.equal(dryLogEntry.tool_call_id, 'call_dry_123')
      assert.equal(dryLogEntry.dry_run, true)
      assert.equal(dryLogEntry.mutated, false)

      // Live non-dry-run command creates logFile (0o600), strips untrusted Unicode line sep / secret call IDs
      const liveLogCli = await execCli(['config', 'schema'], {
        cwd: cleanRepo,
        env: {
          ARCHWAY_CLI_LOG_PATH: logFile,
          AGENT_TOOL_CALL_ID: `bad\u2028id`,
        },
      })
      assert.equal(liveLogCli.code, 0)
      assert.equal(statSync(logFile).mode & 0o777, 0o600)
      const liveEntry = JSON.parse(readFileSync(logFile, 'utf8').trim())
      assert.equal(liveEntry.command, 'config schema')
      assert.equal(liveEntry.tool_call_id, null)
      assert.equal(liveEntry.dry_run, false)

      // Symlink log path is refused cleanly via O_NOFOLLOW
      const symLog = join(work, 'sym.jsonl')
      const symTarget = join(work, 'sym-target.jsonl')
      writeFileSync(symTarget, '')
      symlinkSync(symTarget, symLog)
      const symLogRes = writeCliInvocationLog({
        env: { ARCHWAY_CLI_LOG_PATH: symLog },
        command: 'config export',
        ok: true,
        exitCode: 0,
        durationMs: 5,
        dryRun: false,
        mutated: false,
      })
      assert.equal(symLogRes.written, false)
      assert.equal(readFileSync(symTarget, 'utf8'), '')

      // FIFO log path returns immediately without hanging (O_NONBLOCK)
      const fifoLog = join(work, 'log.fifo')
      execFileSync('mkfifo', [fifoLog])
      const fifoLogRes = writeCliInvocationLog({
        env: { ARCHWAY_CLI_LOG_PATH: fifoLog },
        command: 'config export',
        ok: true,
        exitCode: 0,
        durationMs: 5,
        dryRun: false,
        mutated: false,
      })
      assert.equal(fifoLogRes.written, false)
      unlinkSync(fifoLog)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('closes all P0/P1/P2/NIT adversarial review findings (MCP root confinement, secret scanning, prune rollback, preconditions, CLI exit codes, pack & manifest hardening)', async () => {
    const work = makeTempDir('archway-adv-fix-')
    try {
      // --- P0-1: MCP tool `root` confinement ---
      const baseRepo = join(work, 'base-repo')
      const subRepo = join(baseRepo, 'apps/docs')
      const outsideRepo = join(work, 'outside-repo')
      mkdirSync(subRepo, { recursive: true })
      mkdirSync(outsideRepo, { recursive: true })
      symlinkSync(outsideRepo, join(baseRepo, 'linked-outside'))

      const mcpServer = new CmsMcpServer({
        ctx: buildContextFromEnv({ CMS_MCP_ALLOW_WRITES: '1' }, { cwd: baseRepo, repoRoot: baseRepo }),
      })

      // Clean relative subdirectory inside ctx.repoRoot is permitted
      const subExport = (await mcpServer.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'cms_config_export', arguments: { root: 'apps/docs' } },
      })) as any
      assert.equal(subExport.result.isError, undefined)

      // Absolute path, traversal, Windows drive, and symlink subdirectory are REJECTED on export/diff/apply
      for (const badRoot of ['/etc', outsideRepo, '../outside-repo', 'linked-outside', 'C:\\repo']) {
        for (const [toolName, extraArgs] of [
          ['cms_config_export', {}],
          ['cms_config_diff', { config: BASE_FIXTURE }],
          ['cms_config_apply', { config: BASE_FIXTURE, dry_run: true }],
        ] as const) {
          const reply = (await mcpServer.handleMessage({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: toolName, arguments: { ...extraArgs, root: badRoot } },
          })) as any
          assert.equal(reply.result.isError, true, `${toolName} accepted unconfined root "${badRoot}"`)
          const errObj = JSON.parse(reply.result.content[0].text)
          assert.ok(
            errObj.code === 'PATH_TRAVERSAL_FORBIDDEN' || errObj.code === 'SYMLINK_FORBIDDEN',
            `unexpected error code for ${toolName}(${badRoot}): ${JSON.stringify(errObj)}`
          )
        }
      }

      // --- P1-2: Query-param, fragment, and Basic/Bearer secret scanning ---
      assert.equal(
        scanStringForRawSecrets('https://api.northwind-example.test/v1?page=2&api_key=rawval99'),
        'url_query_secret'
      )
      assert.equal(
        scanStringForRawSecrets('https://api.northwind-example.test/v1?token=a&token=b'),
        'url_query_secret'
      )
      assert.equal(
        scanStringForRawSecrets('https://api.northwind-example.test/cb#state=1&access_token=rawtok99'),
        'url_fragment_secret'
      )
      assert.equal(scanStringForRawSecrets('Basic dXNlcjpwYXNz'), 'auth_header_credential')
      assert.equal(scanStringForRawSecrets('Basic YWRtaW46cGFzcw'), 'auth_header_credential')
      assert.equal(scanStringForRawSecrets('Bearer tok_1234567890'), 'auth_header_credential')
      assert.equal(scanStringForRawSecrets('Basic Guide'), null)
      assert.equal(scanStringForRawSecrets('Basic Typography'), null)
      assert.equal(scanStringForRawSecrets('Basic AuthenticationGuide'), null)
      assert.equal(scanStringForRawSecrets('Bearer of editorial updates'), null)

      // --- P1-3: $secretRef[] arrays & extra own properties on arrays ---
      assert.deepEqual(
        scanForRawSecrets({
          signingSecrets: [{ $secretRef: 'env:SIG_1' }, { $secretRef: 'custody:SIG_2' }, null],
        }),
        []
      )
      const rawArrFindings = scanForRawSecrets({
        apiKeys: [{ $secretRef: 'env:KEY_1' }, 'raw-plaintext-key'],
      })
      assert.ok(rawArrFindings.some((f) => f.code === 'FORBIDDEN_SECRET_FIELD'))

      const pollutedArr: unknown[] & { sneaky?: string } = ['ok']
      pollutedArr.sneaky = 'hidden-value'
      const arrPropFindings = scanForRawSecrets({ list: pollutedArr })
      assert.ok(arrPropFindings.some((f) => f.rule === 'array_extra_property'))

      // --- P1-4: Overlay undefined-valued keys rejected BEFORE canonicalization ---
      assert.throws(
        () =>
          mergeContentConfigOverlay(BASE_FIXTURE, {
            resources: {
              providers: {
                github: {
                  token_ref: { $secretRef: 'env:OK', extra: undefined },
                },
              },
            },
          }),
        (err: unknown) => err instanceof RawSecretError
      )
      assert.throws(
        () =>
          mergeContentConfigOverlay(BASE_FIXTURE, {
            unknown_key: undefined,
            resources: {},
          }),
        (err: unknown) => err instanceof ContentConfigError && err.code === 'INVALID_CONFIG'
      )

      // --- P1-5: prune: true removes omitted top-level domains & rollback unlinks generated files ---
      const pruneRepo = join(work, 'prune-repo')
      mkdirSync(pruneRepo, { recursive: true })
      const emptyInit = exportRepoConfigV1(pruneRepo)
      const fullEnv = validateContentConfigV1(BASE_FIXTURE).envelope!
      const initPlan = diffContentConfigV1(emptyInit.envelope, fullEnv)
      const appliedFull = applyRepoConfigV1(pruneRepo, BASE_FIXTURE, {
        dryRun: false,
        expectedRevision: emptyInit.revision,
        planHash: initPlan.plan_hash,
      })
      assert.equal(existsSync(join(pruneRepo, 'content-types.json')), true)
      assert.equal(existsSync(join(pruneRepo, 'taxonomy.data.json')), true)

      const afterFull = exportRepoConfigV1(pruneRepo)
      const rollbackToEmptyPlan = diffContentConfigV1(
        afterFull.envelope,
        appliedFull.rollback_snapshot!,
        { prune: true }
      )
      assert.equal(rollbackToEmptyPlan.has_changes, true)
      assert.ok(rollbackToEmptyPlan.summary.delete >= 5)
      assert.equal(rollbackToEmptyPlan.risk.level, 'high')

      const rolledEmpty = applyRepoConfigV1(pruneRepo, appliedFull.rollback_snapshot!, {
        dryRun: false,
        prune: true,
        expectedRevision: afterFull.revision,
        planHash: rollbackToEmptyPlan.plan_hash,
      })
      assert.equal(rolledEmpty.after_content_sha256, emptyInit.content_sha256)
      assert.equal(existsSync(join(pruneRepo, 'content-types.json')), false)
      assert.equal(existsSync(join(pruneRepo, 'taxonomy.data.json')), false)
      assert.equal(exportRepoConfigV1(pruneRepo).content_sha256, emptyInit.content_sha256)

      // --- P1-6: exportRepoConfigV1 strict validation of content-types.json & taxonomy.data.json ---
      const badExportRepo = join(work, 'bad-export-repo')
      mkdirSync(badExportRepo, { recursive: true })
      writeFileSync(
        join(badExportRepo, 'content-types.json'),
        JSON.stringify([
          {
            name: 'posts',
            label: 'Post',
            dir: 'blog',
            routeBase: '/blog',
            base: { rawField: true },
          },
        ])
      )
      assert.throws(
        () => exportRepoConfigV1(badExportRepo),
        (err: unknown) => err instanceof ContentConfigError && err.code === 'INVALID_CONFIG'
      )
      writeFileSync(
        join(badExportRepo, 'content-types.json'),
        JSON.stringify([
          {
            name: 'posts',
            label: 'Post',
            dir: 'blog',
            routeBase: '/blog',
            base: 'article',
            rogueKey: 'nope',
          },
        ])
      )
      assert.throws(
        () => exportRepoConfigV1(badExportRepo),
        (err: unknown) => err instanceof ContentConfigError && err.code === 'UNKNOWN_KEY'
      )

      // --- P1-7: Precondition prototype/weak-ETag rejection & MCP live precondition enforcement before replay ---
      for (const badPre of ['__proto__', 'constructor', 'prototype', 'W/""', 'w/""', '"cfg_0123456789abcdef"']) {
        assert.throws(
          () => applyRepoConfigV1(pruneRepo, BASE_FIXTURE, { dryRun: true, idempotencyKey: badPre }),
          (err: unknown) => err instanceof ContentConfigError && err.code === 'INVALID_PRECONDITION'
        )
      }

      const idemRepo = join(work, 'idem-mcp-repo')
      mkdirSync(idemRepo, { recursive: true })
      const idemInit = exportRepoConfigV1(idemRepo)
      const idemPlan = diffContentConfigV1(idemInit.envelope, fullEnv)
      const idemServer = new CmsMcpServer({
        ctx: buildContextFromEnv({ CMS_MCP_ALLOW_WRITES: '1' }, { cwd: idemRepo, repoRoot: idemRepo }),
      })
      const firstLiveMcp = (await idemServer.handleMessage({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'cms_config_apply',
          arguments: {
            config: BASE_FIXTURE,
            dry_run: false,
            confirm: true,
            expected_revision: idemInit.revision,
            plan_hash: idemPlan.plan_hash,
            idempotency_key: 'live-key-1',
          },
        },
      })) as any
      assert.equal(firstLiveMcp.result.isError, undefined)

      // Live apply missing expected_revision/plan_hash MUST NOT replay via dryRun preflight
      const missingPreLiveMcp = (await idemServer.handleMessage({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'cms_config_apply',
          arguments: {
            config: BASE_FIXTURE,
            dry_run: false,
            confirm: true,
            idempotency_key: 'live-key-1',
          },
        },
      })) as any
      assert.equal(missingPreLiveMcp.result.isError, true)
      assert.equal(JSON.parse(missingPreLiveMcp.result.content[0].text).code, 'PRECONDITION_REQUIRED')

      // --- P1-8 & P2-12: CLI exit code 1 (not 2!) on config/permissions/pack parse/missing args + dry-run isolation ---
      const badFlagDrift = await execCli(['config', 'drift', '--unknown-flag'], { cwd: work })
      assert.equal(badFlagDrift.code, CLI_EXIT_CODES.ERROR)

      const isolatedLog = join(work, 'never-created-dry.jsonl')
      const badFlagApply = await execCli(['config', 'apply', '--unknown-flag'], {
        cwd: work,
        env: { ARCHWAY_CLI_LOG_PATH: isolatedLog },
      })
      assert.equal(badFlagApply.code, CLI_EXIT_CODES.ERROR)
      // Dry-run default for `config apply` without `--confirm` must NOT touch ARCHWAY_CLI_LOG_PATH
      assert.equal(existsSync(isolatedLog), false)

      const missingFileApply = await execCli(['config', 'apply'], {
        cwd: work,
        env: { ARCHWAY_CLI_LOG_PATH: isolatedLog },
      })
      assert.equal(missingFileApply.code, CLI_EXIT_CODES.ERROR)
      assert.equal(existsSync(isolatedLog), false)

      // config export --out --dry-run must NOT create output file
      const dryExportOut = join(work, 'dry-export.json')
      const dryExportCli = await execCli(
        ['config', 'export', '--root', idemRepo, '--out', dryExportOut, '--dry-run'],
        { cwd: work, env: { ARCHWAY_CLI_LOG_PATH: isolatedLog } }
      )
      assert.equal(dryExportCli.code, 0)
      assert.equal(existsSync(dryExportOut), false)
      assert.equal(existsSync(isolatedLog), false)
      assert.equal(JSON.parse(dryExportCli.stdout).dry_run, true)

      // --- P1-9 & P2-17: cliAllow/cli_allow, MCP --flag=url/env/fragment/ws://, top-level limits shadowing, approval gate unknown keys ---
      const cliAllowAudit = auditContentPermissionsDocument({
        schema: 'archway.permissions.v1',
        defaultPolicy: 'deny',
        allow: ['cms_config_export'],
        requireApproval: {
          cms_config_apply: { required: true, enabled: false },
          cms_create_draft: true,
          cms_update_draft: true,
        },
        allowPruneWithoutExplicitFlag: true,
        requirePlanHashOnConfigApply: false,
        limits: {
          allowPruneWithoutExplicitFlag: false,
          forbidSelfApproval: true,
          requirePlanHashOnConfigApply: true,
        },
        cliAllow: ['config export', 'config *', 'unknown cmd'],
        cli_allow: ['config export'],
      })
      assert.equal(cliAllowAudit.ok, false)
      const permCodes = new Set(cliAllowAudit.findings.map((f) => f.code))
      assert.ok(permCodes.has('INVALID_APPROVAL_GATE'))
      assert.ok(permCodes.has('INVALID_LIMITS'))
      assert.ok(permCodes.has('WILDCARD_ALLOW_FORBIDDEN'))
      assert.ok(permCodes.has('UNKNOWN_CLI_COMMAND'))
      assert.ok(permCodes.has('CONFLICTING_CLI_ALLOW_LIST'))

      const mcpArgsAudit = auditContentPermissionsDocument(
        JSON.parse(readFileSync(resolve(PACK_DIR, 'permissions.json'), 'utf8')),
        {
          mcpConfig: {
            schema: 'archway.mcp-wiring.v1',
            mcpServers: {
              s: {
                command: 'archway-cms-mcp',
                args: [
                  '--endpoint=ws://docs.northwind-example.test/mcp#access_token=raw12345',
                  '--env=CMS_MCP_ALLOW_WRITES=1',
                ],
                url: 'ftp://docs.northwind-example.test/file',
              },
            },
          },
        }
      )
      assert.equal(mcpArgsAudit.ok, false)
      const argsCodes = new Set(mcpArgsAudit.findings.map((f) => f.code))
      assert.ok(argsCodes.has('INSECURE_MCP_URL'))
      assert.ok(argsCodes.has('RAW_SECRET_IN_MCP'))
      assert.ok(argsCodes.has('MCP_WRITES_ENABLED_BY_DEFAULT'))

      // --- P1-10: buildContentAgentPackManifest rejects traversal & symlink manifestFile ---
      const manWork = join(work, 'man-pack')
      cpSync(PACK_DIR, manWork, { recursive: true })
      assert.throws(
        () => buildContentAgentPackManifest(manWork, { version: '1.0.2', manifestFile: '../escape.json', write: true }),
        /PATH_TRAVERSAL_FORBIDDEN/
      )
      const symTarget = join(work, 'sym-man.json')
      writeFileSync(symTarget, '{}')
      unlinkSync(join(manWork, 'archway.manifest.json'))
      symlinkSync(symTarget, join(manWork, 'archway.manifest.json'))
      assert.throws(
        () => buildContentAgentPackManifest(manWork, { version: '1.0.2', write: true }),
        /SYMLINK_FORBIDDEN/
      )

      // --- P2-11: SSRF differential (backslash, digit TLD, canonical return) ---
      for (const badUrl of [
        'https://docs.northwind-example.test\\@evil.test',
        'https://foo.1a',
        'https://127.0x1',
      ]) {
        const uRes = validateContentConfigV1({
          schema: CONTENT_CONFIG_SCHEMA_ID,
          schema_version: '1',
          resources: { site: { name: 'Docs', base_url: badUrl } },
        })
        assert.equal(uRes.ok, false, `Accepted unsafe URL: ${badUrl}`)
      }

      // --- P2-13: diffKeyedList order-only changes & unmanaged slot preservation ---
      const reorderedTypes = [...fullEnv.resources.content_types!].reverse()
      const reorderedEnv = validateContentConfigV1({
        schema: CONTENT_CONFIG_SCHEMA_ID,
        schema_version: '1',
        resources: { content_types: reorderedTypes },
      }).envelope!
      const reorderPlan = diffContentConfigV1(fullEnv, reorderedEnv, { prune: false })
      assert.equal(reorderPlan.in_sync, false)
      assert.equal(reorderPlan.has_changes, true)
      assert.ok(reorderPlan.operations.some((op) => op.key === '__order__' && op.action === 'update'))

      // Partial subset [posts, docs] keeps unmanaged `pages` in its original slot -> in_sync === true
      const subsetTypes = fullEnv.resources.content_types!.filter((t) => t.id !== 'pages')
      const subsetEnv = validateContentConfigV1({
        schema: CONTENT_CONFIG_SCHEMA_ID,
        schema_version: '1',
        resources: { content_types: subsetTypes },
      }).envelope!
      const subsetPlan = diffContentConfigV1(fullEnv, subsetEnv, { prune: false })
      assert.equal(subsetPlan.in_sync, true)
      assert.equal(subsetPlan.effective_preview_sha256, subsetPlan.base_content_sha256)
      assert.deepEqual(subsetPlan.unmanaged, ['content_types.pages'])

      // --- P2-14: Non-nullable providers.github.app.{app_id_ref,installation_id_ref} ---
      const nullAppRef = validateContentConfigV1({
        schema: CONTENT_CONFIG_SCHEMA_ID,
        schema_version: '1',
        resources: {
          providers: {
            github: {
              enabled: true,
              repo: 'northwind-docs/editorial',
              branch: 'content',
              app: {
                app_id_ref: null,
                installation_id_ref: null,
                private_key_ref: { $secretRef: 'env:GH_PK' },
              },
            },
          },
        },
      })
      assert.equal(nullAppRef.ok, false)
      assert.ok(nullAppRef.issues.some((i) => i.code === 'INVALID_SECRET_REF'))

      // --- P2-15: Corrupt stored receipt record returns ContentConfigError('INVALID_CONFIG') ---
      const corruptLedgerRepo = join(work, 'corrupt-ledger-repo')
      mkdirSync(join(corruptLedgerRepo, '.archway'), { recursive: true })
      writeFileSync(
        join(corruptLedgerRepo, '.archway/config-apply-receipts.json'),
        JSON.stringify({
          schema: 'archway.content.config-receipts.v1',
          receipts: { 'bad-key': { idempotency_key: 'bad-key', receipt: 'not-an-object' } },
        })
      )
      assert.throws(
        () => applyRepoConfigV1(corruptLedgerRepo, BASE_FIXTURE, { dryRun: true, idempotencyKey: 'bad-key' }),
        (err: unknown) => err instanceof ContentConfigError && err.code === 'INVALID_CONFIG'
      )

      // --- P2-16: checkPinned containment & CLI permissions audit exit 4 on missing --mcp ---
      const outsidePerms = join(work, 'outside-perms.json')
      writeFileSync(outsidePerms, readFileSync(resolve(PACK_DIR, 'permissions.json'), 'utf8'))
      const escapedPin = auditContentPermissions(outsidePerms, {
        manifestPath: resolve(PACK_DIR, 'archway.manifest.json'),
      })
      assert.equal(escapedPin.ok, false)
      assert.ok(escapedPin.findings.some((f) => f.code === 'PATH_TRAVERSAL_FORBIDDEN'))

      const missingMcpCli = await execCli(
        [
          'permissions',
          'audit',
          resolve(PACK_DIR, 'permissions.json'),
          '--mcp',
          join(work, 'no-such-mcp.json'),
        ],
        { cwd: work }
      )
      assert.equal(missingMcpCli.code, CLI_EXIT_CODES.NOT_FOUND)

      // --- NITs #18-#22 ---
      // NIT #18: newline in accent/font & .. in github repo
      const badCssAndRepo = validateContentConfigV1({
        schema: CONTENT_CONFIG_SCHEMA_ID,
        schema_version: '1',
        resources: {
          theme: { preset: 'archway', accent: 'rgb(1, 2,\n3)', font_body: 'Inter\nSans' },
          providers: { github: { enabled: true, repo: 'org/../escape', branch: 'content' } },
        },
      })
      assert.equal(badCssAndRepo.ok, false)
      assert.ok(badCssAndRepo.issues.length >= 3)

      // NIT #20: cms_config_apply destructiveHint=true and non-draft copy
      const applyTool = createCmsTools().get('cms_config_apply')!
      assert.equal(applyTool.annotations.destructiveHint, true)
      const roMcp = new CmsMcpServer({
        ctx: buildContextFromEnv({}, { cwd: idemRepo, repoRoot: idemRepo }),
      })
      const roBlocked = (await roMcp.handleMessage({
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: {
          name: 'cms_config_apply',
          arguments: { config: BASE_FIXTURE, dry_run: false, confirm: true },
        },
      })) as any
      assert.match(roBlocked.result.structuredContent.message, /Config writes are disabled/)
      assert.doesNotMatch(roBlocked.result.structuredContent.decision_card.how_to_approve, /this draft/)

      // NIT #21: cms_config_diff returns structured validation failure on overlay merge error
      const badDiff = (await roMcp.handleMessage({
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: {
          name: 'cms_config_diff',
          arguments: {
            config: BASE_FIXTURE,
            overlay: { unknown_outer: true, resources: {} },
          },
        },
      })) as any
      assert.equal(badDiff.result.isError, true)
      assert.equal(badDiff.result.structuredContent.valid, false)
      assert.equal(badDiff.result.structuredContent.issues[0].code, 'UNKNOWN_KEY')

      // NIT #22: extra key in manifest.files entry & raw secret smuggled into positive eval case
      const packNit1 = join(work, 'pack-nit-manifest')
      cpSync(PACK_DIR, packNit1, { recursive: true })
      const manJson = JSON.parse(readFileSync(join(packNit1, 'archway.manifest.json'), 'utf8'))
      manJson.files['mcp.json'].rogue = true
      writeFileSync(join(packNit1, 'archway.manifest.json'), JSON.stringify(manJson, null, 2))
      const nit1Res = verifyContentAgentPack(packNit1)
      assert.equal(nit1Res.ok, false)
      assert.ok(nit1Res.findings.some((f) => f.code === 'INVALID_MANIFEST_ENTRY'))

      const packNit2 = join(work, 'pack-nit-eval-secret')
      cpSync(PACK_DIR, packNit2, { recursive: true })
      const evalsJson = JSON.parse(
        readFileSync(join(packNit2, 'content/evals/config-pack-evals.json'), 'utf8')
      )
      evalsJson.cases[0].input.resources.site.description = `Smuggled ${buildDynamicVendorSecret('gh')}`
      writeFileSync(
        join(packNit2, 'content/evals/config-pack-evals.json'),
        JSON.stringify(evalsJson, null, 2)
      )
      buildContentAgentPackManifest(packNit2, { version: '1.0.2', write: true })
      const nit2Res = verifyContentAgentPack(packNit2)
      assert.equal(nit2Res.ok, false)
      assert.ok(nit2Res.findings.some((f) => f.code === 'RAW_SECRET_IN_PACK_FILE'))
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('Round 2 adversarial regressions: templated URI scanning, leading CLI flags, and empty-array prune diffs', async () => {
    const work = makeTempDir('archway-r2-')
    try {
      const validPermissions = JSON.parse(
        readFileSync(resolve(PACK_DIR, 'permissions.json'), 'utf8')
      )

      // --- P1: EMBEDDED_URI_PATTERN must preserve ${...} and {...} template segments ---
      // (a) Valid mcp.json URL and --url=... CLI arg with ${MCP_API_KEY} placeholder PASS
      const validTemplatedMcp = {
        schema: 'archway.mcp-wiring.v1',
        schema_version: '1',
        mcpServers: {
          'archway-content-remote': {
            url: 'https://mcp.northwind-example.test/sse?api_key=${MCP_API_KEY}',
            args: ['--url=https://mcp.northwind-example.test/sse?api_key=${MCP_API_KEY}'],
            env: { CMS_MCP_ALLOW_WRITES: '0' },
          },
        },
      }
      const validMcpAudit = auditContentPermissionsDocument(validPermissions, {
        mcpConfig: validTemplatedMcp,
      })
      assert.equal(
        validMcpAudit.ok,
        true,
        `Expected templated placeholder MCP URL to pass, got: ${JSON.stringify(validMcpAudit.findings)}`
      )

      // (b) Trailing raw query secret after ${TENANT_ID} placeholder is REJECTED
      const leakedAfterEnv =
        'https://hooks.northwind-example.test/cb?tenant=${TENANT_ID}&api_key=raw_secret_leaked'
      assert.equal(
        scanStringForRawSecrets(leakedAfterEnv, { allowEnvPlaceholders: true }),
        'url_query_secret'
      )
      assert.equal(
        scanStringForRawSecrets(leakedAfterEnv, { allowEnvPlaceholders: false }),
        'url_query_secret'
      )
      const leakedEnvMcpAudit = auditContentPermissionsDocument(validPermissions, {
        mcpConfig: {
          schema: 'archway.mcp-wiring.v1',
          schema_version: '1',
          mcpServers: {
            remote: {
              url: leakedAfterEnv,
              env: { CMS_MCP_ALLOW_WRITES: '0' },
            },
          },
        },
      })
      assert.equal(leakedEnvMcpAudit.ok, false)
      assert.ok(leakedEnvMcpAudit.findings.some((f) => f.code === 'RAW_SECRET_IN_MCP'))

      // (c) Trailing raw query secret after {org} path template segment is REJECTED
      const leakedAfterBraces =
        'https://hooks.northwind-example.test/v1/{org}/hook?api_key=raw_secret_leaked'
      assert.equal(
        scanStringForRawSecrets(leakedAfterBraces, { allowEnvPlaceholders: true }),
        'url_query_secret'
      )
      const leakedBracesCfg = validateContentConfigV1({
        schema: CONTENT_CONFIG_SCHEMA_ID,
        schema_version: '1',
        resources: {
          site: {
            name: 'Northwind',
            description: `Webhook ${leakedAfterBraces}`,
            base_url: 'https://northwind-example.test',
          },
        },
      })
      assert.equal(leakedBracesCfg.ok, false)
      assert.ok(leakedBracesCfg.issues.some((i) => i.code === 'RAW_SECRET_DETECTED'))

      // --- P2 #2: Leading global flags before Estate commands ---
      const leadingDriftErr = await execCli(
        ['--json', 'config', 'drift', '--unknown-flag'],
        { cwd: work }
      )
      assert.equal(leadingDriftErr.code, CLI_EXIT_CODES.ERROR)
      assert.notEqual(leadingDriftErr.code, CLI_EXIT_CODES.DRIFT)

      const isolatedLog = join(work, 'leading-flags-dryrun.jsonl')
      const leadingApplyErr = await execCli(
        ['--json', 'config', 'apply', '--unknown-flag'],
        { cwd: work, env: { ARCHWAY_CLI_LOG_PATH: isolatedLog } }
      )
      assert.equal(leadingApplyErr.code, CLI_EXIT_CODES.ERROR)
      assert.equal(existsSync(isolatedLog), false)
      assert.match(leadingApplyErr.stderr, /"dry_run":true/)
      assert.match(leadingApplyErr.stderr, /"command":"config apply"/)

      const leadingRootApplyErr = await execCli(
        ['--root', work, '--json', 'config', 'apply', '--unknown-flag'],
        { cwd: work, env: { ARCHWAY_CLI_LOG_PATH: isolatedLog } }
      )
      assert.equal(leadingRootApplyErr.code, CLI_EXIT_CODES.ERROR)
      assert.equal(existsSync(isolatedLog), false)
      assert.match(leadingRootApplyErr.stderr, /"dry_run":true/)
      assert.match(leadingRootApplyErr.stderr, /"command":"config apply"/)

      // --- P2 #3: Pruning existing empty arrays emits delete ops & keeps in_sync accurate ---
      const curEmptyCt = buildContentConfigEnvelope({ content_types: [] })
      const desEmpty = buildContentConfigEnvelope({})
      const pruneEmptyCtPlan = diffContentConfigV1(curEmptyCt, desEmpty, { prune: true })
      assert.notEqual(
        pruneEmptyCtPlan.base_content_sha256,
        pruneEmptyCtPlan.effective_preview_sha256
      )
      assert.equal(pruneEmptyCtPlan.in_sync, false)
      assert.equal(pruneEmptyCtPlan.has_changes, true)
      assert.equal(pruneEmptyCtPlan.summary.delete, 1)
      assert.equal(pruneEmptyCtPlan.operations[0]?.action, 'delete')
      assert.equal(pruneEmptyCtPlan.operations[0]?.path, 'resources.content_types')

      const curEmptyTaxLists = buildContentConfigEnvelope({
        taxonomy: {
          categories: [],
          tags: [{ slug: 'mdx', label: 'MDX' }],
          hubs: [],
        },
      })
      const desPartialTax = buildContentConfigEnvelope({
        taxonomy: {
          tags: [{ slug: 'mdx', label: 'MDX' }],
        },
      })
      const pruneEmptyTaxPlan = diffContentConfigV1(curEmptyTaxLists, desPartialTax, {
        prune: true,
      })
      assert.notEqual(
        pruneEmptyTaxPlan.base_content_sha256,
        pruneEmptyTaxPlan.effective_preview_sha256
      )
      assert.equal(pruneEmptyTaxPlan.in_sync, false)
      assert.equal(pruneEmptyTaxPlan.has_changes, true)
      assert.equal(pruneEmptyTaxPlan.summary.delete, 2)
      assert.deepEqual(
        pruneEmptyTaxPlan.operations
          .filter((o) => o.action === 'delete')
          .map((o) => o.path)
          .toSorted(),
        ['resources.taxonomy.categories', 'resources.taxonomy.hubs']
      )

      // Symmetric check: creating an empty content_types array from absent also emits a create op
      const createEmptyCtPlan = diffContentConfigV1(desEmpty, curEmptyCt, { prune: false })
      assert.notEqual(
        createEmptyCtPlan.base_content_sha256,
        createEmptyCtPlan.effective_preview_sha256
      )
      assert.equal(createEmptyCtPlan.in_sync, false)
      assert.equal(createEmptyCtPlan.has_changes, true)
      assert.equal(createEmptyCtPlan.summary.create, 1)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})
