import { db } from './db.js'
import { decryptSecret } from './crypto.js'

const PROBE_TIMEOUT_MS = 12_000

db.exec(`
CREATE TABLE IF NOT EXISTS probes (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id  TEXT NOT NULL,
  ok           INTEGER NOT NULL,
  http_status  INTEGER,
  latency_ms   INTEGER,
  models_seen  INTEGER,
  new_models   TEXT,
  error        TEXT,
  checked_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_probe_provider ON probes (provider_id, checked_at);
`)

// Aggregators that document which providers still hand out free credits. These are
// metadata sources only: the feature reports what changed and links you to the
// signup page. It never creates accounts or harvests keys, which would breach the
// providers' terms of service.
export const DISCOVERY_SOURCES = [
  { id: 'awesome-free-llm-apis', kind: 'github', url: 'https://raw.githubusercontent.com/mnfst/awesome-free-llm-apis/main/README.md', label: 'awesome-free-llm-apis' },
  { id: 'freellmapi', kind: 'github', url: 'https://raw.githubusercontent.com/tashfeenahmed/freellmapi/main/README.md', label: 'freellmapi (referencia)' },
  { id: 'openrouter-free', kind: 'api', url: 'https://openrouter.ai/api/v1/models', label: 'OpenRouter listado de modelos' },
]

// `free` es el veredicto del propio proveedor: true cobra $0, false cobra,
// null no lo dice. Un gateway tipo Kilo publica 400 modelos de los cuales sólo
// 17 son gratuitos; sin esta marca el router ofrece 384 puertas que devuelven 401.
//
// Cada gateway dice "gratis" con su propio vocabulario (is_free, pricing.free,
// el sufijo :free del id, precios en input/output en vez de prompt/completion),
// así que se leen todas las formas en lugar de adivinar por el nombre del campo.
function freeTier(model) {
  if (typeof model !== 'object' || model === null) return null
  if (typeof model.isFree === 'boolean') return model.isFree
  if (typeof model.is_free === 'boolean') return model.is_free
  if (typeof model.pricing?.free === 'boolean') return model.pricing.free
  if (/:free$/.test(String(model.id ?? model.name ?? ''))) return true
  // Un meta-router (HuggingFace) declara el precio por backend, no por modelo.
  if (Array.isArray(model.providers) && model.providers.some((p) => p?.is_free === true)) return true
  const prompt = Number(model.pricing?.prompt ?? model.pricing?.input)
  const completion = Number(model.pricing?.completion ?? model.pricing?.output)
  if (Number.isFinite(prompt) && Number.isFinite(completion)) {
    if (prompt < 0 || completion < 0) return null
    return prompt === 0 && completion === 0
  }
  return null
}

// "Este modelo no atiende chat" se anuncia de cuatro maneras distintas según el
// gateway: endpoints, operaciones, modalidades de salida o, en OVH, un
// max_completion_tokens de 0. Donde el listado no dice nada se devuelve null y
// decide el runtime: ocultar una puerta que funciona cuesta más que perder un
// intento.
function chatCapable(model) {
  if (typeof model !== 'object' || model === null) return null
  const endpoints = model.supported_endpoints ?? model.endpoints ?? model.supported_operations
  if (Array.isArray(endpoints) && endpoints.length) return endpoints.some((e) => /chat/i.test(String(e)))
  const output = model.architecture?.output_modalities ?? model.modalities?.output
  if (Array.isArray(output) && output.length) return output.some((m) => /text/i.test(String(m)))
  if (typeof model.max_completion_tokens === 'number') return model.max_completion_tokens > 0
  return null
}

function extractModels(json) {
  const list = json?.data ?? json?.models ?? json?.results ?? []
  if (!Array.isArray(list)) return []
  return list
    .map((m) => {
      const id = typeof m === 'string' ? m : (m?.id ?? m?.name ?? m?.slug)
      if (typeof id !== 'string' || !id.length) return null
      return { id, free: freeTier(m), chat: chatCapable(m) }
    })
    .filter(Boolean)
}

