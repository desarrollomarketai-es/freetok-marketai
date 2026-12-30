import { db } from './db.js'
import { getState } from './providerState.js'

const quotaColumns = db.prepare('PRAGMA table_info(quota_state)').all()
if (quotaColumns.length && !quotaColumns.some((column) => column.name === 'scope_id')) {
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`
      ALTER TABLE quota_state RENAME TO quota_state_legacy;
      CREATE TABLE quota_state (
        scope_id TEXT NOT NULL, provider_id TEXT NOT NULL,
        requests_remaining INTEGER, requests_total INTEGER,
        tokens_remaining INTEGER, tokens_total INTEGER,
        resets_at INTEGER, source TEXT, detail TEXT, observed_at INTEGER NOT NULL,
        PRIMARY KEY (scope_id, provider_id)
      );
      INSERT INTO quota_state (
        scope_id, provider_id, requests_remaining, requests_total, tokens_remaining,
        tokens_total, resets_at, source, detail, observed_at
      )
      SELECT 'shared', old.provider_id, old.requests_remaining, old.requests_total,
             old.tokens_remaining, old.tokens_total, old.resets_at, old.source, old.detail, old.observed_at
      FROM quota_state_legacy old JOIN providers p ON p.id = old.provider_id
      WHERE p.needs_key = 0;
      INSERT OR IGNORE INTO quota_state (
        scope_id, provider_id, requests_remaining, requests_total, tokens_remaining,
        tokens_total, resets_at, source, detail, observed_at
      )
      SELECT 'user:' || pk.user_id, old.provider_id, old.requests_remaining, old.requests_total,
             old.tokens_remaining, old.tokens_total, old.resets_at, old.source, old.detail, old.observed_at
      FROM quota_state_legacy old JOIN provider_keys pk ON pk.provider_id = old.provider_id;
      DROP TABLE quota_state_legacy;
    `)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
} else {
  db.exec(`
    CREATE TABLE IF NOT EXISTS quota_state (
      scope_id TEXT NOT NULL, provider_id TEXT NOT NULL,
      requests_remaining INTEGER, requests_total INTEGER,
      tokens_remaining INTEGER, tokens_total INTEGER,
      resets_at INTEGER, source TEXT, detail TEXT, observed_at INTEGER NOT NULL,
      PRIMARY KEY (scope_id, provider_id)
    );
  `)
}

function quotaScope(userId = null, keyed = false) {
  if (keyed && userId == null) {
    throw new TypeError('userId is required for credential-scoped quota state')
  }
  return keyed ? `user:${userId}` : 'shared'
}

const NUM = (v) => {
  if (v === null || v === undefined) return null
  const n = Number(String(v).trim())
  return Number.isFinite(n) ? n : null
}

const METRICS = new Set(['remaining', 'limit', 'reset'])
const DIMENSIONS = new Set(['requests', 'tokens', 'prompt_tokens', 'completion_tokens', 'requests_per_model', 'tokens_per_model'])

/**
 * Reads quota out of response headers without assuming a naming order.
 * Providers ship at least three shapes: OpenAI/Groq use
 * `x-ratelimit-remaining-tokens` (metric then dimension), the IETF draft uses
 * `ratelimit-requests-remaining` (dimension then metric), and others drop the
 * prefix entirely. Scanning the actual names covers all of them and any new
 * variant that reuses the same vocabulary.
 */
