import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { db } from '../lib/db.js'
import { requireAuth, requireRole } from '../lib/auth.js'
import { BUILTIN_AGENTS, getAgentForUser, getDefaultAllowedTools, getDefaultMemoryScope, listAgentsForUser, serializeAgent } from '../agents/registry.js'
import { normalizeAgentMemoryScope } from '../memory/engine.js'
import { ROUTING_PROFILES } from '../router/profiles.js'
import { TOOL_CATALOG } from '../tools/registry.js'

const VALID_TOOL_NAMES = new Set(TOOL_CATALOG.map((t) => t.name))

function sanitizeAllowedTools(raw) {
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.map((t) => String(t).trim()).filter((t) => VALID_TOOL_NAMES.has(t)))]
}

export const agentsRouter = Router()
agentsRouter.use(requireAuth)
agentsRouter.use((req, res, next) => (req.method === 'GET' ? next() : requireRole('owner', 'operator')(req, res, next)))

function validProfile(raw, fallback = 'balanced') {
  if (typeof raw !== 'string') return fallback
  const id = raw.trim().toLowerCase()
  return ROUTING_PROFILES[id] ? id : fallback
}

agentsRouter.get('/', (req, res) => {
  res.json({ agents: listAgentsForUser(req.user.id) })
})

agentsRouter.post('/', (req, res) => {
  const body = req.body ?? {}
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const role = typeof body.role === 'string' ? body.role.trim() : ''
  const systemPrompt = typeof body.system_prompt === 'string' ? body.system_prompt.trim() : ''
  if (!name || !role || !systemPrompt) {
    return res.status(400).json({ error: { message: 'Se requiere name, role y system_prompt', type: 'invalid_request_error' } })
  }

  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32)
  const baseId = slug || 'agent'
  const exists = db.prepare('SELECT id FROM agents WHERE id = ?').get(baseId)
  const id = exists ? `${baseId}-${randomUUID().slice(0, 6)}` : baseId

  const now = Date.now()
  const maxTokens = Number.isFinite(Number(body.max_tokens)) && Number(body.max_tokens) >= 128
    ? Math.min(32768, Math.round(Number(body.max_tokens)))
    : 2048
  const temperature = Number.isFinite(Number(body.temperature))
    ? Math.max(0, Math.min(1.5, Number(body.temperature)))
    : 0.3
  const maxRetries = Number.isFinite(Number(body.max_retries))
    ? Math.max(0, Math.min(5, Math.round(Number(body.max_retries))))
    : 2
  const capabilities = Array.isArray(body.capabilities)
    ? body.capabilities.map((c) => String(c).trim()).filter(Boolean)
    : []
  const toolsEnabled = body.tools_enabled === undefined ? 1 : (body.tools_enabled ? 1 : 0)
  const allowedTools = sanitizeAllowedTools(body.allowed_tools)
  const memoryScope = normalizeAgentMemoryScope(body.memory_scope, id)
  const maxMemoryItems = Number.isFinite(Number(body.max_memory_items))
    ? Math.max(0, Math.min(20, Math.round(Number(body.max_memory_items))))
    : 6

  db.prepare(`
    INSERT INTO agents (
      id, user_id, name, role, description, system_prompt,
      route_profile, preferred_model, max_tokens, temperature, max_retries,
      capabilities_json, tools_enabled, allowed_tools_json, memory_scope_json, max_memory_items,
      enabled, source, customized, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'custom', 1, ?, ?)
  `).run(
    id,
    req.user.id,
    name.slice(0, 80),
    role.slice(0, 140),
    typeof body.description === 'string' ? body.description.trim().slice(0, 400) : '',
    systemPrompt,
    validProfile(body.route_profile, 'balanced'),
    typeof body.preferred_model === 'string' && body.preferred_model.trim() ? body.preferred_model.trim() : 'auto',
    maxTokens,
    temperature,
    maxRetries,
    JSON.stringify(capabilities),
    toolsEnabled,
    JSON.stringify(allowedTools),
    JSON.stringify(memoryScope),
    maxMemoryItems,
    now,
    now,
  )

  res.status(201).json({ agent: getAgentForUser(id, req.user.id) })
})

