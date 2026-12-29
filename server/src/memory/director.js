import { randomUUID } from 'node:crypto'
import { db } from '../lib/db.js'

const CATEGORIES = new Set(['decision', 'strategy', 'project', 'lesson', 'context', 'pending'])
const VISIBILITIES = new Set(['private', 'shared_dgo'])

export function listDirectorMemories({ organizationId, departmentId, assignmentId, includeArchived = false }) {
  return db.prepare(
    "SELECT id, category, visibility, title, content, source_ref, confidence, status, created_at, updated_at, archived_at FROM department_director_memories WHERE organization_id = ? AND department_id = ? AND director_assignment_id = ? AND (? = 1 OR status = 'active') ORDER BY updated_at DESC LIMIT 100"
  ).all(organizationId, departmentId, assignmentId, includeArchived ? 1 : 0)
}

export function createDirectorMemory({ organizationId, departmentId, assignmentId, userId, category, visibility, title, content, sourceRef = null, confidence = 0.9 }) {
  const normalizedCategory = String(category || 'context').trim().toLowerCase()
  const normalizedVisibility = String(visibility || 'private').trim().toLowerCase()
  const cleanTitle = String(title || '').trim().slice(0, 180)
  const cleanContent = String(content || '').trim().slice(0, 8000)
  const score = Number(confidence)
  if (!CATEGORIES.has(normalizedCategory)) throw new Error('Categoría de memoria inválida')
  if (!VISIBILITIES.has(normalizedVisibility)) throw new Error('Visibilidad de memoria inválida')
  if (!cleanTitle || !cleanContent) throw new Error('El título y el contenido son obligatorios')
  if (!Number.isFinite(score) || score < 0 || score > 1) throw new Error('La confianza debe estar entre 0 y 1')
  const now = Date.now()
  const id = randomUUID()
  db.prepare("INSERT INTO department_director_memories (id, organization_id, department_id, director_assignment_id, category, visibility, title, content, source_ref, confidence, status, created_by_user_id, approved_by_user_id, created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, NULL)")
    .run(id, organizationId, departmentId, assignmentId, normalizedCategory, normalizedVisibility, cleanTitle, cleanContent, typeof sourceRef === 'string' && sourceRef.trim() ? sourceRef.trim().slice(0, 320) : null, score, userId, userId, now, now)
  return db.prepare('SELECT * FROM department_director_memories WHERE id = ? AND organization_id = ?').get(id, organizationId)
}

export function archiveDirectorMemory({ organizationId, departmentId, assignmentId, memoryId, userId }) {
  const now = Date.now()
  const result = db.prepare("UPDATE department_director_memories SET status = 'archived', archived_at = ?, updated_at = ?, approved_by_user_id = ? WHERE id = ? AND organization_id = ? AND department_id = ? AND director_assignment_id = ? AND status = 'active'")
    .run(now, now, userId, memoryId, organizationId, departmentId, assignmentId)
  if (!result.changes) return null
  return db.prepare('SELECT * FROM department_director_memories WHERE id = ? AND organization_id = ?').get(memoryId, organizationId)
}

export function listDgoSharedDirectorMemories(organizationId, limit = 80) {
  return db.prepare("SELECT m.id, m.department_id, d.name AS department_name, m.category, m.title, SUBSTR(m.content, 1, 2000) AS content, m.source_ref, m.confidence, m.updated_at FROM department_director_memories m JOIN departments d ON d.id = m.department_id AND d.organization_id = m.organization_id JOIN department_agent_assignments current_head ON current_head.id = m.director_assignment_id AND current_head.organization_id = m.organization_id AND current_head.department_id = m.department_id AND current_head.enabled = 1 AND current_head.is_department_head = 1 WHERE m.organization_id = ? AND m.visibility = 'shared_dgo' AND m.status = 'active' AND d.status = 'active' ORDER BY m.updated_at DESC LIMIT ?")
    .all(organizationId, Math.max(1, Math.min(30, Number(limit) || 30)))
}


