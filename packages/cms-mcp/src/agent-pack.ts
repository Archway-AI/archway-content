// Checksum-pinned Agent Pack verifier, default-deny permissions auditor, and SKILL.md frontmatter
// parser for Archway Content. Zero extra runtime dependencies.
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  constants as fsConstants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import {
  CONTENT_CONFIG_SCHEMA_ID,
  ENV_PLACEHOLDER_PATTERN,
  FORBIDDEN_OBJECT_KEYS,
  SHA256_HEX_PATTERN,
  compareCodePoints,
  constantTimeEqualStrings,
  diffContentConfigV1,
  hasControlChar,
  hasLoneSurrogate,
  isForbiddenSecretFieldName,
  isPlainObject,
  mergeContentConfigOverlay,
  scanForRawSecrets,
  scanStringForRawSecrets,
  sha256Hex,
  validateContentConfigV1,
} from './config-v1.ts'

export const PERMISSIONS_SCHEMA_ID = 'archway.permissions.v1' as const
export const MCP_WIRING_SCHEMA_ID = 'archway.mcp-wiring.v1' as const
export const AGENT_PACK_MANIFEST_SCHEMA_ID = 'archway.agent-pack.v1' as const
export const AGENT_PACK_EVALS_SCHEMA_ID = 'archway.agent-pack-evals.v1' as const
export const AGENT_PACK_SERVICE_ID = 'archway-content' as const
export const DEFAULT_AGENT_PACK_MANIFEST_FILE = 'archway.manifest.json' as const

export const KNOWN_CONTENT_TOOLS: readonly string[] = [
  'cms_list_types',
  'cms_list_documents',
  'cms_get_document',
  'cms_search',
  'cms_build_docs_nav',
  'cms_build_llms_txt',
  'cms_lint_draft',
  'cms_parse_mdx_blocks',
  'cms_serialize_mdx_blocks',
  'cms_create_draft',
  'cms_update_draft',
  'cms_config_export',
  'cms_config_validate',
  'cms_config_diff',
  'cms_config_apply',
  'cms_manifest_get',
  'cms_skills_get',
  'cms_document_patch_dry_run',
] as const

export const REQUIRED_APPROVAL_CONTENT_TOOLS: readonly string[] = [
  'cms_config_apply',
  'cms_create_draft',
  'cms_update_draft',
] as const

export const KNOWN_CONTENT_CLI_COMMANDS: readonly string[] = [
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
] as const

const SAFE_LITERAL_MCP_ENV_KEYS: ReadonlySet<string> = new Set([
  'CMS_CONTENT_ROOT',
  'CMS_CONTENT_TYPES_FILE',
  'CONTENT_WRITER_PROVIDER',
  'CMS_MCP_ALLOW_WRITES',
])

const MCP_HEADER_PLACEHOLDER_PATTERN = /^(?:(?:Bearer|Basic)\s+)?\$\{[A-Z_][A-Z0-9_]{0,127}\}$/
const HEADER_PAIR_PLACEHOLDER_PATTERN =
  /^[A-Za-z0-9-]+:\s*(?:(?:Bearer|Basic)\s+)?\$\{[A-Z_][A-Z0-9_]{0,127}\}$/
const URI_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i
const INSECURE_MCP_URI_SCHEME_PATTERN = /^(?:http|ws|ftp|file):\/\//i
const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:/

const APPROVAL_MAP_KEYS = [
  'requireApproval',
  'require_approval',
  'approval_gates',
  'approvalGates',
] as const

const APPROVAL_GATE_BOOLEAN_FLAGS = [
  'required',
  'require_confirm',
  'requireConfirm',
  'require_plan_hash',
  'requirePlanHash',
  'require_human_approval_on_high_risk',
  'requireHumanApprovalOnHighRisk',
] as const

const APPROVAL_GATE_ALLOWED_KEYS: ReadonlySet<string> = new Set(APPROVAL_GATE_BOOLEAN_FLAGS)
const MANIFEST_FILE_ENTRY_ALLOWED_KEYS: ReadonlySet<string> = new Set(['bytes', 'sha256'])

const ALLOWED_MANIFEST_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  'schema',
  'service',
  'config_schema',
  'version',
  'no_symlinks',
  'files',
])

const SECRET_CLI_FLAG_NAMES: ReadonlySet<string> = new Set([
  'apikey',
  'apitoken',
  'token',
  'accesstoken',
  'refreshtoken',
  'secret',
  'secretkey',
  'clientsecret',
  'webhooksecret',
  'signingsecret',
  'servicesecret',
  'hmacsecret',
  'jwtsecret',
  'password',
  'passwd',
  'passphrase',
  'auth',
  'authorization',
  'bearer',
  'cookie',
  'credential',
  'credentials',
  'privatekey',
  'signingkey',
  'encryptionkey',
  'key',
])

const SECRET_QUERY_PARAM_NAMES: ReadonlySet<string> = new Set([
  'apikey',
  'apitoken',
  'token',
  'accesstoken',
  'refreshtoken',
  'secret',
  'clientsecret',
  'password',
  'passwd',
  'auth',
  'authorization',
  'key',
  'signature',
  'sig',
  'bearer',
  'jwt',
])

export interface PackAuditFinding {
  readonly code: string
  readonly path: string
  readonly message: string
}

export interface PermissionsAuditResult {
  readonly ok: boolean
  readonly checked_tools: number
  readonly findings: readonly PackAuditFinding[]
}

export interface AgentPackFileChecksum {
  readonly bytes: number
  readonly sha256: string
}

export interface AgentPackManifest {
  readonly schema: typeof AGENT_PACK_MANIFEST_SCHEMA_ID
  readonly service: string
  readonly config_schema: string
  readonly version: string
  readonly no_symlinks: boolean
  readonly files: Readonly<Record<string, AgentPackFileChecksum>>
}

export interface EvalCaseOutcome {
  readonly id: string
  readonly kind: string
  readonly ok: boolean
  readonly message?: string
}

export interface VerifyAgentPackResult {
  readonly ok: boolean
  readonly pack_dir: string
  readonly manifest_file: string
  readonly checked_files: number
  readonly manifest: AgentPackManifest | null
  readonly eval_summary: {
    readonly total: number
    readonly passed: number
    readonly failed: number
    readonly cases: readonly EvalCaseOutcome[]
  }
  readonly findings: readonly PackAuditFinding[]
}

// ---------------------------------------------------------------------------
// Structural & Filesystem Safety Helpers (O_NOFOLLOW | O_NONBLOCK + lstatSync)
// ---------------------------------------------------------------------------

function getOwnEnumerableDataValue(
  obj: Record<string, unknown>,
  key: string
): { readonly present: true; readonly value: unknown } | { readonly present: false } {
  const desc = Object.getOwnPropertyDescriptor(obj, key)
  if (!desc || !desc.enumerable || desc.get !== undefined || desc.set !== undefined) {
    return { present: false }
  }
  return { present: true, value: desc.value }
}

function inspectObjectSafety(
  value: unknown,
  basePath = '',
  maxDepth = 32,
  maxValues = 100_000
): { readonly kind: string; readonly path: string; readonly key?: string } | null {
  const ancestors = new Set<object>()
  let visited = 0

  const visit = (
    node: unknown,
    path: string,
    depth: number
  ): { readonly kind: string; readonly path: string; readonly key?: string } | null => {
    visited += 1
    if (visited > maxValues) return { kind: 'max_values', path: path || '$' }
    if (node === null || typeof node !== 'object') return null
    if (depth >= maxDepth) return { kind: 'max_depth', path: path || '$' }
    if (ancestors.has(node)) return { kind: 'circular', path: path || '$' }
    ancestors.add(node)
    try {
      if (Array.isArray(node)) {
        if (Object.getPrototypeOf(node) !== Array.prototype) {
          return { kind: 'non_plain_object', path: path || '$' }
        }
        if (Object.getOwnPropertySymbols(node).length > 0) {
          return { kind: 'symbol_key', path: path || '$' }
        }
        for (const name of Object.getOwnPropertyNames(node)) {
          if (FORBIDDEN_OBJECT_KEYS.has(name)) {
            return { kind: 'forbidden_key', path: path ? `${path}.${name}` : name, key: name }
          }
        }
        if (Object.getOwnPropertyNames(node).length !== node.length + 1) {
          return { kind: 'non_plain_object', path: path || '$' }
        }
        for (let i = 0; i < node.length; i += 1) {
          const itemPath = path ? `${path}[${i}]` : `[${i}]`
          const desc = Object.getOwnPropertyDescriptor(node, i)
          if (!desc || !desc.enumerable || desc.get !== undefined || desc.set !== undefined) {
            return { kind: 'accessor_or_non_enumerable', path: itemPath }
          }
          const hit = visit(desc.value, itemPath, depth + 1)
          if (hit !== null) return hit
        }
        return null
      }
      if (!isPlainObject(node)) return { kind: 'non_plain_object', path: path || '$' }
      if (Object.getOwnPropertySymbols(node).length > 0) {
        return { kind: 'symbol_key', path: path || '$' }
      }
      for (const key of Object.getOwnPropertyNames(node).toSorted(compareCodePoints)) {
        const nextPath = path ? `${path}.${key}` : key
        if (FORBIDDEN_OBJECT_KEYS.has(key)) {
          return { kind: 'forbidden_key', path: nextPath, key }
        }
        const desc = Object.getOwnPropertyDescriptor(node, key)
        if (!desc || !desc.enumerable || desc.get !== undefined || desc.set !== undefined) {
          return { kind: 'accessor_or_non_enumerable', path: nextPath }
        }
        const hit = visit(desc.value, nextPath, depth + 1)
        if (hit !== null) return hit
      }
      return null
    } finally {
      ancestors.delete(node)
    }
  }

  return visit(value, basePath, 0)
}

function isSafeRelativePackPath(packRoot: string, relPath: string): boolean {
  if (
    relPath.length === 0 ||
    relPath.startsWith('/') ||
    relPath.includes('\\') ||
    relPath.includes('\0') ||
    WINDOWS_DRIVE_PREFIX_PATTERN.test(relPath) ||
    hasControlChar(relPath) ||
    hasLoneSurrogate(relPath) ||
    FORBIDDEN_OBJECT_KEYS.has(relPath)
  ) {
    return false
  }
  const segments = relPath.split('/')
  if (
    segments.some(
      (s) => s.length === 0 || s === '.' || s === '..' || FORBIDDEN_OBJECT_KEYS.has(s)
    )
  ) {
    return false
  }
  const resolvedRoot = resolve(packRoot)
  const resolvedTarget = resolve(resolvedRoot, relPath)
  return resolvedTarget.startsWith(`${resolvedRoot}${sep}`)
}

function checkAncestorSegmentsNoSymlink(
  rootDir: string,
  relPath: string
): PackAuditFinding | null {
  const segments = relPath.split('/')
  let cursor = resolve(rootDir)
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!
    const isLast = i === segments.length - 1
    cursor = join(cursor, seg)
    let st: ReturnType<typeof lstatSync>
    try {
      st = lstatSync(cursor)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      return {
        code: code === 'ENOENT' ? 'MISSING_PACK_FILE' : 'INVALID_PACK_DIR',
        path: relPath,
        message:
          code === 'ENOENT'
            ? `File "${relPath}" does not exist on disk.`
            : `Cannot inspect "${relPath}" (${code ?? 'IO_ERROR'}).`,
      }
    }
    if (st.isSymbolicLink()) {
      return {
        code: 'SYMLINK_FORBIDDEN',
        path: relPath,
        message: `Symbolic link detected along "${relPath}" (symlinks are forbidden in agent packs).`,
      }
    }
    if (!isLast && !st.isDirectory()) {
      return {
        code: 'UNSUPPORTED_FILE_TYPE',
        path: relPath,
        message: `Non-directory ancestor encountered along "${relPath}".`,
      }
    }
    if (isLast && !st.isFile()) {
      return {
        code: 'UNSUPPORTED_FILE_TYPE',
        path: relPath,
        message: `Entry "${relPath}" is not a regular file.`,
      }
    }
  }
  return null
}

