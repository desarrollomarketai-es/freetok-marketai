import { Router } from 'express'
import { db } from '../lib/db.js'
import { encryptSecret, randomToken, sha256, tokenPrefix } from '../lib/crypto.js'
import { requireAuth, requireRole, resolveTokenScope, VALID_TOKEN_SCOPES } from '../lib/auth.js'
import { sensitiveActionLimiter } from '../lib/rateLimit.js'
import { resume } from '../lib/providerState.js'
import { clearQuota } from '../lib/quota.js'
import { resetTransientProviderState } from '../router/transientState.js'
import { applyImport, parseKeyBackup } from '../lib/keyImport.js'

const requireMutateRole = (req, res, next) => (req.method === 'GET' ? next() : requireRole('owner', 'operator')(req, res, next))

export const providerRouter = Router()
providerRouter.use(requireAuth, requireMutateRole)

providerRouter.get('/', (req, res) => {
  const rows = db.prepare(`
    SELECT p.*, COUNT(m.id) AS model_count,
           (SELECT COUNT(*) FROM request_log l WHERE l.provider_id = p.id AND l.user_id = ?) AS total_requests
    FROM providers p LEFT JOIN models m ON m.provider_id = p.id
    GROUP BY p.id ORDER BY p.needs_key ASC, p.name ASC
  `).all(req.user.id)
  const stored = new Map(db.prepare('SELECT provider_id, label, created_at FROM provider_keys WHERE user_id = ?')
    .all(req.user.id).map((r) => [r.provider_id, r]))
  res.json({
    providers: rows.map((r) => ({
      id: r.id, name: r.name, base_url: r.base_url, signup_url: r.signup_url, docs_url: r.docs_url,
      needs_key: Boolean(r.needs_key), notes: r.notes, model_count: r.model_count,
      total_requests: r.total_requests,
      // Two different questions that used to share one field: can the router use
      // this provider right now, and did this user actually save a key for it.
      routable: r.needs_key === 0 || stored.has(r.id),
      key_stored: stored.has(r.id),
      key_label: stored.get(r.id)?.label ?? null,
      key_added_at: stored.get(r.id)?.created_at ?? null,
    })),
  })
})

providerRouter.post('/import', sensitiveActionLimiter, (req, res) => {
  const raw = req.body?.raw ?? req.body?.backup
  if (typeof raw !== 'string' && typeof raw !== 'object') {
    return res.status(400).json({ error: { message: 'Falta el contenido del backup.', type: 'invalid_request_error' } })
  }
  const parsed = parseKeyBackup(raw)
  if (parsed.error) return res.status(400).json({ error: { message: parsed.error, type: 'invalid_request_error' } })

  // Two-step by design: the caller sees which providers were recognised and
  // which keys were dropped before anything touches the vault.
  if (req.body?.apply !== true) {
    return res.json({
      dry_run: true,
      matched: parsed.matched.map(({ secret, ...rest }) => rest),
      unmatched: parsed.unmatched,
    })
  }
  const { written } = applyImport(req.user.id, parsed.matched)
  res.json({
    dry_run: false,
    written,
    matched: parsed.matched.map(({ secret, ...rest }) => rest),
    unmatched: parsed.unmatched,
  })
})

providerRouter.put('/:id/key', sensitiveActionLimiter, (req, res) => {
  const provider = db.prepare('SELECT id FROM providers WHERE id = ?').get(req.params.id)
  if (!provider) return res.status(404).json({ error: { message: 'Proveedor desconocido', type: 'invalid_request_error' } })
  const secret = String(req.body?.secret ?? '').trim()
  if (!secret) return res.status(400).json({ error: { message: 'Falta la API key', type: 'invalid_request_error' } })
  const { secret_enc, secret_iv, secret_tag } = encryptSecret(secret)
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare(`
      INSERT INTO provider_keys (user_id, provider_id, secret_enc, secret_iv, secret_tag, label, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (user_id, provider_id) DO UPDATE SET
        secret_enc = excluded.secret_enc, secret_iv = excluded.secret_iv,
        secret_tag = excluded.secret_tag, label = excluded.label
    `).run(req.user.id, provider.id, secret_enc, secret_iv, secret_tag, req.body?.label ?? null, Date.now())
    // A rotated credential has a different quota. Never carry the old key's
    // provider-reported balance into the new credential's dashboard.
    clearQuota(provider.id, { userId: req.user.id, keyed: true })
    resume(provider.id, 'clave actualizada', { userId: req.user.id, keyed: true })
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  resetTransientProviderState(provider.id, { userId: req.user.id, keyed: true })
  res.json({ ok: true })
})

