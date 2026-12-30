import { db } from './db.js'
import { encryptSecret } from './crypto.js'
import { resume } from './providerState.js'
import { clearQuota } from './quota.js'
import { resetTransientProviderState } from '../router/transientState.js'

// Turns an arbitrary "backup" JSON into provider/secret pairs. The shape is
// unknown ahead of time — different tools export as a map, a list of accounts,
// or one object per provider — so this walks the tree and keeps whatever looks
// like a credential, then matches the hint against the catalogue.

const SECRET_FIELDS = ['key', 'api_key', 'apikey', 'token', 'access_token', 'secret', 'value', 'credential', 'credentials']
const PROVIDER_FIELDS = ['provider', 'provider_id', 'provider_name', 'platform', 'service', 'name', 'id', 'label', 'site', 'model_provider']

// `min` is 12 for a bare string leaf — long enough to not mistake a model name
// for a credential — and drops to 8 when the field itself is called `key`,
// `token` or similar: there the name is the evidence, not the length.
function looksLikeSecret(value, min = 12) {
  if (typeof value !== 'string') return false
  const v = value.trim()
  if (v.length < min || /\s/.test(v)) return false
  if (/^(https?|ftp|ws):\/\//i.test(v)) return false
  if (/^[\d.,-]+$/.test(v)) return false
  // A backup carries timestamps and ids next to the keys; neither is a credential.
  if (/^\d{4}-\d{2}-\d{2}([T ]|$)/.test(v)) return false
  if (/^[\w.-]+@[\w.-]+$/.test(v)) return false
  return true
}

function mask(secret) {
  if (secret.length <= 12) return `${secret.slice(0, 3)}…`
  return `${secret.slice(0, 6)}…${secret.slice(-4)}`
}

// Path hints accumulate as we descend ("providers/cerebras"); the last segment
// is the one that names the service. A URL hint is the exception: its host is
// the useful part and it has to survive whole.
function leafHint(hint) {
  if (!hint.includes('/') || /:\/\//.test(hint)) return hint
  return hint.slice(hint.lastIndexOf('/') + 1)
}

function collect(node, hint, out, depth = 0) {
  if (depth > 6 || out.length > 200) return
  if (typeof node === 'string') {
    if (hint && looksLikeSecret(node)) out.push({ hint: leafHint(hint), secret: node.trim() })
    return
  }
  if (Array.isArray(node)) {
    for (const item of node) collect(item, hint, out, depth + 1)
    return
  }
  if (!node || typeof node !== 'object') return

  // A record that names both its provider and its key: { provider: "groq", api_key: "gsk_…" }
  const fields = new Map(Object.entries(node).map(([k, v]) => [k.toLowerCase().replace(/[\s-]/g, '_'), v]))
  const secretKey = [...fields.keys()].find((k) => SECRET_FIELDS.includes(k))
  const providerKey = [...fields.keys()].find((k) => PROVIDER_FIELDS.includes(k))
  if (secretKey && typeof fields.get(secretKey) === 'string' && looksLikeSecret(fields.get(secretKey), 8)) {
    // El backup puede traer label: "" — si no, la bóveda guarda una etiqueta vacía.
    const rawLabel = fields.get('label')
    const label = typeof rawLabel === 'string' && rawLabel.trim() ? rawLabel.trim() : null
    out.push({ hint: String(fields.get(providerKey) ?? leafHint(hint) ?? ''), secret: fields.get(secretKey).trim(), label })
    // The rest of the record is metadata (model lists, limits); skip it.
    return
  }

  for (const [k, v] of fields) {
    const childHint = hint ? `${hint}/${k}` : k
    if (typeof v === 'string' && SECRET_FIELDS.includes(k)) {
      if (looksLikeSecret(v, 8)) out.push({ hint: leafHint(childHint), secret: v.trim() })
      continue
    }
    collect(v, childHint, out, depth + 1)
  }
}

function normalize(hint) {
  return String(hint ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

// Catalogue ids, their names, and the host of their base URL all become keys
// pointing at the same provider, so "api.groq.com", "Groq" and "groq" agree.
function providerIndex() {
  const index = new Map()
  for (const p of db.prepare('SELECT id, name, base_url FROM providers').all()) {
    const add = (raw) => {
      const key = normalize(raw)
      if (key && !index.has(key)) index.set(key, p)
    }
    add(p.id)
    add(p.name)
    try { add(new URL(p.base_url).hostname) } catch { /* base_url sin host parseable */ }
  }
  return index
}

// Longest needle wins: "openrouter" contains "router", and the shorter match
// would silently file a key under the wrong provider.
function containsMatch(index, hint) {
  let best = null
  for (const [needle, provider] of index) {
    if (needle.length > 3 && hint.includes(needle)) {
      if (!best || needle.length > best[0].length) best = [needle, provider]
    }
  }
  return best?.[1] ?? null
}

const EXTRA_ALIASES = {
  google: 'gemini', googleai: 'gemini', gemini: 'gemini', aistudio: 'gemini',
  zai: 'zai', 'z-ai': 'zai', glm: 'zai', zhipu: 'zai',
  aionlabs: 'aionlabs', aion: 'aionlabs',
  kilocode: 'kilo', kilo: 'kilo',
  llm7io: 'llm7', llm7: 'llm7',
  ovhcloud: 'ovh', ovh: 'ovh',
  nvidianim: 'nvidia', nim: 'nvidia', buildnvidia: 'nvidia',
  ollamacloud: 'ollama',
  openrouterai: 'openrouter',
  cerebras: 'cerebras', cerebrascloud: 'cerebras',
  mistralai: 'mistral', mistral: 'mistral',
  siliconflow: 'siliconflow',
}

export function parseKeyBackup(raw) {
  let json = raw
  if (typeof raw === 'string') {
    try { json = JSON.parse(raw) } catch { return { error: 'No es JSON válido. Fijate si el archivo quedó truncado.' } }
  }
  if (json === null || typeof json !== 'object') {
    return { error: 'El JSON no contiene ningún objeto donde buscar claves.' }
  }

  const found = []
  collect(json, '', found)
  if (!found.length) return { error: 'No encontré ninguna cadena que parezca una API key.', scanned: true }

  const index = providerIndex()
  const matched = new Map()
  const unmatched = []
  for (const entry of found) {
    const hint = normalize(entry.hint)
    let provider = index.get(hint) ?? index.get(EXTRA_ALIASES[hint])
    if (!provider) provider = containsMatch(index, hint)
    // "Google AI Studio" is not any of the literal keys, but it does say google.
    if (!provider) {
      const aliasKey = Object.keys(EXTRA_ALIASES).find((a) => a.length > 4 && hint.includes(a))
      if (aliasKey) provider = index.get(EXTRA_ALIASES[aliasKey])
    }
    if (!provider) { unmatched.push({ hint: entry.hint || '(sin nombre)', preview: mask(entry.secret) }); continue }
    // One key per provider wins: a backup with several accounts for the same
    // service can only feed one of them into the router today.
    if (matched.has(provider.id)) continue
    matched.set(provider.id, {
      provider_id: provider.id,
      provider_name: provider.name,
      hint: entry.hint,
      label: entry.label ?? null,
      preview: mask(entry.secret),
      secret: entry.secret,
    })
  }
  return { matched: [...matched.values()], unmatched }
}

export function applyImport(userId, matched) {
  const now = Date.now()
  let written = 0
  const resetProviders = []
  db.exec('BEGIN')
  try {
    for (const item of matched) {
      const { secret_enc, secret_iv, secret_tag } = encryptSecret(item.secret)
      db.prepare(`
        INSERT INTO provider_keys (user_id, provider_id, secret_enc, secret_iv, secret_tag, label, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (user_id, provider_id) DO UPDATE SET
          secret_enc = excluded.secret_enc, secret_iv = excluded.secret_iv,
          secret_tag = excluded.secret_tag, label = excluded.label
      `).run(userId, item.provider_id, secret_enc, secret_iv, secret_tag, item.label ?? item.hint ?? null, now)
      // Imported credentials replace the account behind this user's quota.
      // Reset only this user's reading and cooldown, within the same transaction.
      clearQuota(item.provider_id, { userId, keyed: true })
      resume(item.provider_id, 'clave importada', { userId, keyed: true })
      resetProviders.push(item.provider_id)
      written += 1
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  for (const providerId of resetProviders) resetTransientProviderState(providerId, { userId, keyed: true })
  return { written }
}
