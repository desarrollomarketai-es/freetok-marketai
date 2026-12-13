import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { db } from '../lib/db.js'
import { requireAuth } from '../lib/auth.js'

export const chatRouter = Router()
chatRouter.use(requireAuth)

chatRouter.get('/conversations', (req, res) => {
  res.json({
    conversations: db.prepare(`
      SELECT c.id, c.title, c.model, c.created_at, c.updated_at, COUNT(m.id) AS message_count
      FROM conversations c LEFT JOIN messages m ON m.conversation_id = c.id
      WHERE c.user_id = ? GROUP BY c.id ORDER BY c.updated_at DESC LIMIT 100
    `).all(req.user.id),
  })
})

chatRouter.post('/conversations', (req, res) => {
  const id = randomUUID()
  const now = Date.now()
  db.prepare('INSERT INTO conversations (id, user_id, title, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, req.user.id, req.body?.title ?? 'Conversación nueva', req.body?.model ?? null, now, now)
  res.status(201).json({ id })
})

chatRouter.get('/conversations/:id', (req, res) => {
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id)
  if (!conv) return res.status(404).json({ error: { message: 'Conversación no encontrada', type: 'invalid_request_error' } })
  res.json({
    conversation: conv,
    messages: db.prepare('SELECT id, role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id').all(conv.id),
  })
})

chatRouter.post('/conversations/:id/messages', (req, res) => {
  const conv = db.prepare('SELECT id, title FROM conversations WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id)
  if (!conv) return res.status(404).json({ error: { message: 'Conversación no encontrada', type: 'invalid_request_error' } })
  const incoming = Array.isArray(req.body?.messages) ? req.body.messages : []
  const insert = db.prepare('INSERT INTO messages (conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)')
  for (const m of incoming) {
    if (!['system', 'user', 'assistant'].includes(m?.role)) continue
    insert.run(conv.id, m.role, String(m.content ?? ''), Date.now())
  }
  const first = incoming.find((m) => m?.role === 'user')?.content
  // Auto-titling only fills in a conversation that has no real name yet, so a
  // title the user set explicitly survives the first reply.
  const derived = first && (conv.title === null || conv.title === 'Conversación nueva')
    ? String(first).slice(0, 60)
    : null
  db.prepare('UPDATE conversations SET updated_at = ?, title = COALESCE(?, title), model = COALESCE(?, model) WHERE id = ?')
    .run(Date.now(), derived ?? req.body?.title ?? null, req.body?.model ?? null, conv.id)
  res.json({ ok: true })
})

chatRouter.delete('/conversations/:id', (req, res) => {
  db.prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id)
  res.json({ ok: true })
})
