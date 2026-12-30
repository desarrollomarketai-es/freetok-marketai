import { db } from '../lib/db.js'
import { decryptSecret } from '../lib/crypto.js'
import { parseQuotaError, parseRateLimitHeaders, recordQuota, isRateLimitWindow, isPaidModelSignal, parseRetryAfter } from '../lib/quota.js'
import {
  activeParked, clearBackoff, getState, isParked, noteSuccess, noteTransientFailure, parkForExhaustion, publishedLimits,
} from '../lib/providerState.js'
import { resolveRouteProfile } from './profiles.js'
import { classifyCost, scoreCandidates } from './scorer.js'
import {
  blockModel, clearHangFailure, getBlockedModelSnapshot, isModelBlocked,
  getTransientProviderGeneration, isTransientProviderGenerationCurrent,
  noteHangFailure, resetTransientProviderState,
} from './transientState.js'

const COOLDOWN_MS = 60_000
// Cuanto máximo que dejamos que un rebote por velocidad saque a un proveedor de
// rotación. Pasado eso, un aviso corto ya no es "el agente va rápido" sino una
// cuenta vacía que el proveedor no quiere confesar.
const MAX_TRANSIENT_MS = 10 * 60_000
// Hosts that route to reasoning models can take over a minute to first byte, so
// the ceiling is generous; it exists to break hangs, not to police slow answers.
const UPSTREAM_TIMEOUT_MS = Number(process.env.NEXORA_UPSTREAM_TIMEOUT_MS ?? 90_000)
// A tier that started demanding credentials will not change its mind in a minute,
// but blocking it forever would hide it if the provider ever opens it back up.
const AUTH_BLOCK_MS = 30 * 60_000

function stateOptions(candidate) {
  return { userId: candidate.user_id, keyed: Boolean(candidate.key_row) }
}

export function healthSnapshot(userId = null) {
  const now = Date.now()
  return {
    providers: Object.fromEntries(activeParked(userId).map((row) => [
      row.provider_id,
      {
        status: row.status,
        reason: row.reason,
        strikes: row.strikes,
        retry_in_ms: row.parked_until ? Math.max(0, row.parked_until - now) : null,
        parked_until: row.parked_until,
      },
    ])),
    models: getBlockedModelSnapshot(
      userId,
      now,
      userId == null ? [] : db.prepare('SELECT provider_id FROM provider_keys WHERE user_id = ?').all(userId).map((row) => row.provider_id),
    ),
  }
}

// A model is routable only when the upstream is reachable without a key, or the
// user has actually stored one for that provider. On a keyless provider,
// free_tier = 0 means the gateway itself says "this one costs" — offering it
// would only produce a 401. OVH is the exception it marks with keyless_chat: its
// published prices describe the paid account, and its anonymous tier answers 200
// on chat models that the listing prices above zero (verified 2026-10-26).
// supports_chat = 0 never routes: a model the listing says can't take a chat
// request (embeddings, TTS, whisper) only burns an attempt and a 30-minute block.
const routableSql = db.prepare(`
  SELECT m.model_id AS model_id, m.label AS label, m.context_length AS context_length,
         m.free_tier AS free_tier,
         m.supports_tools AS supports_tools, m.supports_reasoning AS supports_reasoning,
         m.supports_vision AS supports_vision, m.supports_json AS supports_json,
         m.cost_tier AS cost_tier, m.quality_tier AS quality_tier, m.source AS source,
         m.rpm AS model_rpm,
         p.id AS provider_id, p.name AS provider_name, p.base_url AS base_url,
         p.auth_header AS auth_header, p.needs_key AS needs_key, p.keyless_chat AS keyless_chat,
         p.cost_tier AS provider_cost_tier, p.rpm AS provider_rpm,
         pk.id AS key_row
  FROM models m
  JOIN providers p ON p.id = m.provider_id AND p.enabled = 1
  LEFT JOIN provider_keys pk ON pk.provider_id = p.id AND pk.user_id = ?
  WHERE (m.supports_chat IS NULL OR m.supports_chat = 1)
    AND (pk.id IS NOT NULL OR (p.needs_key = 0 AND (p.keyless_chat = 1 OR IFNULL(m.free_tier, 1) = 1)))
  ORDER BY m.provider_id, m.model_id
`)

