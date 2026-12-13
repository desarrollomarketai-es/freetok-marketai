import { db } from './db.js'
import { PROVIDERS } from '../providers/registry.js'

const upsertProvider = db.prepare(`
INSERT INTO providers (id, name, base_url, signup_url, docs_url, needs_key, keyless_chat, notes, enabled)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
ON CONFLICT (id) DO UPDATE SET
  name = excluded.name, base_url = excluded.base_url, signup_url = excluded.signup_url,
  docs_url = excluded.docs_url, needs_key = excluded.needs_key, notes = excluded.notes,
  keyless_chat = excluded.keyless_chat
`)

const upsertModel = db.prepare(`
INSERT INTO models (provider_id, model_id, label, context_length, rpm, requests_per_day, tokens_per_day)
VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (provider_id, model_id) DO UPDATE SET
  label = excluded.label, context_length = excluded.context_length,
  rpm = excluded.rpm, requests_per_day = excluded.requests_per_day,
  tokens_per_day = excluded.tokens_per_day
`)

// Catalogue rows refresh on every boot so provider changes ship as code edits,
// but verified_at and a model discovered by the prober are never wiped out.
export function seedProviders() {
  const now = Date.now()
  db.exec('BEGIN')
  try {
    for (const p of PROVIDERS) {
      upsertProvider.run(p.id, p.name, p.base_url, p.signup_url ?? null, p.docs_url ?? null, p.needs_key, p.keyless_chat ? 1 : 0, p.notes ?? null)
      for (const m of p.models ?? []) {
        upsertModel.run(p.id, m.model_id, m.label ?? m.model_id, m.context_length ?? null, p.rpm ?? null, p.requests_per_day ?? null, p.tokens_per_day ?? null)
      }
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return { providers: db.prepare('SELECT COUNT(*) c FROM providers').get().c, models: db.prepare('SELECT COUNT(*) c FROM models').get().c, now }
}
