import { randomUUID } from 'node:crypto'

export const VALID_ACTOR_TYPES = new Set(['user', 'agent', 'coordinator', 'system'])

export const UPDATABLE_ENTRY_COLUMNS = new Set([
  'title',
  'content',
  'scope',
  'lifecycle',
  'project_id',
  'task_id',
  'agent_id',
  'tags_json',
  'confidence',
  'retention_policy',
  'expires_at',
  'superseded_by',
  'source_ref',
  'metadata_json',
  'updated_by_user_id',
  'updated_by_agent_id',
  'updated_at',
])

export class MemoryRepository {
  constructor(adapter) {
    if (adapter?.dialect === 'mariadb') {
      throw new Error(
        'MemoryRepository currently requires the synchronous SQLite adapter; MariaDB runtime integration is not implemented',
      )
    }
    this.adapter = adapter
    this.hasFts5 = adapter.supportsFts5()
  }

  transaction(fn) {
    return this.adapter.transaction(fn)
  }

  resolveUser(userId, runner = this.adapter) {
    if (userId === null || userId === undefined) return null
    return runner.get(
      'SELECT id, email, role, organization_id, status FROM users WHERE id = ?',
      [userId],
    )
  }

  resolveOwnedProject(projectId, { userId, organizationId }, runner = this.adapter) {
    if (!projectId) return null
    return runner.get(
      `SELECT p.id, p.user_id, u.organization_id
       FROM projects p
       JOIN users u ON u.id = p.user_id
       WHERE p.id = ? AND p.user_id = ? AND u.organization_id = ?`,
      [projectId, userId, organizationId],
    )
  }

  resolveOwnedTask(taskId, { userId, organizationId }, runner = this.adapter) {
    if (!taskId) return null
    return runner.get(
      `SELECT t.id, t.user_id, t.project_id, u.organization_id
       FROM tasks t
       JOIN users u ON u.id = t.user_id
       WHERE t.id = ? AND t.user_id = ? AND u.organization_id = ?`,
      [taskId, userId, organizationId],
    )
  }

  resolveOwnedExecution(executionId, { userId, organizationId }, runner = this.adapter) {
    if (!executionId) return null
    return runner.get(
      `SELECT e.id, e.user_id, e.project_id, e.task_id, u.organization_id
       FROM executions e
       JOIN users u ON u.id = e.user_id
       WHERE e.id = ? AND e.user_id = ? AND u.organization_id = ?`,
      [executionId, userId, organizationId],
    )
  }

  syncFts(tx, row) {
    if (!this.hasFts5 || !row || row.deleted_at != null) return
    tx.run('DELETE FROM memory_fts WHERE memory_id = ?', [row.id])
    let tagsText = ''
    try {
      const parsed = JSON.parse(row.tags_json || '[]')
      if (Array.isArray(parsed)) tagsText = parsed.join(' ')
    } catch {
      tagsText = ''
    }
    tx.run(
      'INSERT INTO memory_fts (memory_id, title, content, tags_text) VALUES (?, ?, ?, ?)',
      [row.id, row.title, row.content, tagsText],
    )
  }

  deleteFts(tx, memoryId) {
    if (!this.hasFts5) return
    tx.run('DELETE FROM memory_fts WHERE memory_id = ?', [memoryId])
  }

  insertEntry(tx, entry) {
    tx.run(
      `INSERT INTO memory_entries (
        id, user_id, organization_id, project_id, task_id, agent_id, execution_id,
        scope, lifecycle, title, content, tags_json,
        source_type, source_ref, confidence, retention_policy, expires_at,
        superseded_by, metadata_json,
        created_by_user_id, created_by_agent_id, updated_by_user_id, updated_by_agent_id,
        deleted_at, deleted_by_user_id,
        access_count, last_accessed_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, NULL, ?, ?)`,
      [
        entry.id,
        entry.user_id,
        entry.organization_id,
        entry.project_id ?? null,
        entry.task_id ?? null,
        entry.agent_id ?? null,
        entry.execution_id ?? null,
        entry.scope,
        entry.lifecycle,
        entry.title,
        entry.content,
        entry.tags_json,
        entry.source_type,
        entry.source_ref ?? null,
        entry.confidence,
        entry.retention_policy,
        entry.expires_at ?? null,
        entry.superseded_by ?? null,
        entry.metadata_json ?? null,
        entry.created_by_user_id ?? null,
        entry.created_by_agent_id ?? null,
        entry.updated_by_user_id ?? null,
        entry.updated_by_agent_id ?? null,
        entry.created_at,
        entry.updated_at,
      ],
    )
    this.syncFts(tx, entry)
    return this.getById(entry.id, { userId: entry.user_id, organizationId: entry.organization_id }, tx)
  }