export function routableModels(userId) {
  return routableSql.all(userId).map((r) => {
    const { cost_tier, cost_basis } = classifyCost(r)
    return {
      model_id: r.model_id,
      label: r.label,
      context_length: r.context_length,
      provider_id: r.provider_id,
      provider_name: r.provider_name,
      keyless: r.needs_key === 0,
      supports_tools: r.supports_tools === 1,
      supports_reasoning: r.supports_reasoning === 1,
      supports_vision: r.supports_vision === 1,
      supports_json: r.supports_json === 1,
      cost_tier,
      cost_basis,
      ready: true,
    }
  })
}

function isAutoModel(requested) {
  return requested === AUTO_MODEL || (typeof requested === 'string' && requested.startsWith('auto:'))
}

function attachDecision(entry, profile) {
  return {
    ...entry.row,
    _route: {
      profile: profile.id,
      score: entry.total_score,
      breakdown: entry.breakdown,
      cost_tier: entry.cost_tier,
      cost_basis: entry.cost_basis,
      provenance: entry.provenance,
      rpm_limit: entry.rpm_limit,
      capabilities: entry.capabilities,
      observed: entry.observed,
      status: entry.status,
      reason: entry.reason,
    },
  }
}

const HARD_FILTER_STATUSES = new Set(['context_too_small', 'filtered_cost', 'missing_capability'])

// Exact match first; a bare model name that several providers serve becomes a
// fan-out so a 429 on one can fall through to the next.
function candidatesFor(userId, requested, { promptTokens = 0, profile: explicitProfile, requirements = {} } = {}) {
  const all = routableSql.all(userId)
  const profile = resolveRouteProfile(requested, explicitProfile)

  if (isAutoModel(requested)) {
    const scored = scoreCandidates(userId, all, {
      profile,
      promptTokens,
      outputReserve: OUTPUT_RESERVE,
      requirements,
      isProviderParked: (providerId, options) => isParked(providerId, options),
      isModelBlocked: (providerId, modelId, options) => isModelBlocked(providerId, modelId, options),
    })
    const seen = new Set()
    const picked = []
    for (const item of scored) {
      if (HARD_FILTER_STATUSES.has(item.status)) continue
      if (seen.has(item.row.provider_id)) continue
      seen.add(item.row.provider_id)
      picked.push(attachDecision(item, profile))
      if (picked.length >= AUTO_TRIES) break
    }
    return { profile, candidates: picked, scored }
  }

  const exact = all.filter((r) => r.model_id === requested)
  const matches = exact.length ? exact : all.filter((r) => r.model_id.split('/').pop() === requested.split('/').pop())
  const respaldo = all.filter((r) => shape(r.model_id) === shape(requested) && !matches.includes(r))

  const scoredMatches = scoreCandidates(userId, matches, {
    profile,
    promptTokens,
    outputReserve: OUTPUT_RESERVE,
    requirements,
    isProviderParked: (providerId, options) => isParked(providerId, options),
    isModelBlocked: (providerId, modelId, options) => isModelBlocked(providerId, modelId, options),
  })
  const scoredRespaldo = scoreCandidates(userId, respaldo, {
    profile,
    promptTokens,
    outputReserve: OUTPUT_RESERVE,
    requirements,
    isProviderParked: (providerId, options) => isParked(providerId, options),
    isModelBlocked: (providerId, modelId, options) => isModelBlocked(providerId, modelId, options),
  }).slice(0, RESPALDO_TRIES)

  const candidates = [
    ...scoredMatches.filter((item) => !HARD_FILTER_STATUSES.has(item.status)).map((item) => attachDecision(item, profile)),
    ...scoredRespaldo.filter((item) => !HARD_FILTER_STATUSES.has(item.status)).map((item) => attachDecision(item, profile)),
  ]
  return { profile, candidates, scored: [...scoredMatches, ...scoredRespaldo] }
}

export function previewRouting({ userId, model = 'auto', profile: explicitProfile, promptTokens = 0, requirements = {} }) {
  const { profile, candidates, scored } = candidatesFor(userId, model, {
    promptTokens,
    profile: explicitProfile,
    requirements,
  })
  const selected = candidates.find((c) => c._route.status === 'ready') ?? null
  return {
    model,
    profile: {
      id: profile.id,
      label: profile.label,
      description: profile.description,
      weights: profile.weights,
    },
    prompt_tokens: promptTokens,
    selected: selected
      ? {
          provider_id: selected.provider_id,
          provider_name: selected.provider_name,
          model_id: selected.model_id,
          context_length: selected.context_length,
          ...selected._route,
        }
      : null,
    ranked: scored.slice(0, 25).map((item, idx) => ({
      rank: idx + 1,
      provider_id: item.row.provider_id,
      provider_name: item.row.provider_name,
      model_id: item.row.model_id,
      context_length: item.row.context_length,
      available: item.available,
      status: item.status,
      score: item.total_score,
      breakdown: item.breakdown,
      cost_tier: item.cost_tier,
      cost_basis: item.cost_basis,
      provenance: item.provenance,
      rpm_limit: item.rpm_limit,
      capabilities: item.capabilities,
      observed: item.observed,
      headroom: item.headroom,
      reason: item.reason,
    })),
  }
}

