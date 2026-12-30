import { db } from './db.js'

// Provider health belongs to the credential that produced the signal. Keyless
// upstreams still share one state because every user consumes the same tier.
const columns = db.prepare('PRAGMA table_info(provider_state)').all()
if (columns.length && !columns.some((column) => column.name === 'scope_id')) {
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`
      ALTER TABLE provider_state RENAME TO provider_state_legacy;
      CREATE TABLE provider_state (
        scope_id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        parked_until INTEGER,
        reason TEXT,
        strikes INTEGER NOT NULL DEFAULT 0,
        parked_at INTEGER,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (scope_id, provider_id)
      );
      INSERT INTO provider_state (
        scope_id, provider_id, status, parked_until, reason, strikes, parked_at, updated_at
      )
      SELECT 'shared', old.provider_id, old.status, old.parked_until, old.reason,
             old.strikes, old.parked_at, old.updated_at
      FROM provider_state_legacy old
      JOIN providers p ON p.id = old.provider_id
      WHERE p.needs_key = 0;
      INSERT OR IGNORE INTO provider_state (
        scope_id, provider_id, status, parked_until, reason, strikes, parked_at, updated_at
      )
      SELECT 'user:' || pk.user_id, old.provider_id, old.status, old.parked_until,
             old.reason, old.strikes, old.parked_at, old.updated_at
      FROM provider_state_legacy old
      JOIN provider_keys pk ON pk.provider_id = old.provider_id;
      DROP TABLE provider_state_legacy;
    `)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
} else {
  db.exec(`
    CREATE TABLE IF NOT EXISTS provider_state (
      scope_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      parked_until INTEGER,
      reason TEXT,
      strikes INTEGER NOT NULL DEFAULT 0,
      parked_at INTEGER,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (scope_id, provider_id)
    );
  `)
}

const DAY_MS = 86_400_000

function nextUtcMidnight(now = Date.now()) {
  const d = new Date(now)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)
}

function scopeFor(userId = null, keyed = false) {
  if (keyed && userId == null) {
    throw new TypeError('userId is required for credential-scoped provider state')
  }
  return keyed ? `user:${userId}` : 'shared'
}

export function getState(providerId, { userId = null, keyed = false } = {}) {
  const scopeId = scopeFor(userId, keyed)
  return db.prepare('SELECT * FROM provider_state WHERE scope_id = ? AND provider_id = ?')
    .get(scopeId, providerId) ?? null
}

export function isParked(providerId, options = {}) {
  const row = getState(providerId, options)
  if (!row || row.status === 'active') return false
  if (row.parked_until && row.parked_until <= Date.now()) {
    resume(providerId, 'auto', { ...options, keepStrikes: true })
    return false
  }
  return true
}

export function activeParked(userId = null) {
  if (userId == null) {
    return db.prepare(`
      SELECT * FROM provider_state
      WHERE scope_id = 'shared'
        AND status IN ('parked','backoff')
        AND (parked_until IS NULL OR parked_until > ?)
    `).all(Date.now())
  }
  return db.prepare(`
    SELECT ps.* FROM provider_state ps
    WHERE ps.status IN ('parked','backoff')
      AND (ps.parked_until IS NULL OR ps.parked_until > ?)
      AND (
        ps.scope_id = 'user:' || ?
        OR (
          ps.scope_id = 'shared'
          AND NOT EXISTS (
            SELECT 1 FROM provider_keys pk
            WHERE pk.user_id = ? AND pk.provider_id = ps.provider_id
          )
        )
      )
  `).all(Date.now(), userId, userId)
}

/**
 * Decides how long a provider stays out of rotation after an exhausted-credit
 * signal. Limits are published upstream limits, not user-specific credentials.
 */
