import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { db } from '../lib/db.js'
import { requireApiAuth } from '../lib/auth.js'
import {
  eachSseLine, estimateTokens, logRequest, promptTokensFrom, requestTokensFrom, routeChatCompletion, RouterError, routableModels,
} from '../router/engine.js'
import { budgetStatus } from '../lib/quota.js'
import { createRateLimiter, envLimit } from '../lib/rateLimit.js'

const chatCompletionsLimiter = createRateLimiter({
  windowMs: 60_000,
  max: () => envLimit('FREETOK_RATE_LIMIT_CHAT_MAX', 120),
  keyFn: (req) => `v1:${req.user?.id ?? req.ip}`,
  message: 'Límite de solicitudes /v1/chat/completions alcanzado. Esperá unos segundos.',
})

export const v1Router = Router()
v1Router.use(requireApiAuth)

v1Router.get('/models', (req, res) => {
  const models = routableModels(req.user.id).map((m) => ({
    id: m.model_id,
    object: 'model',
    owned_by: m.provider_id,
    provider: m.provider_name,
    context_length: m.context_length,
  }))
  // Primero la ruta virtual: un cliente que no quiere saber qué proveedor tiene
  // crédito elige `auto` y el router recorre el catálogo por él.
  res.json({
    object: 'list',
    data: [{ id: 'auto', object: 'model', owned_by: 'nexora', provider: 'NEXORA (elige el que tenga crédito)', context_length: null }, ...models],
  })
})

v1Router.post('/chat/completions', chatCompletionsLimiter, async (req, res) => {
  if (req.user?.role === 'viewer' || req.user?.token_scope === 'read_only') {
    return res.status(403).json({
      error: {
        message: 'Permisos insuficientes para generar completions con rol viewer o token de sólo lectura',
        type: 'forbidden',
      },
    })
  }

  const { model, messages, stream } = req.body ?? {}
  if (!model || !Array.isArray(messages) || !messages.length) {
    return res.status(400).json({ error: { message: 'Se requiere "model" y "messages"', type: 'invalid_request_error' } })
  }

  const controller = new AbortController()
  res.on('close', () => controller.abort())
  res.locals.userId = req.user.id
  const promptTokens = promptTokensFrom(messages)
  const attempts = []

  let routed
  try {
    routed = await routeChatCompletion({
      userId: req.user.id,
      model,
      messages,
      stream,
      extra: pickExtras(req.body),
      profile: req.body?.route_profile ?? req.get('x-nexora-profile') ?? req.get('x-freetok-profile'),
      signal: controller.signal,
      onAttempt: (a) => attempts.push(a),
    })
  } catch (err) {
    const status = err instanceof RouterError ? err.status : 500
    if (status === 500) console.error('[router] fallo inesperado al enrutar', model, err)
    logRequest({
      userId: req.user.id, providerId: attempts.at(-1)?.candidate?.provider_id, model,
      status: 'error', httpStatus: status, latencyMs: null,
      promptTokens, completionTokens: 0, error: err.message,
    })
    return res.status(status).json({
      error: { message: err.message, type: err.type ?? 'server_error', attempts: err.attempts ?? [] },
    })
  }

  const { response, candidate, latency_ms, decision } = routed
  if (!stream) return sendJson(res, { response, candidate, model, latency_ms, promptTokens, decision })
  return sendStream(res, { response, candidate, model, latency_ms, promptTokens, decision })
})

function pickExtras(body) {
  const allowed = ['temperature', 'max_tokens', 'top_p', 'stop', 'tools', 'tool_choice', 'response_format']
  return Object.fromEntries(allowed.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]))
}

function setRouteHeaders(res, candidate, decision) {
  const clean = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').slice(0, 240)
  res.setHeader('x-provider', clean(candidate.provider_id))
  res.setHeader('x-model', clean(candidate.model_id))
  if (decision?.profile) res.setHeader('x-route-profile', clean(decision.profile))
  if (decision?.cost_tier) res.setHeader('x-route-cost-tier', clean(decision.cost_tier))
  if (decision?.cost_basis) res.setHeader('x-route-cost-basis', clean(decision.cost_basis))
  if (decision?.reason) res.setHeader('x-route-reason', clean(decision.reason))
}