export function createDirectorMemoryProposal({
  organizationId, departmentId, assignmentId, conversationId = null,
  sourceRef = null, userId, category, visibility = 'private',
  title, content, confidence = 0.7,
}) {
  const normalizedCategory = String(category || 'context').trim().toLowerCase()
  const normalizedVisibility = String(visibility || 'private').trim().toLowerCase()
  const cleanTitle = String(title || '').trim().slice(0, 180)
  const cleanContent = String(content || '').trim().slice(0, 8000)
  const score = Number(confidence)
  if (!CATEGORIES.has(normalizedCategory)) throw new Error('Categoría de propuesta inválida')
  if (!VISIBILITIES.has(normalizedVisibility)) throw new Error('Visibilidad de propuesta inválida')
  if (!cleanTitle || !cleanContent) throw new Error('El título y el contenido son obligatorios')
  if (!Number.isFinite(score) || score < 0 || score > 1) throw new Error('La confianza debe estar entre 0 y 1')
  const now = Date.now()
  const id = randomUUID()
  db.prepare(`INSERT INTO department_director_memory_proposals (
    id, organization_id, department_id, director_assignment_id, conversation_id,
    source_ref, category, visibility, title, content, confidence, status,
    review_reason, proposed_by_user_id, reviewed_by_user_id, created_at,
    reviewed_at, applied_memory_id
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL, ?, NULL, NULL)`)
    .run(id, organizationId, departmentId, assignmentId,
      typeof conversationId === 'string' ? conversationId : null,
      typeof sourceRef === 'string' && sourceRef.trim() ? sourceRef.trim().slice(0, 320) : null,
      normalizedCategory, normalizedVisibility, cleanTitle, cleanContent, score, userId, now)
  return db.prepare('SELECT * FROM department_director_memory_proposals WHERE id = ? AND organization_id = ?').get(id, organizationId)
}

export function listDirectorMemoryProposals({ organizationId, departmentId, assignmentId }) {
  return db.prepare(`SELECT id, conversation_id, source_ref, category, visibility, title,
    content, confidence, status, review_reason, proposed_by_user_id, reviewed_by_user_id,
    created_at, reviewed_at, applied_memory_id
    FROM department_director_memory_proposals
    WHERE organization_id = ? AND department_id = ? AND director_assignment_id = ?
    ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 100`)
    .all(organizationId, departmentId, assignmentId)
}

