export type UserRole = 'owner' | 'operator' | 'viewer'

export type User = { id: number; email: string; role?: UserRole }

export type Provider = {
  id: string
  name: string
  base_url: string
  signup_url: string | null
  docs_url: string | null
  needs_key: boolean
  notes: string | null
  model_count: number
  total_requests: number
  routable: boolean
  key_stored: boolean
  key_label: string | null
  key_added_at: number | null
}

export type ModelRow = {
  model_id: string
  label: string | null
  context_length: number | null
  rpm: number | null
  requests_per_day: number | null
  tokens_per_day: number | null
  verified_at: number | null
  provider_id: string
  provider_name: string
  needs_key: number
}

export type RoutableModel = { id: string; provider: string; owned_by: string; context_length: number | null }

export type ProbeResult = {
  provider_id: string
  ok: boolean
  http_status: number | null
  latency_ms: number | null
  models_seen: number | null
  new_models: string[]
  error: string | null
}

export type UsageSummary = {
  since: number
  requests: number
  tokens: number
  ok_rate: number | null
  avg_latency_ms: number
  by_provider: { provider_id: string; requests: number; ok: number; tokens: number }[]
  recent: {
    model: string; provider_id: string; status: string; http_status: number | null
    latency_ms: number | null; prompt_tokens: number | null; completion_tokens: number | null
    error: string | null; created_at: number
  }[]
}

export type Conversation = {
  id: string
  title: string | null
  model: string | null
  system_prompt?: string | null
  route_profile?: string | null
  max_tokens?: number | null
  created_at: number
  updated_at: number
  message_count: number
}

export type MessageMetadata = {
  route_profile?: string
  route_reason?: string
  latency_ms?: number
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
}

export type ChatMessage = {
  id?: number
  role: 'system' | 'user' | 'assistant'
  content: string
  reasoning?: string
  provider_id?: string
  model_id?: string
  metadata?: MessageMetadata | null
  created_at?: number
}

export type RoutingProfile = {
  id: string
  label: string
  description: string
  weights: Record<string, number>
  min_context: number
  strict_free: boolean
}

export type ProvenanceLevel = 'measured' | 'inherited' | 'declared' | 'estimated' | 'unknown'

export type RouteProvenance = {
  latency: ProvenanceLevel
  speed: ProvenanceLevel
  reliability: ProvenanceLevel
  headroom: ProvenanceLevel
  limits: ProvenanceLevel
  capability: ProvenanceLevel
  context: ProvenanceLevel
  tools: ProvenanceLevel
  reasoning: ProvenanceLevel
  vision: ProvenanceLevel
  json: ProvenanceLevel
  cost: ProvenanceLevel
}

export type RoutePreviewCandidate = {
  rank: number
  provider_id: string
  provider_name: string
  model_id: string
  context_length: number | null
  available: boolean
  status: string
  score: number
  breakdown: {
    availability: number
    reliability: number
    speed: number
    headroom: number
    capability: number
    cost: number
  }
  cost_tier: string
  cost_basis: 'declared_free' | 'anonymous_keyless' | 'declared_paid' | 'credits_tier' | 'unknown'
  provenance: RouteProvenance
  rpm_limit: number | null
  observed: {
    requests: number
    latency_samples?: number
    success_rate: number | null
    avg_latency_ms: number | null
  }
  headroom: number | null
  reason: string
}

export type RoutePreview = {
  model: string
  profile: { id: string; label: string; description: string; weights: Record<string, number> }
  prompt_tokens: number
  selected: (Omit<RoutePreviewCandidate, 'rank' | 'available'> & { profile: string }) | null
  ranked: RoutePreviewCandidate[]
}

export type MemoryScope = 'global' | 'project' | 'agent' | 'task'
export type MemoryLifecycle = 'ephemeral' | 'working' | 'operational' | 'permanent' | 'approved_decision' | 'obsolete'
export type MemoryRetentionPolicy = 'session' | 'days_7' | 'days_30' | 'days_90' | 'indefinite'

export type AgentMemoryScope = {
  read_scopes: MemoryScope[]
  write_scopes: MemoryScope[]
  read_other_agents: boolean
}

export type MemoryEntry = {
  id: string
  user_id: number
  project_id: string | null
  task_id: string | null
  agent_id: string | null
  execution_id: string | null
  scope: MemoryScope
  lifecycle: MemoryLifecycle
  title: string
  content: string
  tags: string[]
  source_type: 'user' | 'agent' | 'coordinator' | 'system' | 'tool' | 'import'
  source_ref: string | null
  confidence: number
  retention_policy: MemoryRetentionPolicy
  expires_at: number | null
  superseded_by: string | null
  metadata: Record<string, unknown> | null
  created_by_user_id: number | null
  created_by_agent_id: string | null
  updated_by_user_id: number | null
  updated_by_agent_id: string | null
  access_count: number
  last_accessed_at: number | null
  created_at: number
  updated_at: number
  score?: number
}

