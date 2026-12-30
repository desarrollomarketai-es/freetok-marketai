import { db } from './db.js'
import { config } from '../config.js'
import { randomToken, sha256 } from './crypto.js'

// One-time, backward-compatible migration: legacy session IDs were stored raw.
// New rows store only SHA-256 digests; 43-char base64url tokens are the legacy format.
for (const row of db.prepare('SELECT id FROM sessions').all()) {
  if (!/^[a-f0-9]{64}$/i.test(row.id)) {
    db.prepare('UPDATE sessions SET id = ? WHERE id = ?').run(sha256(row.id), row.id)
  }
}

export function createSession(userId) {
  const id = randomToken(32)
  const expires_at = Date.now() + config.sessionDays * 86400_000
  db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').run(sha256(id), userId, expires_at)
  return { token: id, expires_at }
}

export const VALID_ROLES = new Set(['owner', 'operator', 'viewer'])
export const VALID_TOKEN_SCOPES = new Set(['full', 'read_only'])

export function normalizeRole(raw) {
  if (typeof raw !== 'string') return null
  const r = raw.trim().toLowerCase()
  return VALID_ROLES.has(r) ? r : null
}

function withNormalizedRole(row) {
  if (!row) return null
  const role = normalizeRole(row.role)
  if (!role) return null
  return { ...row, role }
}

/**
 * Validación estricta de `scopes_json` en `api_tokens`.
 *
 * Compatibilidad histórica documentada:
 * La migración 003 agregó `api_tokens.scopes_json` (`TEXT`) sin valor DEFAULT,
 * por lo que los tokens creados antes de Etapa 2 tienen `scopes_json IS NULL`.
 * ÚNICAMENTE cuando `rawScopesJson === null || rawScopesJson === undefined`
 * se conserva compatibilidad histórica (`full`, heredando el rol validado del usuario).
 *
 * Cualquier otro caso —cadena vacía `""`, JSON malformado, no-array, array vacío `[]`,
 * scopes desconocidos o valores contradictorios (`["full", "read_only"]`)—
 * se rechaza como inválido (`valid: false, scope: null`) y NUNCA concede `full`.
 */
export function resolveTokenScope(rawScopesJson) {
  if (rawScopesJson === null || rawScopesJson === undefined) {
    return { valid: true, scope: 'full', scopes: ['full'], legacy: true }
  }
  if (typeof rawScopesJson !== 'string' || rawScopesJson.trim() === '') {
    return { valid: false, scope: null, scopes: [], legacy: false, reason: 'invalid_scopes_json' }
  }

  let parsed
  try {
    parsed = JSON.parse(rawScopesJson)
  } catch {
    return { valid: false, scope: null, scopes: [], legacy: false, reason: 'malformed_json' }
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    return { valid: false, scope: null, scopes: [], legacy: false, reason: 'empty_or_non_array_scopes' }
  }

  const normalized = []
  for (const item of parsed) {
    if (typeof item !== 'string') {
      return { valid: false, scope: null, scopes: [], legacy: false, reason: 'non_string_scope' }
    }
    const clean = item.trim().toLowerCase()
    if (!VALID_TOKEN_SCOPES.has(clean)) {
      return { valid: false, scope: null, scopes: [], legacy: false, reason: 'unknown_scope' }
    }
    if (!normalized.includes(clean)) {
      normalized.push(clean)
    }
  }

  // Valores contradictorios (ej. ['full', 'read_only']) se rechazan explícitamente
  if (normalized.length !== 1) {
    return { valid: false, scope: null, scopes: [], legacy: false, reason: 'contradictory_scopes' }
  }

  const scope = normalized[0]
  return { valid: true, scope, scopes: [scope], legacy: false }
}

export function userFromSession(token) {
  if (!token) return null
  const row = db.prepare(`
    SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND s.expires_at > ? AND (u.status IS NULL OR u.status = 'active')
  `).get(sha256(token), Date.now())
  return withNormalizedRole(row)
}

export function destroySession(token) {
  if (token) db.prepare('DELETE FROM sessions WHERE id = ?').run(sha256(token))
}

export function userFromApiToken(token) {
  if (!token) return null
  const hash = sha256(token)
  const row = db.prepare(`
    SELECT u.*, t.id AS token_id, t.scopes_json FROM api_tokens t JOIN users u ON u.id = t.user_id
    WHERE t.token_hash = ? AND (u.status IS NULL OR u.status = 'active')
  `).get(hash)
  if (!row) return null

  const normalizedUser = withNormalizedRole(row)
  if (!normalizedUser) return null

  const scopeInfo = resolveTokenScope(row.scopes_json)
  if (!scopeInfo.valid) return null

  db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(Date.now(), row.token_id)

  const effectiveRole = scopeInfo.scope === 'read_only' ? 'viewer' : normalizedUser.role

  return {
    ...normalizedUser,
    role: effectiveRole,
    token_scope: scopeInfo.scope,
    token_scopes: scopeInfo.scopes,
  }
}

export function requireAuth(req, res, next) {
  const user = userFromSession((req.cookies?.[SESSION_COOKIE]))
  if (!user) return res.status(401).json({ error: { message: 'Authentication required', type: 'authentication_error' } })
  if (user.status === 'disabled') {
    return res.status(403).json({ error: { message: 'Tu cuenta ha sido desactivada', type: 'account_disabled' } })
  }
  req.user = user
  next()
}

export function requireRole(...allowedRoles) {
  const allowed = new Set(allowedRoles)
  return function roleGuard(req, res, next) {
    if (!req.user) {
      return res.status(401).json({ error: { message: 'Authentication required', type: 'authentication_error' } })
    }
    if (req.user.status === 'disabled') {
      return res.status(403).json({
        error: { message: 'Tu cuenta ha sido desactivada', type: 'account_disabled' },
      })
    }
    const role = normalizeRole(req.user.role)
    if (!role || !allowed.has(role) || (req.user.token_scope === 'read_only' && !allowed.has('viewer'))) {
      return res.status(403).json({
        error: {
          message: `Permisos insuficientes para el rol "${role || 'unknown'}"`,
          type: 'forbidden',
        },
      })
    }
    next()
  }
}

// The /v1 endpoint accepts a session cookie (so the built-in chat works without
// extra setup) or a bearer router token (so external tools can point at us).
export function requireApiAuth(req, res, next) {
  const header = req.get('authorization') || ''
  const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : null
  const user = userFromSession(req.cookies?.[SESSION_COOKIE]) || userFromApiToken(bearer)
  if (!user) return res.status(401).json({ error: { message: 'Authentication required', type: 'authentication_error' } })
  if (user.status === 'disabled') {
    return res.status(403).json({ error: { message: 'Tu cuenta ha sido desactivada', type: 'account_disabled' } })
  }
  req.user = user
  next()
}

export const SESSION_COOKIE = 'nexora_session'

export function isHttpsRequest(req) {
  return Boolean(req?.secure || req?.get?.('x-forwarded-proto') === 'https')
}

export function sessionCookie(token, expires_at, secure = false) {
  return [
    `${SESSION_COOKIE}=${token}`,
    'HttpOnly',
    secure ? 'SameSite=None' : 'SameSite=Lax',
    ...(secure ? ['Secure'] : []),
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor((expires_at - Date.now()) / 1000))}`,
  ].join('; ')
}

export function clearCookie(secure = false) {
  const attributes = `; HttpOnly; ${secure ? 'SameSite=None; Secure; ' : 'SameSite=Lax; '}Path=/; Max-Age=0`
  return [`${SESSION_COOKIE}=${attributes}`]
}
