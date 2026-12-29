import { randomUUID } from 'node:crypto'
import { db } from '../lib/db.js'

const STAGES = ['source', 'target', 'dgo']

function inTransaction(work) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : ''

function currentDirector(organizationId, departmentId, assignmentId) {
  return db.prepare(`
    SELECT da.id, da.department_id
    FROM department_agent_assignments da
    JOIN departments d ON d.id = da.department_id AND d.organization_id = da.organization_id
    JOIN agents a ON a.id = da.agent_id AND a.user_id IS NULL AND a.source = 'builtin' AND a.enabled = 1
    WHERE da.organization_id = ? AND da.department_id = ? AND da.id = ?
      AND da.enabled = 1 AND da.is_department_head = 1 AND d.status = 'active'
  `).get(organizationId, departmentId, assignmentId) ?? null
}

export function hasCurrentInterdepartmentalProjectDirectors(project) {
  if (!project) return false
  return Boolean(
    currentDirector(project.organization_id, project.source_department_id, project.source_director_assignment_id) &&
    currentDirector(project.organization_id, project.target_department_id, project.target_director_assignment_id)
  )
}

function readProject(organizationId, projectId) {
  return db.prepare(`
    SELECT cp.*, p.status AS base_project_status,
      EXISTS (SELECT 1 FROM executions e WHERE e.project_id = p.id
        AND e.status IN ('queued', 'planning', 'running', 'consolidating', 'waiting_approval', 'paused')) AS has_active_execution,
      r.status AS request_status,
      response.decision AS receiver_decision,
      source.status AS source_department_status,
      target.status AS target_department_status
    FROM department_collaboration_projects cp
    JOIN projects p ON p.id = cp.project_id AND p.organization_id = cp.organization_id
    JOIN department_collaboration_requests r
      ON r.id = cp.request_id AND r.organization_id = cp.organization_id
    LEFT JOIN department_collaboration_responses response
      ON response.request_id = r.id AND response.organization_id = r.organization_id
    JOIN departments source ON source.id = cp.source_department_id AND source.organization_id = cp.organization_id
    JOIN departments target ON target.id = cp.target_department_id AND target.organization_id = cp.organization_id
    WHERE cp.organization_id = ? AND cp.id = ?
  `).get(organizationId, projectId) ?? null
}

function validatePlan(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('El plan debe ser un objeto')
  const title = clean(plan.title, 180)
  const objective = clean(plan.objective, 4000)
  const scope = clean(plan.scope, 6000)
  const deliverables = Array.isArray(plan.deliverables) ? plan.deliverables.map(x => clean(x, 1000)).filter(Boolean).slice(0, 50) : []
  const criteria = Array.isArray(plan.acceptance_criteria) ? plan.acceptance_criteria.map(x => clean(x, 1000)).filter(Boolean).slice(0, 50) : []
  const milestones = Array.isArray(plan.milestones) ? plan.milestones.slice(0, 30) : []
  const risks = Array.isArray(plan.risks) ? plan.risks.map(x => clean(x, 1000)).filter(Boolean).slice(0, 50) : []
  const budget = plan.estimated_budget && typeof plan.estimated_budget === 'object' ? plan.estimated_budget : null
  if (!title || !objective || !scope || !deliverables.length || !criteria.length) {
    throw new Error('El plan requiere título, objetivo, alcance, entregables y criterios de aceptación')
  }
  return { title, objective, scope, deliverables, acceptance_criteria: criteria, milestones, estimated_budget: budget, risks }
}