  updateEntry(tx, id, { userId, organizationId }, patch) {
    const sets = []
    const params = []
    for (const [col, val] of Object.entries(patch)) {
      if (!UPDATABLE_ENTRY_COLUMNS.has(col)) {
        throw new Error(`Column "${col}" is not updatable via MemoryRepository.updateEntry`)
      }
      sets.push(`${col} = ?`)
      params.push(val)
    }
    if (!sets.length) return this.getById(id, { userId, organizationId }, tx)
    params.push(id, organizationId, userId)
    const res = tx.run(
      `UPDATE memory_entries
       SET ${sets.join(', ')}
       WHERE id = ? AND organization_id = ? AND deleted_at IS NULL AND (scope = 'global' OR user_id = ?)`,
      params,
    )
    if (!res.changes) return null
    const updated = this.getById(id, { userId, organizationId }, tx)
    if (updated) this.syncFts(tx, updated)
    return updated
  }

  getById(id, { userId, organizationId, includeDeleted = false }, runner = this.adapter) {
    const deletedClause = includeDeleted ? '' : 'AND deleted_at IS NULL'
    return runner.get(
      `SELECT * FROM memory_entries
       WHERE id = ? AND organization_id = ? ${deletedClause} AND (scope = 'global' OR user_id = ?)`,
      [id, organizationId, userId],
    )
  }

  softDeleteById(tx, { id, userId, organizationId, deletedAt, deletedByUserId, updatedByUserId, updatedAt }) {
    this.deleteFts(tx, id)
    return tx.run(
      `UPDATE memory_entries
       SET deleted_at = ?, deleted_by_user_id = ?, updated_by_user_id = ?, updated_at = ?
       WHERE id = ? AND organization_id = ? AND deleted_at IS NULL AND (scope = 'global' OR user_id = ?)`,
      [deletedAt, deletedByUserId, updatedByUserId, updatedAt, id, organizationId, userId],
    )
  }

