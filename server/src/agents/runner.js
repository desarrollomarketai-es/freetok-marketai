import { logRequest, promptTokensFrom, routeChatCompletion, RouterError } from '../router/engine.js'
import { ApprovalRequiredError } from '../tools/registry.js'

const RETRY_BASE_MS = Number(process.env.FREETOK_AGENT_RETRY_DELAY_MS ?? 150)

export class AgentStepError extends Error {
  constructor(message, { code = 'agent_step_failed', retryable = false, status = 500, attempts = [], toolCalls = [] } = {}) {
    super(message)
    this.name = 'AgentStepError'
    this.code = code
    this.retryable = retryable
    this.status = status
    this.attempts = attempts
    this.toolCalls = toolCalls
  }
}

function isRetryableError(err) {
  if (err?.name === 'AbortError') return false
  if (err instanceof ApprovalRequiredError) return false
  if (err instanceof AgentStepError) return err.retryable
  if (err instanceof RouterError) {
    // Policy, unknown model, or oversized context won't succeed on immediate retry.
    if (err.status === 400 || err.status === 403 || err.status === 404 || err.status === 413) return false
    return true
  }
  return true
}

function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error('Cancelado'), { name: 'AbortError' }))
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      reject(Object.assign(new Error('Cancelado'), { name: 'AbortError' }))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function stripCodeFences(raw) {
  const text = String(raw ?? '').trim()
  const fenced = text.match(/```(?:json)?\s*\n?([\s\S]*?)```/i)
  return fenced ? fenced[1].trim() : text
}

