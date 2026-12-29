import { db } from '../lib/db.js'
import { budgetStatus } from '../lib/quota.js'
import { getState } from '../lib/providerState.js'

const STATS_WINDOW_MS = 7 * 86_400_000
const LATENCY_REF_MS = 8000
export const MIN_MEASURED_SAMPLES = 3

const modelStatsSql = db.prepare(`
  SELECT provider_id,
         model,
         COUNT(*) AS total,
         SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok_count,
         SUM(CASE WHEN status = 'ok' AND latency_ms IS NOT NULL THEN 1 ELSE 0 END) AS latency_samples,
         AVG(CASE WHEN status = 'ok' AND latency_ms IS NOT NULL THEN latency_ms END) AS avg_latency_ms
  FROM request_log
  WHERE created_at >= ? AND provider_id IS NOT NULL AND model IS NOT NULL
  GROUP BY provider_id, model
`)

export function loadObservedMetrics() {
  const since = Date.now() - STATS_WINDOW_MS
  const byModel = new Map()
  for (const row of modelStatsSql.all(since)) {
    byModel.set(`${row.provider_id}::${row.model}`, {
      total: row.total,
      ok: row.ok_count,
      latency_samples: row.latency_samples ?? 0,
      success_rate: row.total > 0 ? row.ok_count / row.total : null,
      avg_latency_ms: row.avg_latency_ms != null ? Math.round(row.avg_latency_ms) : null,
    })
  }
  return { byModel }
}

/**
 * Classifies model cost transparently without assuming unknown == free or keyless == free.
 * - declared_free: explicit free_tier=1, :free/free- id, or custom/declared free cost_tier.
 * - anonymous_keyless: provider offers anonymous keyless chat (e.g. OVH) with no stored user key.
 * - declared_paid: free_tier=0 (with key or non-anonymous), or explicit paid cost_tier.
 * - credits_tier: provider/model uses account credits (e.g. Ollama/HuggingFace/IteraCompute).
 * - unknown: insufficient cost information (strictly excluded by free_only).
 */
export function classifyCost(row) {
  const isFreeNamed = /:free$|^free-/i.test(String(row.model_id ?? ''))
  if (row.free_tier === 1 || isFreeNamed) {
    return { cost_tier: 'free', cost_basis: 'declared_free' }
  }
  if (row.provider_cost_tier === 'paid' || (row.cost_tier === 'paid' && row.keyless_chat !== 1)) {
    return { cost_tier: 'paid', cost_basis: 'declared_paid' }
  }
  if (row.keyless_chat === 1 && !row.key_row) {
    return { cost_tier: 'free', cost_basis: 'anonymous_keyless' }
  }
  if (row.free_tier === 0 || row.cost_tier === 'paid') {
    return { cost_tier: 'paid', cost_basis: 'declared_paid' }
  }
  if (row.cost_tier === 'credits' || row.provider_cost_tier === 'credits') {
    return { cost_tier: 'credits', cost_basis: 'credits_tier' }
  }
  if (row.cost_tier === 'free') {
    return { cost_tier: 'free', cost_basis: 'declared_free' }
  }
  return { cost_tier: 'unknown', cost_basis: 'unknown' }
}

export function inferCostTier(row) {
  return classifyCost(row).cost_tier
}

