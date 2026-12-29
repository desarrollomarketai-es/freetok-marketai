import { resolve } from 'node:path'
import { Router } from 'express'
import { requireAuth, requireRole } from '../lib/auth.js'
import { db } from '../lib/db.js'
import { toolsExecuteLimiter } from '../lib/rateLimit.js'
import { getAgentForUser } from '../agents/registry.js'
import { getExecutionLineageIds } from '../agents/coordinator.js'
import {
  ApprovalRequiredError,
  executeToolWithAudit,
  serializeToolExecution,
  TOOL_CATALOG,
} from '../tools/registry.js'
import { getAllowedWorkspaceRoots, resolveProjectWorkspace, WorkspaceSecurityError } from '../tools/workspace.js'

export const toolsRouter = Router()
toolsRouter.use(requireAuth)
toolsRouter.use((req, res, next) => (req.method === 'GET' ? next() : requireRole('owner', 'operator')(req, res, next)))

toolsRouter.get('/catalog', (req, res) => {
  res.json({
    tools: TOOL_CATALOG,
    allowed_roots: getAllowedWorkspaceRoots(),
  })
})

toolsRouter.get('/executions', (req, res) => {
  const projectId = typeof req.query.project_id === 'string' && req.query.project_id.trim() ? req.query.project_id.trim() : null
  const executionId = typeof req.query.execution_id === 'string' && req.query.execution_id.trim() ? req.query.execution_id.trim() : null
  const status = typeof req.query.status === 'string' && req.query.status.trim() ? req.query.status.trim() : null

  const clauses = ['user_id = ?']
  const params = [req.user.id]
  if (projectId) { clauses.push('project_id = ?'); params.push(projectId) }
  if (executionId) {
    if (req.query.include_lineage !== '0') {
      const ownsExec = db.prepare('SELECT id FROM executions WHERE id = ? AND user_id = ?').get(executionId, req.user.id)
      const ids = ownsExec ? getExecutionLineageIds(executionId) : [executionId]
      clauses.push(`execution_id IN (${ids.map(() => '?').join(',')})`)
      params.push(...ids)
    } else {
      clauses.push('execution_id = ?')
      params.push(executionId)
    }
  }
  if (status) { clauses.push('status = ?'); params.push(status) }

  const rows = db.prepare(`
    SELECT * FROM tool_executions
    WHERE ${clauses.join(' AND ')}
    ORDER BY created_at DESC
    LIMIT 100
  `).all(...params)

  res.json({ executions: rows.map(serializeToolExecution) })
})

toolsRouter.post('/execute', toolsExecuteLimiter, async (req, res) => {
  const body = req.body ?? {}
  const toolName = typeof body.tool_name === 'string' ? body.tool_name.trim() : ''
  if (!toolName) {
    return res.status(400).json({ error: { message: 'Se requiere "tool_name"', type: 'invalid_request_error' } })
  }

  let project = null
  if (typeof body.project_id === 'string' && body.project_id.trim()) {
    project = db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(body.project_id.trim(), req.user.id) ?? null
    if (!project) {
      return res.status(404).json({ error: { message: 'Proyecto no encontrado', type: 'invalid_request_error' } })
    }
  }

  const workspacePath = typeof body.workspace_path === 'string' && body.workspace_path.trim()
    ? body.workspace_path.trim()
    : null

  // A caller-supplied workspace must be resolved through an owned project.
  // Otherwise any authenticated operator could target another user's directory
  // under the shared WORKSPACES_DIR by guessing its path.
  if (workspacePath && !project) {
    return res.status(400).json({
      error: {
        message: 'Para seleccionar un workspace explícito se requiere project_id y propiedad del proyecto',
        type: 'workspace_project_required',
      },
    })
  }

  if (workspacePath && project) {
    const projectWorkspace = resolveProjectWorkspace(project)
    if (resolve(workspacePath) !== resolve(projectWorkspace)) {
      return res.status(409).json({
        error: {
          message: 'El workspace solicitado no coincide con el workspace asignado al proyecto.',
          type: 'workspace_project_path_mismatch',
        },
      })
    }
  }

  let agent = null
  if (typeof body.agent_id === 'string' && body.agent_id.trim()) {
    agent = getAgentForUser(body.agent_id.trim(), req.user.id)
    if (!agent) {
      return res.status(404).json({ error: { message: 'Agente no encontrado', type: 'invalid_request_error' } })
    }
  }

  try {
    const resolvedWorkspace = workspacePath
      ? resolveProjectWorkspace({ id: project?.id ?? 'direct', workspace_path: workspacePath })
      : resolveProjectWorkspace(project ?? { id: `user_${req.user.id}` })

    const result = await executeToolWithAudit({
      userId: req.user.id,
      project,
      agent,
      workspacePath: resolvedWorkspace,
      toolName,
      args: body.args && typeof body.args === 'object' ? body.args : {},
      approvedApprovalId: typeof body.approval_id === 'string' ? body.approval_id : null,
    })

    res.json({
      pending_approval: false,
      result,
      workspace_path: resolvedWorkspace,
    })
  } catch (err) {
    if (err instanceof ApprovalRequiredError) {
      return res.status(202).json({
        pending_approval: true,
        approval: err.approval,
        tool_execution: err.toolExecution,
        message: err.message,
      })
    }
    if (err instanceof WorkspaceSecurityError) {
      return res.status(err.status || 403).json({
        error: { message: err.message, type: err.code ?? 'workspace_security_error' },
      })
    }
    return res.status(500).json({ error: { message: err.message, type: 'tool_execution_error' } })
  }
})
