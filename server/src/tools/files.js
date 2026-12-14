import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { assertNotBlockedFile, resolveSafeWorkspacePath, WorkspaceSecurityError } from './workspace.js'

function isSymlinkPath(absPath) {
  try {
    return lstatSync(absPath).isSymbolicLink()
  } catch {
    return false
  }
}

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', '.vite', 'coverage'])
const MAX_READ_BYTES = 128 * 1024
const MAX_WRITE_BYTES = 512 * 1024

export function listFiles(workspaceRoot, { path = '.', maxDepth = 3, maxEntries = 200 } = {}) {
  const target = resolveSafeWorkspacePath(workspaceRoot, path, { mustExist: true, allowRoot: true })
  const depthLimit = Math.max(1, Math.min(6, Number(maxDepth) || 3))
  const entryLimit = Math.max(10, Math.min(500, Number(maxEntries) || 200))
  const entries = []

  function walk(dirAbs, relPrefix, depth) {
    if (entries.length >= entryLimit) return
    const dirents = readdirSync(dirAbs, { withFileTypes: true })
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))

    for (const d of dirents) {
      if (entries.length >= entryLimit) break
      if (d.isDirectory() && IGNORED_DIRS.has(d.name)) continue
      const absChild = join(dirAbs, d.name)
      const relChild = relPrefix === '.' ? d.name : `${relPrefix}/${d.name}`
      try {
        assertNotBlockedFile(target.root, absChild)
      } catch {
        continue
      }
      if (d.isDirectory()) {
        entries.push({ path: relChild, type: 'dir', size: null })
        if (depth < depthLimit) walk(absChild, relChild, depth + 1)
      } else if (d.isFile()) {
        const st = statSync(absChild)
        entries.push({ path: relChild, type: 'file', size: st.size })
      }
    }
  }

  const st = statSync(target.absPath)
  if (!st.isDirectory()) {
    return { workspace: target.root, base: target.relPath, entries: [{ path: target.relPath, type: 'file', size: st.size }], truncated: false }
  }
  walk(target.absPath, target.relPath, 1)
  return {
    workspace: target.root,
    base: target.relPath,
    entries,
    truncated: entries.length >= entryLimit,
  }
}

export function readFile(workspaceRoot, { path, startLine = 1, endLine = 250 } = {}) {
  if (!path) throw new WorkspaceSecurityError('Se requiere "path"', 'missing_path', 400)
  const target = resolveSafeWorkspacePath(workspaceRoot, path, { mustExist: true, allowRoot: false })
  const st = statSync(target.absPath)
  if (!st.isFile()) {
    throw new WorkspaceSecurityError(`"${target.relPath}" no es un archivo regular`, 'not_a_file', 400)
  }
  if (st.size > MAX_READ_BYTES * 4) {
    throw new WorkspaceSecurityError(`El archivo "${target.relPath}" supera el límite de lectura (${st.size} bytes)`, 'file_too_large', 400)
  }
  const raw = readFileSync(target.absPath, 'utf8')
  if (raw.includes('\0')) {
    throw new WorkspaceSecurityError(`El archivo "${target.relPath}" parece binario`, 'binary_file', 400)
  }
  const lines = raw.split(/\r?\n/)
  const from = Math.max(1, Number(startLine) || 1)
  const to = Math.max(from, Math.min(lines.length, Number(endLine) || from + 249))
  const slice = lines.slice(from - 1, to)
  const content = slice.join('\n').slice(0, MAX_READ_BYTES)
  return {
    path: target.relPath,
    total_lines: lines.length,
    start_line: from,
    end_line: Math.min(to, from + slice.length - 1),
    bytes: st.size,
    content,
  }
}

export function searchFiles(workspaceRoot, { query, path = '.', maxMatches = 60 } = {}) {
  const needle = String(query ?? '').trim()
  if (!needle) throw new WorkspaceSecurityError('Se requiere "query" no vacío', 'missing_query', 400)
  const target = resolveSafeWorkspacePath(workspaceRoot, path, { mustExist: true, allowRoot: true })
  const limit = Math.max(1, Math.min(150, Number(maxMatches) || 60))
  const lowerNeedle = needle.toLowerCase()
  const matches = []

  function scanDir(dirAbs, relPrefix, depth) {
    if (matches.length >= limit || depth > 6) return
    const dirents = readdirSync(dirAbs, { withFileTypes: true })
    for (const d of dirents) {
      if (matches.length >= limit) break
      if (d.isDirectory()) {
        if (IGNORED_DIRS.has(d.name)) continue
        const childAbs = join(dirAbs, d.name)
        const childRel = relPrefix === '.' ? d.name : `${relPrefix}/${d.name}`
        scanDir(childAbs, childRel, depth + 1)
      } else if (d.isFile()) {
        const childAbs = join(dirAbs, d.name)
        const childRel = relPrefix === '.' ? d.name : `${relPrefix}/${d.name}`
        try {
          assertNotBlockedFile(target.root, childAbs)
          const st = statSync(childAbs)
          if (st.size > MAX_READ_BYTES) continue
          const text = readFileSync(childAbs, 'utf8')
          if (text.includes('\0')) continue
          const lines = text.split(/\r?\n/)
          for (let i = 0; i < lines.length && matches.length < limit; i++) {
            if (lines[i].toLowerCase().includes(lowerNeedle)) {
              matches.push({ path: childRel, line: i + 1, text: lines[i].slice(0, 220) })
            }
          }
        } catch {
          /* skip unreadable/protected */
        }
      }
    }
  }

  const st = statSync(target.absPath)
  if (st.isDirectory()) {
    scanDir(target.absPath, target.relPath, 1)
  } else if (st.isFile()) {
    const text = readFileSync(target.absPath, 'utf8')
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length && matches.length < limit; i++) {
      if (lines[i].toLowerCase().includes(lowerNeedle)) {
        matches.push({ path: target.relPath, line: i + 1, text: lines[i].slice(0, 220) })
      }
    }
  }

  return { query: needle, matches, truncated: matches.length >= limit }
}

