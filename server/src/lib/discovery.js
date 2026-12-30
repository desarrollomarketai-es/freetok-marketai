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

// Probe history is private to the account that initiated each check.
const probeColumns = db.prepare('PRAGMA table_info(probes)').all()
if (!probeColumns.some((column) => column.name === 'user_id')) {
  db.exec('ALTER TABLE probes ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE CASCADE')
}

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

function parsePositiveInt(val) {
  if (val === null || val === undefined || val === '') return null
  const n = Number(val)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null
}

function parseBool(val) {
  if (typeof val === 'boolean') return val
  if (val === 1 || val === 0) return val === 1
  return null
}

function normalizeModalities(raw) {
  if (!Array.isArray(raw)) return null
  const cleaned = [...new Set(raw.map((item) => String(item ?? '').trim().toLowerCase()).filter(Boolean))]
  return cleaned.length ? cleaned : null
}

function extractModalities(model) {
  let input = normalizeModalities(model?.architecture?.input_modalities ?? model?.modalities?.input ?? model?.input_modalities)
  let output = normalizeModalities(model?.architecture?.output_modalities ?? model?.modalities?.output ?? model?.output_modalities)
  if ((!input || !output) && typeof model?.architecture?.modality === 'string' && model.architecture.modality.includes('->')) {
    const [rawIn, rawOut] = model.architecture.modality.split('->')
    if (!input && rawIn) input = normalizeModalities(rawIn.split('+'))
    if (!output && rawOut) output = normalizeModalities(rawOut.split('+'))
  }
  return { input, output }
}

function extractContextLength(model) {
  if (typeof model !== 'object' || model === null) return null
  const candidates = [
    model.context_length,
    model.context_window,
    model.max_model_len,
    model.max_context_length,
    model.input_token_limit,
    model.top_provider?.context_length,
  ]
  for (const c of candidates) {
    const n = parsePositiveInt(c)
    if (n !== null) return n
  }
  return null
}

function extractSupportedParams(model) {
  if (!Array.isArray(model?.supported_parameters)) return null
  return new Set(model.supported_parameters.map((p) => String(p ?? '').trim().toLowerCase()).filter(Boolean))
}

function extractSupportsTools(model, params) {
  const explicit = parseBool(
    model?.supports_tools ?? model?.supports_tool_use ?? model?.capabilities?.tools ?? model?.capabilities?.function_calling,
  )
  if (explicit !== null) return explicit
  if (params) return params.has('tools') || params.has('tool_choice')
  return null
}

function extractSupportsReasoning(model, params) {
  const explicit = parseBool(model?.supports_reasoning ?? model?.capabilities?.reasoning)
  if (explicit !== null) return explicit
  if (params) return params.has('reasoning') || params.has('include_reasoning') || params.has('thinking')
  return null
}

function extractSupportsJson(model, params) {
  const explicit = parseBool(
    model?.supports_json ?? model?.supports_structured_output ?? model?.capabilities?.json ?? model?.capabilities?.structured_outputs,
  )
  if (explicit !== null) return explicit
  if (params) return params.has('response_format') || params.has('structured_outputs') || params.has('json_mode')
  return null
}

function extractSupportsVision(model, inputModalities) {
  const explicit = parseBool(model?.supports_vision ?? model?.capabilities?.vision)
  if (explicit !== null) return explicit
  if (inputModalities) {
    return inputModalities.some((m) => /image|vision|multimodal/i.test(m))
  }
  return null
}

function extractPricingJson(model) {
  if (!model || typeof model.pricing !== 'object' || model.pricing === null) return null
  const keys = Object.keys(model.pricing)
  if (!keys.length) return null
  try {
    return JSON.stringify(model.pricing)
  } catch {
    return null
  }
}