export function parseRateLimitHeaders(headers) {
  const found = {}
  headers.forEach((rawValue, rawName) => {
    const name = rawName.toLowerCase().replace(/^x-/, '')
    if (!name.startsWith('ratelimit') && !name.startsWith('rate-limit')) return
    const parts = name.replace(/^rate-?limit-?/, '').split('-').filter(Boolean)
    if (!parts.length) return

    // Which segment names the metric, which names the dimension.
    let metric = null
    let dimension = null
    for (const part of parts) {
      const asMetric = part.replace(/_/g, '')
      if (METRICS.has(asMetric)) metric = asMetric
      const asDim = parts.filter((p) => p !== part).join('_').replace(/-/g, '_')
      if (DIMENSIONS.has(asDim)) dimension = asDim
    }
    if (!metric) return
    if (metric === 'reset') {
      const reset = parseReset(rawValue)
      if (reset) (found.resets ??= {})[dimension ?? 'requests'] = reset
      return
    }
    const n = NUM(rawValue)
    if (n === null) return
    // `ratelimit-remaining` with no dimension segment is almost always requests;
    // it lands in a fallback bucket so an explicit `...-tokens-...` still wins.
    if (dimension) {
      const bucket = metric === 'remaining' ? (found.remaining ??= {}) : (found.limit ??= {})
      bucket[dimension] = n
    } else {
      const bucket = metric === 'remaining' ? (found.genericRemaining ??= {}) : (found.genericLimit ??= {})
      bucket.requests = n
    }
  })

  if (!found.remaining && !found.genericRemaining) return null
  const remaining = { requests: found.genericRemaining?.requests, ...found.remaining }
  const limit = { requests: found.genericLimit?.requests, ...found.limit }
  const resets = found.resets ?? {}

  return {
    requests_remaining: remaining.requests ?? null,
    requests_total: limit.requests ?? null,
    tokens_remaining: remaining.tokens ?? null,
    tokens_total: limit.tokens ?? null,
    resets_at: earliestReset([resets.requests, resets.tokens, resets.prompt_tokens]),
    source: 'headers',
    detail: JSON.stringify({ remaining, limit, resets }),
  }
}

function earliestReset(values) {
  const real = values.filter((v) => typeof v === 'number' && Number.isFinite(v))
  return real.length ? Math.min(...real) : null
}

// Reset values arrive as seconds-until-reset, an epoch, or an ISO duration like
// Google's "39.787100668s". All three show up in the wild.
// La unidad tiene que ser explícita para leerlo como duración: sin ese requisito
// cualquier epoch ("1793059200") caía en la rama de "segundos desde ahora" y
// producía renovaciones en el año 2083, que el COALESCE de quota_state congelaba.
export function parseReset(raw) {
  if (!raw) return null
  const text = String(raw).trim()
  const duration = text.match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)$/i)
  if (duration) {
    const value = Number(duration[1])
    const unitMs = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[duration[2].toLowerCase()] ?? 1000
    return Date.now() + Math.round(value * unitMs)
  }
  const numeric = Number(text)
  if (!Number.isFinite(numeric)) return null
  // Epoch seconds vs epoch millis vs seconds-from-now, disambiguated by magnitude.
  if (numeric > 1e12) return Math.round(numeric)
  if (numeric > 1e9) return Math.round(numeric * 1000)
  return Date.now() + Math.round(numeric * 1000)
}

// A 429 is the most reliable quota signal there is: the body usually names the
// exhausted dimension and often carries the retry delay.
export function parseQuotaError(status, body) {
  if (!body) return null
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  if (status !== 429 && !/quota|rate.?limit|insufficient|exceeded/i.test(text)) return null

  const announced =
    text.match(/(\d+(?:\.\d+)?)\s*(?:s|secs?|seconds)/i)?.[1] ??
    body?.error?.retry_after ?? body?.retry_after ?? null
  // El número suelto puede ser un retraso ("in 180 seconds") o un sello de hora
  // que el cuerpo trae dentro de sus propios headers copiados al JSON
  // ("X-RateLimit-Reset":"1793059200"). parseReset decide por magnitud; lo que
  // caiga fuera de una ventana plausible se descarta, porque COALESCE lo dejaría
  // congelado en quota_state para siempre (los "2083" del panel).
  const resets_at = plausible(parseReset(announced)) ?? plausible(parseReset(body?.error?.reset ?? null))

  const mentioned = [...text.matchAll(/(\d[\d,]{2,})\s*(?:tokens?|requests?|uses?)/gi)].map((m) => Number(m[1].replace(/,/g, '')))
  return {
    exhausted: true,
    resets_at,
    tokens_total: mentioned[0] ?? null,
    detail: text.slice(0, 400),
    source: 'error-body',
  }
}