export function inferCapabilities(row) {
  const id = `${row.model_id ?? ''} ${row.label ?? ''}`

  const hasTools = row.supports_tools !== null && row.supports_tools !== undefined
  const supportsTools = hasTools ? row.supports_tools === 1 : null
  const toolsProv = hasTools ? 'declared' : 'unknown'

  const hasJson = row.supports_json !== null && row.supports_json !== undefined
  const supportsJson = hasJson ? row.supports_json === 1 : null
  const jsonProv = hasJson ? 'declared' : 'unknown'

  const hasReasoning = row.supports_reasoning !== null && row.supports_reasoning !== undefined
  let supportsReasoning = null
  let reasoningProv = 'unknown'
  if (hasReasoning) {
    supportsReasoning = row.supports_reasoning === 1
    reasoningProv = 'declared'
  } else if (/\b(r1|qwq|reason(?:ing)?|think(?:ing)?)\b|gpt-oss|deepseek-r/i.test(id)) {
    supportsReasoning = true
    reasoningProv = 'estimated'
  }

  const hasVision = row.supports_vision !== null && row.supports_vision !== undefined
  let supportsVision = null
  let visionProv = 'unknown'
  if (hasVision) {
    supportsVision = row.supports_vision === 1
    visionProv = 'declared'
  } else if (/\b(vision|vl|4o|gemini|pixtral)\b/i.test(id)) {
    supportsVision = true
    visionProv = 'estimated'
  }

  const declaredCount = [
    row.context_length > 0,
    hasTools,
    hasJson,
    hasReasoning,
    hasVision,
  ].filter(Boolean).length

  let capabilityProv = 'unknown'
  if (declaredCount >= 2 || (row.context_length > 0 && declaredCount >= 1)) {
    capabilityProv = 'declared'
  } else if (declaredCount === 1 || reasoningProv === 'estimated' || visionProv === 'estimated') {
    capabilityProv = 'estimated'
  }

  return {
    supports_tools: supportsTools,
    supports_reasoning: supportsReasoning,
    supports_vision: supportsVision,
    supports_json: supportsJson,
    provenance: {
      capability: capabilityProv,
      context: row.context_length > 0 ? 'declared' : 'unknown',
      tools: toolsProv,
      reasoning: reasoningProv,
      vision: visionProv,
      json: jsonProv,
    },
  }
}

function clamp01(n) {
  return Math.max(0, Math.min(1, n))
}

function scoreScaleHint(row) {
  if (row.quality_tier) return clamp01(0.25 + row.quality_tier * 0.14)
  const text = `${row.model_id ?? ''} ${row.label ?? ''}`.toLowerCase()
  if (/\b([3-9]\d{2}|[1-9]\d{3})b\b|\b(opus|gpt-5|claude-4)\b|gemini-2\.5-pro|deepseek-v3\.2/.test(text)) return 0.90
  if (/\bdeepseek-r1\b/.test(text) && !/distill/.test(text)) return 0.88
  if (/\b(1\d{2}|2\d{2})b\b|\b(sonnet|pro|v3|v4)\b|r1-distill|m2\.5|glm-5/.test(text)) return 0.80
  if (/\b([5-9]\d)b\b|\blarge\b/.test(text)) return 0.72
  if (/\b(1[4-9]|[2-4]\d)b\b|\b(medium|qwq)\b/.test(text)) return 0.62
  if (/\b(flash|mini|nano|[1-9]b|small|lite|instant|haiku|turbo)\b/.test(text)) return 0.42
  return 0.56
}

function estimateStructuralSpeed(row, caps) {
  const text = `${row.model_id ?? ''} ${row.label ?? ''}`.toLowerCase()
  const isFastNamed = /\b(instant|flash-lite|flash|nano|mini|haiku|turbo|[1-9]b|small|lite)\b/.test(text)
  const isHeavyScale = /\b(1\d{2}|[2-9]\d{2}|[1-9]\d{3})b\b|\bopus\b/.test(text)
  const isReasoning = caps.supports_reasoning === true || /\b(r1|qwq|reason(?:ing)?|think(?:ing)?)\b|gpt-oss|deepseek-r/.test(text)

  if (isFastNamed && !isReasoning && !/\b(30b|32b|34b)\b/.test(text)) return 0.86
  if (isFastNamed && isReasoning) return 0.38
  if (isReasoning || isHeavyScale) return 0.26
  if (/\b(1[4-9]|[2-4]\d)b\b|\bmedium\b/.test(text)) return 0.64
  if (/\b([5-9]\d)b\b|\b(large|v3)\b|sonnet/.test(text)) return 0.48
  return 0.54
}