export function parkForExhaustion(providerId, { resetsAt = null, limits = {}, detail = null, userId = null, keyed = false }) {
  const options = { userId, keyed }
  const scopeId = scopeFor(userId, keyed)
  const now = Date.now()
  const prev = getState(providerId, options)
  const strikes = (prev?.strikes ?? 0) + 1

  let until
  let basis
  if (strikes >= 2) {
    until = nextUtcMidnight(now)
    basis = 'agotamiento repetido, se ignora el aviso corto'
  } else if (resetsAt && resetsAt > now) {
    until = resetsAt
    basis = 'renovación informada por el proveedor'
  } else if (limits.requests_per_day || limits.tokens_per_day) {
    until = nextUtcMidnight(now)
    basis = 'límite diario publicado'
  } else if (limits.rpm) {
    until = now + 60_000
    basis = 'límite por minuto'
  } else {
    until = now + 15 * 60_000
    basis = 'sin señal de renovación, rebote de 15 min'
  }

  until = Math.min(until, now + 2 * DAY_MS)
  db.prepare(`
    INSERT INTO provider_state (scope_id, provider_id, status, parked_until, reason, strikes, parked_at, updated_at)
    VALUES (?, ?, 'parked', ?, ?, ?, ?, ?)
    ON CONFLICT (scope_id, provider_id) DO UPDATE SET
      status = 'parked', parked_until = excluded.parked_until, reason = excluded.reason,
      strikes = excluded.strikes, parked_at = excluded.parked_at, updated_at = excluded.updated_at
  `).run(scopeId, providerId, until, basis, strikes, now, now)

  return { parked_until: until, basis, strikes, detail }
}

export function noteTransientFailure(providerId, ms = 60_000, reason = 'fallo transitorio', options = {}) {
  const scopeId = scopeFor(options.userId, options.keyed)
  const now = Date.now()
  const prev = getState(providerId, options)
  if (prev?.status === 'parked') return
  db.prepare(`
    INSERT INTO provider_state (scope_id, provider_id, status, parked_until, reason, strikes, updated_at)
    VALUES (?, ?, 'backoff', ?, ?, 0, ?)
    ON CONFLICT (scope_id, provider_id) DO UPDATE SET
      status = 'backoff', parked_until = excluded.parked_until,
      reason = excluded.reason, updated_at = excluded.updated_at
  `).run(scopeId, providerId, now + ms, reason, now)
}

export function clearBackoff(providerId, options = {}) {
  const prev = getState(providerId, options)
  if (!prev || prev.status !== 'backoff') return
  resume(providerId, 'respuesta exitosa', options)
}

export function noteSuccess(providerId, options = {}) {
  const scopeId = scopeFor(options.userId, options.keyed)
  db.prepare(`
    UPDATE provider_state SET strikes = 0, reason = 'respuesta exitosa', updated_at = ?
    WHERE scope_id = ? AND provider_id = ? AND strikes <> 0
  `).run(Date.now(), scopeId, providerId)
}

export function resume(providerId, why = 'manual', { keepStrikes = false, userId = null, keyed = false } = {}) {
  const scopeId = scopeFor(userId, keyed)
  if (keepStrikes) {
    return db.prepare(`UPDATE provider_state SET status = 'active', parked_until = NULL, reason = ?, updated_at = ?
                       WHERE scope_id = ? AND provider_id = ?`)
      .run(why, Date.now(), scopeId, providerId)
  }
  return db.prepare(`
    INSERT INTO provider_state (scope_id, provider_id, status, strikes, updated_at)
    VALUES (?, ?, 'active', 0, ?)
    ON CONFLICT (scope_id, provider_id) DO UPDATE SET
      status = 'active', parked_until = NULL, reason = ?, strikes = 0, updated_at = excluded.updated_at
  `).run(scopeId, providerId, Date.now(), why)
}

export function resumeDue() {
  const now = Date.now()
  const info = db.prepare(`
    UPDATE provider_state SET status = 'active', parked_until = NULL, updated_at = ?
    WHERE status IN ('parked','backoff') AND parked_until IS NOT NULL AND parked_until <= ?
  `).run(now, now)
  return info.changes ?? 0
}

export function publishedLimits(providerId) {
  return db.prepare(`
    SELECT COALESCE(p.rpm, MAX(m.rpm)) AS rpm,
           COALESCE(p.requests_per_day, MAX(m.requests_per_day)) AS requests_per_day,
           COALESCE(p.tokens_per_day, MAX(m.tokens_per_day)) AS tokens_per_day
    FROM providers p
    LEFT JOIN models m ON m.provider_id = p.id
    WHERE p.id = ?
    GROUP BY p.id
  `).get(providerId) ?? {}
}
