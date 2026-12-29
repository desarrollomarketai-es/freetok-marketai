import { existsSync, lstatSync, mkdirSync, readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { config, DATA_DIR, ROOT, WORKSPACES_DIR } from '../config.js'

const BLOCKED_FILENAMES = new Set([
  '.vault.key',
  'nexora.db',
  'nexora.db-wal',
  'nexora.db-shm',
  'freetok.db',
  'freetok.db-wal',
  'freetok.db-shm',
  '.env',
  '.env.local',
  '.env.production',
  '.env.development',
])

const BLOCKED_RELATIVE_PREFIXES = [
  `.git${sep}config`,
  `.git${sep}hooks`,
  `.git${sep}credentials`,
  `data${sep}.vault.key`,
  `data${sep}nexora.db`,
  `data${sep}freetok.db`,
]

export class WorkspaceSecurityError extends Error {
  constructor(message, code = 'workspace_security_error', status = 403) {
    super(message)
    this.name = 'WorkspaceSecurityError'
    this.code = code
    this.status = status
  }
}

export function getAllowedWorkspaceRoots() {
  // Never expose NEXORA server source ROOT by default; require explicit opt-in via
  // NEXORA_ALLOW_SELF_WORKSPACE=1 or explicit NEXORA_WORKSPACE_ROOT entries.
  const roots = [resolve(WORKSPACES_DIR)]
  if (config.allowSelfWorkspace) {
    roots.push(resolve(ROOT))
  }
  if (config.workspaceRoot && config.workspaceRoot.trim()) {
    for (const part of config.workspaceRoot.split(',')) {
      const trimmed = part.trim()
      if (trimmed) roots.push(resolve(trimmed))
    }
  }
  return [...new Set(roots)]
}

export function isPathInsideRoot(candidatePath, rootPath) {
  const resolvedCandidate = resolve(candidatePath)
  const resolvedRoot = resolve(rootPath)
  return resolvedCandidate === resolvedRoot || resolvedCandidate.startsWith(resolvedRoot + sep)
}

function lstatSafe(targetPath) {
  try {
    return lstatSync(targetPath)
  } catch {
    return null
  }
}

function nearestExistingRealpath(targetPath) {
  let current = resolve(targetPath)
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return existsSync(current) ? realpathSync(current) : current
}

export function validateWorkspaceRoot(rawPath) {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\0')) {
    throw new WorkspaceSecurityError('Ruta de workspace inválida', 'invalid_workspace_path', 400)
  }
  const resolved = resolve(rawPath.trim())
  const dataDirResolved = resolve(DATA_DIR)
  const workspacesResolved = resolve(WORKSPACES_DIR)

  if (resolved === dataDirResolved || (isPathInsideRoot(resolved, dataDirResolved) && !isPathInsideRoot(resolved, workspacesResolved))) {
    throw new WorkspaceSecurityError('El directorio de bóveda y base de datos no puede usarse como workspace', 'protected_data_dir', 403)
  }

  const allowed = getAllowedWorkspaceRoots()
  if (!allowed.some((root) => isPathInsideRoot(resolved, root))) {
    throw new WorkspaceSecurityError(
      `El workspace "${resolved}" está fuera de las raíces permitidas (${allowed.join(', ')})`,
      'workspace_outside_allowed_roots',
      403,
    )
  }

  const realTarget = nearestExistingRealpath(resolved)
  const realAllowed = allowed.map((r) => nearestExistingRealpath(r))
  if (!realAllowed.some((root) => isPathInsideRoot(realTarget, root))) {
    throw new WorkspaceSecurityError('El workspace apunta por symlink fuera de las raíces permitidas', 'symlink_escape', 403)
  }

  const st = lstatSafe(resolved)
  if (st?.isSymbolicLink()) {
    const linkDest = resolve(dirname(resolved), readlinkSync(resolved))
    if (!allowed.some((root) => isPathInsideRoot(linkDest, root)) && !realAllowed.some((root) => isPathInsideRoot(linkDest, root))) {
      throw new WorkspaceSecurityError('El workspace es un symlink hacia una ruta fuera de las raíces permitidas', 'symlink_escape', 403)
    }
  }

  const realDataDir = nearestExistingRealpath(dataDirResolved)
  const realWorkspacesDir = nearestExistingRealpath(workspacesResolved)
  if (realTarget === realDataDir || (isPathInsideRoot(realTarget, realDataDir) && !isPathInsideRoot(realTarget, realWorkspacesDir))) {
    throw new WorkspaceSecurityError('El workspace real apunta al directorio protegido de NEXORA', 'protected_data_dir', 403)
  }

  return resolved
}