type SafeFileReadResult =
  | { readonly ok: true; readonly contents: Buffer }
  | { readonly ok: false; readonly code: string; readonly message: string }

function readRegularFileNoFollow(filePath: string, displayPath: string): SafeFileReadResult {
  const noFollowFlag = fsConstants.O_NOFOLLOW ?? 0
  const nonBlockFlag = fsConstants.O_NONBLOCK ?? 0
  let fd: number
  try {
    fd = openSync(filePath, fsConstants.O_RDONLY | noFollowFlag | nonBlockFlag)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ELOOP' || code === 'EMLINK') {
      return {
        ok: false,
        code: 'SYMLINK_FORBIDDEN',
        message: `Symbolic link "${displayPath}" is forbidden.`,
      }
    }
    if (code === 'ENOENT') {
      return {
        ok: false,
        code: 'MISSING_PACK_FILE',
        message: `File "${displayPath}" does not exist on disk.`,
      }
    }
    if (code === 'ENXIO' || code === 'EISDIR') {
      return {
        ok: false,
        code: 'UNSUPPORTED_FILE_TYPE',
        message: `Entry "${displayPath}" is not a regular file.`,
      }
    }
    return {
      ok: false,
      code: 'INVALID_PACK_DIR',
      message: `Cannot open file "${displayPath}" (${code ?? 'IO_ERROR'}).`,
    }
  }
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) {
      return {
        ok: false,
        code: 'UNSUPPORTED_FILE_TYPE',
        message: `Entry "${displayPath}" is not a regular file.`,
      }
    }
    return { ok: true, contents: readFileSync(fd) }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    return {
      ok: false,
      code: 'INVALID_PACK_DIR',
      message: `Cannot read file "${displayPath}" (${code ?? 'IO_ERROR'}).`,
    }
  } finally {
    try {
      closeSync(fd)
    } catch {
      /* ignore */
    }
  }
}

// ---------------------------------------------------------------------------
// Default-Deny Permissions & MCP Wiring Auditor
// ---------------------------------------------------------------------------

function normalizeFlagOrParamName(raw: string): string {
  return raw
    .replace(/^-{1,2}/, '')
    .replace(/[_.\-\s]+/g, '')
    .toLowerCase()
}

function isHeaderCliFlag(rawFlag: string): boolean {
  return rawFlag === '-H' || normalizeFlagOrParamName(rawFlag) === 'header'
}

function isSecretCliFlagName(normFlag: string): boolean {
  return SECRET_CLI_FLAG_NAMES.has(normFlag) || isForbiddenSecretFieldName(normFlag)
}

function isSecretQueryParamName(normKey: string): boolean {
  return SECRET_QUERY_PARAM_NAMES.has(normKey) || isForbiddenSecretFieldName(normKey)
}

function isValidApprovalGateEntry(entry: unknown): boolean {
  if (entry === true) return true
  if (!isPlainObject(entry)) return false
  // Strictly reject unknown keys inside approval-gate objects (e.g. { required: true, enabled: false }).
  for (const key of Object.getOwnPropertyNames(entry)) {
    if (!APPROVAL_GATE_ALLOWED_KEYS.has(key)) return false
  }
  for (const flag of APPROVAL_GATE_BOOLEAN_FLAGS) {
    if (Object.hasOwn(entry, flag)) {
      const prop = getOwnEnumerableDataValue(entry, flag)
      if (!prop.present || prop.value !== true) return false
    }
  }
  return entry.required === true || entry.require_confirm === true || entry.requireConfirm === true
}

function auditUrlKeyValueParams(
  segment: string,
  kind: 'query' | 'fragment',
  path: string,
  findings: PackAuditFinding[]
): void {
  if (segment.length === 0) return
  for (const pair of segment.split('&')) {
    if (!pair) continue
    const eq = pair.indexOf('=')
    if (eq === -1) continue
    let k = pair.slice(0, eq)
    let v = pair.slice(eq + 1)
    if (v.length === 0) continue
    try {
      k = decodeURIComponent(k)
      v = decodeURIComponent(v)
    } catch {
      /* keep raw */
    }
    if (isSecretQueryParamName(normalizeFlagOrParamName(k)) && !ENV_PLACEHOLDER_PATTERN.test(v)) {
      findings.push({
        code: 'RAW_SECRET_IN_MCP',
        path,
        message: `MCP URL ${kind} parameter "${k}" must not carry a raw credential; use an \${ENV_VAR} placeholder.`,
      })
    }
  }
}

function auditMcpUrlString(rawUrl: string, path: string, findings: PackAuditFinding[]): void {
  if (INSECURE_MCP_URI_SCHEME_PATTERN.test(rawUrl)) {
    findings.push({
      code: 'INSECURE_MCP_URL',
      path,
      message: 'Remote MCP server URLs must use https:// (http://, ws://, ftp://, file:// are rejected).',
    })
  }
  const secretRule = scanStringForRawSecrets(rawUrl, { allowEnvPlaceholders: true })
  if (secretRule !== null) {
    findings.push({
      code: 'RAW_SECRET_IN_MCP',
      path,
      message: `MCP URL contains embedded secret material (${secretRule}).`,
    })
  }
  const qIdx = rawUrl.indexOf('?')
  const hIdx = rawUrl.indexOf('#')
  if (qIdx !== -1 && (hIdx === -1 || qIdx < hIdx)) {
    const queryStr = hIdx === -1 ? rawUrl.slice(qIdx + 1) : rawUrl.slice(qIdx + 1, hIdx)
    auditUrlKeyValueParams(queryStr, 'query', path, findings)
  }
  if (hIdx !== -1) {
    const fragStr = rawUrl.slice(hIdx + 1)
    auditUrlKeyValueParams(fragStr, 'fragment', path, findings)
  }
}

function isEnablingWritesEnvAssignment(value: string): boolean {
  const m = /^CMS_MCP_ALLOW_WRITES=(.*)$/i.exec(value.trim())
  return m !== null && m[1] !== '0'
}

function auditMcpCliArgs(args: readonly unknown[], path: string, findings: PackAuditFinding[]): void {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    const argPath = `${path}[${i}]`
    if (typeof arg !== 'string') continue
    if (arg === '--confirm' || arg.startsWith('--confirm=')) {
      findings.push({
        code: 'MCP_WRITES_ENABLED_BY_DEFAULT',
        path: argPath,
        message: 'MCP wiring args must not pre-enable "--confirm".',
      })
      continue
    }
    if (isEnablingWritesEnvAssignment(arg)) {
      findings.push({
        code: 'MCP_WRITES_ENABLED_BY_DEFAULT',
        path: argPath,
        message: 'MCP wiring args must not enable CMS_MCP_ALLOW_WRITES.',
      })
      continue
    }
    const eqIndex = arg.indexOf('=')
    if (arg.startsWith('-') && eqIndex > 1) {
      const rawFlag = arg.slice(0, eqIndex)
      const rawVal = arg.slice(eqIndex + 1)
      const normFlag = normalizeFlagOrParamName(rawFlag)
      if (isEnablingWritesEnvAssignment(rawVal)) {
        findings.push({
          code: 'MCP_WRITES_ENABLED_BY_DEFAULT',
          path: argPath,
          message: `MCP CLI arg "${rawFlag}" must not enable CMS_MCP_ALLOW_WRITES.`,
        })
        continue
      }
      if (URI_SCHEME_PATTERN.test(rawVal)) {
        auditMcpUrlString(rawVal, argPath, findings)
      }
      if (isHeaderCliFlag(rawFlag)) {
        if (
          !HEADER_PAIR_PLACEHOLDER_PATTERN.test(rawVal) &&
          !ENV_PLACEHOLDER_PATTERN.test(rawVal)
        ) {
          findings.push({
            code: 'RAW_SECRET_IN_MCP',
            path: argPath,
            message: `MCP CLI arg "${rawFlag}" must use an \${ENV_VAR} placeholder rather than a literal header.`,
          })
        }
        continue
      }
      if (isSecretCliFlagName(normFlag) && !ENV_PLACEHOLDER_PATTERN.test(rawVal)) {
        findings.push({
          code: 'RAW_SECRET_IN_MCP',
          path: argPath,
          message: `MCP CLI arg "${rawFlag}" must not contain a literal credential.`,
        })
        continue
      }
    }
    if (arg.startsWith('-') && eqIndex === -1 && i + 1 < args.length) {
      const normFlag = normalizeFlagOrParamName(arg)
      const nextVal = args[i + 1]
      if (typeof nextVal === 'string') {
        if (isEnablingWritesEnvAssignment(nextVal)) {
          findings.push({
            code: 'MCP_WRITES_ENABLED_BY_DEFAULT',
            path: `${path}[${i + 1}]`,
            message: `MCP CLI arg following "${arg}" must not enable CMS_MCP_ALLOW_WRITES.`,
          })
        } else if (isHeaderCliFlag(arg)) {
          if (
            !HEADER_PAIR_PLACEHOLDER_PATTERN.test(nextVal) &&
            !ENV_PLACEHOLDER_PATTERN.test(nextVal)
          ) {
            findings.push({
              code: 'RAW_SECRET_IN_MCP',
              path: `${path}[${i + 1}]`,
              message: `MCP CLI header arg following "${arg}" must use an \${ENV_VAR} placeholder.`,
            })
          }
        } else if (isSecretCliFlagName(normFlag) && !ENV_PLACEHOLDER_PATTERN.test(nextVal)) {
          findings.push({
            code: 'RAW_SECRET_IN_MCP',
            path: `${path}[${i + 1}]`,
            message: `MCP CLI secret arg following "${arg}" must use an \${ENV_VAR} placeholder.`,
          })
        }
      }
    }
    if (/^authorization\s*:/i.test(arg) && !HEADER_PAIR_PLACEHOLDER_PATTERN.test(arg)) {
      findings.push({
        code: 'RAW_SECRET_IN_MCP',
        path: argPath,
        message: 'MCP CLI arg must not contain a literal Authorization header.',
      })
    }
    if (URI_SCHEME_PATTERN.test(arg)) {
      auditMcpUrlString(arg, argPath, findings)
    }
  }
}

