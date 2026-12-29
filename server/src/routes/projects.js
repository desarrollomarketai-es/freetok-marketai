import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'
import { Router } from 'express'
import { db } from '../lib/db.js'
import { WORKSPACES_DIR } from '../config.js'
import { requireAuth, requireRole } from '../lib/auth.js'
import { getAgentForUser } from '../agents/registry.js'
import { validateWorkspaceRoot } from '../tools/workspace.js'
import {
  approveProjectPlan,
  cancelExecution,
  getExecutionDetails,
  pauseExecution,
  planProject,
  planTaskOnly,
  resolveTaskRoutingDecision,
  resumeExecution,
  serializeProject,
  serializeTask,
  startExecution,
  startProjectExecution,
} from '../agents/coordinator.js'

const requireMutateRole = (req, res, next) => (req.method === 'GET' ? next() : requireRole('owner', 'operator')(req, res, next))

export const projectsRouter = Router()
projectsRouter.use(requireAuth, requireMutateRole)

export const tasksRouter = Router()
tasksRouter.use(requireAuth, requireMutateRole)

export const executionsRouter = Router()
executionsRouter.use(requireAuth, requireMutateRole)

function canonicalWorkspacePath(workspacePath) {
  const candidate = resolve(workspacePath)
  let existing = candidate
  while (!existsSync(existing)) {
    const parent = dirname(existing)
    if (parent === existing) break
    existing = parent
  }
  const realExisting = existsSync(existing) ? realpathSync(existing) : existing
  return resolve(realExisting, relative(existing, candidate))
}

function isSameOrInside(parent, candidate) {
  const rel = relative(parent, candidate)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !rel.startsWith(sep))
}

function workspacePathsOverlap(left, right) {
  const a = canonicalWorkspacePath(left)
  const b = canonicalWorkspacePath(right)
  return isSameOrInside(a, b) || isSameOrInside(b, a)
}

function validateProjectWorkspaceIsolation(workspacePath, userId, projectId = null) {
  const candidate = canonicalWorkspacePath(workspacePath)
  const sharedRoot = canonicalWorkspacePath(WORKSPACES_DIR)
  const candidateContainsSharedRoot = isSameOrInside(candidate, sharedRoot)
  if (candidateContainsSharedRoot) {
    throw Object.assign(new Error('El workspace personalizado no puede ser la raíz compartida de proyectos.'), {
      code: 'workspace_project_isolation_required', status: 409,
    })
  }
  const rows = db.prepare('SELECT id, workspace_path FROM projects WHERE user_id <> ? AND (? IS NULL OR id <> ?)').all(userId, projectId, projectId)
  for (const row of rows) {
    const fallbackId = String(row.id).replace(/[^a-zA-Z0-9_-]/g, '_')
    const otherPath = row.workspace_path && String(row.workspace_path).trim()
      ? resolve(row.workspace_path)
      : resolve(sharedRoot, fallbackId)
    if (workspacePathsOverlap(candidate, otherPath)) {
      throw Object.assign(new Error('El workspace se superpone con el directorio asignado a otro proyecto.'), {
        code: 'workspace_project_isolation_required', status: 409,
      })
    }
  }
  return candidate
}

function ownedProject(projectId, userId) {
  return db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(projectId, userId) ?? null
}

function ownedTask(taskId, userId) {
  return db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(taskId, userId) ?? null
}

function departmentManagedProject(projectId) {
  return Boolean(
    db.prepare('SELECT 1 FROM department_director_projects WHERE project_id = ?').get(projectId) ||
    db.prepare('SELECT 1 FROM department_collaboration_projects WHERE project_id = ?').get(projectId)
  )
}

projectsRouter.use((req, res, next) => {
  if (req.method === 'GET') return next()
  const resourceId = req.path.split('/').filter(Boolean)[0]
  const project = resourceId ? ownedProject(resourceId, req.user.id) : null
  if (project && departmentManagedProject(project.id)) {
    return res.status(409).json({ error: { message: 'Los planes departamentales se administran desde la oficina de su director. La aprobación y ejecución siguen bloqueadas hasta completar sus controles de alcance.', type: 'department_project_workflow_pending' } })
  }
  return next()
})

tasksRouter.use((req, res, next) => {
  if (req.method === 'GET') return next()
  const resourceId = req.path.split('/').filter(Boolean)[0]
  const task = resourceId ? ownedTask(resourceId, req.user.id) : null
  if (task && departmentManagedProject(task.project_id)) {
    return res.status(409).json({ error: { message: 'Las tareas de un plan departamental no pueden modificarse desde las rutas generales.', type: 'department_project_workflow_pending' } })
  }
  return next()
})