function plausible(ts) {
  if (!ts) return null
  return ts > Date.now() && ts <= Date.now() + 2 * DAY_MS ? ts : null
}

// Un 429 dice dos cosas opuestas: "te quedaste sin saldo del día" o "estás
// pidiendo demasiado rápido". Un agente de código dispara la segunda decenas de
// veces por sesión, y si se confunde con la primera la segunda señal estaciona
// el proveedor hasta medianoche: se pierde un tier gratuito por un límite de
// medio minuto.
//
// El cuerpo del error es el único testigo, así que las palabras de saldo mandan
// sobre cualquier aviso corto: ninguna cuenta sin crédito se renueva en 180 s,
// pero muchos límites por minuto invitan a "upgrade" en el mismo mensaje.
const SALDO = /credit|balance|guthaben|allotment|insufficient|per day|daily|por d[ií]a|al d[ií]a|monthly|per month|usage limit/i
const VELOCIDAD = /per minute|por minuto|\brpm\b|calls? ?\/ ?minute|requests? too fast|slow down|rate.?limit|try again|retry/i

// Un relay que cobra por ESTE modelo no agotó la cuenta del proveedor. Sin este
// filtro, un "Paid Model - Credits Required" deja fuera decenas de modelos
// gratis del mismo catálogo (medido 2026-10-26 con kilo: 401 modelos).
// La mención de un período manda lo contrario: "add credits" dentro de un límite
// mensual o diario es la cuenta vacía, no un modelo caro (ainative, openrouter).
const PERIODO = /per day|daily|por d[ií]a|al d[ií]a|monthly|month\b|per month|allotment|usage limit/i
const COBRO_DEL_MODELO = /paid model|credits required|add credits|upgrade your plan/i

export function isPaidModelSignal(detail) {
  const text = String(detail ?? '')
  if (PERIODO.test(text)) return false
  return COBRO_DEL_MODELO.test(text)
}

export function isRateLimitWindow({ resetsAt = null, detail = null, limits = {}, retryAfterMs = null }) {
  const text = String(detail ?? '')
  if (isPaidModelSignal(text)) return false
  if (SALDO.test(text)) return false
  if (VELOCIDAD.test(text)) return true
  // Sin palabras claras, el retraso anunciado es el mejor discriminador: un
  // límite por minuto avisa en segundos, uno diario no avisa nada.
  const wait = retryAfterMs !== null ? retryAfterMs : resetsAt ? resetsAt - Date.now() : null
  if (wait !== null && wait > 0 && wait <= 10 * 60_000) return true
  return !limits.requests_per_day && !limits.tokens_per_day && Boolean(limits.rpm)
}

// `Retry-After` llega en segundos o como fecha HTTP; es la única señal de
// rebote corta que algunos proveedores ponen fuera del cuerpo.
export function parseRetryAfter(headers) {
  const raw = headers?.get?.('retry-after')
  if (!raw) return null
  const secs = Number(String(raw).trim())
  if (Number.isFinite(secs)) return Math.max(0, Math.round(secs * 1000))
  const date = Date.parse(raw)
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null
}