function parseJsonObjectSafe(raw) {
  if (raw && typeof raw === 'object') return raw
  if (typeof raw !== 'string') return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function extractFallbackToolCalls(rawContent) {
  const cleaned = stripCodeFences(rawContent)
  if (!cleaned.startsWith('{') && !cleaned.includes('"tool_call')) return null
  try {
    const obj = JSON.parse(cleaned)
    if (obj?.tool_call && typeof obj.tool_call === 'object' && typeof obj.tool_call.name === 'string') {
      return [{
        id: `call_fb_${Date.now()}`,
        type: 'function',
        function: {
          name: obj.tool_call.name,
          arguments: JSON.stringify(obj.tool_call.arguments ?? obj.tool_call.args ?? {}),
        },
      }]
    }
    if (Array.isArray(obj?.tool_calls) && obj.tool_calls.length > 0) {
      return obj.tool_calls
        .filter((tc) => tc && (typeof tc.name === 'string' || typeof tc.function?.name === 'string'))
        .map((tc, idx) => ({
          id: tc.id || `call_fb_${Date.now()}_${idx}`,
          type: 'function',
          function: {
            name: tc.function?.name ?? tc.name,
            arguments: typeof tc.function?.arguments === 'string'
              ? tc.function.arguments
              : JSON.stringify(tc.function?.arguments ?? tc.arguments ?? tc.args ?? {}),
          },
        }))
    }
  } catch {
    /* not structured tool json */
  }
  return null
}

/**
 * Executes an LLM turn (with optional multi-step tool calling loop) for an agent
 * through FreeTok's existing router and vault, preserving retry semantics and
 * cleanly surfacing ApprovalRequiredError so executions pause safely.
 */
export async function runAgentTurn({
  userId,
  agent,
  messages,
  model,
  profile,
  maxTokens,
  temperature,
  maxRetries,
  expectJson = false,
  validateOutput,
  tools = null,
  toolExecutor = null,
  maxToolSteps = 8,
  initialMessages = null,
  initialToolCalls = null,
  signal,
  onAttemptStart,
  onAttemptResult,
  onToolCall,
}) {
  const targetModel = (model && model.trim()) || agent.preferred_model || 'auto'
  const targetProfile = (profile && profile.trim()) || agent.route_profile || 'balanced'
  const maxAttempts = Math.max(1, 1 + (maxRetries ?? agent.max_retries ?? 0))
  const hasTools = Array.isArray(tools) && tools.length > 0 && typeof toolExecutor === 'function'
  const attemptsLog = []
  const toolCallsLog = Array.isArray(initialToolCalls) ? [...initialToolCalls] : []
  let lastError = null

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) {
      throw new AgentStepError('Ejecución cancelada por el usuario', {
        code: 'cancelled',
        retryable: false,
        status: 499,
        attempts: attemptsLog,
        toolCalls: toolCallsLog,
      })
    }

    const baseMessages = initialMessages && initialMessages.length > 0 ? initialMessages : messages
    const conversation = attempt === 1 || !lastError
      ? [...baseMessages]
      : [
          ...baseMessages,
          {
            role: 'user',
            content: `Tu respuesta anterior falló la validación (${lastError.message}). Corregila estrictamente y devolvé el resultado completo solicitado.`,
          },
        ]

    onAttemptStart?.({ attempt, maxAttempts })
    const started = Date.now()
    let routed = null
    let totalPromptTokens = 0
    let totalCompletionTokens = 0
    const reasoningParts = []

    try {
      let finalPayload = null
      let lastRouted = null
      let finalContent = ''

      for (let round = 1; round <= (hasTools ? maxToolSteps : 1); round++) {
        if (signal?.aborted) {
          throw new AgentStepError('Ejecución cancelada por el usuario', {
            code: 'cancelled',
            retryable: false,
            status: 499,
            attempts: attemptsLog,
            toolCalls: toolCallsLog,
          })
        }

        const extra = {
          max_tokens: maxTokens ?? agent.max_tokens ?? 2048,
          temperature: temperature ?? agent.temperature ?? 0.3,
        }
        if (hasTools) extra.tools = tools

        const roundPromptTokens = promptTokensFrom(conversation)
        routed = await routeChatCompletion({
          userId,
          model: targetModel,
          messages: conversation,
          stream: false,
          extra,
          profile: targetProfile,
          signal,
          allowBackoffRetry: attempt > 1,
        })
        lastRouted = routed

        const payload = await routed.response.json().catch(() => null)
        if (!payload || typeof payload !== 'object') {
          throw new AgentStepError('Respuesta vacía o JSON inválido del proveedor upstream', {
            code: 'invalid_upstream_json',
            retryable: true,
            status: 502,
          })
        }

        const choice = payload.choices?.[0]
        const msg = choice?.message
        const content = typeof msg?.content === 'string' ? msg.content.trim() : ''
        const reasoning = typeof msg?.reasoning === 'string'
          ? msg.reasoning.trim()
          : (typeof msg?.reasoning_content === 'string' ? msg.reasoning_content.trim() : '')
        if (reasoning) reasoningParts.push(reasoning)

        const nativeCalls = Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0 ? msg.tool_calls : null
        const fallbackCalls = !nativeCalls && hasTools && content ? extractFallbackToolCalls(content) : null
        const requestedCalls = nativeCalls || fallbackCalls

        const roundPromptUsed = payload.usage?.prompt_tokens ?? roundPromptTokens
        const roundCompletionUsed = payload.usage?.completion_tokens ?? promptTokensFrom([{ content: content || reasoning, tool_calls: requestedCalls }])
        totalPromptTokens += roundPromptUsed
        totalCompletionTokens += roundCompletionUsed

        logRequest({
          userId,
          providerId: routed.candidate.provider_id,
          model: routed.candidate.model_id,
          status: 'ok',
          httpStatus: routed.response.status,
          latencyMs: routed.latency_ms ?? (Date.now() - started),
          promptTokens: roundPromptUsed,
          completionTokens: roundCompletionUsed,
        })

        if (hasTools && requestedCalls && requestedCalls.length > 0) {
          if (round >= maxToolSteps) {
            throw new AgentStepError(`El agente superó el límite de ${maxToolSteps} rondas de herramientas sin entregar respuesta final`, {
              code: 'tool_loop_limit',
              retryable: false,
              status: 422,
              toolCalls: toolCallsLog,
            })
          }

          conversation.push({
            role: 'assistant',
            content: content || null,
            tool_calls: requestedCalls,
          })

          for (const call of requestedCalls) {
            const callId = call.id || `call_${round}_${Math.random().toString(36).slice(2, 8)}`
            const toolName = call.function?.name || call.name
            const toolArgs = parseJsonObjectSafe(call.function?.arguments ?? call.arguments)

            try {
              const toolRes = await toolExecutor(toolName, toolArgs, callId)
              const record = {
                id: toolRes.tool_execution_id ?? callId,
                tool_name: toolName,
                category: toolRes.category ?? null,
                risk_level: toolRes.risk_level ?? null,
                status: toolRes.status ?? (toolRes.ok ? 'completed' : 'failed'),
                ok: Boolean(toolRes.ok),
                exit_code: toolRes.exit_code ?? null,
                duration_ms: toolRes.duration_ms ?? null,
                error: toolRes.error ?? null,
              }
              toolCallsLog.push(record)
              onToolCall?.(record)

              conversation.push({
                role: 'tool',
                tool_call_id: callId,
                name: toolName,
                content: JSON.stringify({
                  ok: toolRes.ok,
                  status: toolRes.status,
                  data: toolRes.data,
                  stdout: toolRes.stdout ? toolRes.stdout.slice(0, 8000) : '',
                  stderr: toolRes.stderr ? toolRes.stderr.slice(0, 4000) : '',
                  exit_code: toolRes.exit_code,
                  error: toolRes.error,
                }),
              })
            } catch (toolErr) {
              if (toolErr instanceof ApprovalRequiredError) {
                toolErr.pendingContext = {
                  messages: conversation,
                  toolCallsLog,
                  pendingToolCall: {
                    id: callId,
                    name: toolName,
                    arguments: toolArgs,
                    approval_id: toolErr.approval.id,
                    tool_execution_id: toolErr.toolExecution?.id ?? null,
                  },
                }
                throw toolErr
              }

              const failRecord = {
                id: callId,
                tool_name: toolName,
                status: 'error',
                ok: false,
                error: toolErr.message,
              }
              toolCallsLog.push(failRecord)
              onToolCall?.(failRecord)

              conversation.push({
                role: 'tool',
                tool_call_id: callId,
                name: toolName,
                content: JSON.stringify({ ok: false, status: 'error', error: toolErr.message }),
              })
            }
          }
          continue
        }

        if (!content && !reasoning) {
          throw new AgentStepError('El modelo respondió sin contenido ni razonamiento', {
            code: 'empty_response',
            retryable: true,
            status: 502,
          })
        }

        finalPayload = payload
        finalContent = content || reasoning
        break
      }

      if (!finalPayload) {
        throw new AgentStepError('El agente finalizó el ciclo de herramientas sin generar salida', {
          code: 'empty_response',
          retryable: true,
          status: 502,
        })
      }

      let parsed = null
      if (expectJson) {
        const cleaned = stripCodeFences(finalContent)
        try {
          parsed = JSON.parse(cleaned)
        } catch {
          const objMatch = cleaned.match(/\{[\s\S]*\}/)
          if (objMatch) {
            try { parsed = JSON.parse(objMatch[0]) } catch { parsed = null }
          }
        }
        if (!parsed || typeof parsed !== 'object') {
          throw new AgentStepError('La respuesta del coordinador no contiene JSON válido', {
            code: 'invalid_plan_json',
            retryable: true,
            status: 422,
          })
        }
      }

      if (validateOutput) {
        validateOutput({ content: finalContent, reasoning: reasoningParts.join('\n') || null, parsed, toolCalls: toolCallsLog })
      }

      const latencyMs = lastRouted?.latency_ms ?? (Date.now() - started)
      const attemptRecord = {
        attempt,
        status: 'completed',
        provider_id: lastRouted.candidate.provider_id,
        model_id: lastRouted.candidate.model_id,
        route_profile: lastRouted.decision?.profile ?? targetProfile,
        latency_ms: latencyMs,
        prompt_tokens: totalPromptTokens,
        completion_tokens: totalCompletionTokens,
        tool_calls_count: toolCallsLog.length,
      }
      attemptsLog.push(attemptRecord)
      onAttemptResult?.(attemptRecord)

      const mergedReasoning = reasoningParts.join('\n').trim() || null
      return {
        content: finalContent,
        reasoning: mergedReasoning && finalContent !== mergedReasoning ? mergedReasoning : (mergedReasoning || null),
        parsed,
        provider_id: lastRouted.candidate.provider_id,
        model_id: lastRouted.candidate.model_id,
        route_profile: lastRouted.decision?.profile ?? targetProfile,
        route_reason: lastRouted.decision?.reason ?? null,
        cost_tier: lastRouted.decision?.cost_tier ?? null,
        latency_ms: latencyMs,
        prompt_tokens: totalPromptTokens,
        completion_tokens: totalCompletionTokens,
        attempt,
        max_attempts: maxAttempts,
        attempts: attemptsLog,
        tool_calls: toolCallsLog,
      }
    } catch (err) {
      if (err instanceof ApprovalRequiredError) {
        err.attempts = attemptsLog
        throw err
      }

      const latencyMs = routed?.latency_ms ?? (Date.now() - started)
      const status = err instanceof RouterError ? err.status : (err instanceof AgentStepError ? err.status : 500)
      const retryable = isRetryableError(err)

      logRequest({
        userId,
        providerId: routed?.candidate?.provider_id ?? null,
        model: routed?.candidate?.model_id ?? targetModel,
        status: 'error',
        httpStatus: status,
        latencyMs,
        promptTokens: totalPromptTokens || promptTokensFrom(conversation),
        completionTokens: 0,
        error: err.message,
      })

      const attemptRecord = {
        attempt,
        status: 'failed',
        provider_id: routed?.candidate?.provider_id ?? null,
        model_id: routed?.candidate?.model_id ?? targetModel,
        route_profile: routed?.decision?.profile ?? targetProfile,
        latency_ms: latencyMs,
        error: err.message,
        retryable,
      }
      attemptsLog.push(attemptRecord)
      onAttemptResult?.(attemptRecord)
      lastError = err

      if (!retryable || attempt >= maxAttempts) {
        throw new AgentStepError(err.message, {
          code: err.code ?? err.type ?? 'agent_step_failed',
          retryable: false,
          status,
          attempts: attemptsLog,
          toolCalls: toolCallsLog,
        })
      }

      await sleep(RETRY_BASE_MS * attempt, signal)
    }
  }

  throw new AgentStepError(lastError?.message ?? 'Fallo desconocido al ejecutar el agente', {
    attempts: attemptsLog,
    toolCalls: toolCallsLog,
  })
}