export function writeFile(workspaceRoot, { path, content, createDirs = true } = {}) {
  if (!path) throw new WorkspaceSecurityError('Se requiere "path"', 'missing_path', 400)
  if (typeof content !== 'string') throw new WorkspaceSecurityError('"content" debe ser texto', 'invalid_content', 400)
  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > MAX_WRITE_BYTES) {
    throw new WorkspaceSecurityError(`El contenido excede el límite (${MAX_WRITE_BYTES} bytes)`, 'content_too_large', 400)
  }
  const target = resolveSafeWorkspacePath(workspaceRoot, path, { mustExist: false, allowRoot: false })
  if (isSymlinkPath(target.absPath)) {
    throw new WorkspaceSecurityError(`No se permite escribir sobre el symlink "${target.relPath}"`, 'symlink_write_blocked', 403)
  }
  const existed = existsSync(target.absPath)
  if (existed && !statSync(target.absPath).isFile()) {
    throw new WorkspaceSecurityError(`"${target.relPath}" existe y no es un archivo`, 'not_a_file', 400)
  }
  if (createDirs) mkdirSync(dirname(target.absPath), { recursive: true })
  writeFileSync(target.absPath, content, 'utf8')
  return {
    path: target.relPath,
    existed,
    bytes,
    lines: content.split(/\r?\n/).length,
  }
}

export function patchFile(workspaceRoot, { path, search, replace, replaceAll = false } = {}) {
  if (!path) throw new WorkspaceSecurityError('Se requiere "path"', 'missing_path', 400)
  if (typeof search !== 'string' || !search.length) {
    throw new WorkspaceSecurityError('Se requiere "search" no vacío', 'invalid_search', 400)
  }
  if (typeof replace !== 'string') {
    throw new WorkspaceSecurityError('"replace" debe ser texto', 'invalid_replace', 400)
  }
  const target = resolveSafeWorkspacePath(workspaceRoot, path, { mustExist: true, allowRoot: false })
  if (isSymlinkPath(target.absPath)) {
    throw new WorkspaceSecurityError(`No se permite parchear el symlink "${target.relPath}"`, 'symlink_write_blocked', 403)
  }
  const current = readFileSync(target.absPath, 'utf8')
  if (!current.includes(search)) {
    throw new WorkspaceSecurityError(`No se encontró el fragmento esperado en "${target.relPath}"`, 'patch_mismatch', 409)
  }
  const updated = replaceAll ? current.split(search).join(replace) : current.replace(search, replace)
  const bytes = Buffer.byteLength(updated, 'utf8')
  if (bytes > MAX_WRITE_BYTES) {
    throw new WorkspaceSecurityError(`El resultado excede el límite (${MAX_WRITE_BYTES} bytes)`, 'content_too_large', 400)
  }
  writeFileSync(target.absPath, updated, 'utf8')
  return {
    path: target.relPath,
    replaced: replaceAll ? current.split(search).length - 1 : 1,
    bytes,
    lines: updated.split(/\r?\n/).length,
  }
}

export function deleteFile(workspaceRoot, { path } = {}) {
  if (!path) throw new WorkspaceSecurityError('Se requiere "path"', 'missing_path', 400)
  const target = resolveSafeWorkspacePath(workspaceRoot, path, { mustExist: true, allowRoot: false })
  if (isSymlinkPath(target.absPath)) {
    throw new WorkspaceSecurityError(`No se permite eliminar symlinks mediante delete_file ("${target.relPath}")`, 'symlink_delete_blocked', 403)
  }
  const st = statSync(target.absPath)
  if (!st.isFile()) {
    throw new WorkspaceSecurityError(`Solo se permite eliminar archivos regulares ("${target.relPath}" es un directorio)`, 'not_a_file', 400)
  }
  unlinkSync(target.absPath)
  return { path: target.relPath, deleted: true, previous_bytes: st.size }
}
