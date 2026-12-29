import { Router } from 'express'
import { requireAuth, requireRole } from '../lib/auth.js'
import { db } from '../lib/db.js'
import { sensitiveActionLimiter } from '../lib/rateLimit.js'
import { handleApprovalDecision } from '../agents/coordinator.js'
import { serializeApproval, serializeToolExecution } from '../tools/registry.js'

export const approvalsRouter = Router()
approvalsRouter.use(requireAuth)
approvalsRouter.use((req, res, next) => (req.method === 'GET' ? next() : requireRole('owner', 'operator')(req, res, next)))

approvalsRouter.get('/', (req, res) => {
  const status = typeof req.query.status === 'string' && req.query.status.trim() ? req.query.status.trim() : null
  const projectId = typeof req.query.project_id === 'string' && req.query.project_id.trim() ? req.query.project_id.trim() : null

  const clauses = ['user_id = ?']
  const params = [req.user.id]
  if (status) { clauses.push('status = ?'); params.push(status) }
  if (projectId) { clauses.push('project_id = ?'); params.push(projectId) }

  const rows = db.prepare(`
    SELECT * FROM approvals
    WHERE ${clauses.join(' AND ')}
    ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC
    LIMIT 100
  `).all(...params)

  res.json({ approvals: rows.map(serializeApproval) })
})

approvalsRouter.get('/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM approvals WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id)
  if (!row) return res.status(404).json({ error: { message: 'Aprobación no encontrada', type: 'invalid_request_error' } })

  const toolExec = row.tool_execution_id
    ? db.prepare('SELECT * FROM tool_executions WHERE id = ? AND user_id = ?').get(row.tool_execution_id, req.user.id)
    : null

  res.json({
    approval: serializeApproval(row),
    tool_execution: serializeToolExecution(toolExec),
  })
})

approvalsRouter.post('/:id/decide', sensitiveActionLimiter, async (req, res) => {
  const body = req.body ?? {}
  const rawDecision = String(body.decision ?? '').trim().toLowerCase()
  if (!['approve', 'approved', 'reject', 'rejected'].includes(rawDecision)) {
    return res.status(400).json({
      error: { message: 'Se requiere "decision" con valor "approved" o "rejected"', type: 'invalid_request_error' },
    })
  }

  const existingApproval = db.prepare('SELECT * FROM approvals WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id)
  if (!existingApproval) {
    return res.status(404).json({ error: { message: 'Aprobación no encontrada', type: 'invalid_request_error' } })
  }

  if (existingApproval.tool_name === 'memory_save') {
    let payload = {}
    try {
      payload = JSON.parse(existingApproval.payload_json || '{}')
    } catch {
      payload = {}
    }
    const params = payload?.args && typeof payload.args === 'object' ? payload.args : payload
    const scope = String(params?.scope || 'global').trim().toLowerCase()
    if (scope === 'global' && req.user.role !== 'owner') {
      return res.status(403).json({
        error: { message: 'Solo el propietario (owner) puede decidir sobre el guardado de memorias globales', type: 'forbidden' },
      })
    }
  }

  try {
    const out = await handleApprovalDecision({
      userId: req.user.id,
      approvalId: req.params.id,
      decision: rawDecision,
      note: typeof body.note === 'string' ? body.note : null,
      autoResume: body.auto_resume !== false,
    })
    if (!out) {
      return res.status(404).json({ error: { message: 'Aprobación no encontrada', type: 'invalid_request_error' } })
    }
    res.json({
      approval: out.approval,
      tool_execution: out.tool_execution,
      execution: out.execution,
      resumed_execution: out.resumed_execution,
    })
  } catch (err) {
    const status = err?.status && err.status >= 400 ? err.status : 400
    res.status(status).json({ error: { message: err.message, type: err.code ?? 'approval_decision_error' } })
  }
})
