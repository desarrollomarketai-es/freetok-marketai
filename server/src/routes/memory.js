import { Router } from 'express'
import { requireAuth, requireRole } from '../lib/auth.js'
import { sensitiveActionLimiter } from '../lib/rateLimit.js'
import { memoryEngine, MemoryError } from '../memory/engine.js'

export const memoryRouter = Router()
memoryRouter.use(requireAuth)
memoryRouter.use((req, res, next) => (req.method === 'GET' ? next() : requireRole('owner', 'operator')(req, res, next)))

memoryRouter.get('/', (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : ''
  const scope = typeof req.query.scope === 'string' && req.query.scope.trim() ? req.query.scope.trim().toLowerCase() : null
  const lifecycle = typeof req.query.lifecycle === 'string' && req.query.lifecycle.trim() ? req.query.lifecycle.trim().toLowerCase() : null
  const projectId = typeof req.query.project_id === 'string' && req.query.project_id.trim() ? req.query.project_id.trim() : null
  const taskId = typeof req.query.task_id === 'string' && req.query.task_id.trim() ? req.query.task_id.trim() : null
  const agentId = typeof req.query.agent_id === 'string' && req.query.agent_id.trim() ? req.query.agent_id.trim() : null
  const includeObsolete = req.query.include_obsolete === '1' || req.query.include_obsolete === 'true' || lifecycle === 'obsolete'
  const includeExpired = req.query.include_expired === '1' || req.query.include_expired === 'true'
  const limit = Number(req.query.limit || 50)
  const organizationId = req.user.organization_id ?? null

  const entries = q
    ? memoryEngine.searchMemories({
        userId: req.user.id,
        organizationId,
        query: q,
        scope,
        lifecycle,
        projectId,
        taskId,
        agentId,
        includeObsolete,
        includeExpired,
        topK: limit,
        trackAccess: false,
      })
    : memoryEngine.listMemories({
        userId: req.user.id,
        organizationId,
        scope,
        lifecycle,
        projectId,
        taskId,
        agentId,
        includeObsolete,
        includeExpired,
        limit,
      })

  res.json({
    entries,
    stats: memoryEngine.stats(req.user.id, organizationId),
  })
})

memoryRouter.post('/', (req, res) => {
  const body = req.body ?? {}
  const scope = (body.scope ?? 'global').toLowerCase()
  if (scope === 'global' && req.user.role !== 'owner') {
    return res.status(403).json({
      error: { message: 'Solo el propietario (owner) puede crear memorias globales', type: 'forbidden' },
    })
  }

  try {
    const entry = memoryEngine.createMemory({
      userId: req.user.id,
      organizationId: req.user.organization_id ?? null,
      title: body.title,
      content: body.content,
      scope: body.scope ?? 'global',
      lifecycle: body.lifecycle ?? 'working',
      projectId: body.project_id ?? null,
      taskId: body.task_id ?? null,
      agentId: body.agent_id ?? null,
      executionId: body.execution_id ?? null,
      tags: body.tags ?? [],
      sourceType: body.source_type ?? 'user',
      sourceRef: body.source_ref ?? null,
      confidence: body.confidence ?? null,
      retentionPolicy: body.retention_policy ?? null,
      expiresAt: body.expires_at ?? null,
      metadata: body.metadata ?? null,
      actorType: 'user',
      actorId: String(req.user.id),
      reason: body.reason ?? null,
    })
    res.status(201).json({ entry })
  } catch (err) {
    const status = err instanceof MemoryError ? err.status : 400
    res.status(status).json({ error: { message: err.message, type: err.code ?? 'memory_error' } })
  }
})

memoryRouter.post('/sweep-expired', sensitiveActionLimiter, (req, res) => {
  const result = memoryEngine.sweepExpiredMemories(req.user.id, {
    organizationId: req.user.organization_id ?? null,
    includeGlobal: req.user.role === 'owner',
  })
  res.json(result)
})

