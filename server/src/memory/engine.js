import { randomUUID } from 'node:crypto'
import { config } from '../config.js'
import { dbAdapter } from '../lib/db.js'
import { MemoryRepository, VALID_ACTOR_TYPES } from './repository.js'

export const MEMORY_LIFECYCLES = new Set([
  'ephemeral',
  'working',
  'operational',
  'permanent',
  'approved_decision',
  'obsolete',
])

export const MEMORY_SCOPES = new Set(['global', 'project', 'agent', 'task'])
export const MEMORY_SOURCE_TYPES = new Set(['user', 'agent', 'coordinator', 'system', 'tool', 'import'])
export const MEMORY_ACTOR_TYPES = VALID_ACTOR_TYPES
export const RETENTION_POLICIES = {
  session: 24 * 60 * 60_000,
  days_7: 7 * 24 * 60 * 60_000,
  days_30: 30 * 24 * 60 * 60_000,
  days_90: 90 * 24 * 60 * 60_000,
  indefinite: null,
}

const LIFECYCLE_WEIGHT = {
  approved_decision: 1.5,
  permanent: 1.35,
  operational: 1.15,
  working: 1.0,
  ephemeral: 0.75,
  obsolete: 0,
}

const DEFAULT_RETENTION_BY_LIFECYCLE = {
  ephemeral: 'session',
  working: 'days_30',
  operational: 'days_90',
  permanent: 'indefinite',
  approved_decision: 'indefinite',
  obsolete: 'days_30',
}

export class MemoryError extends Error {
  constructor(message, code = 'memory_error', status = 400) {
    super(message)
    this.name = 'MemoryError'
    this.code = code
    this.status = status
  }
}

function safeJson(raw, fallback = null) {
  if (!raw) return fallback
  try { return JSON.parse(raw) } catch { return fallback }
}

function clampConfidence(value, fallback = 0.85) {
  if (value === null || value === undefined || value === '') return fallback
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.round(Math.max(0, Math.min(1, num)) * 1000) / 1000
}