function scoreCapability(row, caps, profile, requirements = {}) {
  const scale = scoreScaleHint(row)
  const ctx = row.context_length || 0
  const text = `${row.model_id ?? ''} ${row.label ?? ''}`.toLowerCase()
  const isCodingNamed = /coder|codestral|devstral|starcoder|codellama/.test(text)
  let score

  switch (profile.id) {
    case 'coding': {
      score = scale * 0.42
      if (caps.supports_tools === true) score += 0.28
      else if (caps.supports_tools === false) score -= 0.25
      if (caps.supports_json === true) score += 0.08
      if (isCodingNamed) score += 0.08
      if (caps.supports_reasoning === true) score += 0.06
      if (ctx >= 128000) score += 0.12
      else if (ctx >= 32768) score += 0.08
      else if (ctx >= 16384) score += 0.04
      else if (ctx === 0) score -= 0.04
      else score -= 0.18
      break
    }
    case 'reasoning': {
      score = scale * 0.36
      if (caps.supports_reasoning === true) score += 0.42
      else if (caps.supports_reasoning === false) score -= 0.26
      else score -= 0.18
      if (ctx >= 65536) score += 0.12
      else if (ctx >= 32768) score += 0.07
      else if (ctx === 0) score -= 0.04
      else score -= 0.16
      if (caps.supports_tools === true) score += 0.06
      break
    }
    case 'research': {
      score = scale * 0.34
      if (ctx >= 200000) score += 0.34
      else if (ctx >= 128000) score += 0.26
      else if (ctx >= 65536) score += 0.18
      else if (ctx >= 32768) score += 0.05
      else if (ctx === 0) score -= 0.12
      else score -= 0.22
      if (caps.supports_tools === true) score += 0.14
      else if (caps.supports_tools === false) score -= 0.10
      if (caps.supports_json === true) score += 0.05
      if (caps.supports_reasoning === true) score += 0.05
      break
    }
    case 'analysis': {
      score = scale * 0.34
      if (caps.supports_json === true) score += 0.22
      else if (caps.supports_json === false) score -= 0.16
      if (caps.supports_tools === true) score += 0.16
      else if (caps.supports_tools === false) score -= 0.10
      if (caps.supports_reasoning === true) score += 0.16
      else if (caps.supports_reasoning === false) score -= 0.10
      if (ctx >= 65536) score += 0.10
      else if (ctx >= 32768) score += 0.06
      else if (ctx === 0) score -= 0.05
      else score -= 0.14
      break
    }
    case 'quality': {
      score = scale * 0.68
      if (ctx >= 128000) score += 0.14
      else if (ctx >= 32768) score += 0.08
      else if (ctx === 0) score -= 0.04
      else score -= 0.12
      if (caps.supports_reasoning === true) score += 0.07
      if (caps.supports_tools === true) score += 0.06
      if (caps.supports_vision === true) score += 0.03
      break
    }
    case 'fast': {
      score = scale * 0.45
      if (ctx >= 16384) score += 0.18
      else if (ctx > 0 && ctx < 4096) score -= 0.20
      else score += 0.06
      if (caps.supports_tools === true) score += 0.08
      break
    }
    default: {
      // balanced & free_only
      score = scale * 0.50
      if (ctx >= 128000) score += 0.12
      else if (ctx >= 32768) score += 0.06
      else if (ctx > 0 && ctx < 8192) score -= 0.12
      if (caps.supports_tools === true) score += 0.12
      if (caps.supports_reasoning === true) score += 0.08
      if (caps.supports_json === true) score += 0.06
      break
    }
  }

  if (requirements.requires_tools) {
    if (caps.supports_tools === true) score += 0.18
    else if (caps.supports_tools === false) score -= 0.40
    else score -= 0.06
  }
  if (requirements.requires_reasoning) {
    if (caps.supports_reasoning === true) score += 0.20
    else if (caps.supports_reasoning === false) score -= 0.35
    else score -= 0.10
  }
  if (requirements.requires_vision) {
    if (caps.supports_vision === true) score += 0.25
    else if (caps.supports_vision === false) score -= 0.45
    else score -= 0.12
  }
  if (requirements.requires_json) {
    if (caps.supports_json === true) score += 0.20
    else if (caps.supports_json === false) score -= 0.35
    else score -= 0.06
  }

  return clamp01(score)
}