async function sendJson(res, { response, candidate, model, latency_ms, promptTokens, decision }) {
  const payload = await response.json().catch(() => null)
  const completion = payload?.usage?.completion_tokens
    ?? promptTokensFrom([payload?.choices?.[0]?.message])
  logRequest({
    userId: res.locals.userId, providerId: candidate.provider_id, model: candidate.model_id,
    status: 'ok', httpStatus: response.status, latencyMs: latency_ms,
    promptTokens: payload?.usage?.prompt_tokens ?? promptTokens, completionTokens: completion,
  })
  setRouteHeaders(res, candidate, decision)
  if (payload) payload.provider = candidate.provider_id
  res.json(payload ?? { error: { message: 'Respuesta vacía del proveedor', type: 'upstream_error' } })
}

async function sendStream(res, { response, candidate, model, latency_ms, promptTokens, decision }) {
  res.status(200)
  res.setHeader('content-type', 'text/event-stream; charset=utf-8')
  res.setHeader('cache-control', 'no-cache, no-transform')
  res.setHeader('connection', 'keep-alive')
  res.setHeader('x-accel-buffering', 'no')
  setRouteHeaders(res, candidate, decision)
  res.flushHeaders?.()

  const id = `chatcmpl-${randomUUID()}`
  const created = Math.floor(Date.now() / 1000)
  let completionTokens = 0
  let reportedPrompt = null
  let text = ''

  try {
    for await (const data of eachSseLine(response.body)) {
      if (data === '[DONE]') break
      let chunk
      try { chunk = JSON.parse(data) } catch { continue }
      if (chunk.usage) {
        completionTokens = chunk.usage.completion_tokens ?? completionTokens
        reportedPrompt = chunk.usage.prompt_tokens ?? null
      }
      const delta = chunk.choices?.[0]?.delta
      // Reasoning models stream into `reasoning` and leave `content` null until
      // the answer phase, so dropping that field renders them as silent.
      const piece = delta?.content || delta?.reasoning || delta?.reasoning_content
      // Un delta de herramienta también trae `content: null`, y un agente coding
      // vive de esos deltas: filtrar solo por texto le devuelve [DONE] vacío.
      const carriesSomething = Boolean(
        piece || delta?.tool_calls?.length || chunk.choices?.[0]?.finish_reason || delta?.role,
      )
      if (carriesSomething) {
        if (piece) {
          text += delta.content ?? ''
          completionTokens += estimateTokens(piece)
        }
        res.write(`data: ${JSON.stringify({ ...chunk, id, created, model, provider: candidate.provider_id })}\n\n`)
      }
    }
  } catch (err) {
    if (err?.name !== 'AbortError') {
      res.write(`data: ${JSON.stringify({ error: { message: `Corte del proveedor: ${err.message}`, type: 'upstream_error' } })}\n\n`)
    }
  }

  if (!res.writableEnded) {
    res.write('data: [DONE]\n\n')
    res.end()
  }
  logRequest({
    userId: res.locals.userId, providerId: candidate.provider_id, model: candidate.model_id,
    status: 'ok', httpStatus: 200, latencyMs: latency_ms,
    promptTokens: reportedPrompt ?? promptTokens,
    completionTokens: completionTokens || promptTokensFrom([{ content: text }]),
  })
}

export const usageRouter = Router()
usageRouter.use(requireApiAuth)

usageRouter.get('/quota', (req, res) => {
  res.json({ now: Date.now(), providers: budgetStatus(req.user.id) })
})

usageRouter.get('/summary', (req, res) => {
  const since = Number(req.query.since) || Date.now() - 30 * 86400_000
  const totals = db.prepare(`
    SELECT COUNT(*) requests,
           COALESCE(SUM(prompt_tokens + completion_tokens), 0) tokens,
           COALESCE(AVG(latency_ms), 0) avg_latency_ms,
           SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) ok
    FROM request_log WHERE user_id = ? AND created_at >= ?
  `).get(req.user.id, since)
  res.json({
    since,
    requests: totals.requests,
    tokens: totals.tokens,
    ok_rate: totals.requests ? Number((totals.ok / totals.requests).toFixed(4)) : null,
    avg_latency_ms: Math.round(totals.avg_latency_ms),
    by_provider: db.prepare(`
      SELECT provider_id, COUNT(*) requests, SUM(CASE WHEN status='ok' THEN 1 ELSE 0 END) ok,
             COALESCE(SUM(prompt_tokens + completion_tokens), 0) tokens
      FROM request_log WHERE user_id = ? AND created_at >= ? GROUP BY provider_id ORDER BY requests DESC
    `).all(req.user.id, since),
    recent: db.prepare(`
      SELECT model, provider_id, status, http_status, latency_ms, prompt_tokens, completion_tokens, error, created_at
      FROM request_log WHERE user_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 50
    `).all(req.user.id, since),
  })
})