executionsRouter.use((req, res, next) => {
  if (req.method === 'GET') return next()
  const resourceId = req.path.split('/').filter(Boolean)[0]
  const execution = resourceId ? db.prepare('SELECT project_id FROM executions WHERE id = ? AND user_id = ?').get(resourceId, req.user.id) : null
  if (execution && departmentManagedProject(execution.project_id)) {
    return res.status(409).json({ error: { message: 'La ejecución departamental está bloqueada hasta completar la validación de alcance y autorización.', type: 'department_project_workflow_pending' } })
  }
  return next()
})

function safeJson(raw, fallback = null) {
  if (!raw) return fallback
  try { return JSON.parse(raw) } catch { return fallback }
}

function filterValidProjectDeps(projectId, rawDeps, excludeTaskId = null) {
  if (!Array.isArray(rawDeps) || !rawDeps.length) return []
  const validRows = db.prepare('SELECT id FROM tasks WHERE project_id = ? AND parent_task_id IS NULL').all(projectId)
  const validIds = new Set(validRows.map((r) => r.id))
  if (excludeTaskId) validIds.delete(excludeTaskId)
  return [...new Set(rawDeps.map(String).filter((id) => validIds.has(id)))]
}

function isPlanApprovalBlocked(project) {
  return project.plan_status === 'draft' || (project.mode === 'auto' && project.plan_status !== 'approved')
}

function parseWorkspacePolicy(raw, fallback = { approval_mode: 'balanced' }) {
  if (!raw || typeof raw !== 'object') return fallback
  return {
    approval_mode: raw.approval_mode === 'strict' ? 'strict' : 'balanced',
  }
}

// --- PROJECTS ---

projectsRouter.get('/', (req, res) => {
  const rows = db.prepare(`
    SELECT p.*,
           (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.parent_task_id IS NULL) AS task_count,
           (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.parent_task_id IS NULL AND t.status = 'completed') AS completed_tasks,
           (SELECT COUNT(*) FROM executions e WHERE e.project_id = p.id) AS execution_count,
           (SELECT COUNT(*) FROM artifacts a WHERE a.project_id = p.id) AS artifact_count
    FROM projects p
    WHERE p.user_id = ?
    ORDER BY p.updated_at DESC
    LIMIT 100
  `).all(req.user.id)
  res.json({ projects: rows.map(serializeProject) })
})

projectsRouter.post('/', async (req, res) => {
  const body = req.body ?? {}
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const objective = typeof body.objective === 'string' ? body.objective.trim() : ''
  if (!name || !objective) {
    return res.status(400).json({ error: { message: 'Se requiere "name" y "objective"', type: 'invalid_request_error' } })
  }
  const id = randomUUID()
  const now = Date.now()
  const mode = body.mode === 'manual'
    ? 'manual'
    : (body.mode === 'auto' || body.auto_plan === true ? 'auto' : 'manual')
  const contextText = typeof body.context_text === 'string' && body.context_text.trim() ? body.context_text.trim() : null
  const defaultModel = typeof body.default_model === 'string' && body.default_model.trim() ? body.default_model.trim() : null
  const defaultProfile = typeof body.default_profile === 'string' && body.default_profile.trim() ? body.default_profile.trim() : null

  let workspacePath = null
  if (typeof body.workspace_path === 'string' && body.workspace_path.trim()) {
    try {
      workspacePath = validateProjectWorkspaceIsolation(validateWorkspaceRoot(body.workspace_path), req.user.id)
    } catch (err) {
      return res.status(err.status || 403).json({ error: { message: err.message, type: err.code ?? 'invalid_workspace_path' } })
    }
  }
  const workspacePolicy = parseWorkspacePolicy(body.workspace_policy)

  db.prepare(`
    INSERT INTO projects (
      id, organization_id, user_id, name, objective, context_text, mode, plan_status, status,
      default_model, default_profile, workspace_path, workspace_policy_json, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, 'none', 'active', ?, ?, ?, ?, ?, ?)
  `).run(
    id, req.user.organization_id || 'marketai', req.user.id, name.slice(0, 120), objective, contextText, mode,
    defaultModel, defaultProfile, workspacePath, JSON.stringify(workspacePolicy), now, now,
  )

  const created = ownedProject(id, req.user.id)

  if (body.auto_plan === true && mode === 'auto') {
    try {
      const planned = await planProject({ userId: req.user.id, project: created })
      return res.status(201).json(planned)
    } catch (err) {
      return res.status(201).json({
        project: serializeProject(ownedProject(id, req.user.id)),
        tasks: [],
        plan: null,
        execution: null,
        plan_error: err.message,
      })
    }
  }

  res.status(201).json({ project: serializeProject(created) })
})