// Cuántos proveedores extra se prueban cuando el id exacto se agotó. Sin techo,
// un modelo pedido mal escrito recorre dos docenas de upstreams en un solo pedido.
const RESPALDO_TRIES = 4

// Sufijos que no cambian de modelo: son variantes de entrega o de precio.
const VARIANTE = /-(free|nitro|extended|online|latest)$/
function shape(id) {
  return String(id).split('/').pop().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(VARIANTE, '')
    .replace(/-+$/g, '')
}

// Un id de modelo agotado en todos sus proveedores devolvía 502 y el cliente
// tenía que elegir otro a mano. `auto` recorre la lista del catálogo en vez de
// rendirse: un modelo por proveedor, ponderado por perfil de tarea, fiabilidad,
// latencia observada, saldo y costo.
const AUTO_MODEL = 'auto'
const AUTO_TRIES = 8
// Un modelo que juste con el prompt no tiene dónde escribir la respuesta.
const OUTPUT_RESERVE = 4096

function secretFor(keyRow) {
  if (!keyRow) return null
  const row = db.prepare('SELECT secret_enc, secret_iv, secret_tag FROM provider_keys WHERE id = ?').get(keyRow)
  return row ? decryptSecret(row) : null
}

function upstreamUrl(baseUrl) {
  return `${String(baseUrl).replace(/\/+$/, '')}/chat/completions`
}

// Cloudflare-fronted providers answer Node's default "node" UA with a 403 HTML
// challenge from datacenter IPs, which looks exactly like a rejected key.
const USER_AGENT = 'NEXORA/1.0 (self-hosted router)'

function buildHeaders(candidate, secret) {
  const headers = { 'content-type': 'application/json', 'user-agent': USER_AGENT }
  if (secret) {
    if (candidate.auth_header === 'x-api-key') headers['x-api-key'] = secret
    else if (candidate.auth_header === 'api-key') headers['api-key'] = secret
    else headers.authorization = `Bearer ${secret}`
  }
  if (candidate.provider_id === 'openrouter') {
    headers['HTTP-Referer'] = process.env.WEB_ORIGIN || 'http://localhost:3000'
    headers['X-Title'] = 'NEXORA Router'
  }
  return headers
}

const RETRYABLE = new Set([408, 409, 425, 429, 500, 502, 503, 504])

export function estimateTokens(text) {
  if (!text) return 0
  return Math.max(1, Math.round(String(text).length / 4))
}

// Los agentes pagan un fijo por pedido que las messages no reflejan: el esquema
// de las herramientas viaja en "tools" y un solo cliente de coding manda ~28 KB
// de definiciones (~7.000 tokens). Sin contarlo, el filtro de ventana elegía un
// modelo que después el upstream rechazaba por largo.
export function requestTokensFrom(messages, tools) {
  const body = promptTokensFrom(messages)
  if (!tools) return body
  return body + estimateTokens(JSON.stringify(tools))
}

export function promptTokensFrom(messages) {
  return (messages ?? []).reduce((sum, m) => {
    const content = typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '')
    let n = estimateTokens(content)
    // tool_calls y "name" también se reenvían en cada vuelta de la conversación.
    if (m?.tool_calls) n += estimateTokens(JSON.stringify(m.tool_calls))
    return sum + n
  }, 0)
}

/**
 * Routes one chat completion, walking candidates until one answers.
 * Returns the upstream Response so the caller can stream it; throws RouterError
 * only when every candidate failed or none existed.
 */