function scoreSpeed(row, caps, observed) {
  const structural = estimateStructuralSpeed(row, caps)
  const samples = observed?.latency_samples ?? 0
  const ms = observed?.avg_latency_ms
  if (!ms || ms <= 0 || samples <= 0) {
    return { score: structural, latencyProv: 'unknown', speedProv: 'estimated' }
  }
  const measuredScore = clamp01(1 - Math.min(ms, LATENCY_REF_MS) / (LATENCY_REF_MS * 1.1))
  if (samples >= MIN_MEASURED_SAMPLES) {
    return { score: measuredScore, latencyProv: 'measured', speedProv: 'measured' }
  }
  // 1-2 samples: blend with structural prior so a single fast/slow ping does not dominate.
  const alpha = samples / MIN_MEASURED_SAMPLES
  const blended = measuredScore * alpha + structural * (1 - alpha)
  return { score: clamp01(blended), latencyProv: 'estimated', speedProv: 'estimated' }
}

function scoreReliability(observed) {
  const total = observed?.total ?? 0
  if (!total) {
    return { score: 0.80, prov: 'unknown' }
  }
  if (total < MIN_MEASURED_SAMPLES) {
    // Stronger prior shrinkage when < 3 samples exist, and mark clearly as estimated.
    const priorN = 5
    const priorOk = 0.80 * priorN
    return {
      score: clamp01((observed.ok + priorOk) / (total + priorN)),
      prov: 'estimated',
    }
  }
  const priorN = 3
  const priorOk = 0.85 * priorN
  return {
    score: clamp01((observed.ok + priorOk) / (total + priorN)),
    prov: 'measured',
  }
}

function rpmCapacityFactor(rpm) {
  if (rpm === null || rpm === undefined) return 0.85
  if (rpm <= 3) return 0.55
  if (rpm <= 15) return 0.78
  if (rpm <= 60) return 0.90
  return 1.00
}

function scoreHeadroom(row, budget) {
  if (!budget) {
    return {
      score: 0.383,
      headroomProv: 'unknown',
      limitsProv: row.model_rpm ? 'declared' : (row.provider_rpm ? 'inherited' : 'unknown'),
    }
  }
  if (budget.exhausted === true) {
    return {
      score: 0.0,
      headroomProv: budget.quota_source ?? 'estimated',
      limitsProv: row.model_rpm ? 'declared' : (budget.limits_source ?? 'unknown'),
    }
  }

  let ratio = 0.45
  if (budget.headroom !== null && budget.headroom !== undefined) {
    ratio = clamp01(budget.headroom)
  } else if (budget.reported?.requests_remaining != null && budget.reported?.requests_total > 0) {
    ratio = clamp01(budget.reported.requests_remaining / budget.reported.requests_total)
  }

  const rpm = row.model_rpm ?? budget.rpm_limit ?? null
  const factor = rpmCapacityFactor(rpm)
  const limitsProv = row.model_rpm
    ? 'declared'
    : (budget.limits_source === 'inherited' || row.provider_rpm ? 'inherited' : (budget.limits_source ?? 'unknown'))

  return {
    score: clamp01(ratio * factor),
    headroomProv: budget.quota_source ?? (budget.headroom != null ? 'estimated' : 'unknown'),
    limitsProv,
  }
}

function scoreCost(costTier, costBasis) {
  if (costTier === 'free') {
    return costBasis === 'anonymous_keyless' ? 0.90 : 1.00
  }
  if (costTier === 'credits') return 0.45
  if (costTier === 'unknown') return 0.25
  return 0.10
}

