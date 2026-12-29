import { Router } from 'express'
import { requireAuth, requireRole } from '../lib/auth.js'
import { db } from '../lib/db.js'
import {
  buildOpenCodeConfigSnippet,
  discoverHostOpenCodeAndEcc,
  listStoredIntegrations,
  syncHostIntegrationsForUser,
  upsertEccItem,
} from '../integrations/opencodeEcc.js'

export const integrationsRouter = Router()
integrationsRouter.use(requireAuth, requireRole('owner', 'operator'))

integrationsRouter.get('/opencode-ecc', (req, res) => {
  const host = discoverHostOpenCodeAndEcc()
  const items = listStoredIntegrations(req.user.id)
  const proto = req.get('x-forwarded-proto') || req.protocol || 'http'
  const hostHeader = req.get('host') || 'localhost:3000'
  const snippet = buildOpenCodeConfigSnippet({ baseUrl: `${proto}://${hostHeader}/v1` })
  res.json({ host, items, opencode_snippet: snippet })
})

integrationsRouter.post('/opencode-ecc/sync', (req, res) => {
  const out = syncHostIntegrationsForUser(req.user.id)
  res.json(out)
})

integrationsRouter.post('/opencode-ecc/items', (req, res) => {
  const body = req.body ?? {}
  try {
    const item = upsertEccItem(req.user.id, {
      kind: body.kind,
      name: body.name,
      description: body.description,
      content: body.content,
      metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata : {},
      enabled: body.enabled !== false,
    })
    res.status(201).json({
      item: {
        ...item,
        enabled: Boolean(item.enabled),
        metadata: JSON.parse(item.metadata_json || '{}'),
      },
    })
  } catch (err) {
    res.status(400).json({ error: { message: err.message, type: 'invalid_request_error' } })
  }
})

integrationsRouter.patch('/opencode-ecc/items/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM integrations_state WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id)
  if (!existing) return res.status(404).json({ error: { message: 'Elemento no encontrado', type: 'invalid_request_error' } })

  const body = req.body ?? {}
  const enabled = body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled
  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 300) : existing.description
  const content = typeof body.content === 'string' ? body.content : existing.content

  db.prepare(`
    UPDATE integrations_state SET enabled = ?, description = ?, content = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `).run(enabled, description, content, Date.now(), existing.id, req.user.id)

  const updated = db.prepare('SELECT * FROM integrations_state WHERE id = ?').get(existing.id)
  res.json({
    item: {
      ...updated,
      enabled: Boolean(updated.enabled),
      metadata: JSON.parse(updated.metadata_json || '{}'),
    },
  })
})

integrationsRouter.delete('/opencode-ecc/items/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM integrations_state WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id)
  if (!existing) return res.status(404).json({ error: { message: 'Elemento no encontrado', type: 'invalid_request_error' } })
  db.prepare('DELETE FROM integrations_state WHERE id = ? AND user_id = ?').run(existing.id, req.user.id)
  res.json({ ok: true })
})