projectsRouter.get('/:id', (req, res) => {
  const project = ownedProject(req.params.id, req.user.id)
  if (!project) return res.status(404).json({ error: { message: 'Proyecto no encontrado', type: 'invalid_request_error' } })

  const tasks = db.prepare(`
    SELECT * FROM tasks WHERE project_id = ? ORDER BY COALESCE(parent_task_id, id), seq, created_at
  `).all(project.id).map(serializeTask)

  const executions = db.prepare(`
    SELECT * FROM executions WHERE project_id = ? ORDER BY created_at DESC LIMIT 50
  `).all(project.id).map((e) => ({
    ...e,
    plan: safeJson(e.plan_json, null),
  }))

  const artifacts = db.prepare(`
    SELECT * FROM artifacts WHERE project_id = ? ORDER BY created_at DESC LIMIT 100
  `).all(project.id).map((a) => ({
    ...a,
    metadata: safeJson(a.metadata_json, null),
  }))

  res.json({ project: serializeProject(project), tasks, executions, artifacts })
})

projectsRouter.patch('/:id', (req, res) => {
  const project = ownedProject(req.params.id, req.user.id)
  if (!project) return res.status(404).json({ error: { message: 'Proyecto no encontrado', type: 'invalid_request_error' } })
  const body = req.body ?? {}

  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 120) : project.name
  const objective = typeof body.objective === 'string' && body.objective.trim() ? body.objective.trim() : project.objective
  const contextText = body.context_text !== undefined ? (body.context_text || null) : project.context_text
  const defaultModel = body.default_model !== undefined ? (body.default_model || null) : project.default_model
  const defaultProfile = body.default_profile !== undefined ? (body.default_profile || null) : project.default_profile
  const mode = ['auto', 'manual'].includes(body.mode) ? body.mode : project.mode
  const planSummary = body.plan_summary !== undefined ? (body.plan_summary || null) : project.plan_summary
  const planScope = body.plan_scope !== undefined ? (body.plan_scope || null) : project.plan_scope
  const status = ['active', 'running', 'paused', 'completed', 'failed', 'archived'].includes(body.status) ? body.status : project.status

  let workspacePath = project.workspace_path
  if (body.workspace_path !== undefined) {
    if (!body.workspace_path) {
      workspacePath = null
    } else {
      try {
        workspacePath = validateProjectWorkspaceIsolation(validateWorkspaceRoot(body.workspace_path), req.user.id, project.id)
      } catch (err) {
        return res.status(err.status || 403).json({ error: { message: err.message, type: err.code ?? 'invalid_workspace_path' } })
      }
    }
  }
  const existingPolicy = safeJson(project.workspace_policy_json, { approval_mode: 'balanced' })
  const workspacePolicy = body.workspace_policy !== undefined
    ? parseWorkspacePolicy(body.workspace_policy, existingPolicy)
    : existingPolicy

  db.prepare(`
    UPDATE projects
    SET name = ?, objective = ?, context_text = ?, mode = ?, plan_summary = ?, plan_scope = ?,
        default_model = ?, default_profile = ?, workspace_path = ?, workspace_policy_json = ?, status = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `).run(
    name, objective, contextText, mode, planSummary, planScope,
    defaultModel, defaultProfile, workspacePath, JSON.stringify(workspacePolicy), status, Date.now(), project.id, req.user.id,
  )

  res.json({ project: serializeProject(ownedProject(project.id, req.user.id)) })
})

projectsRouter.delete('/:id', (req, res) => {
  const project = ownedProject(req.params.id, req.user.id)
  if (!project) return res.status(404).json({ error: { message: 'Proyecto no encontrado', type: 'invalid_request_error' } })
  db.prepare('DELETE FROM projects WHERE id = ? AND user_id = ?').run(project.id, req.user.id)
  res.json({ ok: true })
})