export async function routeChatCompletion({
  userId,
  model,
  messages,
  stream,
  extra = {},
  profile: explicitProfile,
  signal,
  onAttempt,
  allowBackoffRetry = false,
}) {
  const promptTokens = requestTokensFrom(messages, extra.tools)
  const { profile, candidates, scored } = candidatesFor(userId, model, {
    promptTokens,
    profile: explicitProfile,
    requirements: {
      requires_tools: Boolean(extra.tools),
      requires_json: Boolean(extra.response_format),
    },
  })
  if (!candidates.length) {
    if (scored.length > 0 && scored.every((item) => item.status === 'filtered_cost')) {
      throw new RouterError(
        'filtered_cost',
        `El modelo "${model}" fue excluido por el perfil Solo gratis ($0) porque su costo es pago, por créditos o desconocido.`,
        403,
      )
    }
    if (scored.length > 0 && scored.every((item) => item.status === 'context_too_small')) {
      const widestMatch = Math.max(0, ...scored.map((item) => item.row.context_length || 0))
      throw new RouterError(
        'context_too_large',
        `La conversación pesa ~${promptTokens} tokens y "${model}" admite hasta ${widestMatch}. Compacta el historial o elige un modelo de mayor ventana.`,
        413,
      )
    }
    const widest = Math.max(0, ...routableSql.all(userId).map((r) => r.context_length || 0))
    if (isAutoModel(model) && widest && promptTokens + OUTPUT_RESERVE > widest) {
      throw new RouterError(
        'context_too_large',
        `La conversación pesa ~${promptTokens} tokens y el modelo libre más grande disponible llega a ${widest}. Compacta el historial o pide un modelo de ventana mayor.`,
        413,
      )
    }
    throw new RouterError('model_not_found', `No provider you can use serves "${model}". Add an API key for it, or check /v1/models.`, 404)
  }

  const failures = []
  const backoffFallbacks = []
  // Capture the credential generation together with the candidate snapshot.
  // candidatesFor() has already loaded key_row; capturing lazily inside
  // tryCandidate would let a later fallback reuse a key rotated mid-request.
  const candidateGenerations = new Map(candidates.map((candidate) => {
    const state = stateOptions({ ...candidate, user_id: userId })
    return [candidate, getTransientProviderGeneration(candidate.provider_id, state)]
  }))

  async function tryCandidate(candidate) {
    const state = stateOptions({ ...candidate, user_id: userId })
    const transientGeneration = candidateGenerations.get(candidate)
    const generationIsCurrent = () => isTransientProviderGenerationCurrent(candidate.provider_id, transientGeneration, state)
    if (!generationIsCurrent()) {
      failures.push({ provider: candidate.provider_id, model: candidate.model_id, reason: 'credencial actualizada antes del intento' })
      onAttempt?.({ candidate, status: 0, latency_ms: 0, ok: false, error: 'credential_rotated' })
      return null
    }
    const secret = secretFor(candidate.key_row)
    const payload = {
      model: candidate.model_id,
      messages,
      stream: Boolean(stream),
      ...extra,
    }
    if (stream) payload.stream_options = { include_usage: true }

    const started = Date.now()
    // El plazo cubre sólo las cabeceras. Un upstream que no las manda dejaría el
    // pedido colgado para siempre — y con él la rotación, porque el candidato
    // siguiente nunca se prueba. Una vez que la respuesta empezó, el stream se
    // deja correr: cortar una generación en curso es peor que una lenta.
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), UPSTREAM_TIMEOUT_MS)
    let response
    try {
      response = await fetch(upstreamUrl(candidate.base_url), {
        method: 'POST',
        headers: buildHeaders(candidate, secret),
        body: JSON.stringify(payload),
        signal: AbortSignal.any([signal, deadline.signal].filter(Boolean)),
      })
    } catch (err) {
      if (err?.name === 'AbortError' && signal?.aborted) throw err
      if (!generationIsCurrent()) {
        failures.push({ provider: candidate.provider_id, model: candidate.model_id, reason: 'credencial actualizada durante el intento' })
        onAttempt?.({ candidate, status: 0, latency_ms: Date.now() - started, ok: false, error: 'credential_rotated' })
        return null
      }
      if (err?.name === 'AbortError') {
        const castigo = noteHangFailure(candidate.provider_id, state, COOLDOWN_MS)
        noteTransientFailure(candidate.provider_id, castigo, 'sin respuesta', state)
        failures.push({ provider: candidate.provider_id, model: candidate.model_id, reason: `sin respuesta en ${Math.round(UPSTREAM_TIMEOUT_MS / 1000)}s, fuera ${Math.round(castigo / 1000)}s` })
        onAttempt?.({ candidate, status: 0, latency_ms: Date.now() - started, ok: false, error: 'timeout' })
        return null
      }
      const castigo = castigoPorCuelgue(candidate.provider_id, state)
      noteTransientFailure(candidate.provider_id, castigo, 'error de red', state)
      failures.push({ provider: candidate.provider_id, reason: `network: ${err.message}, fuera ${Math.round(castigo / 1000)}s` })
      onAttempt?.({ candidate, status: 0, latency_ms: Date.now() - started, ok: false, error: err.message })
      return null
    } finally {
      clearTimeout(timer)
    }

    const latency = Date.now() - started
    const headerQuota = parseRateLimitHeaders(response.headers)

    if (response.ok) {
      if (!generationIsCurrent()) {
        // The response belongs to a credential snapshot that has since been
        // replaced. Do not return it or let its body keep consuming resources.
        await response.body?.cancel().catch(() => {})
        failures.push({ provider: candidate.provider_id, model: candidate.model_id, reason: 'credencial actualizada durante el intento' })
        onAttempt?.({ candidate, status: response.status, latency_ms: latency, ok: false, error: 'credential_rotated' })
        return null
      }
      recordQuota(candidate.provider_id, headerQuota, state)
      clearBackoff(candidate.provider_id, state)
      noteSuccess(candidate.provider_id, state)
      clearHangFailure(candidate.provider_id, state)
      onAttempt?.({ candidate, status: response.status, latency_ms: latency, ok: true })
      return { response, candidate, latency_ms: latency, decision: { profile: profile.id, ...candidate._route } }
    }

    const detail = await safeErrorBody(response)
    if (!generationIsCurrent()) {
      failures.push({ provider: candidate.provider_id, model: candidate.model_id, reason: 'credencial actualizada durante el intento' })
      onAttempt?.({ candidate, status: response.status, latency_ms: latency, ok: false, error: detail })
      return null
    }
    recordQuota(candidate.provider_id, headerQuota, state)
    const quota = parseQuotaError(response.status, detail)
    const retryAfterMs = parseRetryAfter(response.headers)
    // A 429 is itself the exhaustion signal; waiting for the body to say so
    // politely would miss the providers that return an empty one.
    const exhausted = response.status === 429 || Boolean(quota?.exhausted)

    if (exhausted) {
      if (quota) recordQuota(candidate.provider_id, quota, state)
      const limits = publishedLimits(candidate.provider_id)
      const resetsAt = quota?.resets_at ?? headerQuota?.resets_at
        ?? (retryAfterMs !== null ? Date.now() + retryAfterMs : null)
      if (isPaidModelSignal(detail)) {
        // Cobra por ESTE modelo, no dice que la cuenta esté vacía: enfriar el id
        // deja que el siguiente modelo del mismo proveedor conteste. Estacionar
        // el proveedor costaba los cientos de modelos gratis que tiene al lado.
        blockModel(candidate.provider_id, candidate.model_id, AUTH_BLOCK_MS, state)
        failures.push({ provider: candidate.provider_id, model: candidate.model_id, reason: 'modelo de pago, requiere créditos' })
      } else if (isRateLimitWindow({ resetsAt, detail, limits, retryAfterMs })) {
        // Rebote corto, sin strike: un agente que va más rápido de lo permitido
        // no agotó el saldo del día y no merece perderse el tier hasta mañana.
        const wait = retryAfterMs ?? (resetsAt ? Math.max(0, resetsAt - Date.now()) : COOLDOWN_MS)
        const backoff = Math.min(Math.max(wait, 5_000), MAX_TRANSIENT_MS)
        noteTransientFailure(candidate.provider_id, backoff, 'límite de velocidad', state)
        failures.push({
          provider: candidate.provider_id, model: candidate.model_id,
          reason: `límite de velocidad, reintento en ${Math.round(backoff / 1000)}s`,
        })
      } else {
        const parked = parkForExhaustion(candidate.provider_id, { resetsAt, limits, detail, ...state })
        failures.push({
          provider: candidate.provider_id, model: candidate.model_id,
          reason: `cuota agotada, en pausa hasta ${new Date(parked.parked_until).toISOString()} (${parked.basis})`,
        })
      }
    } else {
      if (response.status === 401) {
        if (secret) {
          noteTransientFailure(candidate.provider_id, 5 * 60_000, 'clave rechazada', state)
        } else {
          // A keyless provider that suddenly answers 401 retired *this* tier, not
          // the whole account. Blocking the provider would take its free models
          // offline too; blocking the model lets the next candidate answer.
          blockModel(candidate.provider_id, candidate.model_id, AUTH_BLOCK_MS, state)
        }
      } else if (response.status === 403) {
        // 403 casi nunca dice "esa clave no vale": dice "esa clave no puede usar
        // ESTE modelo" — los relays reservan ciertos ids para planes pago. Medido
        // el 2026-10-26: un 403 de ElectronHub por un modelo :free dejó 390 modelos
        // de chat sin salir en pausa con la razón "clave rechazada". Un 403 real de
        // credencial cuesta un intento por modelo; enfriar el proveedor cuesta todos
        // los demás.
        blockModel(candidate.provider_id, candidate.model_id, AUTH_BLOCK_MS, state)
      } else if (RETRYABLE.has(response.status)) {
        noteTransientFailure(candidate.provider_id, COOLDOWN_MS, `http ${response.status}`, state)
      } else {
        // 400/404/422: the model or the request is the problem, not the provider.
        blockModel(candidate.provider_id, candidate.model_id, COOLDOWN_MS, state)
      }
      failures.push({ provider: candidate.provider_id, model: candidate.model_id, reason: `http ${response.status}: ${detail}` })
    }
    onAttempt?.({ candidate, status: response.status, latency_ms: latency, ok: false, error: detail })
    return null
  }

  for (const candidate of candidates) {
    const state = stateOptions({ ...candidate, user_id: userId })
    if (isParked(candidate.provider_id, state)) {
      const st = getState(candidate.provider_id, state)
      if (allowBackoffRetry && st?.status === 'backoff' && !isModelBlocked(candidate.provider_id, candidate.model_id, state)) {
        backoffFallbacks.push(candidate)
      } else {
        failures.push({ provider: candidate.provider_id, reason: 'sin_credito_en_pausa' })
      }
      continue
    }
    if (isModelBlocked(candidate.provider_id, candidate.model_id, state)) {
      failures.push({ provider: candidate.provider_id, model: candidate.model_id, reason: 'model_unavailable' })
      continue
    }
    const res = await tryCandidate(candidate)
    if (res) return res
  }

  for (const candidate of backoffFallbacks) {
    const res = await tryCandidate(candidate)
    if (res) return res
  }

  throw new RouterError('all_providers_failed', `Ningún proveedor respondió "${model}": ${summarizeFailures(failures)}`, 502, failures)
}