export function extractModels(json) {
  const list = json?.data ?? json?.models ?? json?.results ?? []
  if (!Array.isArray(list)) return []
  return list
    .map((m) => {
      const id = typeof m === 'string' ? m : (m?.id ?? m?.name ?? m?.slug)
      if (typeof id !== 'string' || !id.length) return null
      if (typeof m !== 'object' || m === null) {
        return {
          id,
          label: id,
          free: /:free$|^free-/i.test(id) ? true : null,
          chat: null,
          context_length: null,
          supports_tools: null,
          supports_reasoning: null,
          supports_vision: null,
          supports_json: null,
          input_modalities: null,
          output_modalities: null,
          pricing_json: null,
        }
      }
      const params = extractSupportedParams(m)
      const modalities = extractModalities(m)
      const label = typeof m.name === 'string' && m.name.trim() ? m.name.trim() : id
      return {
        id,
        label,
        free: freeTier(m),
        chat: chatCapable(m),
        context_length: extractContextLength(m),
        supports_tools: extractSupportsTools(m, params),
        supports_reasoning: extractSupportsReasoning(m, params),
        supports_vision: extractSupportsVision(m, modalities.input),
        supports_json: extractSupportsJson(m, params),
        input_modalities: modalities.input ? JSON.stringify(modalities.input) : null,
        output_modalities: modalities.output ? JSON.stringify(modalities.output) : null,
        pricing_json: extractPricingJson(m),
      }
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

function toSqlBool(val) {
  return val === null || val === undefined ? null : (val ? 1 : 0)
}

export async function probeProvider(providerId, userId) {
  const provider = db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId)
  if (!provider) return { ok: false, error: 'unknown provider' }

  const headers = { accept: 'application/json', 'user-agent': 'NEXORA/1.0 (self-hosted router)' }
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
  const write = db.prepare(`
    INSERT INTO models (
      provider_id, model_id, label, requires_signup, free_tier, supports_chat,
      context_length, supports_tools, supports_reasoning, supports_vision, supports_json,
      input_modalities, output_modalities, pricing_json, cost_tier, source, verified_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'discovered', ?)
    ON CONFLICT (provider_id, model_id) DO UPDATE SET
      label = CASE
        WHEN models.label IS NULL OR models.label = models.model_id THEN COALESCE(excluded.label, models.label)
        ELSE models.label
      END,
      free_tier = COALESCE(excluded.free_tier, models.free_tier),
      supports_chat = COALESCE(excluded.supports_chat, models.supports_chat),
      context_length = COALESCE(excluded.context_length, models.context_length),
      supports_tools = COALESCE(excluded.supports_tools, models.supports_tools),
      supports_reasoning = COALESCE(excluded.supports_reasoning, models.supports_reasoning),
      supports_vision = COALESCE(excluded.supports_vision, models.supports_vision),
      supports_json = COALESCE(excluded.supports_json, models.supports_json),
      input_modalities = COALESCE(excluded.input_modalities, models.input_modalities),
      output_modalities = COALESCE(excluded.output_modalities, models.output_modalities),
      pricing_json = COALESCE(excluded.pricing_json, models.pricing_json),
      cost_tier = CASE
        WHEN models.source = 'custom' THEN models.cost_tier
        ELSE COALESCE(excluded.cost_tier, models.cost_tier)
      END,
      source = CASE
        WHEN models.source IN ('builtin', 'custom') THEN models.source
        ELSE 'discovered'
      END,
      verified_at = excluded.verified_at
  `)
  const now = Date.now()
  for (const model of seen.values()) {
    const costTier = model.free === true ? 'free' : model.free === false ? 'paid' : null
    write.run(
      providerId,
      model.id,
      model.label ?? model.id,
      provider.needs_key,
      toSqlBool(model.free),
      toSqlBool(model.chat),
      model.context_length,
      toSqlBool(model.supports_tools),
      toSqlBool(model.supports_reasoning),
      toSqlBool(model.supports_vision),
      toSqlBool(model.supports_json),
      model.input_modalities,
      model.output_modalities,
      model.pricing_json,
      costTier,
      now,
    )
  }

  db.prepare(`INSERT INTO probes (provider_id, user_id, ok, http_status, latency_ms, models_seen, new_models, error, checked_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(providerId, userId ?? null, record.ok ? 1 : 0, record.http_status, record.latency_ms, record.models_seen,
      JSON.stringify(discovered.slice(0, 50)), record.error, now)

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
      const { res, latency } = await fetchJson(src.url, { 'user-agent': 'nexora-discovery' })
      return { ...src, ok: res.ok, http_status: res.status, latency_ms: latency, error: res.ok ? null : `HTTP ${res.status}` }
    } catch (err) {
      return { ...src, ok: false, http_status: null, latency_ms: null, error: err?.name === 'AbortError' ? 'timeout' : err.message }
    }
  }))
}

export function probeHistory(userId, limit = 200) {
  return db.prepare('SELECT * FROM probes WHERE user_id = ? ORDER BY checked_at DESC LIMIT ?').all(userId, limit)
    .map((r) => ({ ...r, ok: Boolean(r.ok), new_models: safeParse(r.new_models) }))
}

function safeParse(value) {
  try { return JSON.parse(value ?? '[]') } catch { return [] }
}
