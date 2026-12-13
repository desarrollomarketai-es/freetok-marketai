export type User = { id: number; email: string }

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
  id: string; title: string | null; model: string | null
  created_at: number; updated_at: number; message_count: number
}

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string; reasoning?: string }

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
  del: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
}

/**
 * Streams a chat completion, calling onDelta with reasoning and answer text as
 * they arrive. Reasoning and content are separate channels because several free
 * models emit thinking tokens first and leave `content` empty until the end.
 */
export async function streamCompletion(
  body: { model: string; messages: ChatMessage[]; stream: true; max_tokens?: number },
  handlers: {
    onReasoning?: (piece: string) => void
    onContent?: (piece: string) => void
    signal?: AbortSignal
  },
): Promise<void> {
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
      if (payload === '[DONE]') return
      let chunk: Record<string, unknown>
      try { chunk = JSON.parse(payload) } catch { continue }
      const err = (chunk as { error?: { message?: string } }).error
      if (err) throw new ApiError(err.message ?? 'Error del proveedor', 502)
      const delta = (chunk as { choices?: { delta?: Record<string, string> }[] }).choices?.[0]?.delta
      if (delta?.reasoning) handlers.onReasoning?.(delta.reasoning)
      if (delta?.reasoning_content) handlers.onReasoning?.(delta.reasoning_content)
      if (delta?.content) handlers.onContent?.(delta.content)
    }
  }
}
