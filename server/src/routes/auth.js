import { createHash, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import { config } from '../config.js'
import { db } from '../lib/db.js'
import { hashPassword, verifyPassword } from '../lib/crypto.js'
import {
  clearCookie,
  createSession,
  destroySession,
  isHttpsRequest,
  normalizeRole,
  requireAuth,
  requireRole,
  sessionCookie,
  SESSION_COOKIE,
  VALID_ROLES,
} from '../lib/auth.js'
import { authLoginIpLimiter, authLoginLimiter, authRegisterLimiter, sensitiveActionLimiter } from '../lib/rateLimit.js'

export const authRouter = Router()

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
// A valid dummy hash keeps unknown-account login attempts on the same expensive path.
const DUMMY_PASSWORD_HASH = hashPassword('nexora-invalid-login-timing-sentinel')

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
  let assignedRole
  try {
    const count = db.prepare('SELECT COUNT(*) AS c FROM users').get()?.c ?? 0
    if (mode === 'first_user' && count > 0) {
      db.exec('ROLLBACK')
      return res.status(403).json({
        error: { message: 'El registro está restringido al primer usuario; ya existe una cuenta registrada', type: 'registration_closed' },
      })
    }
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
      db.exec('ROLLBACK')
      return res.status(409).json({ error: { message: 'Ese correo ya está registrado', type: 'invalid_request_error' } })
    }
    assignedRole = count === 0 ? 'owner' : config.defaultRegistrationRole
    const info = db.prepare('INSERT INTO users (email, password_hash, role, organization_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(email, hashPassword(password), assignedRole, config.defaultOrganizationId, Date.now())
    userId = Number(info.lastInsertRowid)
    db.exec('COMMIT')
  } catch (err) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    throw err
  }

  const session = createSession(userId)
  res.setHeader('set-cookie', sessionCookie(session.token, session.expires_at, isHttpsRequest(req)))
  res.status(201).json({ user: { id: userId, email, role: assignedRole } })
})

authRouter.post('/login', authLoginIpLimiter, authLoginLimiter, (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase()
  const password = String(req.body?.password ?? '')
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email)
  // Always perform scrypt verification, including when the email is unknown.
  const passwordValid = verifyPassword(password, user?.password_hash ?? DUMMY_PASSWORD_HASH)
  if (!user || !passwordValid) {
    return res.status(401).json({ error: { message: 'Credenciales incorrectas', type: 'authentication_error' } })
  }
  if (user.status === 'disabled') {
    return res.status(403).json({ error: { message: 'Tu cuenta ha sido desactivada', type: 'account_disabled' } })
  }
  const role = normalizeRole(user.role)
  if (!role) {
    return res.status(403).json({ error: { message: 'La cuenta tiene un rol inválido', type: 'invalid_role' } })
  }
  const session = createSession(user.id)
  res.setHeader('set-cookie', sessionCookie(session.token, session.expires_at, isHttpsRequest(req)))
  res.json({
    user: {
      id: user.id,
      email: user.email,
      role,
      status: user.status || 'active',
      organization_id: user.organization_id || 'marketai',
    },
  })
})

authRouter.post('/logout', (req, res) => {
  destroySession(req.cookies?.[SESSION_COOKIE])
  res.setHeader('set-cookie', clearCookie(isHttpsRequest(req)))
  res.json({ ok: true })
})

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({
    user: {
      id: req.user.id,
      email: req.user.email,
      role: normalizeRole(req.user.role),
      status: req.user.status || 'active',
      organization_id: req.user.organization_id || 'marketai',
      token_scope: req.user.token_scope,
    },
  })
})

authRouter.get('/users', requireAuth, requireRole('owner'), (req, res) => {
  const rows = db.prepare(`
    SELECT id, email, role, status, organization_id, created_at, disabled_at, disabled_by_user_id
    FROM users WHERE organization_id = ? ORDER BY id ASC
  `).all(req.user.organization_id || 'marketai')
  res.json({
    users: rows.map((u) => ({
      ...u,
      role: normalizeRole(u.role),
      status: u.status || 'active',
      organization_id: u.organization_id || 'marketai',
    })),
    available_roles: [...VALID_ROLES],
  })
})

