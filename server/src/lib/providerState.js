import { db } from './db.js'

db.exec(`
CREATE TABLE IF NOT EXISTS provider_state (
  provider_id TEXT PRIMARY KEY,
  status      TEXT NOT NULL DEFAULT 'active',
  parked_until INTEGER,
  reason      TEXT,
  strikes     INTEGER NOT NULL DEFAULT 0,
  parked_at   INTEGER,
  updated_at  INTEGER NOT NULL
);
`)

const DAY_MS = 86_400_000

function nextUtcMidnight(now = Date.now()) {
  const d = new Date(now)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)
}

export function getState(providerId) {
  return db.prepare('SELECT * FROM provider_state WHERE provider_id = ?').get(providerId) ?? null
}

export function isParked(providerId) {
  const row = getState(providerId)
  if (!row || row.status === 'active') return false
  if (row.parked_until && row.parked_until <= Date.now()) {
    // Re-admitting on read keeps the table honest without a background sweeper.
    // Strikes survive: an expiry is not evidence the budget came back.
    resume(providerId, 'auto', { keepStrikes: true })
    return false
  }
  return true
}

export function activeParked() {
  return db.prepare(`
    SELECT * FROM provider_state
    WHERE status IN ('parked','backoff') AND (parked_until IS NULL OR parked_until > ?)
  `).all(Date.now())
}

/**
 * Decides how long a provider stays out of rotation after an exhausted-credit
 * signal. `limits` is the published budget row ({rpm, requests_per_day,
 * tokens_per_day}) so we can infer a daily renewal when the provider says nothing.
 */
export function parkForExhaustion(providerId, { resetsAt = null, limits = {}, detail = null }) {
  const now = Date.now()
  const prev = getState(providerId)
  const strikes = (prev?.strikes ?? 0) + 1

  let until
  let basis
  if (strikes >= 2) {
    // The announced window already proved false once (it came back and ran dry
    // again), so stop trusting it and hold until the next daily renewal.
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

  // Never park so long that a misread header makes a provider unusable for days.
  until = Math.min(until, now + 2 * DAY_MS)

  db.prepare(`
    INSERT INTO provider_state (provider_id, status, parked_until, reason, strikes, parked_at, updated_at)
    VALUES (?, 'parked', ?, ?, ?, ?, ?)
    ON CONFLICT (provider_id) DO UPDATE SET
      status = 'parked', parked_until = excluded.parked_until, reason = excluded.reason,
      strikes = excluded.strikes, parked_at = excluded.parked_at, updated_at = excluded.updated_at
  `).run(providerId, until, basis, strikes, now, now)

  return { parked_until: until, basis, strikes, detail }
}

// A transient fault is not an exhausted account. Confusing the two is what turns
// one bad minute into a router that refuses to send anything.
export function noteTransientFailure(providerId, ms = 60_000, reason = 'fallo transitorio') {
  const now = Date.now()
  const prev = getState(providerId)
  if (prev?.status === 'parked') return
  db.prepare(`
    INSERT INTO provider_state (provider_id, status, parked_until, reason, strikes, updated_at)
    VALUES (?, 'backoff', ?, ?, 0, ?)
    ON CONFLICT (provider_id) DO UPDATE SET
      status = 'backoff', parked_until = excluded.parked_until,
      reason = excluded.reason, updated_at = excluded.updated_at
  `).run(providerId, now + ms, reason, now)
}

// A good response means whatever made us back off is over; a real exhaustion
// ('parked') is left alone because one lucky call does not restore a budget.
export function clearBackoff(providerId) {
  const prev = getState(providerId)
  if (!prev || prev.status !== 'backoff') return
  resume(providerId, 'respuesta exitosa')
}

// El contador tiene que decaer: `isParked()` reactiva con keepStrikes, así que
// sin esto las strikes sólo suben y al segundo golpe el proveedor entra en modo
// "ignoro avisos cortos" — cada 429 de velocidad lo estaciona 24 h para siempre.
// Una respuesta válida es la única evidencia real de que el tier volvió.
export function noteSuccess(providerId) {
  db.prepare(`
    UPDATE provider_state SET strikes = 0, reason = 'respuesta exitosa', updated_at = ?
    WHERE provider_id = ? AND strikes <> 0
  `).run(Date.now(), providerId)
}

export function resume(providerId, why = 'manual', { keepStrikes = false } = {}) {
  const next = keepStrikes
    ? db.prepare(`UPDATE provider_state SET status = 'active', parked_until = NULL, reason = ?, updated_at = ?
                  WHERE provider_id = ?`).run(why, Date.now(), providerId)
    : db.prepare(`
        INSERT INTO provider_state (provider_id, status, strikes, updated_at)
        VALUES (?, 'active', 0, ?)
        ON CONFLICT (provider_id) DO UPDATE SET
          status = 'active', parked_until = NULL, reason = ?, strikes = 0, updated_at = excluded.updated_at
      `).run(providerId, Date.now(), why)
  return next
}

export function resumeDue() {
  const info = db.prepare(`
    UPDATE provider_state SET status = 'active', parked_until = NULL, updated_at = ?
    WHERE status IN ('parked','backoff') AND parked_until IS NOT NULL AND parked_until <= ?
  `).run(Date.now(), Date.now())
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