export function createInterdepartmentalProject({ organizationId, requestId, projectId, userId }) {
  return inTransaction(() => {
    const request = db.prepare(`
      SELECT r.*, response.decision AS receiver_decision,
        source.status AS source_status, target.status AS target_status
      FROM department_collaboration_requests r
      JOIN departments source ON source.id = r.source_department_id AND source.organization_id = r.organization_id
      JOIN departments target ON target.id = r.target_department_id AND target.organization_id = r.organization_id
      LEFT JOIN department_collaboration_responses response
        ON response.request_id = r.id AND response.organization_id = r.organization_id
      WHERE r.id = ? AND r.organization_id = ?
    `).get(requestId, organizationId)
    if (!request || request.status !== 'approved' || request.receiver_decision !== 'accepted' ||
        request.source_status !== 'active' || request.target_status !== 'active') {
      throw new Error('El proyecto requiere aprobación de Dirección General y aceptación vigente del departamento receptor')
    }
    const source = currentDirector(organizationId, request.source_department_id, request.source_director_assignment_id)
    const target = db.prepare(`
      SELECT da.id FROM department_agent_assignments da
      JOIN agents a ON a.id = da.agent_id AND a.user_id IS NULL AND a.source = 'builtin' AND a.enabled = 1
      WHERE da.organization_id = ? AND da.department_id = ? AND da.enabled = 1 AND da.is_department_head = 1
    `).get(organizationId, request.target_department_id)
    if (!source || !target) throw new Error('Ambos departamentos deben conservar directores activos')
    const project = db.prepare('SELECT id FROM projects WHERE id = ? AND organization_id = ?').get(projectId, organizationId)
    if (!project) throw new Error('El proyecto base no existe en esta organización')
    const id = randomUUID()
    const now = Date.now()
    db.prepare(`
      INSERT INTO department_collaboration_projects (
        id, organization_id, request_id, project_id, source_department_id,
        source_director_assignment_id, target_department_id, target_director_assignment_id,
        status, plan_version, plan_json, created_by_user_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', 1, '{}', ?, ?, ?)
    `).run(id, organizationId, requestId, projectId, request.source_department_id,
      request.source_director_assignment_id, request.target_department_id, target.id, userId, now, now)
    return readProject(organizationId, id)
  })
}

export function saveInterdepartmentalProjectPlan({ organizationId, collaborationProjectId, plan, userId }) {
  const normalized = validatePlan(plan)
  return inTransaction(() => {
    const current = readProject(organizationId, collaborationProjectId)
    if (!current) return null
    if (['running', 'completed', 'cancelled'].includes(current.status) || ['running', 'paused', 'planning', 'consolidating'].includes(current.base_project_status) || Number(current.has_active_execution) === 1) {
      throw new Error('No se puede modificar el plan mientras el proyecto o su colaboración está en ejecución o en un estado final')
    }
    if (current.request_status !== 'approved' || current.receiver_decision !== 'accepted' ||
        current.source_department_status !== 'active' || current.target_department_status !== 'active') {
      throw new Error('La colaboración dejó de cumplir sus precondiciones')
    }
    const nextVersion = current.plan_version + 1
    const now = Date.now()
    db.prepare(`
      UPDATE department_collaboration_projects
      SET plan_json = ?, plan_version = ?, status = 'draft', updated_at = ?
      WHERE id = ? AND organization_id = ?
    `).run(JSON.stringify(normalized), nextVersion, now, collaborationProjectId, organizationId)
    // A revised plan invalidates the coordinator's generic execution gate too.
    db.prepare(`
      UPDATE projects SET plan_status = 'draft', updated_at = ?
      WHERE id = ? AND organization_id = ?
    `).run(now, current.project_id, organizationId)
    return readProject(organizationId, collaborationProjectId)
  })
}

