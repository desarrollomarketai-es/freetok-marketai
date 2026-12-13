import { db } from '../server/src/lib/db.js'
import { sha256, tokenPrefix } from '../server/src/lib/crypto.js'

// Un pedido mínimo por proveedor a través del router (no directo al upstream),
// para que cuenten también el estacionamiento, el header de autenticación y el
// logging. Modelos: argv, o uno por proveedor con clave.
const user = db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get()
const raw = 'ftk_live_test_only'
const tok = db.prepare('INSERT INTO api_tokens (user_id, token_hash, prefix, name, created_at) VALUES (?, ?, ?, ?, ?)')
  .run(user.id, sha256(raw), tokenPrefix(raw), 'live-test', Date.now())

const pick = db.prepare(`
  SELECT m.model_id id FROM models m
  WHERE m.provider_id = ? AND (m.supports_chat IS NULL OR m.supports_chat = 1)
  ORDER BY (m.free_tier = 1) DESC, (m.model_id LIKE '%free%') DESC, m.model_id LIMIT 1
`)
const targets = process.argv.length > 3
  ? process.argv.slice(3)
  : db.prepare('SELECT DISTINCT provider_id FROM provider_keys ORDER BY provider_id').all()
      .map((r) => pick.get(r.provider_id)?.id).filter(Boolean)

try {
  for (const model of targets) {
    const started = Date.now()
    let line
    try {
      const res = await fetch('http://localhost:8787/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${raw}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'decí solo: listo' }], max_tokens: 12 }),
        signal: AbortSignal.timeout(75_000),
      })
      const body = await res.text()
      if (res.ok) {
        const j = JSON.parse(body)
        const text = (j.choices?.[0]?.message?.content ?? '').trim() || ((j.choices?.[0]?.message?.reasoning ?? '').slice(0, 30).trim() + '…')
        line = `OK  ${String(j.model).slice(0, 34).padEnd(35)} "${text.slice(0, 34)}"`
      } else {
        line = `FALLO HTTP ${res.status} ${(JSON.parse(body)?.error?.message ?? body).slice(0, 110)}`
      }
    } catch (err) {
      line = `ERROR ${err.message}`
    }
    console.log(model.slice(0, 34).padEnd(36), String(Date.now() - started).padStart(5) + 'ms', line)
    await new Promise((r) => setTimeout(r, 3000))
  }
} finally {
  db.prepare('DELETE FROM api_tokens WHERE id = ?').run(Number(tok.lastInsertRowid))
  console.log('\ntoken de prueba borrado')
}
