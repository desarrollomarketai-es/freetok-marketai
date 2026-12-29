import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { db } from '../lib/db.js'
import { requireAuth, requireRole } from '../lib/auth.js'
import { getAgentForUser } from '../agents/registry.js'
import { runAgentTurn } from '../agents/runner.js'
import { getExecutionDetails, planProject, serializeProject, serializeTask } from '../agents/coordinator.js'

export const executiveRouter = Router()
executiveRouter.use(requireAuth, requireRole('owner', 'operator'))

function organizationContext(organizationId) {
  const organization = db.prepare(
    "SELECT id, name FROM organizations WHERE id = ? AND status = 'active'",
  ).get(organizationId)
  if (!organization) {
    const error = new Error('Organización no encontrada o deshabilitada')
    error.status = 404
    error.code = 'organization_not_found'
    throw error
  }

  const departments = db.prepare(`
    SELECT d.id, d.code, d.name, d.description, d.parent_department_id, parent.name AS parent_name,
           da.id AS assignment_id, da.assignment_title, da.is_department_head,
           da.enabled AS assignment_enabled, da.reports_to_assignment_id,
           manager.assignment_title AS reports_to_title,
           a.id AS agent_id, a.name AS agent_name, a.role AS agent_role, a.enabled AS agent_enabled
    FROM departments d
    LEFT JOIN departments parent
      ON parent.id = d.parent_department_id AND parent.organization_id = d.organization_id
    LEFT JOIN department_agent_assignments da
      ON da.department_id = d.id AND da.organization_id = d.organization_id AND da.enabled = 1
    LEFT JOIN department_agent_assignments manager
      ON manager.id = da.reports_to_assignment_id AND manager.organization_id = da.organization_id
    LEFT JOIN agents a
      ON a.id = da.agent_id AND a.user_id IS NULL AND a.source = 'builtin' AND a.enabled = 1
    WHERE d.organization_id = ? AND d.status = 'active'
    ORDER BY d.code, da.is_department_head DESC, a.name
  `).all(organizationId)

  const director = departments.some((d) =>
    d.code === 'direccion-general' &&
    d.agent_id === 'general_director_operativo' &&
    d.is_department_head === 1,
  )
  if (!director) {
    const error = new Error('La organización todavía no tiene una Directora General Operativa asignada y habilitada. Inicializá o corregí el organigrama.')
    error.status = 409
    error.code = 'executive_director_not_assigned'
    throw error
  }

  const grouped = new Map()
  for (const row of departments) {
    if (!grouped.has(row.id)) grouped.set(row.id, { ...row, assignments: [] })
    if (row.assignment_id && row.agent_id) {
      grouped.get(row.id).assignments.push({
        title: row.assignment_title,
        agent_id: row.agent_id,
        agent_name: row.agent_name,
        role: row.agent_role,
        is_department_head: Boolean(row.is_department_head),
        reports_to: row.reports_to_title ?? null,
      })
    }
  }

  const lines = [
    'CONTEXTO ORGANIZATIVO VIGENTE (datos consultados en la base de datos; no modificar ni inferir asignaciones):',
    `Organización: ${organization.name} (id interno: ${organization.id})`,
  ]
  for (const department of grouped.values()) {
    lines.push(`Departamento: ${department.name}. Responsable superior: ${department.parent_name ?? 'Dirección directa'}.`)
    if (department.description) lines.push(`Misión: ${department.description}`)
    for (const assignment of department.assignments) {
      lines.push(`- ${assignment.title}: ${assignment.agent_name} [${assignment.agent_id}] — ${assignment.role}; ${assignment.is_department_head ? 'responsable departamental' : 'especialista'}; reporta a: ${assignment.reports_to ?? department.parent_name ?? 'Dirección General'}.`)
    }
  }
  lines.push('Investigación e Innovación debe reportar directamente a Dirección General Operativa.')
  lines.push('Solo podés proponer delegaciones a agentes que figuren en este organigrama; la ejecución requiere validación y autorización del servidor.')
  return lines.join('\n')
}

function ownedConversation(id, userId) {
  return db.prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?').get(id, userId) ?? null
}