export function approveInterdepartmentalProject({ organizationId, collaborationProjectId, stage, decision, note = '', userId }) {
  if (!STAGES.includes(stage)) throw new Error('Etapa de aprobación inválida')
  if (!['approved', 'rejected'].includes(decision)) throw new Error('Decisión inválida')
  return inTransaction(() => {
    const project = readProject(organizationId, collaborationProjectId)
    if (!project) return null
    if (!project.plan_json || project.plan_json === '{}') throw new Error('El proyecto todavía no tiene un plan')
    if (project.request_status !== 'approved' || project.receiver_decision !== 'accepted' ||
        project.source_department_status !== 'active' || project.target_department_status !== 'active') {
      throw new Error('La colaboración dejó de cumplir sus precondiciones')
    }
    if (!hasCurrentInterdepartmentalProjectDirectors(project)) {
      throw new Error('Ambos departamentos deben conservar los directores que aprobaron esta versión del proyecto')
    }
    if (stage === 'source' && !currentDirector(organizationId, project.source_department_id, project.source_director_assignment_id)) {
      throw new Error('El director del departamento de origen ya no está vigente')
    }
    if (stage === 'target' && !currentDirector(organizationId, project.target_department_id, project.target_director_assignment_id)) {
      throw new Error('El director del departamento receptor ya no está vigente')
    }
    if (stage === 'target') {
      const prior = db.prepare(`SELECT decision FROM department_collaboration_project_approvals
        WHERE organization_id = ? AND collaboration_project_id = ? AND stage = 'source' AND plan_version = ?`)
        .get(organizationId, collaborationProjectId, project.plan_version)
      if (prior?.decision !== 'approved') throw new Error('Primero debe aprobar el departamento de origen')
    }
    if (stage === 'dgo') {
      const prior = db.prepare(`SELECT stage, decision FROM department_collaboration_project_approvals
        WHERE organization_id = ? AND collaboration_project_id = ? AND plan_version = ? AND stage IN ('source','target')`)
        .all(organizationId, collaborationProjectId, project.plan_version)
      if (prior.length !== 2 || prior.some(x => x.decision !== 'approved')) {
        throw new Error('Dirección General solo puede decidir después de las dos aprobaciones departamentales')
      }
    }
    const priorDecision = db.prepare(`
      SELECT decision FROM department_collaboration_project_approvals
      WHERE organization_id = ? AND collaboration_project_id = ? AND stage = ? AND plan_version = ?
      LIMIT 1
    `).get(organizationId, collaborationProjectId, stage, project.plan_version)
    if (priorDecision) {
      throw new Error('Esta etapa ya registró una decisión para la versión vigente. Para volver a evaluarla, primero debe revisarse y guardarse una nueva versión del plan.')
    }
    const now = Date.now()
    db.prepare(`
      INSERT INTO department_collaboration_project_approvals
        (id, organization_id, collaboration_project_id, stage, plan_version, decision, actor_user_id, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), organizationId, collaborationProjectId, stage, project.plan_version,
      decision, userId, clean(note, 3000), now)
    let status = decision === 'rejected' ? 'rejected' : (
      stage === 'source' ? 'source_approved' : stage === 'target' ? 'target_approved' : 'ready'
    )
    db.prepare('UPDATE department_collaboration_projects SET status = ?, updated_at = ? WHERE id = ? AND organization_id = ?')
      .run(status, now, collaborationProjectId, organizationId)

    // The coordinator's execution gate reads projects.plan_status. Open it only
    // after the DGO has approved the current plan version and all prior stages.
    if (stage === 'dgo' && decision === 'approved') {
      const approvedStages = db.prepare(`
        SELECT stage, decision
        FROM department_collaboration_project_approvals
        WHERE organization_id = ? AND collaboration_project_id = ? AND plan_version = ?
      `).all(organizationId, collaborationProjectId, project.plan_version)
      const approved = new Map(approvedStages.map(row => [row.stage, row.decision]))
      if (STAGES.some(requiredStage => approved.get(requiredStage) !== 'approved')) {
        throw new Error('No se puede habilitar la ejecución sin las tres aprobaciones vigentes')
      }
      const updatedProject = db.prepare(`
        UPDATE projects SET plan_status = 'approved', updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(now, project.project_id, organizationId)
      if (updatedProject.changes !== 1) throw new Error('No se pudo habilitar el plan del proyecto conjunto')
    }

    return readProject(organizationId, collaborationProjectId)
  })
}