projectsRouter.post('/:id/plan', async (req, res) => {
  const project = ownedProject(req.params.id, req.user.id)
  if (!project) return res.status(404).json({ error: { message: 'Proyecto no encontrado', type: 'invalid_request_error' } })

  try {
    const out = await planProject({
      userId: req.user.id,
      project,
      model: typeof req.body?.model === 'string' && req.body.model.trim() ? req.body.model.trim() : null,
      profile: typeof req.body?.profile === 'string' && req.body.profile.trim() ? req.body.profile.trim() : null,
    })
    res.json(out)
  } catch (err) {
    res.status(err?.status && err.status >= 400 ? err.status : 502).json({
      error: { message: err.message, type: err.code ?? 'planning_failed', attempts: err.attempts ?? [] },
    })
  }
})

projectsRouter.post('/:id/approve', (req, res) => {
  try {
    const out = approveProjectPlan({ userId: req.user.id, projectId: req.params.id })
    if (!out) return res.status(404).json({ error: { message: 'Proyecto no encontrado', type: 'invalid_request_error' } })
    res.json(out)
  } catch (err) {
    res.status(err?.status && err.status >= 400 ? err.status : 400).json({
      error: { message: err.message, type: err.code ?? 'approval_failed' },
    })
  }
})

projectsRouter.post('/:id/run', (req, res) => {
  const project = ownedProject(req.params.id, req.user.id)
  if (!project) return res.status(404).json({ error: { message: 'Proyecto no encontrado', type: 'invalid_request_error' } })

  try {
    const taskIds = Array.isArray(req.body?.task_ids) ? req.body.task_ids : null
    const retryFailed = Boolean(req.body?.retry_failed)
    const { execution } = startProjectExecution({
      userId: req.user.id,
      project,
      taskIds,
      retryFailed,
    })
    res.status(201).json({ execution })
  } catch (err) {
    res.status(err?.status && err.status >= 400 ? err.status : 400).json({
      error: { message: err.message, type: err.code ?? 'execution_start_failed' },
    })
  }
})

projectsRouter.post('/:id/resume', (req, res) => {
  const project = ownedProject(req.params.id, req.user.id)
  if (!project) return res.status(404).json({ error: { message: 'Proyecto no encontrado', type: 'invalid_request_error' } })

  try {
    const latest = db.prepare(`
      SELECT id FROM executions WHERE project_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1
    `).get(project.id, req.user.id)
    const { execution } = startProjectExecution({
      userId: req.user.id,
      project,
      retryFailed: true,
      resumeFromExecutionId: latest?.id ?? null,
    })
    res.status(201).json({ execution })
  } catch (err) {
    res.status(err?.status && err.status >= 400 ? err.status : 400).json({
      error: { message: err.message, type: err.code ?? 'resume_failed' },
    })
  }
})