export function recordQuota(providerId, info, { userId = null, keyed = false } = {}) {
  if (!info) return
  const scopeId = quotaScope(userId, keyed)
  const existing = db.prepare('SELECT * FROM quota_state WHERE scope_id = ? AND provider_id = ?').get(scopeId, providerId)
  db.prepare(`
    INSERT INTO quota_state (scope_id, provider_id, requests_remaining, requests_total, tokens_remaining, tokens_total,
                             resets_at, source, detail, observed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (scope_id, provider_id) DO UPDATE SET
      requests_remaining = COALESCE(excluded.requests_remaining, quota_state.requests_remaining),
      requests_total     = COALESCE(excluded.requests_total,     quota_state.requests_total),
      tokens_remaining   = COALESCE(excluded.tokens_remaining,   quota_state.tokens_remaining),
      tokens_total       = COALESCE(excluded.tokens_total,       quota_state.tokens_total),
      resets_at          = COALESCE(excluded.resets_at,           quota_state.resets_at),
      source = excluded.source,
      detail = COALESCE(excluded.detail, quota_state.detail),
      observed_at = excluded.observed_at
  `).run(
    scopeId, providerId, info.requests_remaining ?? null, info.requests_total ?? null,
    info.tokens_remaining ?? null, info.tokens_total ?? null,
    info.resets_at ?? null, info.source ?? null, info.detail ?? null, Date.now(),
  )
  return db.prepare('SELECT * FROM quota_state WHERE scope_id = ? AND provider_id = ?').get(scopeId, providerId) ?? existing
}

export function clearQuota(providerId, options = {}) {
  const scopeId = quotaScope(options.userId, options.keyed)
  return db.prepare('DELETE FROM quota_state WHERE scope_id = ? AND provider_id = ?')
    .run(scopeId, providerId)
}

export function getQuota(providerId, options = {}) {
  const scopeId = quotaScope(options.userId, options.keyed)
  return db.prepare('SELECT * FROM quota_state WHERE scope_id = ? AND provider_id = ?').get(scopeId, providerId) ?? null
}

export function allQuotas(userId = null) {
  if (userId == null) return db.prepare("SELECT * FROM quota_state WHERE scope_id = 'shared'").all()
  return db.prepare("SELECT * FROM quota_state WHERE scope_id = 'shared' OR scope_id = ?").all(`user:${userId}`)
}

const DAY_MS = 86_400_000

/**
 * Estimated remaining budget, computed from our own request log against the
 * published free-tier limits. This is the only signal available for keyless
 * providers, which never report a balance. It counts what WE routed, so any use
 * of the same key outside this router is invisible here — the panel labels it
 * "estimado" for that reason.
 */