providerRouter.post('/:id/resume', (req, res) => {
  const provider = db.prepare('SELECT needs_key FROM providers WHERE id = ?').get(req.params.id)
  if (!provider) return res.status(404).json({ error: { message: 'Proveedor desconocido', type: 'invalid_request_error' } })
  const ownKey = db.prepare('SELECT 1 FROM provider_keys WHERE user_id = ? AND provider_id = ?').get(req.user.id, req.params.id)
  resume(req.params.id, 'manual', { userId: req.user.id, keyed: Boolean(provider.needs_key || ownKey) })
  res.json({ ok: true })
})

providerRouter.delete('/:id/key', (req, res) => {
  const provider = db.prepare('SELECT id FROM providers WHERE id = ?').get(req.params.id)
  if (!provider) return res.status(404).json({ error: { message: 'Proveedor desconocido', type: 'invalid_request_error' } })
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare('DELETE FROM provider_keys WHERE user_id = ? AND provider_id = ?').run(req.user.id, provider.id)
    // Removing a credential invalidates its provider-reported balance and cooldown.
    // Keep keyless/shared state untouched; only reset this user's credential scope.
    clearQuota(provider.id, { userId: req.user.id, keyed: true })
    resume(provider.id, 'clave eliminada', { userId: req.user.id, keyed: true })
    resetTransientProviderState(provider.id, { userId: req.user.id, keyed: true })
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  resetTransientProviderState(provider.id, { userId: req.user.id, keyed: true })
  res.json({ ok: true })
})

providerRouter.get('/models', (req, res) => {
  const rows = db.prepare(`
    SELECT m.model_id, m.label, m.context_length, m.rpm, m.requests_per_day, m.tokens_per_day, m.verified_at,
           p.id AS provider_id, p.name AS provider_name, p.needs_key
    FROM models m JOIN providers p ON p.id = m.provider_id
    ORDER BY p.name, m.model_id
  `).all()
  res.json({ models: rows })
})

export const tokenRouter = Router()
tokenRouter.use(requireAuth, requireMutateRole)

tokenRouter.get('/', (req, res) => {
  const rows = db.prepare('SELECT id, prefix, name, scopes_json, created_at, last_used_at FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC')
    .all(req.user.id)
  res.json({
    tokens: rows.map((r) => {
      const info = resolveTokenScope(r.scopes_json)
      return {
        id: r.id,
        prefix: r.prefix,
        name: r.name,
        scope: info.valid ? info.scope : 'invalid',
        scopes: info.scopes,
        valid: info.valid,
        created_at: r.created_at,
        last_used_at: r.last_used_at,
      }
    }),
  })
})

tokenRouter.post('/', sensitiveActionLimiter, (req, res) => {
  let scope = 'full'
  if (req.body?.scopes !== undefined) {
    const info = resolveTokenScope(JSON.stringify(req.body.scopes))
    if (!info.valid) {
      return res.status(400).json({
        error: { message: 'Scopes de token inválidos. Valores permitidos: ["full"] o ["read_only"]', type: 'invalid_request_error' },
      })
    }
    scope = info.scope
  } else if (req.body?.scope !== undefined) {
    if (typeof req.body.scope !== 'string' || !VALID_TOKEN_SCOPES.has(req.body.scope.trim().toLowerCase())) {
      return res.status(400).json({
        error: { message: 'Scope de token inválido. Valores permitidos: full, read_only', type: 'invalid_request_error' },
      })
    }
    scope = req.body.scope.trim().toLowerCase()
  }

  const raw = `nxr_${randomToken(24)}`
  const scopes = [scope]
  const scopesJson = JSON.stringify(scopes)
  const info = db.prepare('INSERT INTO api_tokens (user_id, token_hash, prefix, name, scopes_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(req.user.id, sha256(raw), tokenPrefix(raw), req.body?.name ?? 'default', scopesJson, Date.now())
  // Returned once; only the hash survives in the database after this response.
  res.status(201).json({
    id: Number(info.lastInsertRowid),
    token: raw,
    prefix: tokenPrefix(raw),
    scope,
    scopes,
  })
})

tokenRouter.delete('/:id', (req, res) => {
  db.prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id)
  res.json({ ok: true })
})