async function fetchJson(url, headers = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
  try {
    const started = Date.now()
    const res = await fetch(url, { headers, signal: controller.signal })
    const latency = Date.now() - started
    let json = null
    try { json = await res.json() } catch { /* non-JSON error page */ }
    return { res, json, latency }
  } finally {
    clearTimeout(timer)
  }
}

export async function probeProvider(providerId, userId) {
  const provider = db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId)
  if (!provider) return { ok: false, error: 'unknown provider' }

  const headers = { accept: 'application/json', 'user-agent': 'FreeTok/1.0 (self-hosted router)' }
  const keyRow = db.prepare('SELECT secret_enc, secret_iv, secret_tag FROM provider_keys WHERE user_id = ? AND provider_id = ?')
    .get(userId ?? -1, providerId)
  if (keyRow) {
    const secret = decryptSecret(keyRow)
    if (provider.auth_header === 'x-api-key') headers['x-api-key'] = secret
    else headers.authorization = `Bearer ${secret}`
  }

  const modelsUrl = `${String(provider.base_url).replace(/\/+$/, '')}/models`
  let record
  try {
    const { res, json, latency } = await fetchJson(modelsUrl, headers)
    const found = res.ok ? extractModels(json) : []
    record = {
      ok: res.ok, http_status: res.status, latency_ms: latency,
      models_seen: found.length || null,
      error: res.ok ? null : `HTTP ${res.status}`,
      found,
    }
  } catch (err) {
    record = { ok: false, http_status: null, latency_ms: null, models_seen: null, error: err?.name === 'AbortError' ? 'timeout' : err.message, found: [] }
  }

  const known = new Set(db.prepare('SELECT model_id FROM models WHERE provider_id = ?').all(providerId).map((r) => r.model_id))
  const seen = new Map()
  for (const m of record.found) if (!seen.has(m.id)) seen.set(m.id, m)
  const discovered = [...seen.keys()].filter((id) => !known.has(id))
  const write = db.prepare(`INSERT INTO models (provider_id, model_id, label, requires_signup, free_tier, supports_chat, verified_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?)
                            ON CONFLICT (provider_id, model_id) DO UPDATE SET free_tier = excluded.free_tier,
                              supports_chat = excluded.supports_chat, verified_at = excluded.verified_at`)
  for (const model of seen.values()) {
    write.run(providerId, model.id, model.id, provider.needs_key,
      model.free === null ? null : (model.free ? 1 : 0),
      model.chat === null ? null : (model.chat ? 1 : 0), Date.now())
  }

  db.prepare(`INSERT INTO probes (provider_id, ok, http_status, latency_ms, models_seen, new_models, error, checked_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(providerId, record.ok ? 1 : 0, record.http_status, record.latency_ms, record.models_seen,
      JSON.stringify(discovered.slice(0, 50)), record.error, Date.now())

  return { provider_id: providerId, ok: record.ok, http_status: record.http_status, latency_ms: record.latency_ms, models_seen: record.models_seen, new_models: discovered, error: record.error }
}

export async function probeAll(userId) {
  const providers = db.prepare('SELECT id FROM providers WHERE enabled = 1 ORDER BY needs_key, name').all()
  const results = []
  // Sequential on purpose: parallel probes trip the very abuse filters we are
  // measuring, and free tiers are the ones that throttle hardest.
  for (const p of providers) results.push(await probeProvider(p.id, userId))
  return results
}

export async function checkSources() {
  return Promise.all(DISCOVERY_SOURCES.map(async (src) => {
    try {
      const { res, latency } = await fetchJson(src.url, { 'user-agent': 'freetok-discovery' })
      return { ...src, ok: res.ok, http_status: res.status, latency_ms: latency, error: res.ok ? null : `HTTP ${res.status}` }
    } catch (err) {
      return { ...src, ok: false, http_status: null, latency_ms: null, error: err?.name === 'AbortError' ? 'timeout' : err.message }
    }
  }))
}

export function probeHistory(limit = 200) {
  return db.prepare('SELECT * FROM probes ORDER BY checked_at DESC LIMIT ?').all(limit)
    .map((r) => ({ ...r, ok: Boolean(r.ok), new_models: safeParse(r.new_models) }))
}

function safeParse(value) {
  try { return JSON.parse(value ?? '[]') } catch { return [] }
}