export function resolveProjectWorkspace(project) {
  if (project?.workspace_path && String(project.workspace_path).trim()) {
    const validated = validateWorkspaceRoot(project.workspace_path)
    mkdirSync(validated, { recursive: true })
    return validated
  }
  const fallbackId = project?.id ? String(project.id).replace(/[^a-zA-Z0-9_-]/g, '_') : 'default'
  const sandbox = resolve(WORKSPACES_DIR, fallbackId)
  mkdirSync(sandbox, { recursive: true })
  return sandbox
}

export function assertNotBlockedFile(workspaceRoot, candidatePath) {
  const resolvedCandidate = resolve(candidatePath)
  const name = basename(resolvedCandidate).toLowerCase()
  if (BLOCKED_FILENAMES.has(name) || name.startsWith('.env.')) {
    throw new WorkspaceSecurityError(`Acceso denegado al archivo sensible "${name}"`, 'blocked_sensitive_file', 403)
  }
  const rel = relative(resolve(workspaceRoot), resolvedCandidate)
  const lowerRel = rel.toLowerCase()
  for (const prefix of BLOCKED_RELATIVE_PREFIXES) {
    if (lowerRel === prefix || lowerRel.startsWith(prefix + sep)) {
      throw new WorkspaceSecurityError(`Acceso denegado a ruta protegida "${rel}"`, 'blocked_protected_path', 403)
    }
  }
  const dataDirResolved = resolve(DATA_DIR)
  const workspacesResolved = resolve(WORKSPACES_DIR)
  if (
    resolvedCandidate === dataDirResolved
    || (isPathInsideRoot(resolvedCandidate, dataDirResolved) && !isPathInsideRoot(resolvedCandidate, workspacesResolved))
  ) {
    throw new WorkspaceSecurityError('Acceso denegado a archivos de bóveda o SQLite de NEXORA', 'blocked_vault_access', 403)
  }
  if (existsSync(resolvedCandidate)) {
    const realCandidate = realpathSync(resolvedCandidate)
    const realData = nearestExistingRealpath(dataDirResolved)
    const realWorkspaces = nearestExistingRealpath(workspacesResolved)
    if (realCandidate === realData || (isPathInsideRoot(realCandidate, realData) && !isPathInsideRoot(realCandidate, realWorkspaces))) {
      throw new WorkspaceSecurityError('Acceso denegado a archivos de bóveda o SQLite de NEXORA', 'blocked_vault_access', 403)
    }
  }
}