export function reviewDirectorMemoryProposal({
  organizationId, departmentId, assignmentId, proposalId, userId,
  decision, reason = null,
}) {
  const proposal = db.prepare(`SELECT * FROM department_director_memory_proposals
    WHERE id = ? AND organization_id = ? AND department_id = ?
      AND director_assignment_id = ? AND status = 'pending'`)
    .get(proposalId, organizationId, departmentId, assignmentId)
  if (!proposal) return null
  if (!['approve', 'reject'].includes(decision)) throw new Error('Decisión de revisión inválida')
  const now = Date.now()
  db.exec('BEGIN IMMEDIATE')
  try {
    let memory = null
    if (decision === 'approve') {
      memory = createDirectorMemory({
        organizationId, departmentId, assignmentId, userId,
        category: proposal.category, visibility: proposal.visibility,
        title: proposal.title, content: proposal.content,
        sourceRef: proposal.source_ref, confidence: proposal.confidence,
      })
    }
    const status = decision === 'approve' ? 'approved' : 'rejected'
    const changed = db.prepare(`UPDATE department_director_memory_proposals
      SET status = ?, review_reason = ?, reviewed_by_user_id = ?, reviewed_at = ?, applied_memory_id = ?
      WHERE id = ? AND organization_id = ? AND department_id = ?
        AND director_assignment_id = ? AND status = 'pending'`)
      .run(status, typeof reason === 'string' ? reason.trim().slice(0, 2000) || null : null,
        userId, now, memory?.id ?? null, proposalId, organizationId, departmentId, assignmentId)
    if (!changed.changes) throw new Error('La propuesta ya fue revisada')
    db.exec('COMMIT')
    return db.prepare('SELECT * FROM department_director_memory_proposals WHERE id = ? AND organization_id = ?')
      .get(proposalId, organizationId)
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}


const REPORT_CATEGORIES = new Set(['summary', 'progress', 'decision', 'risk', 'need'])
const REPORT_PRIORITIES = new Set(['low', 'normal', 'high', 'critical'])

export function listDepartmentReports({ organizationId, departmentId, assignmentId, includeDrafts = true }) {
  return db.prepare(`
    SELECT id, source_project_id, source_execution_id, category, priority, title, summary,
      details, status, created_by_user_id, published_by_user_id, created_at, updated_at, published_at
    FROM department_reports
    WHERE organization_id = ? AND department_id = ? AND director_assignment_id = ?
      AND (? = 1 OR status = 'published')
    ORDER BY CASE status WHEN 'draft' THEN 0 WHEN 'published' THEN 1 ELSE 2 END,
      COALESCE(published_at, created_at) DESC LIMIT 100
  `).all(organizationId, departmentId, assignmentId, includeDrafts ? 1 : 0)
}

export function listDgoDepartmentReports(organizationId, limit = 60) {
  return db.prepare(`
    SELECT r.id, r.department_id, d.name AS department_name, r.category, r.priority,
      r.title, r.summary, r.details, r.source_project_id, r.source_execution_id,
      r.created_at, r.published_at
    FROM department_reports r
    JOIN departments d ON d.id = r.department_id AND d.organization_id = r.organization_id
    JOIN department_agent_assignments current_head
      ON current_head.id = r.director_assignment_id
      AND current_head.organization_id = r.organization_id
      AND current_head.department_id = r.department_id
      AND current_head.enabled = 1 AND current_head.is_department_head = 1
    WHERE r.organization_id = ? AND r.status = 'published' AND d.status = 'active'
    ORDER BY r.published_at DESC LIMIT ?
  `).all(organizationId, Math.max(1, Math.min(100, Number(limit) || 60)))
}

export function createDepartmentReport({
  organizationId, departmentId, assignmentId, userId,
  sourceProjectId = null, sourceExecutionId = null,
  category, priority = 'normal', title, summary, details = '',
}) {
  const normalizedCategory = String(category || 'summary').trim().toLowerCase()
  const normalizedPriority = String(priority || 'normal').trim().toLowerCase()
  const cleanTitle = String(title || '').trim().slice(0, 180)
  const cleanSummary = String(summary || '').trim().slice(0, 2000)
  const cleanDetails = String(details || '').trim().slice(0, 10000)
  if (!REPORT_CATEGORIES.has(normalizedCategory)) throw new Error('Categoría de informe inválida')
  if (!REPORT_PRIORITIES.has(normalizedPriority)) throw new Error('Prioridad de informe inválida')
  if (!cleanTitle || !cleanSummary) throw new Error('El título y el resumen son obligatorios')
  const now = Date.now()
  const id = randomUUID()
  db.prepare(`
    INSERT INTO department_reports (
      id, organization_id, department_id, director_assignment_id,
      source_project_id, source_execution_id, category, priority,
      title, summary, details, status, created_by_user_id, published_by_user_id,
      created_at, updated_at, published_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, NULL, ?, ?, NULL)
  `).run(id, organizationId, departmentId, assignmentId,
    sourceProjectId, sourceExecutionId, normalizedCategory, normalizedPriority,
    cleanTitle, cleanSummary, cleanDetails, userId, now, now)
  return db.prepare('SELECT * FROM department_reports WHERE id = ? AND organization_id = ?').get(id, organizationId)
}

export function publishDepartmentReport({ organizationId, departmentId, assignmentId, reportId, userId }) {
  const now = Date.now()
  const result = db.prepare(`
    UPDATE department_reports
    SET status = 'published', published_by_user_id = ?, published_at = ?, updated_at = ?
    WHERE id = ? AND organization_id = ? AND department_id = ?
      AND director_assignment_id = ? AND status = 'draft'
  `).run(userId, now, now, reportId, organizationId, departmentId, assignmentId)
  if (!result.changes) return null
  return db.prepare('SELECT * FROM department_reports WHERE id = ? AND organization_id = ?').get(reportId, organizationId)
}



export function listDepartmentCollaborationRequests({ organizationId, departmentId, assignmentId, limit = 50 }) {
  return db.prepare(`
    SELECT r.id, r.source_department_id, source.name AS source_department_name,
      r.target_department_id, target.name AS target_department_name,
      r.title, r.justification, r.requested_scope, r.status, r.decision_note,
      response.decision AS receiver_decision, response.note AS receiver_note,
      response.created_at AS receiver_responded_at,
      r.created_at, r.updated_at, r.reviewed_at
    FROM department_collaboration_requests r
    LEFT JOIN department_collaboration_responses response
      ON response.organization_id = r.organization_id AND response.request_id = r.id
    JOIN departments source ON source.id = r.source_department_id
      AND source.organization_id = r.organization_id AND source.status = 'active'
    JOIN departments target ON target.id = r.target_department_id
      AND target.organization_id = r.organization_id AND target.status = 'active'
    JOIN department_agent_assignments current_head
      ON current_head.id = r.source_director_assignment_id
      AND current_head.organization_id = r.organization_id
      AND current_head.department_id = r.source_department_id
      AND current_head.enabled = 1 AND current_head.is_department_head = 1
    WHERE r.organization_id = ? AND r.source_department_id = ?
      AND r.source_director_assignment_id = ?
    ORDER BY r.created_at DESC LIMIT ?
  `).all(organizationId, departmentId, assignmentId, Math.max(1, Math.min(100, Number(limit) || 50)))
}

export function listDgoCollaborationRequests(organizationId, limit = 100) {
  return db.prepare(`
    SELECT r.id, r.source_department_id, source.name AS source_department_name,
      r.target_department_id, target.name AS target_department_name,
      r.title, r.justification, r.requested_scope, r.status, r.decision_note,
      response.decision AS receiver_decision, response.note AS receiver_note,
      response.created_at AS receiver_responded_at, r.created_at, r.updated_at, r.reviewed_at
    FROM department_collaboration_requests r
    LEFT JOIN department_collaboration_responses response
      ON response.organization_id = r.organization_id AND response.request_id = r.id
    JOIN departments source ON source.id = r.source_department_id
      AND source.organization_id = r.organization_id AND source.status = 'active'
    JOIN departments target ON target.id = r.target_department_id
      AND target.organization_id = r.organization_id AND target.status = 'active'
    JOIN department_agent_assignments current_head
      ON current_head.id = r.source_director_assignment_id
      AND current_head.organization_id = r.organization_id
      AND current_head.department_id = r.source_department_id
      AND current_head.enabled = 1 AND current_head.is_department_head = 1
    WHERE r.organization_id = ?
    ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.created_at DESC
    LIMIT ?
  `).all(organizationId, Math.max(1, Math.min(100, Number(limit) || 100)))
}

export function createDepartmentCollaborationRequest({
  organizationId, sourceDepartmentId, sourceAssignmentId, targetDepartmentId,
  userId, title, justification, requestedScope,
}) {
  const cleanTitle = String(title || '').trim().slice(0, 180)
  const cleanJustification = String(justification || '').trim().slice(0, 3000)
  const cleanScope = String(requestedScope || '').trim().slice(0, 5000)
  if (!cleanTitle || !cleanJustification || !cleanScope) throw new Error('Título, justificación y alcance solicitado son obligatorios')
  if (!targetDepartmentId || targetDepartmentId === sourceDepartmentId) throw new Error('El departamento de destino debe ser distinto del departamento solicitante')
  const source = db.prepare(`
    SELECT d.id FROM departments d
    JOIN department_agent_assignments a ON a.department_id = d.id
      AND a.organization_id = d.organization_id AND a.id = ?
      AND a.enabled = 1 AND a.is_department_head = 1
    WHERE d.id = ? AND d.organization_id = ? AND d.status = 'active'
  `).get(sourceAssignmentId, sourceDepartmentId, organizationId)
  const target = db.prepare("SELECT id FROM departments WHERE id = ? AND organization_id = ? AND status = 'active'").get(targetDepartmentId, organizationId)
  if (!source || !target) throw new Error('El departamento de origen o destino ya no está activo o no tiene un director vigente')
  const id = randomUUID()
  const now = Date.now()
  db.prepare(`
    INSERT INTO department_collaboration_requests (
      id, organization_id, source_department_id, source_director_assignment_id,
      target_department_id, title, justification, requested_scope, status,
      decision_note, created_by_user_id, reviewed_by_user_id, created_at,
      updated_at, reviewed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?, NULL, ?, ?, NULL)
  `).run(id, organizationId, sourceDepartmentId, sourceAssignmentId, targetDepartmentId,
    cleanTitle, cleanJustification, cleanScope, userId, now, now)
  return db.prepare('SELECT * FROM department_collaboration_requests WHERE id = ? AND organization_id = ?').get(id, organizationId)
}


export function listDepartmentReceivedCollaborationRequests({ organizationId, departmentId, assignmentId, limit = 50 }) {
  return db.prepare(`
    SELECT r.id, r.source_department_id, source.name AS source_department_name,
      r.target_department_id, target.name AS target_department_name,
      r.title, r.justification, r.requested_scope, r.status, r.decision_note,
      r.updated_at, r.reviewed_at, response.decision AS receiver_decision, response.note AS receiver_note,
      response.created_at AS receiver_responded_at, r.created_at
    FROM department_collaboration_requests r
    JOIN departments source ON source.id = r.source_department_id
      AND source.organization_id = r.organization_id AND source.status = 'active'
    JOIN departments target ON target.id = r.target_department_id
      AND target.organization_id = r.organization_id AND target.status = 'active'
    JOIN department_agent_assignments current_head
      ON current_head.id = ? AND current_head.organization_id = r.organization_id
      AND current_head.department_id = target.id
      AND current_head.enabled = 1 AND current_head.is_department_head = 1
    JOIN department_agent_assignments source_head
      ON source_head.id = r.source_director_assignment_id
      AND source_head.organization_id = r.organization_id
      AND source_head.department_id = source.id
      AND source_head.enabled = 1 AND source_head.is_department_head = 1
    LEFT JOIN department_collaboration_responses response
      ON response.organization_id = r.organization_id AND response.request_id = r.id
    WHERE r.organization_id = ? AND r.target_department_id = ? AND r.status = 'approved'
    ORDER BY r.created_at DESC LIMIT ?
  `).all(assignmentId, organizationId, departmentId, Math.max(1, Math.min(100, Number(limit) || 50)))
}

export function respondToDepartmentCollaborationRequest({
  organizationId, departmentId, assignmentId, requestId, userId, decision, note = '',
}) {
  const normalized = String(decision || '').trim().toLowerCase()
  if (!['accepted', 'rejected'].includes(normalized)) throw new Error('Respuesta inválida')
  const request = db.prepare(`
    SELECT r.id FROM department_collaboration_requests r
    JOIN departments target ON target.id = r.target_department_id
      AND target.organization_id = r.organization_id AND target.status = 'active'
    JOIN department_agent_assignments head ON head.id = ?
      AND head.organization_id = r.organization_id AND head.department_id = target.id
      AND head.enabled = 1 AND head.is_department_head = 1
    JOIN departments source ON source.id = r.source_department_id
      AND source.organization_id = r.organization_id AND source.status = 'active'
    JOIN department_agent_assignments source_head
      ON source_head.id = r.source_director_assignment_id
      AND source_head.organization_id = r.organization_id
      AND source_head.department_id = source.id
      AND source_head.enabled = 1 AND source_head.is_department_head = 1
    WHERE r.id = ? AND r.organization_id = ? AND r.target_department_id = ?
      AND r.status = 'approved'
      AND NOT EXISTS (
        SELECT 1 FROM department_collaboration_responses existing
        WHERE existing.organization_id = r.organization_id AND existing.request_id = r.id
      )
  `).get(assignmentId, requestId, organizationId, departmentId)
  if (!request) return null
  const id = randomUUID()
  const now = Date.now()
  db.prepare(`
    INSERT INTO department_collaboration_responses (
      id, organization_id, request_id, target_department_id,
      receiver_director_assignment_id, decision, note, created_by_user_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, organizationId, requestId, departmentId, assignmentId, normalized,
    String(note || '').trim().slice(0, 3000), userId, now)
  return db.prepare('SELECT * FROM department_collaboration_responses WHERE id = ? AND organization_id = ?').get(id, organizationId)
}


export function decideDepartmentCollaborationRequest({
  organizationId, requestId, userId, decision, decisionNote = '',
}) {
  const normalized = String(decision || '').trim().toLowerCase()
  if (!['approved', 'rejected'].includes(normalized)) throw new Error('Decisión inválida')
  const note = String(decisionNote || '').trim().slice(0, 3000)
  const now = Date.now()
  const result = db.prepare(`
    UPDATE department_collaboration_requests
    SET status = ?, decision_note = ?, reviewed_by_user_id = ?, reviewed_at = ?, updated_at = ?
    WHERE id = ? AND organization_id = ? AND status = 'pending'
      AND EXISTS (
        SELECT 1 FROM departments source
        JOIN department_agent_assignments head
          ON head.id = department_collaboration_requests.source_director_assignment_id
          AND head.organization_id = department_collaboration_requests.organization_id
          AND head.department_id = department_collaboration_requests.source_department_id
          AND head.enabled = 1 AND head.is_department_head = 1
        WHERE source.id = department_collaboration_requests.source_department_id
          AND source.organization_id = department_collaboration_requests.organization_id
          AND source.status = 'active'
      )
      AND EXISTS (
        SELECT 1 FROM departments target
        WHERE target.id = department_collaboration_requests.target_department_id
          AND target.organization_id = department_collaboration_requests.organization_id
          AND target.status = 'active'
      )
  `).run(normalized, note, userId, now, now, requestId, organizationId)
  if (!result.changes) return null
  return db.prepare('SELECT * FROM department_collaboration_requests WHERE id = ? AND organization_id = ?').get(requestId, organizationId)
}