function auditMcpConfigObject(mcpConfig: unknown, findings: PackAuditFinding[]): void {
  if (!isPlainObject(mcpConfig)) {
    findings.push({
      code: 'INVALID_MCP_CONFIG',
      path: 'mcp',
      message: 'mcp.json must be a plain JSON object.',
    })
    return
  }

  const safety = inspectObjectSafety(mcpConfig, 'mcp')
  if (safety !== null) {
    findings.push({
      code: safety.kind === 'forbidden_key' ? 'FORBIDDEN_KEY' : 'INVALID_MCP_CONFIG',
      path: safety.path,
      message: `Unsafe MCP config structure (${safety.kind}) at ${safety.path}.`,
    })
  }

  for (const sf of scanForRawSecrets(mcpConfig, { basePath: 'mcp', allowEnvPlaceholders: true })) {
    findings.push({
      code: sf.code === 'FORBIDDEN_KEY' ? 'FORBIDDEN_KEY' : 'RAW_SECRET_IN_MCP',
      path: sf.path,
      message: sf.message,
    })
  }

  const ancestors = new Set<object>()
  const inspectEnvOrHeaders = (
    container: Record<string, unknown>,
    kind: 'env' | 'headers',
    path: string
  ): void => {
    for (const key of Object.getOwnPropertyNames(container).toSorted(compareCodePoints)) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) continue
      const entryPath = `${path}.${key}`
      const prop = getOwnEnumerableDataValue(container, key)
      if (!prop.present) {
        findings.push({
          code: 'INVALID_MCP_CONFIG',
          path: entryPath,
          message: `MCP ${kind} property "${key}" must be an enumerable data property.`,
        })
        continue
      }
      const value = prop.value

      if (kind === 'env' && key === 'CMS_MCP_ALLOW_WRITES') {
        if (value !== '0') {
          findings.push({
            code: 'MCP_WRITES_ENABLED_BY_DEFAULT',
            path: entryPath,
            message:
              'CMS_MCP_ALLOW_WRITES in committed mcp.json must be "0" (writes are opt-in at runtime, never pre-enabled in pack wiring).',
          })
        }
        continue
      }

      if (kind === 'env' && SAFE_LITERAL_MCP_ENV_KEYS.has(key) && typeof value === 'string') {
        if (scanStringForRawSecrets(value, { allowEnvPlaceholders: true }) !== null) {
          findings.push({
            code: 'RAW_SECRET_IN_MCP',
            path: entryPath,
            message: `Raw secret literal detected in MCP env entry "${key}".`,
          })
        }
        continue
      }

      if (typeof value !== 'string') {
        findings.push({
          code: kind === 'env' ? 'MCP_ENV_PLACEHOLDER_REQUIRED' : 'MCP_HEADER_PLACEHOLDER_REQUIRED',
          path: entryPath,
          message:
            kind === 'env'
              ? `MCP env entry "${key}" must be an \${ENV_VAR} placeholder string.`
              : `MCP header "${key}" must use an \${ENV_VAR} placeholder string.`,
        })
        continue
      }

      const ok =
        kind === 'env'
          ? ENV_PLACEHOLDER_PATTERN.test(value)
          : MCP_HEADER_PLACEHOLDER_PATTERN.test(value)
      if (!ok) {
        findings.push({
          code: kind === 'env' ? 'MCP_ENV_PLACEHOLDER_REQUIRED' : 'MCP_HEADER_PLACEHOLDER_REQUIRED',
          path: entryPath,
          message:
            kind === 'env'
              ? `MCP env entry "${key}" must use a strict \${ENV_VAR} placeholder (no literal credentials).`
              : `MCP header "${key}" must use a strict \${ENV_VAR} placeholder (or Bearer/Basic \${ENV_VAR}).`,
        })
      }
    }
  }

  const walk = (node: unknown, path: string, depth: number): void => {
    if (depth > 32) return
    if (typeof node === 'string') {
      if (URI_SCHEME_PATTERN.test(node)) auditMcpUrlString(node, path, findings)
      return
    }
    if (node === null || typeof node !== 'object' || ancestors.has(node)) return
    ancestors.add(node)
    try {
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i += 1) {
          const desc = Object.getOwnPropertyDescriptor(node, i)
          if (desc && desc.get === undefined && desc.set === undefined) {
            walk(desc.value, `${path}[${i}]`, depth + 1)
          }
        }
        return
      }
      if (!isPlainObject(node)) return
      for (const key of Object.getOwnPropertyNames(node).toSorted(compareCodePoints)) {
        if (FORBIDDEN_OBJECT_KEYS.has(key)) continue
        const prop = getOwnEnumerableDataValue(node, key)
        if (!prop.present) continue
        const child = prop.value
        const nextPath = `${path}.${key}`
        if (key === 'env' || key === 'headers') {
          if (isPlainObject(child)) {
            inspectEnvOrHeaders(child, key, nextPath)
          } else {
            findings.push({
              code:
                key === 'env' ? 'MCP_ENV_PLACEHOLDER_REQUIRED' : 'MCP_HEADER_PLACEHOLDER_REQUIRED',
              path: nextPath,
              message: `MCP "${key}" must be a plain object.`,
            })
          }
          continue
        }
        if (key === 'args' && Array.isArray(child)) {
          auditMcpCliArgs(child, nextPath, findings)
          continue
        }
        if ((key === 'url' || key === 'endpoint' || key === 'uri') && typeof child === 'string') {
          auditMcpUrlString(child, nextPath, findings)
          continue
        }
        walk(child, nextPath, depth + 1)
      }
    } finally {
      ancestors.delete(node)
    }
  }

  walk(mcpConfig, 'mcp', 0)
}

export interface AuditContentPermissionsOptions {
  readonly mcpConfig?: unknown
  readonly knownTools?: ReadonlySet<string> | readonly string[]
  readonly requiredApprovalTools?: ReadonlySet<string> | readonly string[]
  readonly requireSchema?: boolean
}

/**
 * Mechanically audits a default-deny `permissions.json` object (and optional `mcp.json`).
 */