// The user's real question after a failure is "why was each one skipped", and
// the router already knows. Without this the only signal is a bare 502.
function summarizeFailures(failures) {
  if (!failures.length) return 'sin candidatos'
  const seen = new Set()
  const lines = []
  for (const f of failures) {
    const reason = f.reason === 'sin_credito_en_pausa' ? 'en pausa por falta de crédito'
      : f.reason === 'model_unavailable' ? 'modelo bloqueado tras un error previo'
      : f.reason.length > 120 ? `${f.reason.slice(0, 120)}…` : f.reason
    const line = `${f.provider}: ${reason}`
    if (seen.has(line)) continue
    seen.add(line)
    lines.push(line)
  }
  const shown = lines.slice(0, 3).join(' | ')
  return lines.length > 3 ? `${shown} | (+${lines.length - 3} más)` : shown
}

async function safeErrorBody(response) {
  try {
    const text = await response.text()
    return text.slice(0, 300)
  } catch {
    return '<unreadable body>'
  }
}

export class RouterError extends Error {
  constructor(type, message, status, attempts = []) {
    super(message)
    this.name = 'RouterError'
    this.type = type
    this.status = status
    this.attempts = attempts
  }
}

// SSE chunks arrive split across network boundaries; this reassembles lines
// without buffering the whole stream.
export async function* eachSseLine(body) {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true })
    let idx
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).replace(/\r$/, '')
      buffer = buffer.slice(idx + 1)
      if (line.startsWith('data:')) yield line.slice(5).trim()
    }
  }
  if (buffer.startsWith('data:')) yield buffer.slice(5).trim()
}

export function logRequest({ userId, providerId, model, status, httpStatus, latencyMs, promptTokens, completionTokens, error }) {
  db.prepare(`
    INSERT INTO request_log (user_id, provider_id, model, status, http_status, latency_ms, prompt_tokens, completion_tokens, error, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(userId ?? null, providerId ?? null, model ?? null, status, httpStatus ?? null, latencyMs ?? null,
    promptTokens ?? null, completionTokens ?? null, error ?? null, Date.now())
}