export type MemoryHistoryEntry = {
  id: string
  memory_id: string
  user_id: number
  action: string
  actor_type: string
  actor_id: string | null
  reason: string | null
  previous: Record<string, unknown> | null
  next: Record<string, unknown> | null
  created_at: number
}

export type MemoryStats = {
  rows: { lifecycle: MemoryLifecycle; scope: MemoryScope; count: number }[]
  expired_pending_sweep: number
}

export type Agent = {
  id: string
  user_id: number | null
  name: string
  role: string
  description: string
  system_prompt: string
  route_profile: string
  preferred_model: string
  max_tokens: number
  temperature: number
  max_retries: number
  capabilities: string[]
  tools_enabled?: boolean
  allowed_tools?: string[]
  memory_scope?: AgentMemoryScope
  max_memory_items?: number
  enabled: boolean
  source: 'builtin' | 'custom'
  customized: boolean
  runs_count: number
  success_count: number
  created_at: number
  updated_at: number
}

export type OrganizationAssignment = {
  id: string
  organization_id: string
  department_id: string
  agent_id: string
  agent_name: string
  agent_role: string
  agent_source: 'builtin' | 'custom'
  assignment_title: string
  is_department_head: number
  reports_to_assignment_id: string | null
  reports_to_title: string | null
  reports_to_agent_id: string | null
  mission: string | null
  instructions: string | null
  responsibilities: string[]
  delegation_policy: { approval_mode: 'strict' | 'owner_approval'; allow_cross_department: false; max_specialists: number }
  enabled: number
  created_at: number
  updated_at: number
}

export type OrganizationDepartment = {
  id: string
  organization_id: string
  parent_department_id: string | null
  parent_name: string | null
  code: string
  name: string
  description: string
  status: 'active' | 'disabled'
  created_at: number
  updated_at: number
  assignments: OrganizationAssignment[]
}

export type OrganizationStructure = {
  organization: { id: string; name: string; status: 'active' | 'disabled' } | null
  departments: OrganizationDepartment[]
}

export type DepartmentDirectorMemory = { id: string; category: 'decision' | 'strategy' | 'project' | 'lesson' | 'context' | 'pending'; visibility: 'private' | 'shared_dgo'; title: string; content: string; source_ref: string | null; confidence: number; status: 'active' | 'archived'; created_at: number; updated_at: number; archived_at: number | null }

export type DepartmentDirectorMemoryProposal = {
  id: string
  conversation_id: string | null
  source_ref: string | null
  category: 'decision' | 'strategy' | 'project' | 'lesson' | 'context' | 'pending'
  visibility: 'private' | 'shared_dgo'
  title: string
  content: string
  confidence: number
  status: 'pending' | 'approved' | 'rejected'
  review_reason: string | null
  created_at: number
  reviewed_at: number | null
  applied_memory_id: string | null
}

export type DepartmentReport = {
  id: string
  source_project_id: string | null
  source_execution_id: string | null
  category: 'summary' | 'progress' | 'decision' | 'risk' | 'need'
  priority: 'low' | 'normal' | 'high' | 'critical'
  title: string
  summary: string
  details: string
  status: 'draft' | 'published' | 'archived'
  created_at: number
  updated_at: number
  published_at: number | null
}

export type DepartmentCollaborationRequest = {
  id: string
  source_department_id: string
  source_department_name: string
  target_department_id: string
  target_department_name: string
  title: string
  justification: string
  requested_scope: string
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'
  decision_note: string
  receiver_decision: 'accepted' | 'rejected' | null
  receiver_note: string | null
  receiver_responded_at: number | null
  created_at: number
  updated_at: number
  reviewed_at: number | null
}

export type DepartmentOffice = {
  organization: { id: string; name: string }
  department: OrganizationDepartment
  director: {
    assignment_id: string
    agent_id: string
    agent_name: string
    assignment_title: string
    mission: string
    responsibilities: string[]
  }
  team: Array<{ id: string; assignment_title: string; agent_id: string; agent_name: string; agent_role: string }>
  conversation_id: string | null
  messages: Array<{ id: number; role: 'user' | 'assistant'; content: string; created_at: number }>
  memories: DepartmentDirectorMemory[]
  memory_proposals: DepartmentDirectorMemoryProposal[]
  reports: DepartmentReport[]
  collaboration_requests: DepartmentCollaborationRequest[]
  collaboration_targets: Array<{ id: string; name: string }>
  received_collaboration_requests: DepartmentCollaborationRequest[]
}

