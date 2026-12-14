import { createHash, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import { config } from '../config.js'
import { db } from '../lib/db.js'
import { hashPassword, verifyPassword } from '../lib/crypto.js'
import { clearCookie, createSession, destroySession, isHttpsRequest, requireAuth, sessionCookie, SESSION_COOKIE } from '../lib/auth.js'
import { authLoginLimiter, authRegisterLimiter } from '../lib/rateLimit.js'

export const authRouter = Router()

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function safeInviteMatch(provided, expected) {
  if (!expected || typeof provided !== 'string' || !provided) return false
  const a = createHash('sha256').update(provided).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

authRouter.get('/config', (req, res) => {
  const mode = config.registrationMode
  let canRegister = false
  if (mode === 'open') canRegister = true
  else if (mode === 'invite') canRegister = Boolean(config.inviteCode)
  else if (mode === 'first_user') {
    const count = db.prepare('SELECT COUNT(*) AS c FROM users').get()?.c ?? 0
    canRegister = count === 0
  }
  res.json({
    registration_mode: mode,
    can_register: canRegister,
    invite_required: mode === 'invite',
  })
})

authRouter.post('/register', authRegisterLimiter, (req, res) => {
  const mode = config.registrationMode
  if (mode === 'closed') {
    return res.status(403).json({
      error: { message: 'El registro público está deshabilitado en esta instancia', type: 'registration_closed' },
    })
  }
  if (mode === 'invite' && !safeInviteMatch(String(req.body?.invite_code ?? '').trim(), config.inviteCode)) {
    return res.status(403).json({
      error: { message: 'Código de invitación inválido o faltante', type: 'invalid_invite_code' },
    })
  }

  const email = String(req.body?.email ?? '').trim().toLowerCase()
  const password = String(req.body?.password ?? '')
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: { message: 'Ingresá un correo válido', type: 'invalid_request_error' } })
  if (password.length < 8) return res.status(400).json({ error: { message: 'La contraseña necesita al menos 8 caracteres', type: 'invalid_request_error' } })

  db.exec('BEGIN IMMEDIATE')
  let userId
  try {
    if (mode === 'first_user') {
      const count = db.prepare('SELECT COUNT(*) AS c FROM users').get()?.c ?? 0
      if (count > 0) {
        db.exec('ROLLBACK')
        return res.status(403).json({
          error: { message: 'El registro está restringido al primer usuario; ya existe una cuenta registrada', type: 'registration_closed' },
        })
      }
    }
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
      db.exec('ROLLBACK')
      return res.status(409).json({ error: { message: 'Ese correo ya está registrado', type: 'invalid_request_error' } })
    }
    const info = db.prepare('INSERT INTO users (email, password_hash, created_at) VALUES (?, ?, ?)')
      .run(email, hashPassword(password), Date.now())
    userId = Number(info.lastInsertRowid)
    db.exec('COMMIT')
  } catch (err) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    throw err
  }

  const session = createSession(userId)
  res.setHeader('set-cookie', sessionCookie(session.token, session.expires_at, isHttpsRequest(req)))
  res.status(201).json({ user: { id: userId, email } })
})

authRouter.post('/login', authLoginLimiter, (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase()
  const password = String(req.body?.password ?? '')
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email)
  // Same message and same timing shape whether or not the account exists.
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: { message: 'Credenciales incorrectas', type: 'authentication_error' } })
  }
  const session = createSession(user.id)
  res.setHeader('set-cookie', sessionCookie(session.token, session.expires_at, isHttpsRequest(req)))
  res.json({ user: { id: user.id, email: user.email } })
})

authRouter.post('/logout', (req, res) => {
  destroySession(req.cookies?.[SESSION_COOKIE])
  res.setHeader('set-cookie', clearCookie(isHttpsRequest(req)))
  res.json({ ok: true })
})

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: { id: req.user.id, email: req.user.email } })
})