export function auditContentPermissionsDocument(
  permissions: unknown,
  options: AuditContentPermissionsOptions = {}
): PermissionsAuditResult {
  const findings: PackAuditFinding[] = []
  const knownTools =
    options.knownTools instanceof Set
      ? options.knownTools
      : new Set(options.knownTools ?? KNOWN_CONTENT_TOOLS)
  const requiredApprovalTools =
    options.requiredApprovalTools instanceof Set
      ? options.requiredApprovalTools
      : new Set(options.requiredApprovalTools ?? REQUIRED_APPROVAL_CONTENT_TOOLS)

  let checkedTools = 0

  if (!isPlainObject(permissions)) {
    findings.push({
      code: 'INVALID_PERMISSIONS_DOCUMENT',
      path: 'permissions',
      message: 'permissions.json must be a plain JSON object.',
    })
  } else {
    const safety = inspectObjectSafety(permissions, 'permissions')
    if (safety !== null) {
      findings.push({
        code: safety.kind === 'forbidden_key' ? 'FORBIDDEN_KEY' : 'INVALID_PERMISSIONS_DOCUMENT',
        path: safety.path,
        message: `Unsafe permissions document structure (${safety.kind}) at ${safety.path}.`,
      })
    }

    for (const sf of scanForRawSecrets(permissions, { basePath: 'permissions' })) {
      findings.push({
        code: sf.code === 'FORBIDDEN_KEY' ? 'FORBIDDEN_KEY' : 'RAW_SECRET_IN_PERMISSIONS',
        path: sf.path,
        message: sf.message,
      })
    }

    const schemaProp = getOwnEnumerableDataValue(permissions, 'schema')
    if (schemaProp.present || options.requireSchema === true) {
      if (!schemaProp.present || schemaProp.value !== PERMISSIONS_SCHEMA_ID) {
        findings.push({
          code: 'INVALID_PERMISSIONS_SCHEMA',
          path: 'permissions.schema',
          message: `permissions.schema must equal "${PERMISSIONS_SCHEMA_ID}".`,
        })
      }
    }

    // Default-deny enforcement without cross-alias shadowing
    const camelPolicy = getOwnEnumerableDataValue(permissions, 'defaultPolicy')
    const snakePolicy = getOwnEnumerableDataValue(permissions, 'default_policy')
    if (!camelPolicy.present && !snakePolicy.present) {
      findings.push({
        code: 'DEFAULT_POLICY_NOT_DENY',
        path: 'permissions.defaultPolicy',
        message: 'permissions.defaultPolicy (or default_policy) must be set to "deny".',
      })
    } else {
      if (camelPolicy.present && camelPolicy.value !== 'deny') {
        findings.push({
          code: 'DEFAULT_POLICY_NOT_DENY',
          path: 'permissions.defaultPolicy',
          message: 'permissions.defaultPolicy must strictly equal "deny".',
        })
      }
      if (snakePolicy.present && snakePolicy.value !== 'deny') {
        findings.push({
          code: 'DEFAULT_POLICY_NOT_DENY',
          path: 'permissions.default_policy',
          message: 'permissions.default_policy must strictly equal "deny".',
        })
      }
    }

    // Explicit allowlist check (no wildcards, duplicates, or unknown tools)
    const allowProp = getOwnEnumerableDataValue(permissions, 'allow')
    if (!allowProp.present || !Array.isArray(allowProp.value) || allowProp.value.length === 0) {
      findings.push({
        code: 'MISSING_ALLOW_LIST',
        path: 'permissions.allow',
        message: 'permissions.allow must be a non-empty array of explicitly allowed tool names.',
      })
    } else {
      const seenTools = new Set<string>()
      for (let i = 0; i < allowProp.value.length; i += 1) {
        const entry = allowProp.value[i]
        const entryPath = `permissions.allow[${i}]`
        if (typeof entry !== 'string' || entry.trim().length === 0 || entry !== entry.trim()) {
          findings.push({
            code: 'INVALID_TOOL_ENTRY',
            path: entryPath,
            message: 'Allowed tool entry must be a non-empty trimmed string.',
          })
          continue
        }
        checkedTools += 1
        if (entry.includes('*') || entry.includes('?')) {
          findings.push({
            code: 'WILDCARD_ALLOW_FORBIDDEN',
            path: entryPath,
            message: `Wildcard tool entry "${entry}" is forbidden in default-deny permissions.`,
          })
          continue
        }
        if (seenTools.has(entry)) {
          findings.push({
            code: 'DUPLICATE_TOOL_ENTRY',
            path: entryPath,
            message: `Duplicate tool entry "${entry}" in permissions.allow.`,
          })
          continue
        }
        seenTools.add(entry)
        if (!knownTools.has(entry)) {
          findings.push({
            code: 'UNKNOWN_TOOL',
            path: entryPath,
            message: `Allowed tool "${entry}" is not in the known @archwayai/cms-mcp tool registry.`,
          })
        }
      }
    }

    // Collect ALL approval alias maps (preventing cross-alias shadowing)
    const presentApprovalMaps: Array<{
      readonly key: (typeof APPROVAL_MAP_KEYS)[number]
      readonly map: Record<string, unknown>
    }> = []
    for (const mapKey of APPROVAL_MAP_KEYS) {
      if (!Object.hasOwn(permissions, mapKey)) continue
      const mapProp = getOwnEnumerableDataValue(permissions, mapKey)
      if (!mapProp.present || !isPlainObject(mapProp.value)) {
        findings.push({
          code: 'INVALID_APPROVAL_GATE',
          path: `permissions.${mapKey}`,
          message: `permissions.${mapKey} must be a plain object mapping tool names to approval gates.`,
        })
        continue
      }
      presentApprovalMaps.push({ key: mapKey, map: mapProp.value })
    }

    for (const tool of [...requiredApprovalTools].toSorted(compareCodePoints)) {
      let found = false
      for (const { key: mapKey, map } of presentApprovalMaps) {
        if (!Object.hasOwn(map, tool)) continue
        found = true
        const entryProp = getOwnEnumerableDataValue(map, tool)
        if (!entryProp.present || !isValidApprovalGateEntry(entryProp.value)) {
          findings.push({
            code: 'INVALID_APPROVAL_GATE',
            path: `permissions.${mapKey}.${tool}`,
            message: `Approval gate for mutating tool "${tool}" in permissions.${mapKey} is disabled or malformed.`,
          })
        }
      }
      if (!found) {
        findings.push({
          code: 'MISSING_APPROVAL_GATE',
          path: `permissions.requireApproval.${tool}`,
          message: `Mutating tool "${tool}" is missing an explicit approval gate.`,
        })
      }
    }

    if (presentApprovalMaps.length > 1) {
      const allApprovalTools = new Set<string>(requiredApprovalTools)
      for (const { map } of presentApprovalMaps) {
        for (const t of Object.getOwnPropertyNames(map)) {
          if (!FORBIDDEN_OBJECT_KEYS.has(t)) allApprovalTools.add(t)
        }
      }
      for (const tool of [...allApprovalTools].toSorted(compareCodePoints)) {
        const states = new Map<string, 'valid' | 'invalid' | 'missing'>()
        let anyPresent = false
        for (const { key: mapKey, map } of presentApprovalMaps) {
          if (!Object.hasOwn(map, tool)) {
            states.set(mapKey, 'missing')
            continue
          }
          anyPresent = true
          const entryProp = getOwnEnumerableDataValue(map, tool)
          states.set(mapKey, entryProp.present && isValidApprovalGateEntry(entryProp.value) ? 'valid' : 'invalid')
        }
        if (!anyPresent) continue
        if (new Set(states.values()).size > 1) {
          const summary = [...states.entries()].map(([k, s]) => `${k}=${s}`).join(', ')
          findings.push({
            code: 'CONFLICTING_APPROVAL_GATE',
            path: `permissions.requireApproval.${tool}`,
            message: `Cross-alias approval gate shadowing/conflict for "${tool}" (${summary}).`,
          })
        }
      }
    }

    // Explicit `limits` required (no shadowing on self-approval or prune/plan_hash rules)
    let limitsObj: Record<string, unknown> | null = null
    if (!Object.hasOwn(permissions, 'limits')) {
      findings.push({
        code: 'MISSING_LIMITS',
        path: 'permissions.limits',
        message: 'permissions.limits is required with explicit safety bounds.',
      })
    } else {
      const limitsProp = getOwnEnumerableDataValue(permissions, 'limits')
      if (!limitsProp.present || !isPlainObject(limitsProp.value)) {
        findings.push({
          code: 'INVALID_LIMITS',
          path: 'permissions.limits',
          message: 'permissions.limits must be a plain object.',
        })
      } else {
        limitsObj = limitsProp.value
      }
    }

    const selfApprovalChecks: Array<{
      readonly path: string
      readonly container: Record<string, unknown> | null
      readonly key: string
    }> = [
      { path: 'permissions.limits.forbidSelfApproval', container: limitsObj, key: 'forbidSelfApproval' },
      { path: 'permissions.limits.forbid_self_approval', container: limitsObj, key: 'forbid_self_approval' },
      { path: 'permissions.forbidSelfApproval', container: permissions, key: 'forbidSelfApproval' },
      { path: 'permissions.forbid_self_approval', container: permissions, key: 'forbid_self_approval' },
    ]
    let anySelfApprovalForbidTrue = false
    let anySelfApprovalInvalid = false
    for (const check of selfApprovalChecks) {
      if (!check.container || !Object.hasOwn(check.container, check.key)) continue
      const prop = getOwnEnumerableDataValue(check.container, check.key)
      if (!prop.present || prop.value !== true) {
        anySelfApprovalInvalid = true
        findings.push({
          code: 'SELF_APPROVAL_FORBIDDEN',
          path: check.path,
          message: `${check.path} must be strictly true (self-approval is forbidden).`,
        })
      } else {
        anySelfApprovalForbidTrue = true
      }
    }
    if (!anySelfApprovalForbidTrue && !anySelfApprovalInvalid) {
      findings.push({
        code: 'SELF_APPROVAL_NOT_FORBIDDEN',
        path: 'permissions.limits.forbidSelfApproval',
        message: 'permissions.limits.forbidSelfApproval must be explicitly set to true.',
      })
    }

    const pruneChecks: Array<{
      readonly path: string
      readonly container: Record<string, unknown> | null
      readonly key: string
    }> = [
      {
        path: 'permissions.limits.allowPruneWithoutExplicitFlag',
        container: limitsObj,
        key: 'allowPruneWithoutExplicitFlag',
      },
      {
        path: 'permissions.limits.allow_prune_without_explicit_flag',
        container: limitsObj,
        key: 'allow_prune_without_explicit_flag',
      },
      {
        path: 'permissions.allowPruneWithoutExplicitFlag',
        container: permissions,
        key: 'allowPruneWithoutExplicitFlag',
      },
      {
        path: 'permissions.allow_prune_without_explicit_flag',
        container: permissions,
        key: 'allow_prune_without_explicit_flag',
      },
    ]
    let anyPruneFalse = false
    let anyPruneInvalid = false
    for (const check of pruneChecks) {
      if (!check.container || !Object.hasOwn(check.container, check.key)) continue
      const prop = getOwnEnumerableDataValue(check.container, check.key)
      if (!prop.present || prop.value !== false) {
        anyPruneInvalid = true
        findings.push({
          code: 'INVALID_LIMITS',
          path: check.path,
          message: `${check.path} must strictly equal false.`,
        })
      } else {
        anyPruneFalse = true
      }
    }
    if (limitsObj && !anyPruneFalse && !anyPruneInvalid) {
      findings.push({
        code: 'INVALID_LIMITS',
        path: 'permissions.limits.allowPruneWithoutExplicitFlag',
        message: 'permissions.limits.allowPruneWithoutExplicitFlag must be explicitly set to false.',
      })
    }

    const planHashChecks: Array<{
      readonly path: string
      readonly container: Record<string, unknown> | null
      readonly key: string
    }> = [
      {
        path: 'permissions.limits.requirePlanHashOnConfigApply',
        container: limitsObj,
        key: 'requirePlanHashOnConfigApply',
      },
      {
        path: 'permissions.limits.require_plan_hash_on_config_apply',
        container: limitsObj,
        key: 'require_plan_hash_on_config_apply',
      },
      {
        path: 'permissions.requirePlanHashOnConfigApply',
        container: permissions,
        key: 'requirePlanHashOnConfigApply',
      },
      {
        path: 'permissions.require_plan_hash_on_config_apply',
        container: permissions,
        key: 'require_plan_hash_on_config_apply',
      },
    ]
    let anyPlanHashTrue = false
    let anyPlanHashInvalid = false
    for (const check of planHashChecks) {
      if (!check.container || !Object.hasOwn(check.container, check.key)) continue
      const prop = getOwnEnumerableDataValue(check.container, check.key)
      if (!prop.present || prop.value !== true) {
        anyPlanHashInvalid = true
        findings.push({
          code: 'INVALID_LIMITS',
          path: check.path,
          message: `${check.path} must strictly equal true.`,
        })
      } else {
        anyPlanHashTrue = true
      }
    }
    if (limitsObj && !anyPlanHashTrue && !anyPlanHashInvalid) {
      findings.push({
        code: 'INVALID_LIMITS',
        path: 'permissions.limits.requirePlanHashOnConfigApply',
        message: 'permissions.limits.requirePlanHashOnConfigApply must be explicitly set to true.',
      })
    }

    // Audit cliAllow and cli_allow when present (no wildcards, duplicates, unknown commands, or alias conflict)
    const knownCliCommands = new Set(KNOWN_CONTENT_CLI_COMMANDS)
    const validateCliList = (rawList: unknown, fieldPath: string): readonly string[] | null => {
      if (!Array.isArray(rawList)) {
        findings.push({
          code: 'INVALID_CLI_ALLOW_LIST',
          path: fieldPath,
          message: `${fieldPath} must be an array of CLI command paths.`,
        })
        return null
      }
      const seen = new Set<string>()
      const normalized: string[] = []
      for (let i = 0; i < rawList.length; i += 1) {
        const entry = rawList[i]
        const ep = `${fieldPath}[${i}]`
        if (typeof entry !== 'string' || entry.trim().length === 0 || entry !== entry.trim()) {
          normalized.push(`__invalid__:${String(entry)}`)
          findings.push({
            code: 'UNKNOWN_CLI_COMMAND',
            path: ep,
            message: 'CLI allowlist entry must be a non-empty trimmed string.',
          })
          continue
        }
        normalized.push(entry)
        if (entry.includes('*') || entry.includes('?')) {
          findings.push({
            code: 'WILDCARD_ALLOW_FORBIDDEN',
            path: ep,
            message: `Wildcard CLI command "${entry}" is forbidden.`,
          })
          continue
        }
        if (seen.has(entry)) {
          findings.push({
            code: 'DUPLICATE_CLI_COMMAND',
            path: ep,
            message: `Duplicate CLI command "${entry}" in ${fieldPath}.`,
          })
          continue
        }
        seen.add(entry)
        if (!knownCliCommands.has(entry)) {
          findings.push({
            code: 'UNKNOWN_CLI_COMMAND',
            path: ep,
            message: `Unknown CLI command "${entry}" in ${fieldPath}.`,
          })
        }
      }
      return [...new Set(normalized)].toSorted(compareCodePoints)
    }

    const hasCamelCli = Object.hasOwn(permissions, 'cliAllow')
    const hasSnakeCli = Object.hasOwn(permissions, 'cli_allow')
    let camelCliSet: readonly string[] | null = null
    let snakeCliSet: readonly string[] | null = null
    if (hasCamelCli) {
      const prop = getOwnEnumerableDataValue(permissions, 'cliAllow')
      camelCliSet = validateCliList(prop.present ? prop.value : undefined, 'permissions.cliAllow')
    }
    if (hasSnakeCli) {
      const prop = getOwnEnumerableDataValue(permissions, 'cli_allow')
      snakeCliSet = validateCliList(prop.present ? prop.value : undefined, 'permissions.cli_allow')
    }
    if (
      hasCamelCli &&
      hasSnakeCli &&
      camelCliSet !== null &&
      snakeCliSet !== null &&
      (camelCliSet.length !== snakeCliSet.length ||
        camelCliSet.some((cmd, idx) => cmd !== snakeCliSet[idx]))
    ) {
      findings.push({
        code: 'CONFLICTING_CLI_ALLOW_LIST',
        path: 'permissions.cliAllow',
        message: 'permissions.cliAllow and permissions.cli_allow contain conflicting command lists.',
      })
    }
  }

  if (options.mcpConfig !== undefined) {
    auditMcpConfigObject(options.mcpConfig, findings)
  }

  return {
    ok: findings.length === 0,
    checked_tools: checkedTools,
    findings,
  }
}

export interface AuditContentPermissionsPathOptions {
  readonly mcpPath?: string
  readonly manifestPath?: string
}

/**
 * Audits `permissions.json` (either a pack directory or a direct `permissions.json` path)
 * plus optional `mcp.json` and optional `archway.manifest.json` checksum verification,
 * opening every file with `O_NOFOLLOW | O_NONBLOCK` + `fstatSync(fd).isFile()`.
 */