  insertHistory(tx, item) {
    const actorType = String(item.actor_type ?? '').trim().toLowerCase()
    if (!VALID_ACTOR_TYPES.has(actorType)) {
      throw new Error(`Invalid memory_history actor_type "${item.actor_type}"`)
    }
    const actorId = item.actor_id !== null && item.actor_id !== undefined ? String(item.actor_id).trim() : ''
    if (!actorId) {
      throw new Error('memory_history requires a non-empty actor_id')
    }
    if (!item.memory_id || !item.organization_id) {
      throw new Error('memory_history requires memory_id and organization_id')
    }

    const memRow = tx.get('SELECT id, organization_id FROM memory_entries WHERE id = ?', [item.memory_id])
    if (!memRow || memRow.organization_id !== item.organization_id) {
      throw new Error('memory_history target memory does not exist in the specified organization')
    }

    let userRow = null
    if (item.user_id !== null && item.user_id !== undefined) {
      userRow = this.resolveUser(item.user_id, tx)
      if (!userRow || userRow.organization_id !== item.organization_id) {
        throw new Error('memory_history user_id does not belong to the target organization')
      }
      if (actorType === 'user' && userRow.status !== 'active') {
        throw new Error('memory_history user actor account is disabled')
      }
    } else if (actorType !== 'system') {
      throw new Error(`memory_history actor_type "${actorType}" requires user_id`)
    }

    const id = item.id || randomUUID()
    tx.run(
      `INSERT INTO memory_history (
        id, memory_id, original_memory_id, user_id, organization_id, classification_status,
        action, actor_type, actor_id, actor_email, reason, previous_json, next_json, created_at
      ) VALUES (?, ?, ?, ?, ?, 'classified', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        item.memory_id,
        item.memory_id,
        item.user_id ?? null,
        item.organization_id,
        item.action,
        actorType,
        actorId,
        item.actor_email ?? userRow?.email ?? null,
        item.reason ?? null,
        item.previous_json ?? null,
        item.next_json ?? null,
        item.created_at ?? Date.now(),
      ],
    )
    return id
  }

  listHistory(memoryId, organizationId, limit = 50) {
    return this.adapter.query(
      `SELECT * FROM memory_history
       WHERE memory_id = ? AND organization_id = ? AND classification_status = 'classified'
       ORDER BY created_at DESC LIMIT ?`,
      [memoryId, organizationId, Math.max(1, Math.min(200, Number(limit) || 50))],
    )
  }

  findExpiredActive({ userId, organizationId, includeGlobal = true, now }, runner = this.adapter) {
    const scopeVisibility = includeGlobal
      ? "(scope = 'global' OR user_id = ?)"
      : "(scope <> 'global' AND user_id = ?)"
    return runner.query(
      `SELECT * FROM memory_entries
       WHERE organization_id = ?
         AND deleted_at IS NULL
         AND lifecycle <> 'obsolete'
         AND expires_at IS NOT NULL
         AND expires_at <= ?
         AND ${scopeVisibility}`,
      [organizationId, now, userId],
    )
  }

  listFiltered({
    userId,
    organizationId,
    scope = null,
    lifecycle = null,
    projectId = null,
    taskId = null,
    agentId = null,
    includeObsolete = false,
    includeExpired = false,
    now = Date.now(),
    limit = 100,
    offset = 0,
  }) {
    const clauses = [
      'organization_id = ?',
      'deleted_at IS NULL',
      "(scope = 'global' OR user_id = ?)",
    ]
    const params = [organizationId, userId]

    if (scope) {
      clauses.push('scope = ?')
      params.push(scope)
    }
    if (lifecycle) {
      clauses.push('lifecycle = ?')
      params.push(lifecycle)
    } else if (!includeObsolete) {
      clauses.push("lifecycle <> 'obsolete'")
    }
    if (!includeExpired) {
      clauses.push('(expires_at IS NULL OR expires_at > ?)')
      params.push(now)
    }
    if (projectId) {
      clauses.push('project_id = ?')
      params.push(projectId)
    }
    if (taskId) {
      clauses.push('task_id = ?')
      params.push(taskId)
    }
    if (agentId) {
      clauses.push('agent_id = ?')
      params.push(agentId)
    }

    const lim = Math.max(1, Math.min(200, Number(limit) || 100))
    const off = Math.max(0, Number(offset) || 0)
    params.push(lim, off)

    return this.adapter.query(
      `SELECT * FROM memory_entries
       WHERE ${clauses.join(' AND ')}
       ORDER BY updated_at DESC
       LIMIT ? OFFSET ?`,
      params,
    )
  }

  searchFts({ userId, organizationId, ftsQuery, includeObsolete = false, includeExpired = false, now = Date.now(), limit = 40 }) {
    if (!this.hasFts5 || !ftsQuery) return []
    const clauses = [
      'm.organization_id = ?',
      'm.deleted_at IS NULL',
      "(m.scope = 'global' OR m.user_id = ?)",
    ]
    const params = [ftsQuery, organizationId, userId]
    if (!includeObsolete) {
      clauses.push("m.lifecycle <> 'obsolete'")
    }
    if (!includeExpired) {
      clauses.push('(m.expires_at IS NULL OR m.expires_at > ?)')
      params.push(now)
    }
    params.push(Math.max(1, Math.min(100, Number(limit) || 40)))
    return this.adapter.query(
      `SELECT m.*, bm25(memory_fts) AS fts_rank
       FROM memory_fts
       JOIN memory_entries m ON m.id = memory_fts.memory_id
       WHERE memory_fts MATCH ? AND ${clauses.join(' AND ')}
       ORDER BY fts_rank ASC, m.updated_at DESC
       LIMIT ?`,
      params,
    )
  }

  searchLike({ userId, organizationId, terms = [], includeObsolete = false, includeExpired = false, now = Date.now(), limit = 40 }) {
    const clauses = [
      'organization_id = ?',
      'deleted_at IS NULL',
      "(scope = 'global' OR user_id = ?)",
    ]
    const params = [organizationId, userId]
    if (!includeObsolete) clauses.push("lifecycle <> 'obsolete'")
    if (!includeExpired) {
      clauses.push('(expires_at IS NULL OR expires_at > ?)')
      params.push(now)
    }
    if (terms.length > 0) {
      const termClauses = []
      for (const term of terms.slice(0, 6)) {
        const pat = `%${term}%`
        termClauses.push('(title LIKE ? OR content LIKE ? OR COALESCE(tags_json, \'\') LIKE ?)')
        params.push(pat, pat, pat)
      }
      clauses.push(`(${termClauses.join(' OR ')})`)
    }
    params.push(Math.max(1, Math.min(100, Number(limit) || 40)))
    return this.adapter.query(
      `SELECT *, 0.0 AS fts_rank FROM memory_entries
       WHERE ${clauses.join(' AND ')}
       ORDER BY updated_at DESC
       LIMIT ?`,
      params,
    )
  }

  recordAccess(ids = [], organizationId, now = Date.now()) {
    if (!ids.length || !organizationId) return
    const placeholders = ids.map(() => '?').join(',')
    this.adapter.run(
      `UPDATE memory_entries
       SET access_count = access_count + 1, last_accessed_at = ?
       WHERE id IN (${placeholders}) AND organization_id = ? AND deleted_at IS NULL`,
      [now, ...ids, organizationId],
    )
  }

  statsByOrgAndUser({ userId, organizationId, now = Date.now() }) {
    const rows = this.adapter.query(
      `SELECT lifecycle, scope, COUNT(*) AS count
       FROM memory_entries
       WHERE organization_id = ?
         AND deleted_at IS NULL
         AND (scope = 'global' OR user_id = ?)
         AND (expires_at IS NULL OR expires_at > ? OR lifecycle = 'obsolete')
       GROUP BY lifecycle, scope`,
      [organizationId, userId, now],
    )
    const expiredCount = this.adapter.get(
      `SELECT COUNT(*) AS count FROM memory_entries
       WHERE organization_id = ?
         AND deleted_at IS NULL
         AND (scope = 'global' OR user_id = ?)
         AND lifecycle <> 'obsolete'
         AND expires_at IS NOT NULL
         AND expires_at <= ?`,
      [organizationId, userId, now],
    )?.count ?? 0
    return { rows, expired_pending_sweep: expiredCount }
  }
}