function costBasisNote(costTier, costBasis) {
  if (costBasis === 'declared_free') return 'gratis declarado ($0)'
  if (costBasis === 'anonymous_keyless') return 'gratis anónimo (sin clave)'
  if (costTier === 'credits') return 'por créditos'
  if (costTier === 'paid') return 'de pago'
  return 'costo desconocido'
}

function buildReason({ available, blockedReason, profile, caps, observed, budget, costTier, costBasis, provenance, totalScore }) {
  if (!available) return blockedReason
  const notes = []
  if (caps.supports_tools === true && (profile.preferTools || profile.id === 'coding')) notes.push('tools declaradas')
  if (caps.supports_json === true && (profile.preferJson || profile.id === 'analysis')) notes.push('JSON soportado')
  if (caps.supports_reasoning === true && profile.preferReasoning) {
    notes.push(provenance.reasoning === 'declared' ? 'razonamiento declarado' : 'razonamiento estimado')
  }
  if (provenance.latency === 'measured' && observed?.avg_latency_ms != null) {
    notes.push(`${observed.avg_latency_ms} ms medido`)
  } else if (provenance.latency === 'estimated' && observed?.avg_latency_ms != null) {
    notes.push(`~${observed.avg_latency_ms} ms prelim. (${observed.requests} req)`)
  } else if (profile.id === 'fast') {
    notes.push('velocidad estimada (sin latencia medida)')
  }
  if (provenance.reliability === 'measured' && observed?.success_rate != null) {
    notes.push(`${Math.round(observed.success_rate * 100)}% éxito medido`)
  }
  if (budget?.rpm_limit != null) {
    notes.push(`${budget.rpm_limit} RPM`)
  } else if (budget?.headroom != null) {
    notes.push(`${Math.round(budget.headroom * 100)}% saldo`)
  }
  notes.push(costBasisNote(costTier, costBasis))
  return `perfil ${profile.id} (${Math.round(totalScore * 100)} pts): ${notes.join(', ')}`
}