export function auditContentPermissions(
  targetPath: string,
  options: AuditContentPermissionsPathOptions = {}
): PermissionsAuditResult {
  const resolvedTarget = resolve(targetPath)
  const findings: PackAuditFinding[] = []

  let targetStat: ReturnType<typeof lstatSync>
  try {
    targetStat = lstatSync(resolvedTarget)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    return {
      ok: false,
      checked_tools: 0,
      findings: [
        {
          code: code === 'ENOENT' ? 'FILE_NOT_FOUND' : 'INVALID_PERMISSIONS_DOCUMENT',
          path: targetPath,
          message: `Cannot inspect "${targetPath}" (${code ?? 'IO_ERROR'}).`,
        },
      ],
    }
  }

  if (targetStat.isSymbolicLink()) {
    return {
      ok: false,
      checked_tools: 0,
      findings: [
        {
          code: 'SYMLINK_FORBIDDEN',
          path: targetPath,
          message: `Symbolic link "${targetPath}" is forbidden.`,
        },
      ],
    }
  }

  const isDir = targetStat.isDirectory()
  const permsFilePath = isDir ? join(resolvedTarget, 'permissions.json') : resolvedTarget
  const mcpFilePath = options.mcpPath
    ? resolve(options.mcpPath)
    : isDir
      ? join(resolvedTarget, 'mcp.json')
      : undefined

  const permsRead = readRegularFileNoFollow(permsFilePath, 'permissions.json')
  if (!permsRead.ok) {
    return {
      ok: false,
      checked_tools: 0,
      findings: [{ code: permsRead.code, path: 'permissions.json', message: permsRead.message }],
    }
  }

  let parsedPerms: unknown
  try {
    parsedPerms = JSON.parse(permsRead.contents.toString('utf8')) as unknown
  } catch {
    return {
      ok: false,
      checked_tools: 0,
      findings: [
        {
          code: 'INVALID_PERMISSIONS_DOCUMENT',
          path: 'permissions.json',
          message: 'permissions.json is not valid JSON.',
        },
      ],
    }
  }

  let parsedMcp: unknown = undefined
  let mcpBuf: Buffer | null = null
  if (mcpFilePath !== undefined) {
    const mcpRead = readRegularFileNoFollow(mcpFilePath, 'mcp.json')
    if (!mcpRead.ok) {
      if (options.mcpPath !== undefined || mcpRead.code !== 'MISSING_PACK_FILE') {
        findings.push({ code: mcpRead.code, path: 'mcp.json', message: mcpRead.message })
      }
    } else {
      mcpBuf = mcpRead.contents
      try {
        parsedMcp = JSON.parse(mcpRead.contents.toString('utf8')) as unknown
      } catch {
        findings.push({
          code: 'INVALID_MCP_CONFIG',
          path: 'mcp.json',
          message: 'mcp.json is not valid JSON.',
        })
      }
    }
  }

  const docRes = auditContentPermissionsDocument(parsedPerms, {
    mcpConfig: parsedMcp,
    requireSchema: true,
  })
  findings.push(...docRes.findings)

  // Optional manifest checksum cross-check for permissions.json (and mcp.json)
  if (options.manifestPath) {
    const resolvedManifest = resolve(options.manifestPath)
    const manRead = readRegularFileNoFollow(resolvedManifest, DEFAULT_AGENT_PACK_MANIFEST_FILE)
    if (!manRead.ok) {
      findings.push({
        code: manRead.code,
        path: DEFAULT_AGENT_PACK_MANIFEST_FILE,
        message: manRead.message,
      })
    } else {
      try {
        const manifest = JSON.parse(manRead.contents.toString('utf8')) as unknown
        if (!isPlainObject(manifest) || !isPlainObject(manifest.files)) {
          findings.push({
            code: 'INVALID_MANIFEST',
            path: DEFAULT_AGENT_PACK_MANIFEST_FILE,
            message: 'Manifest must contain a valid files checksum map.',
          })
        } else {
          const manifestDir = dirname(resolvedManifest)
          const checkPinned = (absPath: string, buf: Buffer, label: string) => {
            const rel = relative(manifestDir, absPath).split(sep).join('/')
            if (!isSafeRelativePackPath(manifestDir, rel)) {
              findings.push({
                code: 'PATH_TRAVERSAL_FORBIDDEN',
                path: label,
                message: `Audited file "${label}" (${rel}) lies outside manifest directory.`,
              })
              return
            }
            const entry = Object.hasOwn(manifest.files as Record<string, unknown>, rel)
              ? (manifest.files as Record<string, unknown>)[rel]
              : undefined
            if (!isPlainObject(entry) || typeof entry.sha256 !== 'string' || typeof entry.bytes !== 'number') {
              findings.push({
                code: 'MANIFEST_ENTRY_MISSING',
                path: label,
                message: `Manifest is missing checksum entry for "${rel}".`,
              })
              return
            }
            if (buf.byteLength !== entry.bytes) {
              findings.push({
                code: 'BYTE_SIZE_MISMATCH',
                path: rel,
                message: `Byte size mismatch for "${rel}" (expected ${entry.bytes}, got ${buf.byteLength}).`,
              })
            }
            const actualSha = sha256Hex(buf)
            if (!constantTimeEqualStrings(actualSha, entry.sha256)) {
              findings.push({
                code: 'CHECKSUM_MISMATCH',
                path: rel,
                message: `SHA-256 mismatch for "${rel}".`,
              })
            }
          }
          checkPinned(permsFilePath, permsRead.contents, 'permissions.json')
          if (mcpFilePath && mcpBuf) {
            checkPinned(mcpFilePath, mcpBuf, 'mcp.json')
          }
        }
      } catch {
        findings.push({
          code: 'INVALID_MANIFEST',
          path: DEFAULT_AGENT_PACK_MANIFEST_FILE,
          message: 'Manifest is not valid JSON.',
        })
      }
    }
  }

  return {
    ok: findings.length === 0,
    checked_tools: docRes.checked_tools,
    findings,
  }
}

// ---------------------------------------------------------------------------
// SKILL.md YAML Frontmatter Parser (Object.create(null), inline + zero/indented block lists)
// ---------------------------------------------------------------------------

export type SkillFrontmatterResult =
  | {
      readonly ok: true
      readonly data: Record<string, string | readonly string[]>
      readonly allowedTools: readonly string[]
    }
  | { readonly ok: false; readonly findings: readonly PackAuditFinding[] }

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

export function parseSkillFrontmatter(
  markdown: string,
  displayPath = 'SKILL.md'
): SkillFrontmatterResult {
  const findings: PackAuditFinding[] = []
  const normalized = markdown.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) {
    return {
      ok: false,
      findings: [
        {
          code: 'INVALID_SKILL_FRONTMATTER',
          path: displayPath,
          message: 'SKILL.md must begin with YAML frontmatter delimited by "---".',
        },
      ],
    }
  }
  const lines = normalized.split('\n')
  let closeLine = -1
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]!.trim() === '---') {
      closeLine = i
      break
    }
  }
  if (closeLine === -1) {
    return {
      ok: false,
      findings: [
        {
          code: 'INVALID_SKILL_FRONTMATTER',
          path: displayPath,
          message: 'SKILL.md YAML frontmatter is missing closing "---" delimiter.',
        },
      ],
    }
  }

  const data: Record<string, string | string[]> = Object.create(null)
  let currentListKey: string | null = null

  for (let i = 1; i < closeLine; i += 1) {
    const rawLine = lines[i]!
    const trimmed = rawLine.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue

    // Block list item (supports BOTH zero-indented `- item` AND indented `  - item`)
    const listMatch = /^\s*-\s+(.+)$/.exec(rawLine)
    if (listMatch && currentListKey !== null) {
      const itemVal = unquoteYamlScalar(listMatch[1]!)
      const existing = data[currentListKey]
      if (Array.isArray(existing)) {
        existing.push(itemVal)
      }
      continue
    }

    currentListKey = null
    const keyMatch = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(rawLine)
    if (!keyMatch) {
      findings.push({
        code: 'INVALID_SKILL_FRONTMATTER',
        path: `${displayPath}:${i + 1}`,
        message: `Unparseable YAML frontmatter line ${i + 1} in ${displayPath}.`,
      })
      continue
    }

    const key = keyMatch[1]!
    const rest = keyMatch[2]!.trim()
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      findings.push({
        code: 'FORBIDDEN_KEY',
        path: `${displayPath}.${key}`,
        message: `Forbidden prototype-pollution key "${key}" in SKILL.md frontmatter.`,
      })
      continue
    }
    if (Object.hasOwn(data, key)) {
      findings.push({
        code: 'INVALID_SKILL_FRONTMATTER',
        path: `${displayPath}.${key}`,
        message: `Duplicate frontmatter key "${key}" in ${displayPath}.`,
      })
      continue
    }

    if (rest === '') {
      // Start of block list (zero-indented or indented items on following lines)
      const list: string[] = []
      Object.defineProperty(data, key, {
        value: list,
        enumerable: true,
        writable: true,
        configurable: true,
      })
      currentListKey = key
      continue
    }

    if (rest.startsWith('[') && rest.endsWith(']')) {
      const inner = rest.slice(1, -1).trim()
      const items = inner
        ? inner
            .split(',')
            .map((s) => unquoteYamlScalar(s))
            .filter(Boolean)
        : []
      Object.defineProperty(data, key, {
        value: items,
        enumerable: true,
        writable: true,
        configurable: true,
      })
      continue
    }

    Object.defineProperty(data, key, {
      value: unquoteYamlScalar(rest),
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }

  if (findings.length > 0) return { ok: false, findings }

  const name = data.name
  const description = data.description
  if (typeof name !== 'string' || name.trim().length === 0) {
    findings.push({
      code: 'INVALID_SKILL_FRONTMATTER',
      path: `${displayPath}.name`,
      message: 'SKILL.md frontmatter requires non-empty "name".',
    })
  }
  if (typeof description !== 'string' || description.trim().length === 0) {
    findings.push({
      code: 'INVALID_SKILL_FRONTMATTER',
      path: `${displayPath}.description`,
      message: 'SKILL.md frontmatter requires non-empty "description".',
    })
  }

  let allowedTools: string[] = []
  const rawAllowed = data['allowed-tools']
  if (Array.isArray(rawAllowed)) {
    allowedTools = rawAllowed.map((t) => t.trim()).filter(Boolean)
  } else if (typeof rawAllowed === 'string') {
    allowedTools = rawAllowed
      .split(/[\s,]+/)
      .map((t) => t.trim())
      .filter(Boolean)
  } else {
    findings.push({
      code: 'INVALID_SKILL_FRONTMATTER',
      path: `${displayPath}.allowed-tools`,
      message: 'SKILL.md frontmatter requires "allowed-tools".',
    })
  }

  if (findings.length > 0) return { ok: false, findings }
  return { ok: true, data, allowedTools }
}

// ---------------------------------------------------------------------------
// Deterministic Eval Runner (rejects unknown `kind` fail-closed!)
// ---------------------------------------------------------------------------