memoryRouter.get('/:id', (req, res) => {
  const includeDeleted = req.query.include_deleted === '1' || req.query.include_deleted === 'true'
  const details = memoryEngine.getMemoryWithHistory(req.user.id, req.params.id, {
    organizationId: req.user.organization_id ?? null,
    includeDeleted,
  })
  if (!details) return res.status(404).json({ error: { message: 'Memoria no encontrada', type: 'invalid_request_error' } })
  res.json(details)
})

memoryRouter.patch('/:id', (req, res) => {
  const body = req.body ?? {}
  const existing = memoryEngine.getMemory(req.user.id, req.params.id, {
    organizationId: req.user.organization_id ?? null,
  })
  if (!existing) return res.status(404).json({ error: { message: 'Memoria no encontrada', type: 'invalid_request_error' } })

  const nextScope = typeof body.scope === 'string' ? body.scope.trim().toLowerCase() : null
  if ((existing.scope === 'global' || nextScope === 'global') && req.user.role !== 'owner') {
    return res.status(403).json({
      error: { message: 'Solo el propietario (owner) puede modificar memorias globales', type: 'forbidden' },
    })
  }

  try {
    const updated = memoryEngine.updateMemory({
      userId: req.user.id,
      organizationId: req.user.organization_id ?? null,
      memoryId: req.params.id,
      patch: body,
      actorType: 'user',
      actorId: String(req.user.id),
      reason: typeof body.reason === 'string' ? body.reason : null,
    })
    if (!updated) return res.status(404).json({ error: { message: 'Memoria no encontrada', type: 'invalid_request_error' } })
    res.json({ entry: updated })
  } catch (err) {
    const status = err instanceof MemoryError ? err.status : 400
    res.status(status).json({ error: { message: err.message, type: err.code ?? 'memory_error' } })
  }
})

memoryRouter.post('/:id/obsolete', (req, res) => {
  const body = req.body ?? {}
  const existing = memoryEngine.getMemory(req.user.id, req.params.id, {
    organizationId: req.user.organization_id ?? null,
  })
  if (!existing) return res.status(404).json({ error: { message: 'Memoria no encontrada', type: 'invalid_request_error' } })

  if (existing.scope === 'global' && req.user.role !== 'owner') {
    return res.status(403).json({
      error: { message: 'Solo el propietario (owner) puede marcar como obsoleta una memoria global', type: 'forbidden' },
    })
  }

  try {
    const updated = memoryEngine.markObsolete({
      userId: req.user.id,
      organizationId: req.user.organization_id ?? null,
      memoryId: req.params.id,
      supersededBy: body.superseded_by ?? null,
      actorType: 'user',
      actorId: String(req.user.id),
      reason: typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'Marcada como obsoleta por el usuario',
    })
    if (!updated) return res.status(404).json({ error: { message: 'Memoria no encontrada', type: 'invalid_request_error' } })
    res.json({ entry: updated })
  } catch (err) {
    const status = err instanceof MemoryError ? err.status : 400
    res.status(status).json({ error: { message: err.message, type: err.code ?? 'memory_error' } })
  }
})

memoryRouter.delete('/:id', sensitiveActionLimiter, (req, res) => {
  const existing = memoryEngine.getMemory(req.user.id, req.params.id, {
    organizationId: req.user.organization_id ?? null,
  })
  if (!existing) return res.status(404).json({ error: { message: 'Memoria no encontrada', type: 'invalid_request_error' } })

  if (existing.scope === 'global' && req.user.role !== 'owner') {
    return res.status(403).json({
      error: { message: 'Solo el propietario (owner) puede eliminar memorias globales', type: 'forbidden' },
    })
  }

  try {
    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
      ? req.body.reason.trim()
      : null
    const ok = memoryEngine.deleteMemory({
      userId: req.user.id,
      organizationId: req.user.organization_id ?? null,
      memoryId: req.params.id,
      actorType: 'user',
      actorId: String(req.user.id),
      reason,
    })
    if (!ok) return res.status(404).json({ error: { message: 'Memoria no encontrada', type: 'invalid_request_error' } })
    res.json({ ok: true, soft_deleted: true })
  } catch (err) {
    const status = err instanceof MemoryError ? err.status : 400
    res.status(status).json({ error: { message: err.message, type: err.code ?? 'memory_error' } })
  }
})
