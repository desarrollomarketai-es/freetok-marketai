import { db } from '../server/src/lib/db.js'
import { seedProviders } from '../server/src/lib/seed.js'
import { probeProvider } from '../server/src/lib/discovery.js'

const seed = seedProviders()
console.log('seed:', seed.providers, 'proveedores /', seed.models, 'modelos')

// Fila semilla que el propio OVH ya no sirve: /chat/completions responde 404.
const stale = db.prepare("DELETE FROM models WHERE provider_id = 'ovh' AND model_id = 'llama-3.3-70b-instruct-maas'").run()
console.log('fila obsoleta borrada:', stale.changes)

const user = db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get()
const ids = db.prepare('SELECT id FROM providers WHERE enabled = 1 ORDER BY needs_key, id').all().map((r) => r.id)
for (const id of ids) {
  const r = await probeProvider(id, user.id)
  const c = (clause) => String(db.prepare(`SELECT COUNT(*) c FROM models WHERE provider_id = ? AND ${clause}`).get(id).c).padStart(4)
  console.log(
    id.padEnd(13), 'http=' + String(r.http_status).padStart(4), 'vistos=' + String(r.models_seen).padStart(4),
    'free=' + c('free_tier = 1'), 'no-chat=' + c('supports_chat = 0'), 'chat=' + c('supports_chat = 1'),
    r.error ?? '',
  )
}

const total = db.prepare(`
  SELECT COUNT(*) c FROM models m JOIN providers p ON p.id = m.provider_id
  WHERE p.needs_key = 0 AND p.enabled = 1
    AND (m.supports_chat IS NULL OR m.supports_chat = 1)
    AND (p.keyless_chat = 1 OR IFNULL(m.free_tier, 1) = 1)
`).get().c
console.log('routables sin clave:', total)