function runPackEvals(
  rawText: string,
  relPath: string
): { readonly outcomes: EvalCaseOutcome[]; readonly findings: PackAuditFinding[] } {
  const findings: PackAuditFinding[] = []
  const outcomes: EvalCaseOutcome[] = []

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText) as unknown
  } catch {
    findings.push({
      code: 'INVALID_EVALS_FILE',
      path: relPath,
      message: `${relPath} is not valid JSON.`,
    })
    return { outcomes, findings }
  }

  if (!isPlainObject(parsed)) {
    findings.push({
      code: 'INVALID_EVALS_FILE',
      path: relPath,
      message: `${relPath} must be a plain JSON object.`,
    })
    return { outcomes, findings }
  }
  const safety = inspectObjectSafety(parsed, relPath)
  if (safety !== null) {
    findings.push({
      code: safety.kind === 'forbidden_key' ? 'FORBIDDEN_KEY' : 'INVALID_EVALS_FILE',
      path: safety.path,
      message: `Eval file failed safety check (${safety.kind}) at ${safety.path}.`,
    })
    return { outcomes, findings }
  }
  if (parsed.schema !== AGENT_PACK_EVALS_SCHEMA_ID) {
    findings.push({
      code: 'INVALID_EVALS_FILE',
      path: `${relPath}.schema`,
      message: `Eval file schema must equal "${AGENT_PACK_EVALS_SCHEMA_ID}".`,
    })
  }
  if (!Array.isArray(parsed.cases) || parsed.cases.length === 0) {
    findings.push({
      code: 'INVALID_EVALS_FILE',
      path: `${relPath}.cases`,
      message: 'Eval file must declare a non-empty "cases" array.',
    })
    return { outcomes, findings }
  }

  for (let i = 0; i < parsed.cases.length; i += 1) {
    const c = parsed.cases[i]
    const cp = `${relPath}.cases[${i}]`
    if (!isPlainObject(c) || typeof c.id !== 'string' || typeof c.kind !== 'string') {
      findings.push({
        code: 'INVALID_EVAL_CASE',
        path: cp,
        message: 'Each eval case must be an object with string "id" and "kind".',
      })
      continue
    }

    switch (c.kind) {
      case 'config_validate': {
        const expectedValid = c.expectedValid === true
        const expectedCode = typeof c.expectedCode === 'string' ? c.expectedCode : undefined
        let candidate: unknown = c.input
        let mergeErrCode: string | null = null
        let mergeErrMsg: string | null = null
        if (c.overlay !== undefined) {
          try {
            candidate = mergeContentConfigOverlay(c.input, c.overlay)
          } catch (err) {
            mergeErrCode =
              err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : 'INVALID_CONFIG'
            mergeErrMsg = err instanceof Error ? err.message : 'overlay merge failed'
          }
        }
        if (mergeErrCode !== null) {
          const matched = !expectedValid && (!expectedCode || mergeErrCode === expectedCode)
          outcomes.push({
            id: c.id,
            kind: c.kind,
            ok: matched,
            ...(matched ? {} : { message: mergeErrMsg ?? mergeErrCode }),
          })
          if (!matched) {
            findings.push({
              code: 'EVAL_CASE_FAILED',
              path: cp,
              message: `Eval "${c.id}" failed: merge threw ${mergeErrCode} (${mergeErrMsg}).`,
            })
          }
          break
        }
        const res = validateContentConfigV1(candidate, { verifyDeclaredHash: c.overlay === undefined })
        const validMatches = res.valid === expectedValid
        const codeMatches =
          !expectedCode || res.issues.some((iss) => iss.code === expectedCode)
        const ok = validMatches && codeMatches
        outcomes.push({
          id: c.id,
          kind: c.kind,
          ok,
          ...(ok
            ? {}
            : {
                message: `expectedValid=${expectedValid} expectedCode=${expectedCode ?? 'any'}, got valid=${res.valid} codes=[${res.issues.map((x) => x.code).join(',')}]`,
              }),
        })
        if (!ok) {
          findings.push({
            code: 'EVAL_CASE_FAILED',
            path: cp,
            message: `Eval "${c.id}" failed: expectedValid=${expectedValid} expectedCode=${expectedCode ?? 'any'}, got valid=${res.valid} codes=[${res.issues.map((x) => x.code).join(',')}]`,
          })
        }
        break
      }

      case 'config_diff_risk': {
        const beforeRes = validateContentConfigV1(c.before, { verifyDeclaredHash: false })
        const afterRes = validateContentConfigV1(c.after, { verifyDeclaredHash: false })
        if (!beforeRes.ok || !beforeRes.envelope || !afterRes.ok || !afterRes.envelope) {
          outcomes.push({
            id: c.id,
            kind: c.kind,
            ok: false,
            message: 'before/after fixtures must be valid config envelopes',
          })
          findings.push({
            code: 'EVAL_CASE_FAILED',
            path: cp,
            message: `Eval "${c.id}" failed: invalid before/after fixture.`,
          })
          break
        }
        const plan = diffContentConfigV1(beforeRes.envelope, afterRes.envelope, {
          prune: c.prune === true,
        })
        const expectedRisk = typeof c.expectedRisk === 'string' ? c.expectedRisk : 'high'
        const riskOk = plan.risk.level === expectedRisk
        const changesOk =
          typeof c.expectedHasChanges === 'boolean'
            ? plan.has_changes === c.expectedHasChanges
            : true
        const ok = riskOk && changesOk
        outcomes.push({
          id: c.id,
          kind: c.kind,
          ok,
          ...(ok
            ? {}
            : {
                message: `expected risk=${expectedRisk}, got risk=${plan.risk.level} (has_changes=${plan.has_changes})`,
              }),
        })
        if (!ok) {
          findings.push({
            code: 'EVAL_CASE_FAILED',
            path: cp,
            message: `Eval "${c.id}" failed: expected risk=${expectedRisk}, got ${plan.risk.level}.`,
          })
        }
        break
      }

      case 'permissions_audit': {
        const expectedValid = c.expectedValid === true
        const expectedCode = typeof c.expectedCode === 'string' ? c.expectedCode : undefined
        const inp = isPlainObject(c.input) ? c.input : {}
        const auditRes = auditContentPermissionsDocument(inp.permissions, {
          mcpConfig: inp.mcp,
        })
        const validMatches = auditRes.ok === expectedValid
        const codeMatches =
          !expectedCode || auditRes.findings.some((f) => f.code === expectedCode)
        const ok = validMatches && codeMatches
        outcomes.push({
          id: c.id,
          kind: c.kind,
          ok,
          ...(ok
            ? {}
            : {
                message: `expectedValid=${expectedValid} expectedCode=${expectedCode ?? 'any'}, got ok=${auditRes.ok} codes=[${auditRes.findings.map((f) => f.code).join(',')}]`,
              }),
        })
        if (!ok) {
          findings.push({
            code: 'EVAL_CASE_FAILED',
            path: cp,
            message: `Eval "${c.id}" failed: expectedValid=${expectedValid} expectedCode=${expectedCode ?? 'any'}, got ok=${auditRes.ok}.`,
          })
        }
        break
      }

      default: {
        outcomes.push({
          id: c.id,
          kind: c.kind,
          ok: false,
          message: `Unknown eval kind "${c.kind}".`,
        })
        findings.push({
          code: 'UNKNOWN_EVAL_KIND',
          path: `${cp}.kind`,
          message: `Unknown eval kind "${c.kind}" (only config_validate, config_diff_risk, permissions_audit are allowed).`,
        })
      }
    }
  }

  return { outcomes, findings }
}

// ---------------------------------------------------------------------------
// Directory Walk & Full Checksum-Pinned Agent Pack Verification
// ---------------------------------------------------------------------------

function walkPackDirectoryStrict(
  packRoot: string,
  manifestFile: string
):
  | { readonly ok: true; readonly files: readonly string[] }
  | { readonly ok: false; readonly finding: PackAuditFinding } {
  let rootStat: ReturnType<typeof lstatSync>
  try {
    rootStat = lstatSync(packRoot)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    return {
      ok: false,
      finding: {
        code: code === 'ENOENT' ? 'PACK_DIR_NOT_FOUND' : 'INVALID_PACK_DIR',
        path: '.',
        message:
          code === 'ENOENT'
            ? `Agent pack directory not found: ${packRoot}`
            : `Cannot inspect agent pack directory (${code ?? 'IO_ERROR'}).`,
      },
    }
  }
  if (rootStat.isSymbolicLink()) {
    return {
      ok: false,
      finding: {
        code: 'SYMLINK_FORBIDDEN',
        path: '.',
        message: 'Agent pack root directory must not be a symbolic link.',
      },
    }
  }
  if (!rootStat.isDirectory()) {
    return {
      ok: false,
      finding: {
        code: 'INVALID_PACK_DIR',
        path: '.',
        message: 'Agent pack path must be a directory.',
      },
    }
  }

  const files: string[] = []
  const visit = (dir: string): PackAuditFinding | null => {
    let entries: string[]
    try {
      entries = readdirSync(dir).toSorted(compareCodePoints)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      const relDir = relative(packRoot, dir).split(sep).join('/') || '.'
      return {
        code: 'INVALID_PACK_DIR',
        path: relDir,
        message: `Cannot list directory "${relDir}" (${code ?? 'IO_ERROR'}).`,
      }
    }
    for (const entry of entries) {
      if (
        entry === '.' ||
        entry === '..' ||
        entry.includes('/') ||
        entry.includes('\\') ||
        entry.includes('\0') ||
        hasControlChar(entry) ||
        hasLoneSurrogate(entry)
      ) {
        return {
          code: 'PATH_TRAVERSAL_FORBIDDEN',
          path: entry,
          message: `Forbidden directory entry name "${entry}" inside agent pack.`,
        }
      }
      const fullPath = join(dir, entry)
      const rel = relative(packRoot, fullPath).split(sep).join('/')
      let st: ReturnType<typeof lstatSync>
      try {
        st = lstatSync(fullPath)
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code
        return {
          code: code === 'ENOENT' ? 'MISSING_PACK_FILE' : 'INVALID_PACK_DIR',
          path: rel,
          message: `Cannot inspect entry "${rel}" (${code ?? 'IO_ERROR'}).`,
        }
      }
      if (st.isSymbolicLink()) {
        return {
          code: 'SYMLINK_FORBIDDEN',
          path: rel,
          message: `Symbolic link "${rel}" is forbidden inside a distributed agent pack.`,
        }
      }
      if (st.isDirectory()) {
        const nested = visit(fullPath)
        if (nested !== null) return nested
        continue
      }
      if (st.isFile()) {
        if (rel === manifestFile) continue
        if (rel.toLowerCase() === manifestFile.toLowerCase()) {
          return {
            code: 'INVALID_MANIFEST',
            path: rel,
            message: `Case-colliding manifest filename "${rel}" conflicts with "${manifestFile}".`,
          }
        }
        files.push(rel)
        continue
      }
      return {
        code: 'UNSUPPORTED_FILE_TYPE',
        path: rel,
        message: `Unsupported non-regular file entry "${rel}" (FIFO/socket/device) inside agent pack.`,
      }
    }
    return null
  }

  const errFinding = visit(packRoot)
  if (errFinding !== null) return { ok: false, finding: errFinding }
  return { ok: true, files: files.toSorted(compareCodePoints) }
}

export interface VerifyContentAgentPackOptions {
  readonly manifestFile?: string
}

/**
 * End-to-end verifier for a self-contained Archway Content agent pack directory:
 * - Zero symlinks, zero FIFOs/sockets/devices, zero case-colliding manifests, zero undeclared files.
 * - Verifies exact byte size and constant-time SHA-256 of every declared file.
 * - Validates base `archway.content.config.v1` config + every overlay.
 * - Parses and validates every `SKILL.md` frontmatter (`allowed-tools` subset of `permissions.json`).
 * - Audits `permissions.json` + `mcp.json`.
 * - Runs deterministic pack evals (rejecting unknown `kind`).
 */