executiveRouter.post('/chat', async (req, res) => {
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : ''
  if (!message || message.length > 12000) {
    return res.status(400).json({ error: { message: 'El mensaje es obligatorio y no puede superar 12.000 caracteres', type: 'invalid_message' } })
  }

  const organizationId = String(req.user.organization_id || 'marketai')
  let context
  try {
    context = organizationContext(organizationId)
  } catch (error) {
    return res.status(error.status || 500).json({
      error: { message: error.message || 'No se pudo cargar el contexto organizativo', type: error.code || 'organization_context_failed' },
    })
  }

  const director = getAgentForUser('general_director_operativo', req.user.id)
  if (!director?.enabled) {
    return res.status(503).json({ error: { message: 'La Directora General Operativa no está disponible', type: 'executive_agent_unavailable' } })
  }

  let conversation = null
  const conversationId = typeof req.body?.conversation_id === 'string' ? req.body.conversation_id : null
  if (conversationId) {
    conversation = ownedConversation(conversationId, req.user.id)
    if (!conversation) return res.status(404).json({ error: { message: 'Conversación ejecutiva no encontrada', type: 'conversation_not_found' } })
  } else {
    const id = randomUUID()
    const now = Date.now()
    db.prepare(`
      INSERT INTO conversations (id, user_id, title, model, system_prompt, route_profile, max_tokens, created_at, updated_at)
      VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)
    `).run(id, req.user.id, message.slice(0, 60), director.preferred_model, director.route_profile, director.max_tokens, now, now)
    conversation = ownedConversation(id, req.user.id)
  }

  const history = db.prepare(`
    SELECT role, content FROM messages
    WHERE conversation_id = ? AND role IN ('user', 'assistant')
    ORDER BY id DESC LIMIT 24
  `).all(conversation.id).reverse()

  const messages = [
    { role: 'system', content: director.system_prompt },
    { role: 'system', content: context },
    ...history,
    { role: 'user', content: message },
  ]

  try {
    const result = await runAgentTurn({
      userId: req.user.id,
      agent: director,
      messages,
      model: director.preferred_model,
      profile: director.route_profile,
      maxTokens: director.max_tokens,
      temperature: director.temperature,
      maxRetries: director.max_retries,
    })

    const now = Date.now()
    db.exec('BEGIN')
    try {
      const insert = db.prepare(`
        INSERT INTO messages (conversation_id, role, content, reasoning, provider_id, model_id, metadata_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      insert.run(conversation.id, 'user', message, null, null, null, null, now)
      insert.run(conversation.id, 'assistant', result.content, result.reasoning, result.provider_id, result.model_id, JSON.stringify({
        route_profile: result.route_profile,
        route_reason: result.route_reason,
        latency_ms: result.latency_ms,
        usage: { prompt_tokens: result.prompt_tokens, completion_tokens: result.completion_tokens },
        agent_id: director.id,
        mode: 'executive',
      }), now + 1)
      db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ? AND user_id = ?')
        .run(now + 1, conversation.id, req.user.id)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }

    return res.json({
      conversation_id: conversation.id,
      message: {
        role: 'assistant',
        content: result.content,
        reasoning: result.reasoning,
        provider_id: result.provider_id,
        model_id: result.model_id,
        metadata: {
          route_profile: result.route_profile,
          route_reason: result.route_reason,
          latency_ms: result.latency_ms,
          usage: { prompt_tokens: result.prompt_tokens, completion_tokens: result.completion_tokens },
          agent_id: director.id,
          mode: 'executive',
        },
      },
    })
  } catch (error) {
    return res.status(error.status && error.status >= 400 ? error.status : 502).json({
      error: { message: error.message || 'No se pudo completar el turno ejecutivo', type: error.code || 'executive_turn_failed' },
    })
  }
})


/**
 * Turns a CEO-approved request into a draft project plan.
 * The model never chooses its own authority: the specialist pool is derived
 * from enabled assignments in this organization's persisted structure.
 * Planning creates a draft only; execution remains behind explicit approval.
 */
executiveRouter.post('/delegate', async (req, res) => {
  const objective = typeof req.body?.objective === 'string' ? req.body.objective.trim() : ''
  const nameInput = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
  const extraContext = typeof req.body?.context_text === 'string' ? req.body.context_text.trim() : ''
  if (!objective || objective.length > 12000 || nameInput.length > 120) {
    return res.status(400).json({ error: { message: 'El objetivo es obligatorio (máximo 12.000 caracteres) y el nombre no puede superar 120 caracteres', type: 'invalid_delegation_request' } })
  }
  if (extraContext.length > 12000) {
    return res.status(400).json({ error: { message: 'El contexto adicional no puede superar 12.000 caracteres', type: 'invalid_delegation_context' } })
  }

  const organizationId = String(req.user.organization_id || 'marketai')
  let organizationalContext
  try {
    organizationalContext = organizationContext(organizationId)
  } catch (error) {
    return res.status(error.status || 500).json({
      error: { message: error.message || 'No se pudo validar el organigrama', type: error.code || 'organization_context_failed' },
    })
  }

  const assignedRows = db.prepare(`
    SELECT DISTINCT a.id
    FROM departments d
    JOIN department_agent_assignments da
      ON da.department_id = d.id AND da.organization_id = d.organization_id AND da.enabled = 1
    JOIN agents a
      ON a.id = da.agent_id AND a.user_id IS NULL AND a.source = 'builtin' AND a.enabled = 1
    WHERE d.organization_id = ? AND d.status = 'active'
      AND a.id NOT IN ('coordinator', 'general_director_operativo')
  `).all(organizationId)
  const allowedAgentIds = assignedRows.map((row) => row.id)
  if (!allowedAgentIds.length) {
    return res.status(409).json({ error: { message: 'El organigrama no tiene especialistas habilitados asignados para recibir trabajo', type: 'no_assigned_specialists' } })
  }

  const id = randomUUID()
  const now = Date.now()
  const name = (nameInput || objective.slice(0, 120)).slice(0, 120)
  const contextText = [
    'CONTEXTO ORGANIZATIVO VALIDADO POR EL SERVIDOR:',
    organizationalContext,
    extraContext ? `CONTEXTO ADICIONAL INDICADO POR DIRECCIÓN:
${extraContext}` : null,
    'La planificación solo puede asignar especialistas habilitados presentes en el organigrama vigente.',
    'Este plan queda en borrador y requiere aprobación humana antes de ejecutar tareas.',
  ].filter(Boolean).join('\n\n')

  db.prepare(`
    INSERT INTO projects (
      id, user_id, name, objective, context_text, mode, plan_status, status,
      default_model, default_profile, workspace_path, workspace_policy_json, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, 'auto', 'none', 'active', NULL, NULL, NULL, ?, ?, ?)
  `).run(id, req.user.id, name, objective, contextText, JSON.stringify({ approval_mode: 'strict' }), now, now)

  const project = db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(id, req.user.id)
  try {
    const planned = await planProject({
      userId: req.user.id,
      project,
      allowedAgentIds,
    })
    return res.status(201).json({
      ...planned,
      project: serializeProject(db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(id, req.user.id)),
      approval_required: true,
      next_actions: {
        approve: `/api/projects/${id}/approve`,
        execute: `/api/projects/${id}/run`,
      },
    })
  } catch (error) {
    return res.status(error.status && error.status >= 400 ? error.status : 502).json({
      project: serializeProject(db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(id, req.user.id)),
      error: { message: error.message || 'No se pudo preparar el plan de trabajo', type: error.code || 'executive_delegation_failed' },
    })
  }
})


/**
 * Read-only operational snapshot for the executive desk.
 * The project and its latest execution are always scoped to the authenticated user.
 */
executiveRouter.get('/projects/:projectId/status', (req, res) => {
  const project = db.prepare(
    'SELECT * FROM projects WHERE id = ? AND user_id = ?',
  ).get(req.params.projectId, req.user.id)
  if (!project) {
    return res.status(404).json({ error: { message: 'Proyecto no encontrado', type: 'project_not_found' } })
  }

  const tasks = db.prepare(
    'SELECT * FROM tasks WHERE project_id = ? AND user_id = ? ORDER BY seq, created_at',
  ).all(project.id, req.user.id).map(serializeTask)
  const latest = db.prepare(
    'SELECT id FROM executions WHERE project_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1',
  ).get(project.id, req.user.id)
  const execution = latest ? getExecutionDetails(latest.id, req.user.id) : null

  if (execution && execution.project_id !== project.id) {
    return res.status(404).json({ error: { message: 'Ejecución no encontrada', type: 'execution_not_found' } })
  }

  return res.json({
    project: serializeProject(project),
    tasks,
    execution,
    observed_at: Date.now(),
  })
})

export { organizationContext }