export function createInterdepartmentalProjectTask({
  organizationId, collaborationProjectId, departmentId, directorAssignmentId,
  userId, title, description, assignedAgentId, priority = 'normal',
}) {
  const cleanTitle = clean(title, 140)
  const cleanDescription = clean(description, 12000)
  if (!cleanTitle || !cleanDescription) throw new Error('Título y descripción de tarea son obligatorios')
  return inTransaction(() => {
    const project = readProject(organizationId, collaborationProjectId)
    if (!project || project.status !== 'ready') throw new Error('El proyecto debe tener las tres aprobaciones vigentes antes de crear tareas')
    if (!hasCurrentInterdepartmentalProjectDirectors(project)) throw new Error('Los directores que aprobaron el proyecto ya no están vigentes')
    if (![project.source_department_id, project.target_department_id].includes(departmentId)) {
      throw new Error('El departamento no participa en este proyecto')
    }
    const expectedDirector = departmentId === project.source_department_id
      ? project.source_director_assignment_id : project.target_director_assignment_id
    if (expectedDirector !== directorAssignmentId || !currentDirector(organizationId, departmentId, directorAssignmentId)) {
      throw new Error('El director responsable del departamento ya no está vigente')
    }
    const agent = db.prepare(`
      SELECT a.id FROM agents a
      JOIN department_agent_assignments da ON da.agent_id = a.id
      JOIN departments d ON d.id = da.department_id AND d.organization_id = da.organization_id
      WHERE da.organization_id = ? AND da.department_id = ? AND da.enabled = 1 AND da.is_department_head = 0
        AND a.id = ? AND a.user_id IS NULL AND a.source = 'builtin' AND a.enabled = 1
        AND d.status = 'active' AND a.id NOT IN ('coordinator', 'general_director_operativo')
    `).get(organizationId, departmentId, assignedAgentId)
    if (!agent) throw new Error('El agente debe pertenecer al equipo activo del departamento responsable')
    const baseProject = db.prepare('SELECT * FROM projects WHERE id = ? AND organization_id = ?').get(project.project_id, organizationId)
    if (!baseProject) throw new Error('El proyecto base ya no existe')
    const id = randomUUID()
    const now = Date.now()
    const seq = db.prepare('SELECT COALESCE(MAX(seq), 0) AS value FROM tasks WHERE project_id = ? AND parent_task_id IS NULL')
      .get(project.project_id).value + 1
    db.prepare(`
      INSERT INTO tasks (
        id, project_id, user_id, parent_task_id, seq, title, description,
        assigned_agent_id, depends_on_json, priority, status, route_profile, model, max_retries,
        routing_decision_json, created_at, updated_at
      ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, '[]', ?, 'planned', NULL, NULL, 2, NULL, ?, ?)
    `).run(id, project.project_id, userId, seq, cleanTitle, cleanDescription, assignedAgentId,
      ['low', 'normal', 'high', 'critical'].includes(priority) ? priority : 'normal', now, now)
    db.prepare(`
      INSERT INTO department_collaboration_project_tasks
        (id, organization_id, collaboration_project_id, task_id, department_id, director_assignment_id, plan_version, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), organizationId, collaborationProjectId, id, departmentId, directorAssignmentId, project.plan_version, now)
    return db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(id, userId)
  })
}


export function getInterdepartmentalProject(organizationId, collaborationProjectId) {
  const project = readProject(organizationId, collaborationProjectId)
  if (!project) return null
  const approvals = db.prepare(`
    SELECT stage, plan_version, decision, note, created_at
    FROM department_collaboration_project_approvals
    WHERE organization_id = ? AND collaboration_project_id = ?
    ORDER BY plan_version DESC, created_at ASC
  `).all(organizationId, collaborationProjectId)
  return { ...project, plan: JSON.parse(project.plan_json || '{}'), approvals }
}