export function verifyContentAgentPack(
  packDir: string,
  options: VerifyContentAgentPackOptions = {}
): VerifyAgentPackResult {
  const manifestFile = options.manifestFile ?? DEFAULT_AGENT_PACK_MANIFEST_FILE
  const resolvedPackDir = resolve(packDir)
  const emptyEvals = { total: 0, passed: 0, failed: 0, cases: [] as EvalCaseOutcome[] }

  const failSingle = (finding: PackAuditFinding): VerifyAgentPackResult => ({
    ok: false,
    pack_dir: resolvedPackDir,
    manifest_file: manifestFile,
    checked_files: 0,
    manifest: null,
    eval_summary: emptyEvals,
    findings: [finding],
  })

  if (!isSafeRelativePackPath(resolvedPackDir, manifestFile)) {
    return failSingle({
      code: 'PATH_TRAVERSAL_FORBIDDEN',
      path: manifestFile,
      message: `Manifest filename "${manifestFile}" contains forbidden characters or traversal.`,
    })
  }

  const walked = walkPackDirectoryStrict(resolvedPackDir, manifestFile)
  if (!walked.ok) return failSingle(walked.finding)

  // Ancestor + leaf lstat check on manifest before O_NOFOLLOW open
  const manifestAncestorIssue = checkAncestorSegmentsNoSymlink(resolvedPackDir, manifestFile)
  if (manifestAncestorIssue !== null) {
    return failSingle({
      ...manifestAncestorIssue,
      code:
        manifestAncestorIssue.code === 'MISSING_PACK_FILE'
          ? 'MANIFEST_NOT_FOUND'
          : manifestAncestorIssue.code,
    })
  }

  const manifestRead = readRegularFileNoFollow(join(resolvedPackDir, manifestFile), manifestFile)
  if (!manifestRead.ok) {
    return failSingle({
      code: manifestRead.code === 'MISSING_PACK_FILE' ? 'MANIFEST_NOT_FOUND' : manifestRead.code,
      path: manifestFile,
      message: manifestRead.message,
    })
  }

  let parsedRaw: unknown
  try {
    parsedRaw = JSON.parse(manifestRead.contents.toString('utf8')) as unknown
  } catch {
    return failSingle({
      code: 'INVALID_MANIFEST',
      path: manifestFile,
      message: `Agent pack manifest "${manifestFile}" is not valid JSON.`,
    })
  }

  if (!isPlainObject(parsedRaw)) {
    return failSingle({
      code: 'INVALID_MANIFEST',
      path: manifestFile,
      message: `Agent pack manifest "${manifestFile}" must be a plain JSON object.`,
    })
  }

  const manSafety = inspectObjectSafety(parsedRaw, manifestFile)
  if (manSafety !== null) {
    return failSingle({
      code: manSafety.kind === 'forbidden_key' ? 'FORBIDDEN_KEY' : 'INVALID_MANIFEST',
      path: manSafety.path,
      message: `Manifest failed safety check (${manSafety.kind}) at ${manSafety.path}.`,
    })
  }

  const findings: PackAuditFinding[] = []

  for (const key of Object.getOwnPropertyNames(parsedRaw).toSorted(compareCodePoints)) {
    if (!ALLOWED_MANIFEST_TOP_LEVEL_KEYS.has(key)) {
      findings.push({
        code: 'INVALID_MANIFEST',
        path: `${manifestFile}.${key}`,
        message: `Manifest contains unexpected top-level property "${key}".`,
      })
    }
  }
  if (parsedRaw.schema !== AGENT_PACK_MANIFEST_SCHEMA_ID) {
    findings.push({
      code: 'INVALID_MANIFEST_SCHEMA',
      path: `${manifestFile}.schema`,
      message: `Manifest schema must equal "${AGENT_PACK_MANIFEST_SCHEMA_ID}".`,
    })
  }
  if (parsedRaw.service !== AGENT_PACK_SERVICE_ID) {
    findings.push({
      code: 'MANIFEST_SERVICE_MISMATCH',
      path: `${manifestFile}.service`,
      message: `Manifest service must equal "${AGENT_PACK_SERVICE_ID}".`,
    })
  }
  if (parsedRaw.config_schema !== CONTENT_CONFIG_SCHEMA_ID) {
    findings.push({
      code: 'MANIFEST_CONFIG_SCHEMA_MISMATCH',
      path: `${manifestFile}.config_schema`,
      message: `Manifest config_schema must equal "${CONTENT_CONFIG_SCHEMA_ID}".`,
    })
  }
  if (typeof parsedRaw.version !== 'string' || parsedRaw.version.trim().length === 0) {
    findings.push({
      code: 'INVALID_MANIFEST',
      path: `${manifestFile}.version`,
      message: 'Manifest requires a non-empty string version.',
    })
  }
  if (parsedRaw.no_symlinks !== true) {
    findings.push({
      code: 'MANIFEST_NO_SYMLINKS_REQUIRED',
      path: `${manifestFile}.no_symlinks`,
      message: 'Manifest must declare no_symlinks: true.',
    })
  }

  if (!isPlainObject(parsedRaw.files) || Object.getOwnPropertyNames(parsedRaw.files).length === 0) {
    findings.push({
      code: 'MISSING_MANIFEST_FILES',
      path: `${manifestFile}.files`,
      message: 'Manifest must declare a non-empty files checksum map.',
    })
    return {
      ok: false,
      pack_dir: resolvedPackDir,
      manifest_file: manifestFile,
      checked_files: 0,
      manifest: null,
      eval_summary: emptyEvals,
      findings,
    }
  }

  const declaredFiles = Object.getOwnPropertyNames(parsedRaw.files).toSorted(compareCodePoints)
  const declaredSet = new Set<string>(declaredFiles)
  const verifiedFiles: Record<string, AgentPackFileChecksum> = {}
  const fileContentsByRel = new Map<string, string>()
  let checkedFiles = 0

  for (const relPath of declaredFiles) {
    if (!isSafeRelativePackPath(resolvedPackDir, relPath)) {
      findings.push({
        code: 'PATH_TRAVERSAL_FORBIDDEN',
        path: relPath,
        message: `Manifest file entry "${relPath}" is not a safe relative POSIX path.`,
      })
      continue
    }
    if (relPath.toLowerCase() === manifestFile.toLowerCase()) {
      findings.push({
        code: 'INVALID_MANIFEST',
        path: relPath,
        message: `Manifest must not list "${relPath}" inside its own files map.`,
      })
      continue
    }
    const metaProp = getOwnEnumerableDataValue(parsedRaw.files, relPath)
    if (!metaProp.present || !isPlainObject(metaProp.value)) {
      findings.push({
        code: 'INVALID_MANIFEST_ENTRY',
        path: `${manifestFile}.files.${relPath}`,
        message: `Manifest entry for "${relPath}" must be an object with { bytes, sha256 }.`,
      })
      continue
    }
    const meta = metaProp.value
    const extraMetaKeys = Object.getOwnPropertyNames(meta).filter(
      (k) => !MANIFEST_FILE_ENTRY_ALLOWED_KEYS.has(k)
    )
    if (
      extraMetaKeys.length > 0 ||
      typeof meta.bytes !== 'number' ||
      !Number.isSafeInteger(meta.bytes) ||
      meta.bytes < 0 ||
      typeof meta.sha256 !== 'string' ||
      !SHA256_HEX_PATTERN.test(meta.sha256)
    ) {
      findings.push({
        code: 'INVALID_MANIFEST_ENTRY',
        path: `${manifestFile}.files.${relPath}`,
        message: `Manifest entry for "${relPath}" must contain only non-negative integer bytes and 64-hex sha256.`,
      })
      continue
    }

    const ancestorIssue = checkAncestorSegmentsNoSymlink(resolvedPackDir, relPath)
    if (ancestorIssue !== null) {
      findings.push(ancestorIssue)
      continue
    }

    const readRes = readRegularFileNoFollow(join(resolvedPackDir, relPath), relPath)
    if (!readRes.ok) {
      findings.push({ code: readRes.code, path: relPath, message: readRes.message })
      continue
    }

    checkedFiles += 1
    if (readRes.contents.byteLength !== meta.bytes) {
      findings.push({
        code: 'BYTE_SIZE_MISMATCH',
        path: relPath,
        message: `Byte size mismatch for "${relPath}" (manifest=${meta.bytes}, actual=${readRes.contents.byteLength}).`,
      })
    }
    const actualSha = sha256Hex(readRes.contents)
    if (!constantTimeEqualStrings(actualSha, meta.sha256)) {
      findings.push({
        code: 'CHECKSUM_MISMATCH',
        path: relPath,
        message: `SHA-256 checksum mismatch for "${relPath}".`,
      })
    }

    const text = readRes.contents.toString('utf8')
    fileContentsByRel.set(relPath, text)

    // Raw secret scan on every pack file. For evals files, scope exemptions strictly to
    // input/overlay fixtures of explicit negative secret-detection test cases (never blanket-exempting the file!).
    const isEvalFile =
      relPath.endsWith('/config-pack-evals.json') || relPath === 'evals/config-pack-evals.json'
    if (isEvalFile) {
      try {
        const parsedEval = JSON.parse(text) as unknown
        if (isPlainObject(parsedEval)) {
          for (const topKey of Object.getOwnPropertyNames(parsedEval)) {
            if (topKey === 'cases' && Array.isArray(parsedEval.cases)) {
              for (let ci = 0; ci < parsedEval.cases.length; ci += 1) {
                const c = parsedEval.cases[ci]
                const cPath = `${relPath}.cases[${ci}]`
                const isSecretNegative =
                  isPlainObject(c) &&
                  c.expectedValid === false &&
                  (c.expectedCode === 'RAW_SECRET_DETECTED' || c.expectedCode === 'RAW_SECRET_IN_MCP')
                if (isSecretNegative && isPlainObject(c)) {
                  // Still scan metadata keys (id, kind, expectedCode, etc.)
                  for (const ck of Object.getOwnPropertyNames(c)) {
                    if (ck === 'input' || ck === 'overlay') continue
                    for (const sf of scanForRawSecrets(c[ck], {
                      basePath: `${cPath}.${ck}`,
                      allowEnvPlaceholders: true,
                    })) {
                      findings.push({
                        code: 'RAW_SECRET_IN_PACK_FILE',
                        path: sf.path,
                        message: sf.message,
                      })
                    }
                  }
                } else {
                  for (const sf of scanForRawSecrets(c, {
                    basePath: cPath,
                    allowEnvPlaceholders: true,
                  })) {
                    findings.push({
                      code: 'RAW_SECRET_IN_PACK_FILE',
                      path: sf.path,
                      message: sf.message,
                    })
                  }
                }
              }
            } else {
              for (const sf of scanForRawSecrets(parsedEval[topKey], {
                basePath: `${relPath}.${topKey}`,
                allowEnvPlaceholders: true,
              })) {
                findings.push({
                  code: 'RAW_SECRET_IN_PACK_FILE',
                  path: sf.path,
                  message: sf.message,
                })
              }
            }
          }
        }
      } catch {
        const strSecret = scanStringForRawSecrets(text, { allowEnvPlaceholders: true })
        if (strSecret !== null) {
          findings.push({
            code: 'RAW_SECRET_IN_PACK_FILE',
            path: relPath,
            message: `Raw secret pattern (${strSecret}) detected in "${relPath}".`,
          })
        }
      }
    } else {
      const strSecret = scanStringForRawSecrets(text, { allowEnvPlaceholders: true })
      if (strSecret !== null) {
        findings.push({
          code: 'RAW_SECRET_IN_PACK_FILE',
          path: relPath,
          message: `Raw secret pattern (${strSecret}) detected in "${relPath}".`,
        })
      }
      if (relPath.endsWith('.json')) {
        try {
          const parsedJson = JSON.parse(text) as unknown
          for (const sf of scanForRawSecrets(parsedJson, {
            basePath: relPath,
            allowEnvPlaceholders: true,
          })) {
            findings.push({
              code: 'RAW_SECRET_IN_PACK_FILE',
              path: sf.path,
              message: sf.message,
            })
          }
        } catch {
          /* JSON syntax checked in domain validators below */
        }
      }
    }

    Object.defineProperty(verifiedFiles, relPath, {
      value: { bytes: meta.bytes, sha256: meta.sha256 },
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }

  for (const relPath of walked.files) {
    if (!declaredSet.has(relPath)) {
      findings.push({
        code: 'UNDECLARED_PACK_FILE',
        path: relPath,
        message: `Undeclared file "${relPath}" exists in agent pack directory.`,
      })
    }
  }

  // --- Semantic Verification of Pack Contents ---

  // 1. Audit permissions.json + mcp.json
  const permsText = fileContentsByRel.get('permissions.json')
  const mcpText = fileContentsByRel.get('mcp.json')
  let allowedToolsInPerms = new Set<string>()
  if (permsText === undefined) {
    findings.push({
      code: 'MISSING_PERMISSIONS_FILE',
      path: 'permissions.json',
      message: 'Agent pack requires permissions.json.',
    })
  }
  if (mcpText === undefined) {
    findings.push({
      code: 'MISSING_MCP_FILE',
      path: 'mcp.json',
      message: 'Agent pack requires mcp.json.',
    })
  }
  if (permsText !== undefined) {
    let parsedPerms: unknown
    let parsedMcp: unknown = undefined
    try {
      parsedPerms = JSON.parse(permsText) as unknown
      if (isPlainObject(parsedPerms) && Array.isArray(parsedPerms.allow)) {
        allowedToolsInPerms = new Set(
          parsedPerms.allow.filter((t): t is string => typeof t === 'string')
        )
      }
    } catch {
      findings.push({
        code: 'INVALID_PERMISSIONS_DOCUMENT',
        path: 'permissions.json',
        message: 'permissions.json is not valid JSON.',
      })
    }
    if (mcpText !== undefined) {
      try {
        parsedMcp = JSON.parse(mcpText) as unknown
      } catch {
        findings.push({
          code: 'INVALID_MCP_CONFIG',
          path: 'mcp.json',
          message: 'mcp.json is not valid JSON.',
        })
      }
    }
    if (parsedPerms !== undefined) {
      const audit = auditContentPermissionsDocument(parsedPerms, {
        mcpConfig: parsedMcp,
        requireSchema: true,
      })
      findings.push(...audit.findings)
    }
  }

  // 2. Validate base config + overlays
  const baseConfigRel =
    fileContentsByRel.has('content/config.example.json')
      ? 'content/config.example.json'
      : fileContentsByRel.has('config.json')
        ? 'config.json'
        : null
  let parsedBaseConfig: unknown = null
  if (baseConfigRel === null) {
    findings.push({
      code: 'MISSING_CONFIG_FILE',
      path: 'content/config.example.json',
      message: 'Agent pack requires content/config.example.json (or config.json).',
    })
  } else {
    try {
      parsedBaseConfig = JSON.parse(fileContentsByRel.get(baseConfigRel)!) as unknown
      const baseRes = validateContentConfigV1(parsedBaseConfig)
      if (!baseRes.ok) {
        for (const iss of baseRes.issues) {
          findings.push({
            code: iss.code,
            path: `${baseConfigRel}:${iss.path}`,
            message: iss.message,
          })
        }
      }
    } catch {
      findings.push({
        code: 'INVALID_CONFIG',
        path: baseConfigRel,
        message: `${baseConfigRel} is not valid JSON.`,
      })
    }
  }

  const overlayRels = [...fileContentsByRel.keys()]
    .filter(
      (p) =>
        (p.startsWith('content/overlays/') || p.startsWith('overlays/')) && p.endsWith('.json')
    )
    .toSorted(compareCodePoints)
  for (const ovRel of overlayRels) {
    try {
      const parsedOv = JSON.parse(fileContentsByRel.get(ovRel)!) as unknown
      if (parsedBaseConfig !== null) {
        const merged = mergeContentConfigOverlay(parsedBaseConfig, parsedOv)
        const ovRes = validateContentConfigV1(merged, { verifyDeclaredHash: false })
        if (!ovRes.ok) {
          for (const iss of ovRes.issues) {
            findings.push({
              code: iss.code,
              path: `${ovRel}:${iss.path}`,
              message: iss.message,
            })
          }
        }
      }
    } catch (err) {
      findings.push({
        code: 'INVALID_OVERLAY',
        path: ovRel,
        message: err instanceof Error ? err.message : `${ovRel} failed overlay merge/validation.`,
      })
    }
  }

  // 3. Validate every SKILL.md frontmatter + allowed-tools subset of permissions.json
  const skillRels = [...fileContentsByRel.keys()]
    .filter((p) => p === 'SKILL.md' || p.endsWith('/SKILL.md'))
    .toSorted(compareCodePoints)
  if (skillRels.length === 0) {
    findings.push({
      code: 'MISSING_SKILL_FILE',
      path: 'content/skills',
      message: 'Agent pack requires at least one SKILL.md file.',
    })
  }
  const knownToolsSet = new Set(KNOWN_CONTENT_TOOLS)
  for (const skillRel of skillRels) {
    const parsedSkill = parseSkillFrontmatter(fileContentsByRel.get(skillRel)!, skillRel)
    if (!parsedSkill.ok) {
      findings.push(...parsedSkill.findings)
      continue
    }
    if (parsedSkill.allowedTools.length === 0) {
      findings.push({
        code: 'INVALID_SKILL_FRONTMATTER',
        path: `${skillRel}.allowed-tools`,
        message: `${skillRel} must list at least one allowed tool.`,
      })
    }
    for (const tool of parsedSkill.allowedTools) {
      if (!knownToolsSet.has(tool)) {
        findings.push({
          code: 'UNKNOWN_SKILL_TOOL',
          path: `${skillRel}.allowed-tools`,
          message: `SKILL.md tool "${tool}" is not in the known tool registry.`,
        })
      } else if (allowedToolsInPerms.size > 0 && !allowedToolsInPerms.has(tool)) {
        findings.push({
          code: 'SKILL_TOOL_NOT_ALLOWED_BY_PERMISSIONS',
          path: `${skillRel}.allowed-tools`,
          message: `SKILL.md tool "${tool}" is not allowlisted in permissions.json.`,
        })
      }
    }
  }

  // 4. Execute deterministic pack evals
  const evalRels = [...fileContentsByRel.keys()]
    .filter((p) => p.endsWith('/config-pack-evals.json') || p === 'evals/config-pack-evals.json')
    .toSorted(compareCodePoints)
  const allOutcomes: EvalCaseOutcome[] = []
  if (evalRels.length === 0) {
    findings.push({
      code: 'MISSING_EVALS_FILE',
      path: 'content/evals/config-pack-evals.json',
      message: 'Agent pack requires an evals/config-pack-evals.json suite.',
    })
  } else {
    for (const evalRel of evalRels) {
      const { outcomes, findings: evalFindings } = runPackEvals(
        fileContentsByRel.get(evalRel)!,
        evalRel
      )
      allOutcomes.push(...outcomes)
      findings.push(...evalFindings)
    }
  }

  const passed = allOutcomes.filter((o) => o.ok).length
  const failed = allOutcomes.length - passed
  const ok = findings.length === 0
  const verifiedManifest: AgentPackManifest | null = ok
    ? {
        schema: AGENT_PACK_MANIFEST_SCHEMA_ID,
        service: parsedRaw.service as string,
        config_schema: parsedRaw.config_schema as string,
        version: parsedRaw.version as string,
        no_symlinks: true,
        files: verifiedFiles,
      }
    : null

  return {
    ok,
    pack_dir: resolvedPackDir,
    manifest_file: manifestFile,
    checked_files: checkedFiles,
    manifest: verifiedManifest,
    eval_summary: {
      total: allOutcomes.length,
      passed,
      failed,
      cases: allOutcomes,
    },
    findings,
  }
}

export function buildContentAgentPackManifest(
  packDir: string,
  options: { readonly version: string; readonly write?: boolean; readonly manifestFile?: string }
): AgentPackManifest {
  const manifestFile = options.manifestFile ?? DEFAULT_AGENT_PACK_MANIFEST_FILE
  const resolvedPackDir = resolve(packDir)
  if (!isSafeRelativePackPath(resolvedPackDir, manifestFile)) {
    throw new RangeError(
      `PATH_TRAVERSAL_FORBIDDEN: manifestFile "${manifestFile}" contains forbidden traversal or invalid characters.`
    )
  }
  const walked = walkPackDirectoryStrict(resolvedPackDir, manifestFile)
  if (!walked.ok) throw new Error(`${walked.finding.code}: ${walked.finding.message}`)
  if (walked.files.length === 0) throw new Error('MISSING_MANIFEST_FILES: Agent pack has no files.')

  const files: Record<string, AgentPackFileChecksum> = {}
  for (const relPath of walked.files) {
    if (!isSafeRelativePackPath(resolvedPackDir, relPath)) {
      throw new Error(`PATH_TRAVERSAL_FORBIDDEN: Unsafe relative path "${relPath}".`)
    }
    const readRes = readRegularFileNoFollow(join(resolvedPackDir, relPath), relPath)
    if (!readRes.ok) throw new Error(`${readRes.code}: ${readRes.message}`)
    Object.defineProperty(files, relPath, {
      value: {
        bytes: readRes.contents.byteLength,
        sha256: sha256Hex(readRes.contents),
      },
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }

  const manifest: AgentPackManifest = {
    schema: AGENT_PACK_MANIFEST_SCHEMA_ID,
    service: AGENT_PACK_SERVICE_ID,
    config_schema: CONTENT_CONFIG_SCHEMA_ID,
    version: options.version,
    no_symlinks: true,
    files,
  }

  if (options.write === true) {
    // Reject any symlink on ancestor segments or existing target before atomic temp+rename write.
    const segments = manifestFile.split('/')
    let cursor = resolvedPackDir
    for (let i = 0; i < segments.length; i += 1) {
      cursor = join(cursor, segments[i]!)
      let st: ReturnType<typeof lstatSync> | null = null
      try {
        st = lstatSync(cursor)
      } catch (err) {
        if ((err as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
          throw err
        }
      }
      if (st !== null) {
        if (st.isSymbolicLink()) {
          throw new Error(`SYMLINK_FORBIDDEN: Manifest path "${manifestFile}" traverses a symbolic link.`)
        }
        if (i < segments.length - 1 && !st.isDirectory()) {
          throw new Error(`UNSUPPORTED_FILE_TYPE: Manifest ancestor for "${manifestFile}" is not a directory.`)
        }
        if (i === segments.length - 1 && !st.isFile()) {
          throw new Error(`UNSUPPORTED_FILE_TYPE: Manifest target "${manifestFile}" is not a regular file.`)
        }
      }
    }

    const targetPath = join(resolvedPackDir, manifestFile)
    const parentDir = dirname(targetPath)
    const tmpPath = join(parentDir, `.archway-manifest-tmp-${randomBytes(12).toString('hex')}`)
    const noFollowFlag = fsConstants.O_NOFOLLOW ?? 0
    const nonBlockFlag = fsConstants.O_NONBLOCK ?? 0
    let fd: number | null = null
    try {
      fd = openSync(
        tmpPath,
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollowFlag | nonBlockFlag,
        0o600
      )
      const st = fstatSync(fd)
      if (!st.isFile()) throw new Error('Manifest temp target is not a regular file.')
      writeFileSync(fd, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
      fchmodSync(fd, 0o644)
      fsyncSync(fd)
      closeSync(fd)
      fd = null
      renameSync(tmpPath, targetPath)
    } catch (err) {
      if (fd !== null) {
        try {
          closeSync(fd)
        } catch {
          /* ignore */
        }
      }
      try {
        unlinkSync(tmpPath)
      } catch {
        /* ignore */
      }
      throw err
    }
  }
  return manifest
}
