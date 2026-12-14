import { db } from './db.js'
import { config } from '../config.js'
import { randomToken, sha256 } from './crypto.js'

export function createSession(userId) {
  const id = randomToken(32)
  const expires_at = Date.now() + config.sessionDays * 86400_000
  db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').run(id, userId, expires_at)
  return { token: id, expires_at }
}

export function userFromSession(token) {
  if (!token) return null
  const row = db.prepare(`
    SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND s.expires_at > ?
  `).get(token, Date.now())
  return row ?? null
}

export function destroySession(token) {
  if (token) db.prepare('DELETE FROM sessions WHERE id = ?').run(token)
}

export function userFromApiToken(token) {
  if (!token) return null
  const hash = sha256(token)
  const row = db.prepare(`
    SELECT u.*, t.id AS token_id FROM api_tokens t JOIN users u ON u.id = t.user_id
    WHERE t.token_hash = ?
  `).get(hash)
  if (row) db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(Date.now(), row.token_id)
  return row ?? null
}

export function requireAuth(req, res, next) {
  const user = userFromSession(req.cookies?.ftk_session)
  if (!user) return res.status(401).json({ error: { message: 'Authentication required', type: 'authentication_error' } })
  req.user = user
  next()
}

// The /v1 endpoint accepts a session cookie (so the built-in chat works without
// extra setup) or a bearer router token (so external tools can point at us).
export function requireApiAuth(req, res, next) {
  const header = req.get('authorization') || ''
  const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : null
  const user = userFromSession(req.cookies?.ftk_session) || userFromApiToken(bearer)
  if (!user) return res.status(401).json({ error: { message: 'Authentication required', type: 'authentication_error' } })
  req.user = user
  next()
}

export const SESSION_COOKIE = 'ftk_session'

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
  return `${SESSION_COOKIE}=; HttpOnly; ${secure ? 'SameSite=None; Secure; ' : 'SameSite=Lax; '}Path=/; Max-Age=0`
}
