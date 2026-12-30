import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { db } from '../lib/db.js'
import { requireAuth, requireRole } from '../lib/auth.js'

export const chatRouter = Router()
chatRouter.use(requireAuth)
chatRouter.use((req, res, next) => (req.method === 'GET' ? next() : requireRole('owner', 'operator')(req, res, next)))

function parseMetadata(raw) {
  if (!raw) return null
  try { return JSON.parse(raw) } catch { return null }
}

chatRouter.get('/conversations', (req, res) => {
  const conversations = db.prepare(`
      SELECT c.id, c.title, c.model, c.system_prompt, c.route_profile, c.max_tokens,
             c.created_at, c.updated_at, COUNT(m.id) AS message_count
      FROM conversations c LEFT JOIN messages m ON m.conversation_id = c.id
      WHERE c.user_id = ? GROUP BY c.id ORDER BY c.updated_at DESC LIMIT 100
    `).all(req.user.id)
  res.json({
    conversations: req.user.role === 'viewer'
      ? conversations.map(({ system_prompt, ...conversation }) => conversation)
      : conversations,
  })
})

chatRouter.post('/conversations', (req, res) => {
  const id = randomUUID()
  const now = Date.now()
  const title = typeof req.body?.title === 'string' && req.body.title.trim()
    ? req.body.title.trim().slice(0, 120)
    : 'Conversación nueva'
  const systemPrompt = typeof req.body?.system_prompt === 'string' ? req.body.system_prompt : null
  const routeProfile = typeof req.body?.route_profile === 'string' && req.body.route_profile.trim()
    ? req.body.route_profile.trim()
    : null
  const maxTokens = Number.isFinite(Number(req.body?.max_tokens)) && Number(req.body?.max_tokens) > 0
    ? Math.round(Number(req.body.max_tokens))
    : null

  db.prepare(`
    INSERT INTO conversations (id, user_id, title, model, system_prompt, route_profile, max_tokens, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, req.user.id, title, req.body?.model ?? null, systemPrompt, routeProfile, maxTokens, now, now)
  res.status(201).json({ id, title })
})

chatRouter.get('/conversations/:id', (req, res) => {
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id)
  if (!conv) return res.status(404).json({ error: { message: 'Conversación no encontrada', type: 'invalid_request_error' } })
  const rows = db.prepare(`
    SELECT id, role, content, reasoning, provider_id, model_id, metadata_json, created_at
    FROM messages WHERE conversation_id = ? ORDER BY id
  `).all(conv.id)
  const visibleRows = req.user.role === 'viewer' ? rows.filter((r) => r.role !== 'system') : rows
  const viewerConversation = { ...conv }
  delete viewerConversation.system_prompt
  res.json({
    conversation: req.user.role === 'viewer' ? viewerConversation : conv,
    messages: visibleRows.map((r) => ({
      id: r.id,
      role: r.role,
      content: r.content,
      ...(req.user.role === 'viewer' ? {} : { reasoning: r.reasoning ?? undefined }),
      provider_id: r.provider_id ?? undefined,
      model_id: r.model_id ?? undefined,
      metadata: parseMetadata(r.metadata_json),
      created_at: r.created_at,
    })),
  })
})

chatRouter.patch('/conversations/:id', (req, res) => {
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id)
  if (!conv) return res.status(404).json({ error: { message: 'Conversación no encontrada', type: 'invalid_request_error' } })

  const nextTitle = typeof req.body?.title === 'string' && req.body.title.trim()
    ? req.body.title.trim().slice(0, 120)
    : conv.title
  const nextModel = req.body?.model !== undefined ? (req.body.model || null) : conv.model
  const nextSystem = req.body?.system_prompt !== undefined ? (req.body.system_prompt || null) : conv.system_prompt
  const nextProfile = req.body?.route_profile !== undefined ? (req.body.route_profile || null) : conv.route_profile
  const nextMaxTokens = req.body?.max_tokens !== undefined
    ? (Number.isFinite(Number(req.body.max_tokens)) && Number(req.body.max_tokens) > 0 ? Math.round(Number(req.body.max_tokens)) : null)
    : conv.max_tokens

  db.prepare(`
    UPDATE conversations
    SET title = ?, model = ?, system_prompt = ?, route_profile = ?, max_tokens = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `).run(nextTitle, nextModel, nextSystem, nextProfile, nextMaxTokens, Date.now(), conv.id, req.user.id)

  res.json({
    conversation: db.prepare('SELECT * FROM conversations WHERE id = ?').get(conv.id),
  })
})

chatRouter.post('/conversations/:id/messages', (req, res) => {
  const conv = db.prepare('SELECT id, title FROM conversations WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id)
  if (!conv) return res.status(404).json({ error: { message: 'Conversación no encontrada', type: 'invalid_request_error' } })
  const incoming = Array.isArray(req.body?.messages) ? req.body.messages : []
  const insert = db.prepare(`
    INSERT INTO messages (conversation_id, role, content, reasoning, provider_id, model_id, metadata_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)
  let saved = 0
  db.exec('BEGIN')
  try {
    for (const m of incoming) {
      if (!['system', 'user', 'assistant'].includes(m?.role)) continue
      const reasoning = typeof m?.reasoning === 'string' && m.reasoning.length ? m.reasoning : null
      const providerId = typeof m?.provider_id === 'string' && m.provider_id.length ? m.provider_id : null
      const modelId = typeof m?.model_id === 'string' && m.model_id.length ? m.model_id : null
      const metadataJson = m?.metadata && typeof m.metadata === 'object' ? JSON.stringify(m.metadata) : null
      insert.run(conv.id, m.role, String(m.content ?? ''), reasoning, providerId, modelId, metadataJson, Date.now())
      saved += 1
    }
    const first = incoming.find((m) => m?.role === 'user')?.content
    // Auto-titling only fills in a conversation that has no real name yet, so a
    // title the user set explicitly survives the first reply.
    const derived = first && (conv.title === null || conv.title === 'Conversación nueva')
      ? String(first).trim().slice(0, 60)
      : null
    const systemPrompt = req.body?.system_prompt !== undefined ? (req.body.system_prompt || null) : undefined
    const routeProfile = req.body?.route_profile !== undefined ? (req.body.route_profile || null) : undefined
    const maxTokens = req.body?.max_tokens !== undefined && Number.isFinite(Number(req.body.max_tokens))
      ? Math.round(Number(req.body.max_tokens))
      : undefined
    db.prepare(`
      UPDATE conversations
      SET updated_at = ?,
          title = COALESCE(?, title),
          model = COALESCE(?, model),
          system_prompt = COALESCE(?, system_prompt),
          route_profile = COALESCE(?, route_profile),
          max_tokens = COALESCE(?, max_tokens)
      WHERE id = ?
    `).run(Date.now(), derived ?? req.body?.title ?? null, req.body?.model ?? null, systemPrompt ?? null, routeProfile ?? null, maxTokens ?? null, conv.id)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  res.json({ ok: true, saved })
})

chatRouter.delete('/conversations/:id', (req, res) => {
  db.prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id)
  res.json({ ok: true })
})