authRouter.patch('/users/:id/role', requireAuth, requireRole('owner'), sensitiveActionLimiter, (req, res) => {
  const targetId = Number(req.params.id)
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return res.status(400).json({ error: { message: 'ID de usuario inválido', type: 'invalid_request_error' } })
  }
  const nextRole = String(req.body?.role ?? '').trim().toLowerCase()
  if (!VALID_ROLES.has(nextRole)) {
    return res.status(400).json({
      error: { message: `Rol inválido. Roles operativos permitidos: ${[...VALID_ROLES].join(', ')}`, type: 'invalid_request_error' },
    })
  }

  db.exec('BEGIN IMMEDIATE')
  try {
    const target = db.prepare('SELECT id, email, role, status, created_at FROM users WHERE id = ? AND organization_id = ?').get(targetId, req.user.organization_id || 'marketai')
    if (!target) {
      db.exec('ROLLBACK')
      return res.status(404).json({ error: { message: 'Usuario no encontrado', type: 'invalid_request_error' } })
    }
    const currentRole = normalizeRole(target.role)
    const targetIsActive = target.status === null || target.status === 'active'
    if (currentRole === 'owner' && nextRole !== 'owner' && targetIsActive) {
      const activeOwnersCount = db.prepare("SELECT COUNT(*) AS c FROM users WHERE organization_id = ? AND role = 'owner' AND (status IS NULL OR status = 'active')").get(req.user.organization_id || 'marketai')?.c ?? 0
      if (activeOwnersCount <= 1) {
        db.exec('ROLLBACK')
        return res.status(409).json({
          error: { message: 'No podés quitar el rol owner al último propietario activo', type: 'last_owner_protected' },
        })
      }
    }
    db.prepare('UPDATE users SET role = ? WHERE id = ? AND organization_id = ?').run(nextRole, targetId, req.user.organization_id || 'marketai')
    db.exec('COMMIT')
    res.json({
      user: {
        id: target.id,
        email: target.email,
        role: nextRole,
        status: target.status || 'active',
        created_at: target.created_at,
      },
    })
  } catch (err) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    throw err
  }
})

authRouter.patch('/users/:id/status', requireAuth, requireRole('owner'), sensitiveActionLimiter, (req, res) => {
  const targetId = Number(req.params.id)
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return res.status(400).json({ error: { message: 'ID de usuario inválido', type: 'invalid_request_error' } })
  }
  if (targetId === req.user.id) {
    return res.status(400).json({ error: { message: 'No podés modificar el estado de tu propia cuenta', type: 'invalid_request_error' } })
  }

  const nextStatus = String(req.body?.status ?? '').trim().toLowerCase()
  if (!['active', 'disabled'].includes(nextStatus)) {
    return res.status(400).json({
      error: { message: 'Estado inválido. Debe ser "active" o "disabled"', type: 'invalid_request_error' },
    })
  }

  db.exec('BEGIN IMMEDIATE')
  try {
    const target = db.prepare('SELECT id, email, role, status, created_at FROM users WHERE id = ? AND organization_id = ?').get(targetId, req.user.organization_id || 'marketai')
    if (!target) {
      db.exec('ROLLBACK')
      return res.status(404).json({ error: { message: 'Usuario no encontrado', type: 'invalid_request_error' } })
    }

    const currentRole = normalizeRole(target.role)
    const currentStatus = target.status || 'active'

    if (nextStatus === 'disabled' && currentRole === 'owner' && currentStatus === 'active') {
      const activeOwnersCount = db.prepare("SELECT COUNT(*) AS c FROM users WHERE organization_id = ? AND role = 'owner' AND (status IS NULL OR status = 'active')").get(req.user.organization_id || 'marketai')?.c ?? 0
      if (activeOwnersCount <= 1) {
        db.exec('ROLLBACK')
        return res.status(409).json({
          error: { message: 'No podés desactivar al último propietario activo', type: 'last_owner_protected' },
        })
      }
    }

    const now = Date.now()
    if (nextStatus === 'disabled') {
      db.prepare('UPDATE users SET status = ?, disabled_at = ?, disabled_by_user_id = ? WHERE id = ? AND organization_id = ?')
        .run('disabled', now, req.user.id, targetId, req.user.organization_id || 'marketai')
      // Revocar inmediatamente todas las sesiones abiertas del usuario desactivado
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId)
    } else {
      db.prepare('UPDATE users SET status = ?, disabled_at = NULL, disabled_by_user_id = NULL WHERE id = ? AND organization_id = ?')
        .run('active', targetId, req.user.organization_id || 'marketai')
    }

    db.exec('COMMIT')
    res.json({
      user: {
        id: target.id,
        email: target.email,
        role: currentRole,
        status: nextStatus,
        disabled_at: nextStatus === 'disabled' ? now : null,
        disabled_by_user_id: nextStatus === 'disabled' ? req.user.id : null,
      },
    })
  } catch (err) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    throw err
  }
})