export function budgetStatus(userId) {
  const now = Date.now()
  const usage = db.prepare(`
    SELECT provider_id,
           SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) AS shared_req_last_minute,
           SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) AS shared_req_last_day,
           SUM(CASE WHEN created_at > ? THEN COALESCE(prompt_tokens + completion_tokens, 0) ELSE 0 END) AS shared_tok_last_day,
           SUM(CASE WHEN user_id = ? AND created_at > ? THEN 1 ELSE 0 END) AS user_req_last_minute,
           SUM(CASE WHEN user_id = ? AND created_at > ? THEN 1 ELSE 0 END) AS user_req_last_day,
           SUM(CASE WHEN user_id = ? AND created_at > ? THEN COALESCE(prompt_tokens + completion_tokens, 0) ELSE 0 END) AS user_tok_last_day
    FROM request_log GROUP BY provider_id
  `).all(
    now - 60_000, now - DAY_MS, now - DAY_MS,
    userId, now - 60_000, userId, now - DAY_MS, userId, now - DAY_MS,
  )
  const byProvider = new Map(usage.map((u) => [u.provider_id, u]))

  const limits = db.prepare(`
    SELECT p.id, p.name, p.needs_key,
           p.rpm AS provider_rpm, p.requests_per_day AS provider_rpd, p.tokens_per_day AS provider_tpd,
           MAX(m.rpm) AS model_rpm, MAX(m.requests_per_day) AS model_rpd, MAX(m.tokens_per_day) AS model_tpd,
           COALESCE(p.rpm, MAX(m.rpm)) AS rpm,
           COALESCE(p.requests_per_day, MAX(m.requests_per_day)) AS requests_per_day,
           COALESCE(p.tokens_per_day, MAX(m.tokens_per_day)) AS tokens_per_day
    FROM providers p LEFT JOIN models m ON m.provider_id = p.id
    WHERE p.enabled = 1 GROUP BY p.id ORDER BY p.name
  `).all()

  return limits.map((row) => {
    const userKey = db.prepare('SELECT 1 FROM provider_keys WHERE user_id = ? AND provider_id = ?').get(userId, row.id)
    const usageRow = byProvider.get(row.id)
    const sharedTier = row.needs_key === 0 && !userKey
    const used = sharedTier
      ? {
          req_last_minute: usageRow?.shared_req_last_minute ?? 0,
          req_last_day: usageRow?.shared_req_last_day ?? 0,
          tok_last_day: usageRow?.shared_tok_last_day ?? 0,
        }
      : {
          req_last_minute: usageRow?.user_req_last_minute ?? 0,
          req_last_day: usageRow?.user_req_last_day ?? 0,
          tok_last_day: usageRow?.user_tok_last_day ?? 0,
        }
    const dimensions = []
    if (row.rpm) {
      dimensions.push({
        kind: 'requests', window: 'minute', limit: row.rpm,
        used: used.req_last_minute ?? 0,
        remaining: Math.max(0, row.rpm - (used.req_last_minute ?? 0)),
        resets_at: now + 60_000,
      })
    }
    if (row.requests_per_day) {
      dimensions.push({
        kind: 'requests', window: 'day', limit: row.requests_per_day,
        used: used.req_last_day ?? 0,
        remaining: Math.max(0, row.requests_per_day - (used.req_last_day ?? 0)),
        resets_at: nextUtcMidnight(now),
      })
    }
    if (row.tokens_per_day) {
      dimensions.push({
        kind: 'tokens', window: 'day', limit: row.tokens_per_day,
        used: used.tok_last_day ?? 0,
        remaining: Math.max(0, row.tokens_per_day - (used.tok_last_day ?? 0)),
        resets_at: nextUtcMidnight(now),
      })
    }
    const keyedScope = Boolean(row.needs_key || userKey)
    const reported = getQuota(row.id, { userId, keyed: keyedScope })
    const state = getState(row.id, { userId, keyed: keyedScope })
    const parkedUntil = state?.parked_until ?? null
    const tightest = dimensions.length
      ? dimensions.reduce((a, b) => (b.remaining / b.limit < a.remaining / a.limit ? b : a))
      : null

    const hasProviderLimits = Boolean(row.provider_rpm || row.provider_rpd || row.provider_tpd)
    const hasModelLimits = Boolean(row.model_rpm || row.model_rpd || row.model_tpd)
    const limitsSource = hasModelLimits ? 'declared' : (hasProviderLimits ? 'inherited' : 'unknown')
    const hasFreshReported = Boolean(
      reported &&
      (reported.requests_remaining != null || reported.tokens_remaining != null) &&
      (!reported.resets_at || reported.resets_at > now),
    )
    const quotaSource = hasFreshReported
      ? 'measured'
      : (dimensions.length > 0 ? 'estimated' : 'unknown')

    return {
      provider_id: row.id,
      name: row.name,
      needs_key: Boolean(row.needs_key),
      dimensions,
      rpm_limit: row.rpm ?? null,
      requests_per_day: row.requests_per_day ?? null,
      tokens_per_day: row.tokens_per_day ?? null,
      limits_source: limitsSource,
      quota_source: quotaSource,
      // A provider's own header reading outranks our estimate whenever it exists.
      reported,
      parked: state && state.status !== 'active' && parkedUntil && parkedUntil > now
        ? { status: state.status, until: parkedUntil, reason: state.reason, strikes: state.strikes }
        : null,
      exhausted: tightest ? tightest.remaining === 0 : null,
      headroom: tightest ? Number((tightest.remaining / tightest.limit).toFixed(4)) : null,
      resets_at: parkedUntil && parkedUntil > now ? parkedUntil : (tightest?.resets_at ?? reported?.resets_at ?? null),
    }
  })
}

function nextUtcMidnight(now) {
  const d = new Date(now)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0)
}
