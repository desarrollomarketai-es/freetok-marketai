import { db } from './db.js'
import { PROVIDERS } from '../providers/registry.js'

const upsertProvider = db.prepare(`
INSERT INTO providers (id, name, base_url, signup_url, docs_url, needs_key, keyless_chat, notes, enabled, source, cost_tier, rpm, requests_per_day, tokens_per_day)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'builtin', ?, ?, ?, ?)
ON CONFLICT (id) DO UPDATE SET
  name = excluded.name, base_url = excluded.base_url, signup_url = excluded.signup_url,
  docs_url = excluded.docs_url, needs_key = excluded.needs_key, notes = excluded.notes,
  keyless_chat = excluded.keyless_chat,
  cost_tier = excluded.cost_tier,
  rpm = excluded.rpm,
  requests_per_day = excluded.requests_per_day,
  tokens_per_day = excluded.tokens_per_day,
  source = 'builtin'
`)

const upsertModel = db.prepare(`
INSERT INTO models (provider_id, model_id, label, context_length, rpm, requests_per_day, tokens_per_day, supports_reasoning, cost_tier, source)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'builtin')
ON CONFLICT (provider_id, model_id) DO UPDATE SET
  label = excluded.label, context_length = excluded.context_length,
  rpm = excluded.rpm, requests_per_day = excluded.requests_per_day,
  tokens_per_day = excluded.tokens_per_day,
  supports_reasoning = COALESCE(models.supports_reasoning, excluded.supports_reasoning),
  cost_tier = CASE
    WHEN models.source = 'custom' THEN models.cost_tier
    WHEN models.free_tier = 1 THEN 'free'
    WHEN models.free_tier = 0 THEN CASE WHEN excluded.cost_tier = 'free' THEN 'free' ELSE 'paid' END
    ELSE excluded.cost_tier
  END,
  source = 'builtin'
`)

function inferReasoning(modelId, label) {
  return /\b(r1|qwq|reason(?:ing)?|think(?:ing)?)\b|gpt-oss|deepseek-r/i.test(`${modelId} ${label ?? ''}`) ? 1 : null
}

function inferProviderCostTier(provider) {
  if (provider.cost_tier) return provider.cost_tier
  if (provider.keyless_chat) return 'free'
  return 'unknown'
}

function inferModelCostTier(provider, modelId) {
  // Only declare a builtin model free when explicitly suffixed/prefixed as free
  // or when the provider explicitly offers anonymous keyless chat (e.g. OVH).
  if (/:free$|^free-/i.test(modelId)) return 'free'
  if (provider.keyless_chat) return 'free'
  if (provider.cost_tier === 'credits') return 'credits'
  return null
}

// Catalogue rows refresh on every boot so provider changes ship as code edits,
// but verified_at and models discovered by the prober are never wiped out.
export function seedProviders() {
  const now = Date.now()
  const builtinKeys = new Set()
  db.exec('BEGIN')
  try {
    for (const p of PROVIDERS) {
      const providerCost = inferProviderCostTier(p)
      upsertProvider.run(
        p.id, p.name, p.base_url, p.signup_url ?? null, p.docs_url ?? null,
        p.needs_key, p.keyless_chat ? 1 : 0, p.notes ?? null, providerCost,
        p.rpm ?? null, p.requests_per_day ?? null, p.tokens_per_day ?? null,
      )
      for (const m of p.models ?? []) {
        builtinKeys.add(`${p.id}::${m.model_id}`)
        upsertModel.run(
          p.id,
          m.model_id,
          m.label ?? m.model_id,
          m.context_length ?? null,
          p.rpm ?? null,
          p.requests_per_day ?? null,
          p.tokens_per_day ?? null,
          inferReasoning(m.model_id, m.label),
          inferModelCostTier(p, m.model_id),
        )
      }
    }

    // Backfill models that were previously discovered via /models probes and got
    // tagged as 'builtin' by the schema default when `source` was added.
    const markDiscovered = db.prepare("UPDATE models SET source = 'discovered' WHERE id = ?")
    for (const row of db.prepare("SELECT id, provider_id, model_id FROM models WHERE source = 'builtin' AND verified_at IS NOT NULL").all()) {
      if (!builtinKeys.has(`${row.provider_id}::${row.model_id}`)) {
        markDiscovered.run(row.id)
      }
    }

    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return { providers: db.prepare('SELECT COUNT(*) c FROM providers').get().c, models: db.prepare('SELECT COUNT(*) c FROM models').get().c, now }
}