export type TaskRoutingDecision = {
  agent_id: string
  effective_profile: string
  requested_model: string
  assigned_model: string | null
  available: boolean
  resolved_provider_id: string | null
  resolved_provider_name: string | null
  resolved_model_id: string | null
  status: string
  score: number | null
  cost_tier: string | null
  cost_basis: string | null
  capabilities?: Record<string, boolean | null> | null
  provenance?: Record<string, string> | null
  fallback_from?: string | null
  reason: string
  decided_at: number
}

export type PlanAuditDecisions = {
  execution_id?: string
  coordinator_provider_id?: string | null
  coordinator_model_id?: string | null
  coordinator_profile?: string | null
  summary?: string
  scope?: string
  generated_at?: number
  approved_at?: number | null
  approved_task_count?: number
  task_decisions?: {
    task_id: string
    key: string
    title: string
    agent_id: string
    priority: string
    depends_on: string[]
    rationale?: string | null
    routing: TaskRoutingDecision
  }[]
}

export type Project = {
  id: string
  user_id: number
  name: string
  objective: string
  context_text: string | null
  mode: 'auto' | 'manual'
  plan_status: 'none' | 'planning' | 'draft' | 'approved' | 'failed'
  plan_summary: string | null
  plan_scope: string | null
  plan_decisions: PlanAuditDecisions | null
  approved_at: number | null
  status: 'active' | 'running' | 'paused' | 'completed' | 'failed' | 'archived'
  default_model: string | null
  default_profile: string | null
  workspace_path?: string | null
  workspace_policy?: { approval_mode?: 'balanced' | 'strict' } | null
  task_count?: number
  completed_tasks?: number
  execution_count?: number
  artifact_count?: number
  created_at: number
  updated_at: number
}

export type ProjectTask = {
  id: string
  project_id: string
  parent_task_id: string | null
  seq: number
  title: string
  description: string
  assigned_agent_id: string | null
  depends_on: string[]
  priority: 'low' | 'normal' | 'high' | 'critical'
  status: 'pending' | 'planned' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'
  route_profile: string | null
  model: string | null
  max_retries: number
  routing_decision: TaskRoutingDecision | null
  result_summary: string | null
  error: string | null
  created_at: number
  updated_at: number
}

export type ExecutionPlan = {
  summary: string
  scope?: string
  subtasks?: {
    key: string
    title: string
    description: string
    agent_id: string
    depends_on: string[]
    priority: string
    deliverable_kind: string
  }[]
  tasks?: {
    key: string
    title: string
    description: string
    agent_id: string
    depends_on: string[]
    priority: string
    deliverable_kind: string
    rationale?: string
  }[]
}

export type ExecutionStepAttempt = {
  attempt: number
  status: 'completed' | 'failed'
  provider_id: string | null
  model_id: string | null
  route_profile: string | null
  latency_ms: number | null
  prompt_tokens?: number
  completion_tokens?: number
  error?: string
  retryable?: boolean
}

export type ExecutionStep = {
  id: string
  execution_id: string
  task_id: string | null
  step_index: number
  phase: 'plan' | 'delegate' | 'consolidate' | 'direct'
  agent_id: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped'
  attempt: number
  max_attempts: number
  input: Record<string, unknown> | null
  output_text: string | null
  reasoning: string | null
  provider_id: string | null
  model_id: string | null
  route_profile: string | null
  route_reason: string | null
  cost_tier: string | null
  latency_ms: number | null
  prompt_tokens: number | null
  completion_tokens: number | null
  attempts_log: ExecutionStepAttempt[]
  tool_calls?: {
    round?: number
    tool_name: string
    args?: Record<string, unknown>
    ok: boolean
    status?: string
    risk_level?: string
    exit_code?: number | null
    error?: string | null
    duration_ms?: number | null
  }[]
  error: string | null
  started_at: number | null
  finished_at: number | null
}

export type ExecutionArtifact = {
  id: string
  project_id: string
  task_id: string | null
  execution_id: string | null
  step_id: string | null
  agent_id: string | null
  kind: string
  title: string
  mime_type: string
  content: string
  metadata: Record<string, unknown> | null
  created_at: number
}

export type ToolCatalogItem = {
  name: string
  category: string
  default_risk: 'safe' | 'sensitive' | 'destructive' | 'external'
  description: string
  parameters: Record<string, unknown>
}

export type ToolExecution = {
  id: string
  user_id: number
  project_id: string | null
  task_id: string | null
  execution_id: string | null
  step_id: string | null
  agent_id: string | null
  tool_name: string
  category: string
  args: Record<string, unknown>
  workspace_path: string
  risk_level: 'safe' | 'sensitive' | 'destructive' | 'external'
  status: 'pending_approval' | 'completed' | 'failed' | 'blocked' | 'rejected' | 'timed_out'
  approval_id: string | null
  output: unknown
  stdout: string | null
  stderr: string | null
  exit_code: number | null
  error: string | null
  duration_ms: number | null
  created_at: number
  updated_at: number
}

