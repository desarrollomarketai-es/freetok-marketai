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