agentsRouter.patch('/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM agents WHERE id = ? AND (user_id IS NULL OR user_id = ?)').get(req.params.id, req.user.id)
  if (!existing) {
    return res.status(404).json({ error: { message: 'Agente no encontrado', type: 'invalid_request_error' } })
  }
  if (existing.source === 'builtin' && req.user.role !== 'owner') {
    return res.status(403).json({
      error: { message: 'Solo el propietario (owner) puede modificar agentes integrados', type: 'forbidden' },
    })
  }

  const body = req.body ?? {}
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : existing.name
  const role = typeof body.role === 'string' && body.role.trim() ? body.role.trim().slice(0, 140) : existing.role
  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 400) : existing.description
  const systemPrompt = typeof body.system_prompt === 'string' && body.system_prompt.trim()
    ? body.system_prompt.trim()
    : existing.system_prompt
  const routeProfile = body.route_profile !== undefined
    ? validProfile(body.route_profile, existing.route_profile)
    : existing.route_profile
  const preferredModel = typeof body.preferred_model === 'string' && body.preferred_model.trim()
    ? body.preferred_model.trim()
    : existing.preferred_model
  const maxTokens = body.max_tokens !== undefined && Number.isFinite(Number(body.max_tokens)) && Number(body.max_tokens) >= 128
    ? Math.min(32768, Math.round(Number(body.max_tokens)))
    : existing.max_tokens
  const temperature = body.temperature !== undefined && Number.isFinite(Number(body.temperature))
    ? Math.max(0, Math.min(1.5, Number(body.temperature)))
    : existing.temperature
  const maxRetries = body.max_retries !== undefined && Number.isFinite(Number(body.max_retries))
    ? Math.max(0, Math.min(5, Math.round(Number(body.max_retries))))
    : existing.max_retries
  const enabled = body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled
  const capabilitiesJson = Array.isArray(body.capabilities)
    ? JSON.stringify(body.capabilities.map((c) => String(c).trim()).filter(Boolean))
    : existing.capabilities_json
  const toolsEnabled = body.tools_enabled !== undefined ? (body.tools_enabled ? 1 : 0) : (existing.tools_enabled ?? 1)
  const allowedToolsJson = Array.isArray(body.allowed_tools)
    ? JSON.stringify(sanitizeAllowedTools(body.allowed_tools))
    : existing.allowed_tools_json
  const memoryScopeJson = body.memory_scope !== undefined
    ? JSON.stringify(normalizeAgentMemoryScope(body.memory_scope, existing.id))
    : existing.memory_scope_json
  const maxMemoryItems = body.max_memory_items !== undefined && Number.isFinite(Number(body.max_memory_items))
    ? Math.max(0, Math.min(20, Math.round(Number(body.max_memory_items))))
    : (existing.max_memory_items ?? 6)

  if (existing.id === 'coordinator' && enabled === 0) {
    return res.status(400).json({ error: { message: 'El agente Coordinator no puede deshabilitarse', type: 'invalid_request_error' } })
  }

  db.prepare(`
    UPDATE agents
    SET name = ?, role = ?, description = ?, system_prompt = ?,
        route_profile = ?, preferred_model = ?, max_tokens = ?, temperature = ?, max_retries = ?,
        capabilities_json = ?, tools_enabled = ?, allowed_tools_json = ?, memory_scope_json = ?, max_memory_items = ?,
        enabled = ?, customized = 1, updated_at = ?
    WHERE id = ?
  `).run(
    name,
    role,
    description,
    systemPrompt,
    routeProfile,
    preferredModel,
    maxTokens,
    temperature,
    maxRetries,
    capabilitiesJson,
    toolsEnabled,
    allowedToolsJson,
    memoryScopeJson,
    maxMemoryItems,
    enabled,
    Date.now(),
    existing.id,
  )

  res.json({ agent: serializeAgent(db.prepare('SELECT * FROM agents WHERE id = ?').get(existing.id)) })
})

agentsRouter.post('/:id/reset', (req, res) => {
  if (req.user.role !== 'owner') {
    return res.status(403).json({
      error: { message: 'Solo el propietario (owner) puede restablecer agentes integrados', type: 'forbidden' },
    })
  }
  const builtin = BUILTIN_AGENTS.find((a) => a.id === req.params.id)
  if (!builtin) {
    return res.status(404).json({ error: { message: 'Solo se pueden restaurar agentes integrados', type: 'invalid_request_error' } })
  }
  const now = Date.now()
  const defaultAllowedTools = getDefaultAllowedTools(builtin.id)
  const defaultMemoryScope = getDefaultMemoryScope(builtin.id)
  db.prepare(`
    UPDATE agents
    SET name = ?, role = ?, description = ?, system_prompt = ?,
        route_profile = ?, preferred_model = ?, max_tokens = ?, temperature = ?, max_retries = ?,
        capabilities_json = ?, tools_enabled = 1, allowed_tools_json = ?, memory_scope_json = ?, max_memory_items = 6,
        enabled = 1, customized = 0, updated_at = ?
    WHERE id = ?
  `).run(
    builtin.name,
    builtin.role,
    builtin.description,
    builtin.system_prompt,
    builtin.route_profile,
    builtin.preferred_model,
    builtin.max_tokens,
    builtin.temperature,
    builtin.max_retries,
    JSON.stringify(builtin.capabilities),
    JSON.stringify(defaultAllowedTools),
    JSON.stringify(defaultMemoryScope),
    now,
    builtin.id,
  )
  res.json({ agent: serializeAgent(db.prepare('SELECT * FROM agents WHERE id = ?').get(builtin.id)) })
})

agentsRouter.delete('/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id)
  if (!existing) {
    return res.status(404).json({ error: { message: 'Agente no encontrado', type: 'invalid_request_error' } })
  }
  if (existing.source !== 'custom' || existing.user_id !== req.user.id) {
    return res.status(400).json({ error: { message: 'No se pueden eliminar los agentes integrados', type: 'invalid_request_error' } })
  }
  db.prepare('DELETE FROM agents WHERE id = ? AND user_id = ?').run(existing.id, req.user.id)
  res.json({ ok: true })
})