export type HumanApproval = {
  id: string
  user_id: number
  project_id: string | null
  task_id: string | null
  execution_id: string | null
  step_id: string | null
  tool_execution_id: string | null
  agent_id: string | null
  tool_name: string
  category: string
  risk_level: 'safe' | 'sensitive' | 'destructive' | 'external'
  status: 'pending' | 'approved' | 'consumed' | 'rejected' | 'cancelled'
  title: string
  summary: string
  payload: Record<string, unknown>
  decision_note: string | null
  decided_by: number | null
  decided_at: number | null
  consumed_at?: number | null
  created_at: number
}

export type ExecutionSummary = {
  id: string
  project_id: string
  task_id: string | null
  parent_execution_id?: string | null
  coordinator_agent_id: string
  mode: string
  status: 'queued' | 'planning' | 'running' | 'waiting_approval' | 'consolidating' | 'paused' | 'completed' | 'failed' | 'cancelled'
  plan: ExecutionPlan | null
  final_output: string | null
  error: string | null
  attempts: number
  total_steps: number
  completed_steps: number
  failed_steps: number
  started_at: number | null
  finished_at: number | null
  created_at: number
  updated_at: number
}

export type ExecutionDetails = ExecutionSummary & {
  lineage_execution_ids?: string[]
  task: ProjectTask | null
  subtasks: ProjectTask[]
  steps: ExecutionStep[]
  artifacts: ExecutionArtifact[]
  tool_executions?: ToolExecution[]
  approvals?: HumanApproval[]
}

export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  })
  if (res.status === 204) return undefined as T
  const text = await res.text()
  let body: unknown = null
  try { body = text ? JSON.parse(text) : null } catch { body = { error: { message: text } } }
  if (!res.ok) {
    const message = (body as { error?: { message?: string } })?.error?.message ?? `Error ${res.status}`
    throw new ApiError(message, res.status)
  }
  return body as T
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, data?: unknown) => request<T>(path, { method: 'POST', body: JSON.stringify(data ?? {}) }),
  put: <T>(path: string, data?: unknown) => request<T>(path, { method: 'PUT', body: JSON.stringify(data ?? {}) }),
  patch: <T>(path: string, data?: unknown) => request<T>(path, { method: 'PATCH', body: JSON.stringify(data ?? {}) }),
  del: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
}

export type StreamMeta = {
  provider_id?: string
  model_id?: string
  route_profile?: string
  route_reason?: string
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
}

/**
 * Streams a chat completion, calling onDelta with reasoning and answer text as
 * they arrive. Reasoning and content are separate channels because several free
 * models emit thinking tokens first and leave `content` empty until the end.
 */
export async function streamCompletion(
  body: {
    model: string
    messages: { role: 'system' | 'user' | 'assistant'; content: string }[]
    stream: true
    max_tokens?: number
    route_profile?: string
  },
  handlers: {
    onMeta?: (meta: StreamMeta) => void
    onReasoning?: (piece: string) => void
    onContent?: (piece: string) => void
    signal?: AbortSignal
  },
): Promise<StreamMeta> {
  const res = await fetch('/v1/chat/completions', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: handlers.signal,
  })
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '')
    let message = `Error ${res.status}`
    try { message = JSON.parse(text)?.error?.message ?? message } catch { /* keep status text */ }
    throw new ApiError(message, res.status)
  }

  const meta: StreamMeta = {
    provider_id: res.headers.get('x-provider') || undefined,
    model_id: res.headers.get('x-model') || undefined,
    route_profile: res.headers.get('x-route-profile') || undefined,
    route_reason: res.headers.get('x-route-reason') || undefined,
  }
  handlers.onMeta?.(meta)

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let nl: number
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') return meta
      let chunk: Record<string, unknown>
      try { chunk = JSON.parse(payload) } catch { continue }
      const err = (chunk as { error?: { message?: string } }).error
      if (err) throw new ApiError(err.message ?? 'Error del proveedor', 502)
      if (typeof chunk.provider === 'string' && !meta.provider_id) {
        meta.provider_id = chunk.provider
      }
      if (chunk.usage && typeof chunk.usage === 'object') {
        meta.usage = chunk.usage as StreamMeta['usage']
      }
      const delta = (chunk as { choices?: { delta?: Record<string, string> }[] }).choices?.[0]?.delta
      if (delta?.reasoning) handlers.onReasoning?.(delta.reasoning)
      if (delta?.reasoning_content) handlers.onReasoning?.(delta.reasoning_content)
      if (delta?.content) handlers.onContent?.(delta.content)
    }
  }
  return meta
}