function normalizeTags(raw) {
  if (!raw) return []
  const list = Array.isArray(raw) ? raw : String(raw).split(',')
  return [...new Set(list.map((t) => String(t).trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 15)
}

export function resolveRetention({ retentionPolicy, lifecycle, customExpiresAt = null, now = Date.now() }) {
  const policyRaw = typeof retentionPolicy === 'string' && retentionPolicy.trim()
    ? retentionPolicy.trim().toLowerCase()
    : (DEFAULT_RETENTION_BY_LIFECYCLE[lifecycle] ?? 'days_30')
  if (!(policyRaw in RETENTION_POLICIES)) {
    throw new MemoryError(
      `Política de retención inválida "${policyRaw}". Permitidas: ${Object.keys(RETENTION_POLICIES).join(', ')}`,
      'invalid_retention_policy',
      400,
    )
  }
  if (customExpiresAt !== null && customExpiresAt !== undefined) {
    const exp = Number(customExpiresAt)
    if (!Number.isFinite(exp) || exp <= now) {
      throw new MemoryError('expires_at debe ser un timestamp futuro válido', 'invalid_expires_at', 400)
    }
    return { retention_policy: policyRaw, expires_at: Math.floor(exp) }
  }
  const ttlMs = RETENTION_POLICIES[policyRaw]
  return {
    retention_policy: policyRaw,
    expires_at: ttlMs ? now + ttlMs : null,
  }
}

export function normalizeAgentMemoryScope(rawScope, agentId = null) {
  const parsed = typeof rawScope === 'string' ? safeJson(rawScope, {}) : (rawScope && typeof rawScope === 'object' ? rawScope : {})
  const readScopes = Array.isArray(parsed?.read_scopes)
    ? parsed.read_scopes.filter((s) => MEMORY_SCOPES.has(s))
    : ['global', 'project', 'agent', 'task']
  const writeScopes = Array.isArray(parsed?.write_scopes)
    ? parsed.write_scopes.filter((s) => MEMORY_SCOPES.has(s))
    : (agentId === 'coordinator' || agentId === 'planner' || agentId === 'documentation'
        ? ['global', 'project', 'agent', 'task']
        : ['project', 'agent', 'task'])
  return {
    read_scopes: readScopes.length ? readScopes : ['global', 'project', 'agent', 'task'],
    write_scopes: writeScopes,
    read_other_agents: Boolean(parsed?.read_other_agents ?? (agentId === 'coordinator' || agentId === 'reporting')),
  }
}

export function serializeMemory(row, { ftsRank = null } = {}) {
  if (!row) return null
  return {
    id: row.id,
    user_id: row.user_id,
    organization_id: row.organization_id ?? config.defaultOrganizationId,
    project_id: row.project_id ?? null,
    task_id: row.task_id ?? null,
    agent_id: row.agent_id ?? null,
    execution_id: row.execution_id ?? null,
    scope: row.scope,
    lifecycle: row.lifecycle,
    title: row.title,
    content: row.content,
    tags: safeJson(row.tags_json, []),
    source_type: row.source_type,
    source_ref: row.source_ref ?? null,
    confidence: Number(row.confidence ?? 0.85),
    retention_policy: row.retention_policy ?? 'indefinite',
    expires_at: row.expires_at ?? null,
    superseded_by: row.superseded_by ?? null,
    metadata: safeJson(row.metadata_json, null),
    created_by_user_id: row.created_by_user_id ?? null,
    created_by_agent_id: row.created_by_agent_id ?? null,
    updated_by_user_id: row.updated_by_user_id ?? null,
    updated_by_agent_id: row.updated_by_agent_id ?? null,
    deleted_at: row.deleted_at ?? null,
    deleted_by_user_id: row.deleted_by_user_id ?? null,
    access_count: Number(row.access_count ?? 0),
    last_accessed_at: row.last_accessed_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(ftsRank !== null ? { score: ftsRank } : {}),
  }
}

export function serializeMemoryHistory(row) {
  if (!row) return null
  return {
    id: row.id,
    memory_id: row.memory_id ?? row.original_memory_id ?? null,
    original_memory_id: row.original_memory_id ?? row.memory_id ?? null,
    user_id: row.user_id ?? null,
    organization_id: row.organization_id ?? null,
    classification_status: row.classification_status ?? 'classified',
    action: row.action,
    actor_type: row.actor_type,
    actor_id: row.actor_id ?? null,
    actor_email: row.actor_email ?? null,
    reason: row.reason ?? null,
    previous: safeJson(row.previous_json, null),
    next: safeJson(row.next_json, null),
    created_at: row.created_at,
  }
}

function buildFtsQuery(rawQuery) {
  const words = String(rawQuery ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .slice(0, 8)
  if (!words.length) return { ftsQuery: null, terms: [] }
  const ftsQuery = words.map((w) => `"${w.replace(/"/g, '')}"*`).join(' OR ')
  return { ftsQuery, terms: words }
}

function isAllowedByAgentScope(row, { agentScope, agentId, projectId, taskId }) {
  if (!agentScope) return true
  if (!agentScope.read_scopes.includes(row.scope)) return false
  if (row.scope === 'project' && projectId && row.project_id && row.project_id !== projectId) return false
  if (row.scope === 'task' && taskId && row.task_id && row.task_id !== taskId) return false
  if (row.scope === 'agent' && !agentScope.read_other_agents && agentId && row.agent_id && row.agent_id !== agentId) {
    return false
  }
  return true
}

export function createMemoryEngine(adapter = dbAdapter) {
  const repo = new MemoryRepository(adapter)

  function resolveOrgContext(userId, requestedOrgId = null, actorType = 'user', runner = adapter) {
    const normRequested = typeof requestedOrgId === 'string' && requestedOrgId.trim()
      ? requestedOrgId.trim().toLowerCase()
      : null
    const userRow = repo.resolveUser(userId, runner)
    if (!userRow && actorType !== 'system') {
      throw new MemoryError('Usuario actor no encontrado para operación de memoria', 'invalid_user', 403)
    }
    if (userRow && actorType === 'user' && userRow.status !== 'active') {
      throw new MemoryError('La cuenta del usuario está desactivada', 'account_disabled', 403)
    }
    const effectiveOrg = userRow?.organization_id
      ? String(userRow.organization_id).trim().toLowerCase()
      : (normRequested || config.defaultOrganizationId)
    if (normRequested && userRow && effectiveOrg !== normRequested) {
      throw new MemoryError('Acceso denegado a organización ajena', 'organization_mismatch', 403)
    }
    return { organizationId: effectiveOrg, userRow }
  }

  function assertActorType(actorType) {
    const norm = String(actorType ?? 'user').trim().toLowerCase()
    if (!MEMORY_ACTOR_TYPES.has(norm)) {
      throw new MemoryError(
        `actor_type inválido "${norm}". Permitidos: ${[...MEMORY_ACTOR_TYPES].join(', ')}`,
        'invalid_actor_type',
        400,
      )
    }
    return norm
  }

  function assertScopeInvariants({ scope, projectId, taskId, agentId }) {
    if (!MEMORY_SCOPES.has(scope)) {
      throw new MemoryError(`Scope inválido "${scope}"`, 'invalid_memory_scope', 400)
    }
    if (scope === 'project' && !projectId) {
      throw new MemoryError('Las memorias con scope "project" requieren "project_id"', 'missing_project_id', 400)
    }
    if (scope === 'task' && !taskId) {
      throw new MemoryError('Las memorias con scope "task" requieren "task_id"', 'missing_task_id', 400)
    }
    if (scope === 'agent' && !agentId) {
      throw new MemoryError('Las memorias con scope "agent" requieren "agent_id"', 'missing_agent_id', 400)
    }
  }

  function validateReferences(tx, {
    userId,
    organizationId,
    memoryId = null,
    projectId = null,
    taskId = null,
    executionId = null,
    supersededBy = null,
  }) {
    if (projectId) {
      const proj = repo.resolveOwnedProject(projectId, { userId, organizationId }, tx)
      if (!proj) {
        throw new MemoryError('project_id inválido o fuera de tu organización/propiedad', 'invalid_project_ref', 403)
      }
    }
    if (taskId) {
      const task = repo.resolveOwnedTask(taskId, { userId, organizationId }, tx)
      if (!task) {
        throw new MemoryError('task_id inválido o fuera de tu organización/propiedad', 'invalid_task_ref', 403)
      }
      if (projectId && task.project_id !== projectId) {
        throw new MemoryError('task_id no pertenece al project_id especificado', 'task_project_mismatch', 400)
      }
    }
    if (executionId) {
      const exec = repo.resolveOwnedExecution(executionId, { userId, organizationId }, tx)
      if (!exec) {
        throw new MemoryError('execution_id inválido o fuera de tu organización/propiedad', 'invalid_execution_ref', 403)
      }
      if (projectId && exec.project_id !== projectId) {
        throw new MemoryError('execution_id no pertenece al project_id especificado', 'execution_project_mismatch', 400)
      }
      if (taskId && exec.task_id && exec.task_id !== taskId) {
        throw new MemoryError('execution_id no pertenece al task_id especificado', 'execution_task_mismatch', 400)
      }
    }
    if (supersededBy) {
      if (memoryId && supersededBy === memoryId) {
        throw new MemoryError('Una memoria no puede reemplazarse a sí misma', 'invalid_superseded_by', 400)
      }
      const target = repo.getById(supersededBy, { userId, organizationId, includeDeleted: false }, tx)
      if (!target) {
        throw new MemoryError('superseded_by inválido o inaccesible en esta organización', 'invalid_superseded_by', 403)
      }
    }
  }

  function createMemory({
    userId,
    organizationId = null,
    title,
    content,
    scope = 'global',
    lifecycle = 'working',
    projectId = null,
    taskId = null,
    agentId = null,
    executionId = null,
    tags = [],
    sourceType = 'user',
    sourceRef = null,
    confidence = null,
    retentionPolicy = null,
    expiresAt = null,
    metadata = null,
    actorType = 'user',
    actorId = null,
    reason = null,
  }) {
    const normActorType = assertActorType(actorType)
    const cleanTitle = typeof title === 'string' ? title.trim() : ''
    const cleanContent = typeof content === 'string' ? content.trim() : ''
    if (!cleanTitle || !cleanContent) {
      throw new MemoryError('Se requiere "title" y "content" para guardar una memoria', 'invalid_memory_payload', 400)
    }

    const normScope = String(scope || 'global').trim().toLowerCase()
    assertScopeInvariants({ scope: normScope, projectId, taskId, agentId })

    const normLifecycle = String(lifecycle || 'working').trim().toLowerCase()
    if (!MEMORY_LIFECYCLES.has(normLifecycle)) {
      throw new MemoryError(`Ciclo de vida inválido "${normLifecycle}"`, 'invalid_memory_lifecycle', 400)
    }

    const normSourceType = MEMORY_SOURCE_TYPES.has(String(sourceType).toLowerCase())
      ? String(sourceType).toLowerCase()
      : 'user'
    const defaultConf = normLifecycle === 'approved_decision' ? 0.95 : (normSourceType === 'user' ? 0.9 : 0.75)
    const finalConf = clampConfidence(confidence, defaultConf)

    const now = Date.now()
    const ret = resolveRetention({
      retentionPolicy,
      lifecycle: normLifecycle,
      customExpiresAt: expiresAt,
      now,
    })

    const cleanTags = normalizeTags(tags)
    const id = randomUUID()
    const effectiveActorId = actorId ?? (normActorType === 'user' ? String(userId) : (agentId ?? 'system'))

    return repo.transaction((tx) => {
      const { organizationId: orgId, userRow } = resolveOrgContext(userId, organizationId, normActorType, tx)
      validateReferences(tx, {
        userId,
        organizationId: orgId,
        projectId,
        taskId,
        executionId,
      })
      const inserted = repo.insertEntry(tx, {
        id,
        user_id: userId,
        organization_id: orgId,
        project_id: projectId,
        task_id: taskId,
        agent_id: agentId,
        execution_id: executionId,
        scope: normScope,
        lifecycle: normLifecycle,
        title: cleanTitle.slice(0, 180),
        content: cleanContent,
        tags_json: JSON.stringify(cleanTags),
        source_type: normSourceType,
        source_ref: sourceRef ? String(sourceRef).slice(0, 300) : null,
        confidence: finalConf,
        retention_policy: ret.retention_policy,
        expires_at: ret.expires_at,
        metadata_json: metadata ? JSON.stringify(metadata) : null,
        created_by_user_id: normActorType === 'user' ? userId : null,
        created_by_agent_id: normActorType === 'agent' || normActorType === 'coordinator' ? (agentId ?? effectiveActorId) : null,
        updated_by_user_id: normActorType === 'user' ? userId : null,
        updated_by_agent_id: normActorType === 'agent' || normActorType === 'coordinator' ? (agentId ?? effectiveActorId) : null,
        created_at: now,
        updated_at: now,
      })

      repo.insertHistory(tx, {
        memory_id: id,
        user_id: userId,
        organization_id: orgId,
        action: 'create',
        actor_type: normActorType,
        actor_id: effectiveActorId,
        actor_email: userRow?.email ?? null,
        reason: reason || `Memoria creada (${normLifecycle})`,
        previous_json: null,
        next_json: JSON.stringify({
          title: inserted.title,
          scope: inserted.scope,
          lifecycle: inserted.lifecycle,
          confidence: inserted.confidence,
          retention_policy: inserted.retention_policy,
        }),
        created_at: now,
      })

      return serializeMemory(inserted)
    })
  }

  function updateMemory({
    userId,
    organizationId = null,
    memoryId,
    patch = {},
    actorType = 'user',
    actorId = null,
    reason = null,
  }) {
    const normActorType = assertActorType(actorType)
    const now = Date.now()
    const effectiveActorId = actorId ?? String(userId)

    return repo.transaction((tx) => {
      const { organizationId: orgId, userRow } = resolveOrgContext(userId, organizationId, normActorType, tx)
      const existing = repo.getById(memoryId, { userId, organizationId: orgId }, tx)
      if (!existing) return null

      const nextTitle = typeof patch.title === 'string' && patch.title.trim()
        ? patch.title.trim().slice(0, 180)
        : existing.title
      const nextContent = typeof patch.content === 'string' && patch.content.trim()
        ? patch.content.trim()
        : existing.content
      const nextScope = typeof patch.scope === 'string' && patch.scope.trim()
        ? patch.scope.trim().toLowerCase()
        : existing.scope
      const nextProjectId = patch.project_id !== undefined ? (patch.project_id || null) : existing.project_id
      const nextTaskId = patch.task_id !== undefined ? (patch.task_id || null) : existing.task_id
      const nextAgentId = patch.agent_id !== undefined ? (patch.agent_id || null) : existing.agent_id
      assertScopeInvariants({
        scope: nextScope,
        projectId: nextProjectId,
        taskId: nextTaskId,
        agentId: nextAgentId,
      })

      const nextLifecycle = typeof patch.lifecycle === 'string' && patch.lifecycle.trim()
        ? patch.lifecycle.trim().toLowerCase()
        : existing.lifecycle
      if (!MEMORY_LIFECYCLES.has(nextLifecycle)) {
        throw new MemoryError(`Ciclo de vida inválido "${nextLifecycle}"`, 'invalid_memory_lifecycle', 400)
      }

      const nextSupersededBy = patch.superseded_by !== undefined ? (patch.superseded_by || null) : existing.superseded_by
      validateReferences(tx, {
        userId,
        organizationId: orgId,
        memoryId,
        projectId: patch.project_id !== undefined ? nextProjectId : null,
        taskId: patch.task_id !== undefined ? nextTaskId : null,
        supersededBy: patch.superseded_by !== undefined ? nextSupersededBy : null,
      })

      const nextTags = patch.tags !== undefined ? normalizeTags(patch.tags) : safeJson(existing.tags_json, [])
      const nextConfidence = patch.confidence !== undefined
        ? clampConfidence(patch.confidence, existing.confidence)
        : existing.confidence
      const ret = patch.retention_policy !== undefined || patch.expires_at !== undefined
        ? resolveRetention({
            retentionPolicy: patch.retention_policy ?? existing.retention_policy,
            lifecycle: nextLifecycle,
            customExpiresAt: patch.expires_at === null ? null : patch.expires_at,
            now,
          })
        : { retention_policy: existing.retention_policy, expires_at: existing.expires_at }

      const updated = repo.updateEntry(tx, memoryId, { userId, organizationId: orgId }, {
        title: nextTitle,
        content: nextContent,
        scope: nextScope,
        lifecycle: nextLifecycle,
        project_id: nextProjectId,
        task_id: nextTaskId,
        agent_id: nextAgentId,
        tags_json: JSON.stringify(nextTags),
        confidence: nextConfidence,
        retention_policy: ret.retention_policy,
        expires_at: ret.expires_at,
        superseded_by: nextSupersededBy,
        source_ref: patch.source_ref !== undefined ? (patch.source_ref ? String(patch.source_ref).slice(0, 300) : null) : existing.source_ref,
        metadata_json: patch.metadata !== undefined ? (patch.metadata ? JSON.stringify(patch.metadata) : null) : existing.metadata_json,
        updated_by_user_id: normActorType === 'user' ? userId : existing.updated_by_user_id,
        updated_by_agent_id: normActorType === 'agent' || normActorType === 'coordinator' ? effectiveActorId : existing.updated_by_agent_id,
        updated_at: now,
      })
      if (!updated) return null

      const action = existing.lifecycle !== nextLifecycle
        ? (nextLifecycle === 'obsolete' ? 'mark_obsolete' : 'lifecycle_change')
        : 'update'

      repo.insertHistory(tx, {
        memory_id: memoryId,
        user_id: userId,
        organization_id: orgId,
        action,
        actor_type: normActorType,
        actor_id: effectiveActorId,
        actor_email: userRow?.email ?? null,
        reason: reason || (action === 'mark_obsolete' ? 'Marcada como obsoleta' : 'Actualización de memoria'),
        previous_json: JSON.stringify({
          title: existing.title,
          scope: existing.scope,
          lifecycle: existing.lifecycle,
          confidence: existing.confidence,
          retention_policy: existing.retention_policy,
        }),
        next_json: JSON.stringify({
          title: updated.title,
          scope: updated.scope,
          lifecycle: updated.lifecycle,
          confidence: updated.confidence,
          retention_policy: updated.retention_policy,
        }),
        created_at: now,
      })

      return serializeMemory(updated)
    })
  }

  function markObsolete({
    userId,
    organizationId = null,
    memoryId,
    supersededBy = null,
    actorType = 'user',
    actorId = null,
    reason = 'Reemplazada o declarada obsoleta',
  }) {
    return updateMemory({
      userId,
      organizationId,
      memoryId,
      patch: { lifecycle: 'obsolete', superseded_by: supersededBy },
      actorType,
      actorId,
      reason,
    })
  }

  function deleteMemory({
    userId,
    organizationId = null,
    memoryId,
    actorType = 'user',
    actorId = null,
    reason = null,
  }) {
    const normActorType = assertActorType(actorType)
    const now = Date.now()
    const effectiveActorId = actorId ?? String(userId)

    return repo.transaction((tx) => {
      const { organizationId: orgId, userRow } = resolveOrgContext(userId, organizationId, normActorType, tx)
      const existing = repo.getById(memoryId, { userId, organizationId: orgId }, tx)
      if (!existing) return false

      repo.softDeleteById(tx, {
        id: memoryId,
        userId,
        organizationId: orgId,
        deletedAt: now,
        deletedByUserId: userId,
        updatedByUserId: normActorType === 'user' ? userId : existing.updated_by_user_id,
        updatedAt: now,
      })

      repo.insertHistory(tx, {
        memory_id: memoryId,
        user_id: userId,
        organization_id: orgId,
        action: 'delete',
        actor_type: normActorType,
        actor_id: effectiveActorId,
        actor_email: userRow?.email ?? null,
        reason: reason || 'Baja lógica de memoria',
        previous_json: JSON.stringify({
          title: existing.title,
          scope: existing.scope,
          lifecycle: existing.lifecycle,
          deleted_at: existing.deleted_at ?? null,
        }),
        next_json: JSON.stringify({
          lifecycle: existing.lifecycle,
          deleted_at: now,
          deleted_by_user_id: userId,
        }),
        created_at: now,
      })

      return true
    })
  }

  function sweepExpiredMemories(userId, { organizationId = null, includeGlobal = true } = {}) {
    const now = Date.now()
    const sweptIds = []
    repo.transaction((tx) => {
      const { organizationId: orgId, userRow } = resolveOrgContext(userId, organizationId, 'user', tx)
      const expired = repo.findExpiredActive({ userId, organizationId: orgId, includeGlobal, now }, tx)
      for (const row of expired) {
        const updated = repo.updateEntry(tx, row.id, { userId, organizationId: orgId }, {
          lifecycle: 'obsolete',
          updated_at: now,
        })
        if (!updated) continue
        repo.insertHistory(tx, {
          memory_id: row.id,
          user_id: userId,
          organization_id: orgId,
          action: 'expire',
          actor_type: 'system',
          actor_id: 'retention_sweep',
          actor_email: userRow?.email ?? null,
          reason: `Expiración automática por política "${row.retention_policy}"`,
          previous_json: JSON.stringify({ lifecycle: row.lifecycle, expires_at: row.expires_at }),
          next_json: JSON.stringify({ lifecycle: 'obsolete' }),
          created_at: now,
        })
        sweptIds.push(row.id)
      }
    })
    return { swept: sweptIds.length, ids: sweptIds }
  }

  function getMemory(userId, memoryId, { organizationId = null, includeDeleted = false } = {}) {
    const { organizationId: orgId } = resolveOrgContext(userId, organizationId, 'user')
    const row = repo.getById(memoryId, { userId, organizationId: orgId, includeDeleted })
    return row ? serializeMemory(row) : null
  }

  function getMemoryWithHistory(userId, memoryId, { organizationId = null, includeDeleted = false } = {}) {
    const { organizationId: orgId } = resolveOrgContext(userId, organizationId, 'user')
    const row = repo.getById(memoryId, { userId, organizationId: orgId, includeDeleted })
    if (!row) return null
    const history = repo.listHistory(memoryId, orgId).map(serializeMemoryHistory)
    return {
      memory: serializeMemory(row),
      history,
    }
  }

  function listMemories({
    userId,
    organizationId = null,
    scope = null,
    lifecycle = null,
    projectId = null,
    taskId = null,
    agentId = null,
    includeObsolete = false,
    includeExpired = false,
    limit = 100,
    offset = 0,
  }) {
    const { organizationId: orgId } = resolveOrgContext(userId, organizationId, 'user')
    const rows = repo.listFiltered({
      userId,
      organizationId: orgId,
      scope,
      lifecycle,
      projectId,
      taskId,
      agentId,
      includeObsolete,
      includeExpired,
      limit,
      offset,
    })
    return rows.map((r) => serializeMemory(r))
  }

  /**
   * Contextual top-K retrieval for agents and UI search:
   * excludes soft-deleted, obsolete & expired entries by default, enforces organization + agent memory scope,
   * and ranks FTS5 matches + lifecycle weight + confidence + project/task match + recency.
   */
  function searchMemories({
    userId,
    organizationId = null,
    query = '',
    projectId = null,
    taskId = null,
    agentId = null,
    agentScope = null,
    scope = null,
    lifecycle = null,
    includeObsolete = false,
    includeExpired = false,
    topK = 8,
    trackAccess = false,
  }) {
    const now = Date.now()
    const { organizationId: orgId } = resolveOrgContext(userId, organizationId, 'user')
    const { ftsQuery, terms } = buildFtsQuery(query)
    let candidates = []

    if (ftsQuery && repo.hasFts5) {
      try {
        candidates = repo.searchFts({ userId, organizationId: orgId, ftsQuery, includeObsolete, includeExpired, now, limit: 60 })
      } catch {
        candidates = []
      }
    }

    if (!candidates.length && terms.length > 0) {
      candidates = repo.searchLike({ userId, organizationId: orgId, terms, includeObsolete, includeExpired, now, limit: 60 })
    }

    // Always supplement with recent high-priority operational/approved context for project/global when doing agent recall
    if (!candidates.length || (!terms.length && (projectId || agentScope))) {
      const fallbackRows = repo.listFiltered({
        userId,
        organizationId: orgId,
        scope,
        lifecycle,
        includeObsolete,
        includeExpired,
        now,
        limit: 60,
      })
      const seen = new Set(candidates.map((c) => c.id))
      for (const r of fallbackRows) {
        if (!seen.has(r.id)) candidates.push({ ...r, fts_rank: 0 })
      }
    }

    const k = Math.max(1, Math.min(30, Number(topK) || 8))
    const scored = []
    for (const row of candidates) {
      if (scope && row.scope !== scope) continue
      if (lifecycle && row.lifecycle !== lifecycle) continue
      if (!isAllowedByAgentScope(row, { agentScope, agentId, projectId, taskId })) continue

      const lifeWeight = LIFECYCLE_WEIGHT[row.lifecycle] ?? 1
      const conf = Number(row.confidence ?? 0.8)
      const ftsBoost = row.fts_rank !== undefined && row.fts_rank < 0
        ? Math.min(3, Math.abs(Number(row.fts_rank)))
        : (terms.length ? 0.5 : 0)
      const projBoost = projectId && row.project_id === projectId ? 1.25 : 0
      const taskBoost = taskId && row.task_id === taskId ? 0.9 : 0
      const ageDays = Math.max(0, (now - Number(row.updated_at || now)) / 86_400_000)
      const recencyBoost = 1 / (1 + ageDays / 14)

      const score = Number(((ftsBoost * 1.4 + projBoost + taskBoost + recencyBoost) * lifeWeight * (0.5 + 0.5 * conf)).toFixed(4))
      scored.push({ row, score })
    }

    scored.sort((a, b) => b.score - a.score || b.row.updated_at - a.row.updated_at)
    const top = scored.slice(0, k)

    if (trackAccess && top.length > 0) {
      try {
        repo.recordAccess(top.map((t) => t.row.id), orgId, now)
      } catch {
        /* non-fatal */
      }
    }

    return top.map(({ row, score }) => serializeMemory(row, { ftsRank: score }))
  }

  function stats(userId, organizationId = null) {
    const { organizationId: orgId } = resolveOrgContext(userId, organizationId, 'user')
    return repo.statsByOrgAndUser({ userId, organizationId: orgId })
  }

  return {
    createMemory,
    updateMemory,
    markObsolete,
    deleteMemory,
    sweepExpiredMemories,
    getMemory,
    getMemoryWithHistory,
    listMemories,
    searchMemories,
    stats,
  }
}

export const memoryEngine = createMemoryEngine(dbAdapter)