function inspectSymlinkChain(cleanRoot, realRoot, candidate) {
  const rel = relative(cleanRoot, candidate)
  if (!rel || rel === '.') return
  const parts = rel.split(sep).filter(Boolean)
  let current = cleanRoot

  for (let i = 0; i < parts.length; i++) {
    current = resolve(current, parts[i])
    const st = lstatSafe(current)
    if (!st) break
    if (st.isSymbolicLink()) {
      const linkDest = resolve(dirname(current), readlinkSync(current))
      if (!isPathInsideRoot(linkDest, cleanRoot) && !isPathInsideRoot(linkDest, realRoot)) {
        throw new WorkspaceSecurityError(`Symlink fuera del workspace bloqueado: "${rel}"`, 'symlink_escape', 403)
      }
      assertNotBlockedFile(cleanRoot, linkDest)
      const rest = parts.slice(i + 1)
      if (rest.length > 0) {
        const composed = resolve(linkDest, ...rest)
        if (!isPathInsideRoot(composed, cleanRoot) && !isPathInsideRoot(composed, realRoot)) {
          throw new WorkspaceSecurityError(`Symlink fuera del workspace bloqueado: "${rel}"`, 'symlink_escape', 403)
        }
        assertNotBlockedFile(cleanRoot, composed)
      }
      if (existsSync(current)) {
        const realSeg = realpathSync(current)
        if (!isPathInsideRoot(realSeg, realRoot)) {
          throw new WorkspaceSecurityError(`Symlink fuera del workspace bloqueado: "${rel}"`, 'symlink_escape', 403)
        }
        assertNotBlockedFile(cleanRoot, realSeg)
        if (rest.length > 0) {
          assertNotBlockedFile(cleanRoot, resolve(realSeg, ...rest))
        }
      }
    }
  }
}

export function resolveSafeWorkspacePath(workspaceRoot, targetPath = '.', { mustExist = false, allowRoot = true } = {}) {
  if (typeof targetPath !== 'string' || targetPath.includes('\0')) {
    throw new WorkspaceSecurityError('Ruta inválida', 'invalid_path', 400)
  }
  const cleanRoot = validateWorkspaceRoot(workspaceRoot)
  const trimmed = targetPath.trim() || '.'
  if (isAbsolute(trimmed) && !isPathInsideRoot(trimmed, cleanRoot)) {
    throw new WorkspaceSecurityError(`Ruta fuera del workspace: "${trimmed}"`, 'path_escape', 403)
  }

  const candidate = resolve(cleanRoot, trimmed)
  if (!isPathInsideRoot(candidate, cleanRoot)) {
    throw new WorkspaceSecurityError(`Path traversal bloqueado: "${trimmed}"`, 'path_traversal', 403)
  }
  if (!allowRoot && candidate === cleanRoot) {
    throw new WorkspaceSecurityError('La operación requiere un archivo o subruta dentro del workspace, no la raíz', 'root_not_allowed', 400)
  }

  assertNotBlockedFile(cleanRoot, candidate)

  if (existsSync(cleanRoot)) {
    const realRoot = realpathSync(cleanRoot)
    inspectSymlinkChain(cleanRoot, realRoot, candidate)

    if (existsSync(candidate)) {
      const realTarget = realpathSync(candidate)
      if (!isPathInsideRoot(realTarget, realRoot)) {
        throw new WorkspaceSecurityError(`Symlink fuera del workspace bloqueado: "${trimmed}"`, 'symlink_escape', 403)
      }
      assertNotBlockedFile(cleanRoot, realTarget)
    } else {
      const realAncestor = nearestExistingRealpath(candidate)
      if (!isPathInsideRoot(realAncestor, realRoot)) {
        throw new WorkspaceSecurityError(`Symlink fuera del workspace bloqueado: "${trimmed}"`, 'symlink_escape', 403)
      }
      assertNotBlockedFile(cleanRoot, realAncestor)
    }
  }

  if (mustExist && !existsSync(candidate)) {
    throw new WorkspaceSecurityError(`No existe la ruta "${trimmed}"`, 'not_found', 404)
  }

  return {
    root: cleanRoot,
    absPath: candidate,
    relPath: relative(cleanRoot, candidate) || '.',
  }
}

export function isSensitiveCorePath(workspaceRoot, relPath) {
  const cleanRel = String(relPath || '').replace(/\\/g, '/')
  if (!cleanRel || cleanRel === '.') return true
  if (cleanRel === 'package.json' || cleanRel === 'package-lock.json' || cleanRel === '.gitignore') return true
  const rootIsMainRepo = resolve(workspaceRoot) === resolve(ROOT)
  if (rootIsMainRepo && (cleanRel.startsWith('server/') || cleanRel.startsWith('scripts/'))) {
    return true
  }
  return false
}
