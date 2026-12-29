import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  api,
  ApiError,
  streamCompletion,
  type ChatMessage,
  type Conversation,
  type RoutableModel,
  type RoutePreview,
  type RoutingProfile,
  type StreamMeta,
} from '../lib/api'
import { Badge, Button, EmptyState, Spinner, cx } from '../components/ui'

type Display = ChatMessage

const MAX_TOKENS_OPTIONS = [1024, 2048, 4096, 8192]

export function Chat() {
  const [models, setModels] = useState<RoutableModel[]>([])
  const [profiles, setProfiles] = useState<RoutingProfile[]>([])
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<Display[]>([])
  const [model, setModel] = useState('')
  const [profile, setProfile] = useState('balanced')
  const [maxTokens, setMaxTokens] = useState(2048)
  const [systemPrompt, setSystemPrompt] = useState('')
  const [showSystem, setShowSystem] = useState(false)

  const [draft, setDraft] = useState('')
  const [live, setLive] = useState<{ reasoning: string; content: string; meta?: StreamMeta } | null>(null)
  const [busy, setBusy] = useState(false)
  const [loadingConv, setLoadingConv] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retryPayload, setRetryPayload] = useState<{ text: string } | null>(null)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewData, setPreviewData] = useState<RoutePreview | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const openTokenRef = useRef(0)

  const reloadConversations = useCallback(async () => {
    const r = await api.get<{ conversations: Conversation[] }>('/api/chat/conversations')
    setConversations(r.conversations)
  }, [])

  useEffect(() => {
    api.get<{ data: RoutableModel[] }>('/v1/models')
      .then((r) => {
        setModels(r.data)
        setModel((current) => current || r.data[0]?.id || '')
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los modelos'))
    api.get<{ profiles: RoutingProfile[] }>('/api/router/profiles')
      .then((r) => setProfiles(r.profiles))
      .catch(() => { /* fallback to balanced */ })
    void reloadConversations().catch(() => { /* starts empty */ })
  }, [reloadConversations])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages, live])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`
  }, [draft])

  const openConversation = useCallback(async (id: string) => {
    const token = ++openTokenRef.current
    setActiveId(id)
    setLoadingConv(true)
    setError(null)
    setRetryPayload(null)
    setDeletingId(null)
    try {
      const r = await api.get<{
        conversation: Conversation
        messages: Display[]
      }>(`/api/chat/conversations/${id}`)
      if (token !== openTokenRef.current) return
      setMessages(r.messages)
      if (r.conversation.model) setModel(r.conversation.model)
      setProfile(r.conversation.route_profile || 'balanced')
      setMaxTokens(r.conversation.max_tokens || 2048)
      setSystemPrompt(r.conversation.system_prompt || '')
      setShowSystem(Boolean(r.conversation.system_prompt))
    } catch (err) {
      if (token !== openTokenRef.current) return
      setError(err instanceof ApiError ? err.message : 'No se pudo cargar la conversación')
    } finally {
      if (token === openTokenRef.current) setLoadingConv(false)
    }
  }, [])

  const startConversation = useCallback(() => {
    openTokenRef.current += 1
    setActiveId(null)
    setMessages([])
    setSystemPrompt('')
    setShowSystem(false)
    setProfile('balanced')
    setMaxTokens(2048)
    setError(null)
    setRetryPayload(null)
    setDeletingId(null)
    setEditingId(null)
  }, [])

  async function saveRename(id: string) {
    const title = editingTitle.trim()
    setEditingId(null)
    if (!title) return
    try {
      await api.patch(`/api/chat/conversations/${id}`, { title })
      setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, title } : c)))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo renombrar')
    }
  }

  async function confirmDelete(id: string) {
    try {
      await api.del(`/api/chat/conversations/${id}`)
      setConversations((prev) => prev.filter((c) => c.id !== id))
      if (activeId === id) startConversation()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo eliminar la conversación')
    } finally {
      setDeletingId(null)
    }
  }

  async function persistSettings(patch: {
    model?: string
    system_prompt?: string | null
    route_profile?: string
    max_tokens?: number
  }) {
    if (!activeId) return
    try {
      await api.patch(`/api/chat/conversations/${activeId}`, patch)
    } catch {
      /* non-fatal; next message will sync too */
    }
  }

  const runPreview = useCallback(async () => {
    if (!model) return
    setPreviewOpen(true)
    setPreviewLoading(true)
    setPreviewError(null)
    try {
      const apiMessages = [
        ...(systemPrompt.trim() ? [{ role: 'system' as const, content: systemPrompt.trim() }] : []),
        ...messages.map((m) => ({ role: m.role, content: m.content })),
        ...(draft.trim() ? [{ role: 'user' as const, content: draft.trim() }] : []),
      ]
      const res = await api.post<RoutePreview>('/api/router/preview', {
        model,
        profile,
        messages: apiMessages,
      })
      setPreviewData(res)
    } catch (err) {
      setPreviewError(err instanceof ApiError ? err.message : 'No se pudo previsualizar la ruta')
    } finally {
      setPreviewLoading(false)
    }
  }, [model, profile, systemPrompt, messages, draft])

  const grouped = useMemo(() => models.reduce<Record<string, RoutableModel[]>>((acc, m) => {
    (acc[m.provider] ??= []).push(m)
    return acc
  }, {}), [models])

  async function executeTurn(userText: string, baseMessages: Display[]) {
    if (!userText || busy || !model) return
    setError(null)
    setRetryPayload(null)

    const userMsg: Display = { role: 'user', content: userText }
    const optimisticHistory = [...baseMessages, userMsg]
    setMessages(optimisticHistory)
    setBusy(true)
    setLive({ reasoning: '', content: '' })

    const controller = new AbortController()
    abortRef.current = controller
    const started = Date.now()
    let reasoning = ''
    let content = ''
    let streamMeta: StreamMeta = {}

    const outboundMessages = [
      ...(systemPrompt.trim() ? [{ role: 'system' as const, content: systemPrompt.trim() }] : []),
      ...optimisticHistory.map((m) => ({ role: m.role, content: m.content })),
    ]

    try {
      const finalMeta = await streamCompletion(
        {
          model,
          messages: outboundMessages,
          stream: true,
          max_tokens: maxTokens,
          route_profile: profile,
        },
        {
          signal: controller.signal,
          onMeta: (m) => {
            streamMeta = m
            setLive({ reasoning, content, meta: m })
          },
          onReasoning: (piece) => {
            reasoning += piece
            setLive({ reasoning, content, meta: streamMeta })
          },
          onContent: (piece) => {
            content += piece
            setLive({ reasoning, content, meta: streamMeta })
          },
        },
      )

      const mergedMeta = { ...streamMeta, ...finalMeta }
      const latencyMs = Date.now() - started
      const finalContent = content || reasoning
      const assistantMeta = {
        route_profile: mergedMeta.route_profile || profile,
        route_reason: mergedMeta.route_reason,
        latency_ms: latencyMs,
        usage: mergedMeta.usage,
      }
      const assistantMsg: Display = {
        role: 'assistant',
        content: finalContent,
        reasoning: content && reasoning ? reasoning : undefined,
        provider_id: mergedMeta.provider_id,
        model_id: mergedMeta.model_id,
        metadata: assistantMeta,
      }

      let convId = activeId
      if (!convId) {
        const created = await api.post<{ id: string }>('/api/chat/conversations', {
          title: userText.slice(0, 60),
          model,
          system_prompt: systemPrompt.trim() || null,
          route_profile: profile,
          max_tokens: maxTokens,
        })
        convId = created.id
        setActiveId(convId)
      }

      await api.post(`/api/chat/conversations/${convId}/messages`, {
        messages: [
          { role: 'user', content: userText },
          {
            role: 'assistant',
            content: finalContent,
            reasoning: assistantMsg.reasoning,
            provider_id: assistantMsg.provider_id,
            model_id: assistantMsg.model_id,
            metadata: assistantMeta,
          },
        ],
        model,
        system_prompt: systemPrompt.trim() || null,
        route_profile: profile,
        max_tokens: maxTokens,
      })

      setMessages([...optimisticHistory, assistantMsg])
      await reloadConversations()
    } catch (err) {
      const aborted = err instanceof DOMException && err.name === 'AbortError'
      const hasPartial = Boolean(content || reasoning)
      if (hasPartial) {
        const partialMsg: Display = {
          role: 'assistant',
          content: content || reasoning,
          reasoning: content && reasoning ? reasoning : undefined,
          provider_id: streamMeta.provider_id,
          model_id: streamMeta.model_id,
          metadata: {
            route_profile: streamMeta.route_profile || profile,
            route_reason: streamMeta.route_reason,
            latency_ms: Date.now() - started,
          },
        }
        let convId = activeId
        if (!convId) {
          try {
            const created = await api.post<{ id: string }>('/api/chat/conversations', {
              title: userText.slice(0, 60),
              model,
              system_prompt: systemPrompt.trim() || null,
              route_profile: profile,
              max_tokens: maxTokens,
            })
            convId = created.id
            setActiveId(convId)
          } catch { /* ignore */ }
        }
        if (convId) {
          await api.post(`/api/chat/conversations/${convId}/messages`, {
            messages: [
              { role: 'user', content: userText },
              {
                role: 'assistant',
                content: partialMsg.content,
                reasoning: partialMsg.reasoning,
                provider_id: partialMsg.provider_id,
                model_id: partialMsg.model_id,
                metadata: partialMsg.metadata,
              },
            ],
            model,
          }).catch(() => {})
          void reloadConversations()
        }
        setMessages([...optimisticHistory, partialMsg])
        if (!aborted) {
          setError(err instanceof ApiError ? err.message : 'La respuesta se cortó')
        }
      } else {
        setMessages(baseMessages)
        setDraft(userText)
        setRetryPayload({ text: userText })
        if (!aborted) {
          setError(err instanceof ApiError ? err.message : 'La conversación falló')
        }
      }
    } finally {
      setLive(null)
      setBusy(false)
      abortRef.current = null
    }
  }

  async function send() {
    const text = draft.trim()
    if (!text || busy || !model) return
    setDraft('')
    await executeTurn(text, messages)
  }

  async function regenerateLast() {
    if (busy || messages.length === 0) return
    const lastUserIdx = [...messages].reverse().findIndex((m) => m.role === 'user')
    if (lastUserIdx < 0) return
    const actualIdx = messages.length - 1 - lastUserIdx
    const userText = messages[actualIdx].content
    const base = messages.slice(0, actualIdx)
    await executeTurn(userText, base)
  }

  const hasLive = live !== null
  const activeProfile = profiles.find((p) => p.id === profile)

  return (
    <div className="flex h-[calc(100vh-8.5rem)] min-h-[560px] min-w-0 flex-col gap-3 md:flex-row md:gap-4">
      <aside className="flex max-h-48 w-full min-w-0 shrink-0 flex-col gap-3 overflow-hidden rounded-2xl md:max-h-none md:w-64"> border border-white/[0.08] bg-gradient-to-b from-surface/95 to-raised/70 p-3 shadow-[0_18px_50px_-35px_rgba(49,92,245,0.4)] backdrop-blur-xl">
        <div className="px-1 pb-1"><p className="text-[10px] font-bold uppercase tracking-[0.22em] text-turquoise">NEXORA / IA</p><h1 className="mt-1 text-lg font-bold tracking-tight text-ink">Chat inteligente</h1><p className="mt-1 text-xs text-muted">{conversations.length} conversaciones guardadas</p></div>
        <Button size="sm" onClick={startConversation} variant="outline" className="w-full border-blue/30 bg-blue/10 text-blue-100 hover:bg-blue/20">＋ Nueva conversación</Button>
        <div className="scrollbar-thin min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
          {conversations.length === 0 && <p className="px-1 text-xs text-muted">Sin conversaciones todavía.</p>}
          {conversations.map((c) => {
            const isActive = c.id === activeId
            const isEditing = editingId === c.id
            const isDeleting = deletingId === c.id

            if (isEditing) {
              return (
                <form
                  key={c.id}
                  onSubmit={(e) => { e.preventDefault(); void saveRename(c.id) }}
                  className="flex items-center gap-1 rounded-lg border border-line bg-surface px-2 py-1"
                >
                  <input
                    autoFocus
                    value={editingTitle}
                    onChange={(e) => setEditingTitle(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Escape') setEditingId(null) }}
                    className="min-w-0 flex-1 bg-transparent text-xs text-ink focus:outline-none"
                  />
                  <button type="submit" className="text-xs font-medium text-accent hover:underline">Ok</button>
                </form>
              )
            }

            return (
              <div
                key={c.id}
                className={cx(
                  'group flex items-center gap-1 rounded-lg px-2 py-1.5 transition-colors',
                  isActive ? 'bg-raised text-ink' : 'text-muted hover:bg-raised/60 hover:text-ink',
                )}
              >
                <button
                  type="button"
                  onClick={() => void openConversation(c.id)}
                  className="min-w-0 flex-1 truncate text-left text-sm"
                  title={c.title ?? undefined}
                >
                  <span className={cx('block truncate', isActive && 'font-medium')}>
                    {c.title ?? 'Conversación nueva'}
                  </span>
                </button>
                {isDeleting ? (
                  <div className="flex shrink-0 items-center gap-1 text-[11px]">
                    <button
                      type="button"
                      onClick={() => void confirmDelete(c.id)}
                      className="rounded px-1.5 py-0.5 font-medium text-bad hover:bg-bad/12"
                    >
                      Borrar
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeletingId(null)}
                      className="rounded px-1 py-0.5 text-muted hover:text-ink"
                    >
                      No
                    </button>
                  </div>
                ) : (
                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                    <button
                      type="button"
                      aria-label="Renombrar conversación"
                      onClick={() => { setEditingId(c.id); setEditingTitle(c.title ?? '') }}
                      className="rounded p-1 text-muted hover:bg-surface hover:text-ink"
                      title="Renombrar"
                    >
                      <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      aria-label="Eliminar conversación"
                      onClick={() => setDeletingId(c.id)}
                      className="rounded p-1 text-muted hover:bg-surface hover:text-bad"
                      title="Eliminar"
                    >
                      <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
                      </svg>
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-gradient-to-b from-surface/95 via-surface/90 to-raised/60 shadow-[0_22px_60px_-38px_rgba(49,92,245,0.4)] backdrop-blur-xl">
        <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.08] bg-gradient-to-r from-blue/10 via-transparent to-violet/10 px-4 py-3">
          <select
            aria-label="Modelo"
            value={model}
            onChange={(e) => {
              const next = e.target.value
              setModel(next)
              void persistSettings({ model: next })
            }}
            className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2.5 text-sm text-ink focus:border-accent focus:outline-none"
          >
            {models.length === 0 && <option value="">Sin modelos disponibles</option>}
            {Object.entries(grouped).map(([provider, list]) => (
              <optgroup key={provider} label={provider}>
                {list.map((m) => <option key={`${m.owned_by}/${m.id}`} value={m.id}>{m.id}</option>)}
              </optgroup>
            ))}
          </select>

          <select
            aria-label="Perfil de enrutamiento"
            value={profile}
            title={activeProfile?.description}
            onChange={(e) => {
              const next = e.target.value
              setProfile(next)
              void persistSettings({ route_profile: next })
            }}
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink focus:border-accent focus:outline-none"
          >
            {profiles.length === 0 ? (
              <option value="balanced">Perfil: Equilibrado</option>
            ) : (
              profiles.map((p) => (
                <option key={p.id} value={p.id}>Perfil: {p.label}</option>
              ))
            )}
          </select>

          <select
            aria-label="Máximo de tokens"
            value={maxTokens}
            onChange={(e) => {
              const next = Number(e.target.value)
              setMaxTokens(next)
              void persistSettings({ max_tokens: next })
            }}
            className="h-9 rounded-lg border border-line bg-surface px-2 text-xs text-ink focus:border-accent focus:outline-none"
          >
            {MAX_TOKENS_OPTIONS.map((n) => (
              <option key={n} value={n}>{n} tok</option>
            ))}
          </select>

          <Button
            type="button"
            variant={showSystem || systemPrompt ? 'outline' : 'ghost'}
            size="sm"
            onClick={() => setShowSystem((s) => !s)}
          >
            System
          </Button>

          <Button
            type="button"
            variant={previewOpen ? 'outline' : 'ghost'}
            size="sm"
            onClick={() => {
              if (previewOpen) setPreviewOpen(false)
              else void runPreview()
            }}
          >
            Decisión router
          </Button>

          {busy && <Badge tone="info">generando</Badge>}
        </div>

        {showSystem && (
          <div className="border-b border-line bg-raised/50 px-4 py-2.5">
            <div className="flex items-center justify-between gap-2 pb-1.5">
              <span className="text-xs font-medium text-muted">Instrucciones de sistema (persisten en la conversación)</span>
              <div className="flex items-center gap-2">
                {activeId && (
                  <button
                    type="button"
                    onClick={() => void persistSettings({ system_prompt: systemPrompt.trim() || null })}
                    className="text-xs font-medium text-accent hover:underline"
                  >
                    Guardar
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowSystem(false)}
                  className="text-xs text-muted hover:text-ink"
                >
                  Cerrar
                </button>
              </div>
            </div>
            <textarea
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              rows={2}
              placeholder="Ej.: Sos el arquitecto de MarketAI. Respondé conciso y con pasos verificables."
              className="w-full resize-y rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink placeholder:text-muted/70 focus:border-accent focus:outline-none"
            />
          </div>
        )}

        {previewOpen && (
          <div className="border-b border-line bg-raised/60 px-4 py-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <p className="font-semibold text-ink">Vista previa del router inteligente</p>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => void runPreview()} className="text-accent hover:underline">
                  Recalcular
                </button>
                <button type="button" onClick={() => setPreviewOpen(false)} className="text-muted hover:text-ink">
                  Cerrar
                </button>
              </div>
            </div>
            {previewLoading ? (
              <div className="flex items-center gap-2 py-2 text-muted">
                <Spinner className="size-3.5" /> Evaluando candidatos…
              </div>
            ) : previewError ? (
              <p className="mt-1.5 text-bad">{previewError}</p>
            ) : previewData ? (
              <div className="mt-2 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="info">{previewData.profile.label}</Badge>
                  <span className="text-muted">~{previewData.prompt_tokens} tokens de entrada</span>
                  {previewData.selected ? (
                    <span className="text-ink">
                      Elegido: <span className="font-mono font-medium">{previewData.selected.provider_id} / {previewData.selected.model_id}</span>
                      {' '}· {previewData.selected.reason}
                    </span>
                  ) : (
                    <span className="text-warn">Ningún candidato disponible para esta consulta.</span>
                  )}
                </div>
                {previewData.ranked.length > 0 && (
                  <div className="max-h-44 overflow-y-auto rounded-lg border border-line bg-surface">
                    <table className="w-full text-[11px]">
                      <thead>
                        <tr className="border-b border-line text-left text-muted">
                          <th className="px-2 py-1 font-medium">#</th>
                          <th className="px-2 py-1 font-medium">Proveedor / Modelo</th>
                          <th className="px-2 py-1 font-medium">Estado</th>
                          <th className="px-2 py-1 font-medium">Costo</th>
                          <th className="px-2 py-1 text-right font-medium">Score</th>
                          <th className="px-2 py-1 text-right font-medium">Latencia</th>
                          <th className="px-2 py-1 font-medium">Origen datos</th>
                          <th className="px-2 py-1 font-medium">Motivo</th>
                        </tr>
                      </thead>
                      <tbody>
                        {previewData.ranked.slice(0, 8).map((c) => {
                          const costLabel = c.cost_basis === 'declared_free'
                            ? 'gratis ($0)'
                            : c.cost_basis === 'anonymous_keyless'
                              ? 'anónimo'
                              : c.cost_tier === 'credits'
                                ? 'créditos'
                                : c.cost_tier === 'paid'
                                  ? 'pago'
                                  : 'desconocido'
                          const latText = c.provenance?.latency === 'measured' && c.observed.avg_latency_ms != null
                            ? `${c.observed.avg_latency_ms} ms (medido)`
                            : c.provenance?.latency === 'estimated' && c.observed.avg_latency_ms != null
                              ? `~${c.observed.avg_latency_ms} ms (est.)`
                              : 'desconocido'
                          const provLabel = (lvl?: string) => ({
                            measured: 'medido',
                            inherited: 'heredado',
                            declared: 'declarado',
                            estimated: 'estimado',
                            unknown: 'desc.',
                          }[lvl ?? 'unknown'] ?? 'desc.')

                          return (
                            <tr key={`${c.provider_id}-${c.model_id}`} className="border-b border-line last:border-0">
                              <td className="px-2 py-1 tabular-nums text-muted">{c.rank}</td>
                              <td className="px-2 py-1 font-mono text-ink">{c.provider_id} / {c.model_id}</td>
                              <td className="px-2 py-1">
                                <Badge tone={c.available ? 'ok' : 'warn'}>{c.status}</Badge>
                              </td>
                              <td className="px-2 py-1">
                                <Badge tone={c.cost_tier === 'free' ? (c.cost_basis === 'anonymous_keyless' ? 'info' : 'ok') : c.cost_tier === 'unknown' ? 'warn' : 'neutral'}>
                                  {costLabel}
                                </Badge>
                              </td>
                              <td className="px-2 py-1 text-right tabular-nums text-ink">{Math.round(c.score * 100)}</td>
                              <td className="px-2 py-1 text-right tabular-nums text-muted">{latText}</td>
                              <td className="px-2 py-1 text-muted">
                                cap: {provLabel(c.provenance?.capability)} · lím: {provLabel(c.provenance?.limits)}
                              </td>
                              <td className="px-2 py-1 text-muted">{c.reason}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        )}

        <div ref={scrollRef} className="scrollbar-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-5">
          {loadingConv ? (
            <div className="flex justify-center py-12">
              <Spinner className="size-5 text-muted" />
            </div>
          ) : (
            <>
              {messages.length === 0 && !hasLive && (
                <EmptyState
                  title="Elegí un modelo o perfil y escribí algo"
                  body="Los modelos marcados «sin clave» en /providers responden apenas creás la cuenta. Con «auto» y los perfiles inteligentes, el router elige según disponibilidad, velocidad, éxito y saldo."
                />
              )}

              {messages.map((m, i) => (
                <Message
                  key={m.id ?? `${m.role}-${i}`}
                  message={m}
                  canRegenerate={!busy && m.role === 'assistant' && i === messages.length - 1}
                  onRegenerate={() => void regenerateLast()}
                />
              ))}

              {hasLive && (
                <Message
                  message={{
                    role: 'assistant',
                    content: live.content,
                    reasoning: live.reasoning,
                    provider_id: live.meta?.provider_id,
                    model_id: live.meta?.model_id,
                  }}
                  streaming
                />
              )}

              {error && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-sm text-bad">
                  <span>{error}</span>
                  {retryPayload && !busy && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        const text = retryPayload.text
                        setDraft('')
                        void executeTurn(text, messages)
                      }}
                    >
                      Reintentar
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="border-t border-white/[0.08] bg-surface/70 p-3">
          <form
            onSubmit={(e) => { e.preventDefault(); void send() }}
            className="flex items-end gap-2"
          >
            <textarea
              ref={textareaRef}
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void send()
                }
              }}
              placeholder={model ? 'Mensaje… (Enter envía, Shift+Enter nueva línea)' : 'Cargá una API key para empezar'}
              disabled={!models.length || loadingConv}
              className="scrollbar-thin max-h-44 min-h-10 flex-1 resize-none rounded-lg border border-line bg-surface px-3 py-2 text-sm leading-relaxed text-ink placeholder:text-muted/70 focus:border-accent focus:outline-none disabled:opacity-50"
            />
            {busy ? (
              <Button type="button" variant="outline" onClick={() => abortRef.current?.abort()}>Detener</Button>
            ) : (
              <Button type="submit" disabled={!draft.trim() || !model || loadingConv}>Enviar</Button>
            )}
          </form>
        </div>
      </section>
    </div>
  )
}

function splitContentBlocks(text: string) {
  const parts: { kind: 'text' | 'code'; lang?: string; value: string }[] = []
  const re = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g
  let last = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) {
      parts.push({ kind: 'text', value: text.slice(last, match.index) })
    }
    parts.push({ kind: 'code', lang: match[1] || undefined, value: match[2].replace(/\n$/, '') })
    last = re.lastIndex
  }
  if (last < text.length) parts.push({ kind: 'text', value: text.slice(last) })
  return parts.length ? parts : [{ kind: 'text' as const, value: text }]
}

function CopyButton({ text, label = 'Copiar' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        }).catch(() => {})
      }}
      className="text-[11px] text-muted transition-colors hover:text-ink"
    >
      {copied ? 'Copiado' : label}
    </button>
  )
}

function Message({
  message,
  streaming,
  canRegenerate,
  onRegenerate,
}: {
  message: Display
  streaming?: boolean
  canRegenerate?: boolean
  onRegenerate?: () => void
}) {
  const [showReasoning, setShowReasoning] = useState(false)
  const isUser = message.role === 'user'
  const reasoning = message.reasoning?.trim()
  const blocks = useMemo(() => splitContentBlocks(message.content || ''), [message.content])

  return (
    <div className={cx('flex flex-col gap-1', isUser ? 'items-end' : 'items-start')}>
      {!isUser && Boolean(reasoning) && (
        <button
          type="button"
          onClick={() => setShowReasoning((s) => !s)}
          className="flex items-center gap-1.5 text-xs text-muted transition-colors hover:text-ink"
        >
          {streaming && !message.content ? <Spinner className="size-3" /> : null}
          {showReasoning ? 'Ocultar razonamiento' : 'Ver razonamiento'}
        </button>
      )}
      {!isUser && showReasoning && (
        <p className="max-w-[80ch] whitespace-pre-wrap rounded-lg border border-line bg-raised px-3 py-2 text-xs leading-relaxed text-muted">
          {reasoning}
        </p>
      )}
      <div
        className={cx(
          'max-w-[80ch] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed',
          isUser ? 'whitespace-pre-wrap bg-accent text-accent-ink' : 'border border-line bg-raised text-ink',
        )}
      >
        {!message.content && streaming ? (
          <span className="text-muted">pensando…</span>
        ) : isUser ? (
          message.content
        ) : (
          <div className="space-y-2.5">
            {blocks.map((b, idx) =>
              b.kind === 'code' ? (
                <div key={idx} className="overflow-hidden rounded-lg border border-line bg-surface">
                  <div className="flex items-center justify-between border-b border-line px-3 py-1 text-[11px] text-muted">
                    <span className="font-mono">{b.lang || 'código'}</span>
                    <CopyButton text={b.value} />
                  </div>
                  <pre className="scrollbar-thin overflow-x-auto p-3 font-mono text-xs leading-relaxed text-ink">
                    <code>{b.value}</code>
                  </pre>
                </div>
              ) : (
                <p key={idx} className="whitespace-pre-wrap">{b.value}</p>
              ),
            )}
          </div>
        )}
      </div>

      {!isUser && !streaming && (
        <div className="flex flex-wrap items-center gap-2.5 px-1 text-[11px] text-muted">
          {(message.provider_id || message.model_id) && (
            <span className="font-mono">
              {[message.provider_id, message.model_id].filter(Boolean).join(' · ')}
            </span>
          )}
          {message.metadata?.route_profile && (
            <span>perfil {message.metadata.route_profile}</span>
          )}
          {message.metadata?.latency_ms != null && (
            <span>{message.metadata.latency_ms} ms</span>
          )}
          {message.content && <CopyButton text={message.content} />}
          {canRegenerate && onRegenerate && (
            <button type="button" onClick={onRegenerate} className="hover:text-ink">
              Regenerar
            </button>
          )}
        </div>
      )}
    </div>
  )
}
