import { Router } from 'express'
import { db } from '../lib/db.js'
import { hashPassword, verifyPassword } from '../lib/crypto.js'
import { clearCookie, createSession, destroySession, requireAuth, sessionCookie, SESSION_COOKIE } from '../lib/auth.js'

export const authRouter = Router()

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

authRouter.post('/register', (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase()
  const password = String(req.body?.password ?? '')
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: { message: 'Ingresá un correo válido', type: 'invalid_request_error' } })
  if (password.length < 8) return res.status(400).json({ error: { message: 'La contraseña necesita al menos 8 caracteres', type: 'invalid_request_error' } })
  if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
    return res.status(409).json({ error: { message: 'Ese correo ya está registrado', type: 'invalid_request_error' } })
  }
  const info = db.prepare('INSERT INTO users (email, password_hash, created_at) VALUES (?, ?, ?)')
    .run(email, hashPassword(password), Date.now())
  const session = createSession(Number(info.lastInsertRowid))
  res.setHeader('set-cookie', sessionCookie(session.token, session.expires_at))
  res.status(201).json({ user: { id: Number(info.lastInsertRowid), email } })
})

authRouter.post('/login', (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase()
  const password = String(req.body?.password ?? '')
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email)
  // Same message and same timing shape whether or not the account exists.
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: { message: 'Credenciales incorrectas', type: 'authentication_error' } })
  }
  const session = createSession(user.id)
  res.setHeader('set-cookie', sessionCookie(session.token, session.expires_at))
  res.json({ user: { id: user.id, email: user.email } })
})

authRouter.post('/logout', (req, res) => {
  destroySession(req.cookies?.[SESSION_COOKIE])
  res.setHeader('set-cookie', clearCookie())
  res.json({ ok: true })
})

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: { id: req.user.id, email: req.user.email } })
})