projectsRouter.post('/:id/tasks', (req, res) => {
  const project = ownedProject(req.params.id, req.user.id)
  if (!project) return res.status(404).json({ error: { message: 'Proyecto no encontrado', type: 'invalid_request_error' } })

  const body = req.body ?? {}
  const title = typeof body.title === 'string' ? body.title.trim() : ''
  const description = typeof body.description === 'string' ? body.description.trim() : ''
  if (!title || !description) {
    return res.status(400).json({ error: { message: 'Se requiere "title" y "description"', type: 'invalid_request_error' } })
  }

  let assignedAgentId = typeof body.assigned_agent_id === 'string' && body.assigned_agent_id.trim()
    ? body.assigned_agent_id.trim()
    : 'coordinator'
  const agent = getAgentForUser(assignedAgentId, req.user.id)
  if (!agent) {
    return res.status(400).json({ error: { message: `Agente "${assignedAgentId}" no encontrado`, type: 'invalid_request_error' } })
  }

  const priority = ['low', 'normal', 'high', 'critical'].includes(body.priority) ? body.priority : 'normal'
  const maxRetries = Number.isFinite(Number(body.max_retries))
    ? Math.max(0, Math.min(5, Math.round(Number(body.max_retries))))
    : 2
  const routeProfile = typeof body.route_profile === 'string' && body.route_profile.trim() ? body.route_profile.trim() : null
  const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : null
  const dependsOn = filterValidProjectDeps(project.id, body.depends_on)
  const decision = resolveTaskRoutingDecision({
    userId: req.user.id,
    agent,
    overrideProfile: routeProfile ?? project.default_profile ?? null,
    overrideModel: model ?? project.default_model ?? null,
    promptText: `${project.objective}\n${title}\n${description}`,
  })

  const id = randomUUID()
  const now = Date.now()
  const seqRow = db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM tasks WHERE project_id = ? AND parent_task_id IS NULL').get(project.id)
  const initialStatus = project.plan_status === 'draft' || project.plan_status === 'approved' ? 'planned' : 'pending'

  db.prepare(`
    INSERT INTO tasks (
      id, project_id, user_id, parent_task_id, seq, title, description,
      assigned_agent_id, depends_on_json, priority, status, route_profile, model, max_retries,
      routing_decision_json, created_at, updated_at
    )
    VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    project.id,
    req.user.id,
    (seqRow?.m ?? 0) + 1,
    title.slice(0, 140),
    description,
    assignedAgentId,
    JSON.stringify(dependsOn),
    priority,
    initialStatus,
    routeProfile,
    model,
    maxRetries,
    JSON.stringify(decision),
    now,
    now,
  )
  db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, project.id)

  res.status(201).json({ task: serializeTask(ownedTask(id, req.user.id)) })
})

// --- TASKS ---

tasksRouter.patch('/:id', (req, res) => {
  const task = ownedTask(req.params.id, req.user.id)
  if (!task) return res.status(404).json({ error: { message: 'Tarea no encontrada', type: 'invalid_request_error' } })
  const project = ownedProject(task.project_id, req.user.id)
  const body = req.body ?? {}

  const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 140) : task.title
  const description = typeof body.description === 'string' && body.description.trim() ? body.description.trim() : task.description
  let assignedAgentId = task.assigned_agent_id
  if (typeof body.assigned_agent_id === 'string' && body.assigned_agent_id.trim()) {
    const ag = getAgentForUser(body.assigned_agent_id.trim(), req.user.id)
    if (!ag) return res.status(400).json({ error: { message: 'Agente inválido', type: 'invalid_request_error' } })
    assignedAgentId = ag.id
  }
  const priority = ['low', 'normal', 'high', 'critical'].includes(body.priority) ? body.priority : task.priority
  const routeProfile = body.route_profile !== undefined ? (body.route_profile || null) : task.route_profile
  const model = body.model !== undefined ? (body.model || null) : task.model
  const maxRetries = body.max_retries !== undefined && Number.isFinite(Number(body.max_retries))
    ? Math.max(0, Math.min(5, Math.round(Number(body.max_retries))))
    : task.max_retries
  const dependsOn = body.depends_on !== undefined
    ? filterValidProjectDeps(task.project_id, body.depends_on, task.id)
    : safeJson(task.depends_on_json, [])

  const agent = getAgentForUser(assignedAgentId || 'analyst', req.user.id)
  const decision = resolveTaskRoutingDecision({
    userId: req.user.id,
    agent,
    overrideProfile: routeProfile ?? project?.default_profile ?? null,
    overrideModel: model ?? project?.default_model ?? null,
    promptText: `${project?.objective ?? ''}\n${title}\n${description}`,
  })

  db.prepare(`
    UPDATE tasks
    SET title = ?, description = ?, assigned_agent_id = ?, depends_on_json = ?, priority = ?,
        route_profile = ?, model = ?, max_retries = ?, routing_decision_json = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `).run(
    title, description, assignedAgentId, JSON.stringify(dependsOn), priority,
    routeProfile, model, maxRetries, JSON.stringify(decision), Date.now(), task.id, req.user.id,
  )

  res.json({ task: serializeTask(ownedTask(task.id, req.user.id)) })
})

tasksRouter.delete('/:id', (req, res) => {
  const task = ownedTask(req.params.id, req.user.id)
  if (!task) return res.status(404).json({ error: { message: 'Tarea no encontrada', type: 'invalid_request_error' } })

  // Remove deleted task id from depends_on of sibling tasks
  const siblings = db.prepare('SELECT id, depends_on_json FROM tasks WHERE project_id = ? AND id <> ?').all(task.project_id, task.id)
  const upd = db.prepare('UPDATE tasks SET depends_on_json = ? WHERE id = ?')
  for (const sib of siblings) {
    const deps = safeJson(sib.depends_on_json, [])
    if (deps.includes(task.id)) {
      upd.run(JSON.stringify(deps.filter((d) => d !== task.id)), sib.id)
    }
  }

  db.prepare('DELETE FROM tasks WHERE id = ? AND user_id = ?').run(task.id, req.user.id)
  res.json({ ok: true })
})

tasksRouter.post('/:id/plan', async (req, res) => {
  const task = ownedTask(req.params.id, req.user.id)
  if (!task) return res.status(404).json({ error: { message: 'Tarea no encontrada', type: 'invalid_request_error' } })
  const project = ownedProject(task.project_id, req.user.id)
  if (!project) return res.status(404).json({ error: { message: 'Proyecto no encontrado', type: 'invalid_request_error' } })

  try {
    const out = await planTaskOnly({
      userId: req.user.id,
      project,
      task,
      model: typeof req.body?.model === 'string' ? req.body.model : undefined,
      profile: typeof req.body?.profile === 'string' ? req.body.profile : undefined,
    })
    res.json({
      task: serializeTask(ownedTask(task.id, req.user.id)),
      ...out,
    })
  } catch (err) {
    res.status(err?.status && err.status >= 400 ? err.status : 502).json({
      error: { message: err.message, type: err.code ?? 'planning_failed', attempts: err.attempts ?? [] },
    })
  }
})

tasksRouter.post('/:id/run', (req, res) => {
  const task = ownedTask(req.params.id, req.user.id)
  if (!task) return res.status(404).json({ error: { message: 'Tarea no encontrada', type: 'invalid_request_error' } })
  const project = ownedProject(task.project_id, req.user.id)
  if (!project) return res.status(404).json({ error: { message: 'Proyecto no encontrado', type: 'invalid_request_error' } })

  if (isPlanApprovalBlocked(project)) {
    return res.status(409).json({
      error: { message: 'El plan del proyecto debe ser aprobado antes de ejecutar tareas', type: 'plan_not_approved' },
    })
  }

  const running = db.prepare(`
    SELECT id FROM executions WHERE task_id = ? AND status IN ('queued','planning','running','consolidating')
  `).get(task.id)
  if (running) {
    return res.status(409).json({
      error: { message: 'Esta tarea ya tiene una ejecución en curso', type: 'conflict', execution_id: running.id },
    })
  }

  const mode = req.body?.mode === 'direct'
    ? 'direct'
    : (req.body?.mode === 'orchestrated'
        ? 'orchestrated'
        : (task.assigned_agent_id && task.assigned_agent_id !== 'coordinator' ? 'direct' : 'orchestrated'))

  const { execution } = startExecution({
    userId: req.user.id,
    project,
    task,
    mode,
    model: typeof req.body?.model === 'string' && req.body.model.trim() ? req.body.model.trim() : null,
    profile: typeof req.body?.profile === 'string' && req.body.profile.trim() ? req.body.profile.trim() : null,
    reusePlan: Boolean(req.body?.reuse_plan ?? true),
  })

  res.status(201).json({ execution })
})

// --- EXECUTIONS ---

executionsRouter.get('/', (req, res) => {
  const projectId = typeof req.query.project_id === 'string' ? req.query.project_id : null
  const rows = projectId
    ? db.prepare('SELECT * FROM executions WHERE user_id = ? AND project_id = ? ORDER BY created_at DESC LIMIT 50').all(req.user.id, projectId)
    : db.prepare('SELECT * FROM executions WHERE user_id = ? ORDER BY created_at DESC LIMIT 50').all(req.user.id)
  res.json({
    executions: rows.map((e) => ({ ...e, plan: safeJson(e.plan_json, null) })),
  })
})

executionsRouter.get('/:id', (req, res) => {
  const exec = getExecutionDetails(req.params.id, req.user.id)
  if (!exec) return res.status(404).json({ error: { message: 'Ejecución no encontrada', type: 'invalid_request_error' } })
  res.json({ execution: exec })
})

executionsRouter.post('/:id/pause', async (req, res) => {
  const exec = await pauseExecution(req.params.id, req.user.id)
  if (!exec) return res.status(404).json({ error: { message: 'Ejecución no encontrada', type: 'invalid_request_error' } })
  res.json({ execution: exec })
})

executionsRouter.post('/:id/resume', (req, res) => {
  try {
    const out = resumeExecution(req.params.id, req.user.id)
    if (!out) return res.status(404).json({ error: { message: 'Ejecución no encontrada', type: 'invalid_request_error' } })
    res.status(201).json({ execution: out.execution })
  } catch (err) {
    res.status(err?.status && err.status >= 400 ? err.status : 400).json({
      error: { message: err.message, type: err.code ?? 'resume_failed' },
    })
  }
})

executionsRouter.post('/:id/cancel', (req, res) => {
  const exec = cancelExecution(req.params.id, req.user.id)
  if (!exec) return res.status(404).json({ error: { message: 'Ejecución no encontrada', type: 'invalid_request_error' } })
  res.json({ execution: exec })
})