export function scoreCandidates(userId, rows, {
  profile,
  promptTokens = 0,
  outputReserve = 4096,
  requirements = {},
  isProviderParked,
  isModelBlocked,
}) {
  const budgets = new Map(budgetStatus(userId).map((b) => [b.provider_id, b]))
  const { byModel } = loadObservedMetrics()
  const now = Date.now()

  const evaluated = rows.map((row) => {
    const budget = budgets.get(row.provider_id) ?? null
    const modelObs = byModel.get(`${row.provider_id}::${row.model_id}`) ?? null
    const caps = inferCapabilities(row)
    const { cost_tier: costTier, cost_basis: costBasis } = classifyCost(row)

    let status = 'ready'
    let blockedReason = null

    const stateOptions = { userId, keyed: Boolean(row.key_row) }
    if (isProviderParked?.(row.provider_id, stateOptions)) {
      const st = getState(row.provider_id, stateOptions)
      status = st?.status === 'backoff' ? 'backoff' : 'parked'
      blockedReason = st?.reason ? `${status}: ${st.reason}` : status
    } else if (isModelBlocked?.(row.provider_id, row.model_id, stateOptions)) {
      status = 'model_blocked'
      blockedReason = 'modelo bloqueado temporalmente tras error previo'
    } else if (row.context_length && promptTokens > 0 && row.context_length < promptTokens + outputReserve) {
      status = 'context_too_small'
      blockedReason = `ventana ${row.context_length} insuficiente para ~${promptTokens + outputReserve} tokens`
    } else if (profile.strictFree && costTier !== 'free') {
      status = 'filtered_cost'
      blockedReason = `excluido por perfil Solo gratis ($0): ${costBasisNote(costTier, costBasis)}`
    } else if (requirements.requires_vision && caps.supports_vision === false) {
      status = 'missing_capability'
      blockedReason = 'sin soporte de visión'
    }

    const rel = scoreReliability(modelObs)
    const spd = scoreSpeed(row, caps, modelObs)
    const hdr = scoreHeadroom(row, budget)
    const capScore = scoreCapability(row, caps, profile, requirements)
    const costScore = scoreCost(costTier, costBasis)

    const provenance = {
      latency: spd.latencyProv,
      speed: spd.speedProv,
      reliability: rel.prov,
      headroom: hdr.headroomProv,
      limits: hdr.limitsProv,
      capability: caps.provenance.capability,
      context: caps.provenance.context,
      tools: caps.provenance.tools,
      reasoning: caps.provenance.reasoning,
      vision: caps.provenance.vision,
      json: caps.provenance.json,
      cost: costBasis === 'unknown' ? 'unknown' : (costBasis === 'anonymous_keyless' ? 'estimated' : 'declared'),
    }

    const available = status === 'ready'
    const breakdown = {
      availability: available ? 1 : 0,
      reliability: Number(rel.score.toFixed(3)),
      speed: Number(spd.score.toFixed(3)),
      headroom: Number(hdr.score.toFixed(3)),
      capability: Number(capScore.toFixed(3)),
      cost: Number(costScore.toFixed(3)),
    }

    const w = profile.weights
    const rawTotal =
      breakdown.reliability * w.reliability +
      breakdown.headroom * w.headroom +
      breakdown.speed * w.speed +
      breakdown.capability * w.capability +
      breakdown.cost * w.cost

    const totalScore = available ? Number(rawTotal.toFixed(4)) : 0
    const observedSummary = {
      requests: modelObs?.total ?? 0,
      latency_samples: modelObs?.latency_samples ?? 0,
      success_rate: modelObs?.total > 0 && modelObs.success_rate != null ? Number(modelObs.success_rate.toFixed(3)) : null,
      avg_latency_ms: (modelObs?.latency_samples ?? 0) > 0 && modelObs?.avg_latency_ms != null ? modelObs.avg_latency_ms : null,
    }

    const reason = buildReason({
      available,
      blockedReason,
      profile,
      caps,
      observed: observedSummary,
      budget,
      costTier,
      costBasis,
      provenance,
      totalScore,
    })

    return {
      row,
      available,
      status,
      total_score: totalScore,
      breakdown,
      cost_tier: costTier,
      cost_basis: costBasis,
      provenance,
      rpm_limit: row.model_rpm ?? budget?.rpm_limit ?? null,
      capabilities: {
        supports_tools: caps.supports_tools,
        supports_reasoning: caps.supports_reasoning,
        supports_vision: caps.supports_vision,
        supports_json: caps.supports_json,
      },
      observed: observedSummary,
      headroom: budget?.headroom ?? null,
      parked_until: budget?.parked?.until ?? null,
      checked_at: now,
      reason,
    }
  })

  evaluated.sort((a, b) => {
    if (a.available !== b.available) return a.available ? -1 : 1
    if (b.total_score !== a.total_score) return b.total_score - a.total_score
    // Deterministic tie-breakers: measured history -> higher declared context -> declared free -> lexical order
    const aMeasured = a.provenance.latency === 'measured' ? 1 : 0
    const bMeasured = b.provenance.latency === 'measured' ? 1 : 0
    if (bMeasured !== aMeasured) return bMeasured - aMeasured
    const aCtx = a.row.context_length ?? 0
    const bCtx = b.row.context_length ?? 0
    if (bCtx !== aCtx) return bCtx - aCtx
    if (b.breakdown.cost !== a.breakdown.cost) return b.breakdown.cost - a.breakdown.cost
    const pCmp = String(a.row.provider_id).localeCompare(String(b.row.provider_id))
    if (pCmp !== 0) return pCmp
    return String(a.row.model_id).localeCompare(String(b.row.model_id))
  })

  return evaluated
}
