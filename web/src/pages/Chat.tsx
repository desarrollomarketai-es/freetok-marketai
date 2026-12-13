import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError, streamCompletion, type ChatMessage, type Conversation, type RoutableModel } from '../lib/api'
import { Badge, Button, EmptyState, Input, Spinner, cx } from '../components/ui'

type Display = ChatMessage & { id?: number; provider?: string }

export function Chat() {
  const [models, setModels] = useState<RoutableModel[]>([])
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<Display[]>([])
  const [model, setModel] = useState('')
  const [draft, setDraft] = useState('')
  const [live, setLive] = useState<{ reasoning: string; content: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api.get<{ data: RoutableModel[] }>('/v1/models')
      .then((r) => {
        setModels(r.data)
        setModel((current) => current || r.data[0]?.id || '')
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los modelos'))
    api.get<{ conversations: Conversation[] }>('/api/chat/conversations')
      .then((r) => setConversations(r.conversations))
      .catch(() => { /* the panel just starts empty */ })
  }, [])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages, live])

  const openConversation = useCallback(async (id: string) => {
    setActiveId(id)
    setError(null)
    const r = await api.get<{ conversation: { model: string | null }; messages: Display[] }>(`/api/chat/conversations/${id}`)
    setMessages(r.messages)
    if (r.conversation.model) setModel(r.conversation.model)
  }, [])

  const startConversation = useCallback(() => {
    setActiveId(null)
    setMessages([])
    setError(null)
  }, [])

  const grouped = useMemo(() => models.reduce<Record<string, RoutableModel[]>>((acc, m) => {
    (acc[m.provider] ??= []).push(m)
    return acc
  }, {}), [models])

  async function send() {
    const text = draft.trim()
    if (!text || busy || !model) return
    setError(null)
    setDraft('')

    let convId = activeId
    if (!convId) {
      const created = await api.post<{ id: string }>('/api/chat/conversations', { title: text.slice(0, 60), model })
      convId = created.id
      setActiveId(convId)
    }

    const history: ChatMessage[] = [...messages, { role: 'user', content: text }]
    setMessages([...history])
    setBusy(true)
    setLive({ reasoning: '', content: '' })

    const controller = new AbortController()
    abortRef.current = controller
    let reasoning = ''
    let content = ''

    try {
      await streamCompletion(
        { model, messages: history, stream: true, max_tokens: 1024 },
        {
          signal: controller.signal,
          onReasoning: (piece) => { reasoning += piece; setLive({ reasoning, content }) },
          onContent: (piece) => { content += piece; setLive({ reasoning, content }) },
        },
      )
      const finalContent = content || reasoning
      const next = [...history, { role: 'assistant' as const, content: finalContent, reasoning: content ? reasoning : undefined }]
      setMessages(next)
      await api.post(`/api/chat/conversations/${convId}/messages`, {
        messages: [{ role: 'user', content: text }, { role: 'assistant', content: finalContent }],
        model,
      })
      const list = await api.get<{ conversations: Conversation[] }>('/api/chat/conversations')
      setConversations(list.conversations)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'La conversación falló')
      if (content || reasoning) setMessages([...history, { role: 'assistant', content: content || reasoning }])
    } finally {
      setLive(null)
      setBusy(false)
      abortRef.current = null
    }
  }

  const hasLive = live !== null

  return (
    <div className="flex h-[calc(100vh-8.5rem)] gap-5">
      <aside className="flex w-60 shrink-0 flex-col gap-3">
        <Button size="sm" onClick={startConversation} variant="outline">Nueva conversación</Button>
        <div className="scrollbar-thin min-h-0 flex-1 space-y-1 overflow-y-auto">
          {conversations.length === 0 && <p className="px-1 text-xs text-muted">Sin conversaciones todavía.</p>}
          {conversations.map((c) => (
            <button
              key={c.id}
              onClick={() => openConversation(c.id)}
              className={cx(
                'block w-full truncate rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                c.id === activeId ? 'bg-raised font-medium text-ink' : 'text-muted hover:bg-raised/60 hover:text-ink',
              )}
              title={c.title ?? undefined}
            >
              {c.title ?? 'Conversación nueva'}
            </button>
          ))}
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-line bg-surface">
        <div className="flex items-center gap-3 border-b border-line px-4 py-3">
          <select
            value={model}
            onChange={(e) => setModel(e.target.value)}
            className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-sm text-ink focus:border-accent focus:outline-none"
          >
            {models.length === 0 && <option value="">Sin modelos disponibles</option>}
            {Object.entries(grouped).map(([provider, list]) => (
              <optgroup key={provider} label={provider}>
                {list.map((m) => <option key={`${m.owned_by}/${m.id}`} value={m.id}>{m.id}</option>)}
              </optgroup>
            ))}
          </select>
          {busy && <Badge tone="info">generando</Badge>}
        </div>

        <div ref={scrollRef} className="scrollbar-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-5">
          {messages.length === 0 && !hasLive && (
            <EmptyState
              title="Elegí un modelo y escribí algo"
              body="Los modelos marcados «sin clave» en /providers responden apenas creás la cuenta. Si uno devuelve 429, el router reintenta con el siguiente proveedor que sirva ese mismo modelo."
            />
          )}

          {messages.map((m, i) => (
            <Message key={i} message={m} />
          ))}

          {hasLive && (
            <Message
              message={{ role: 'assistant', content: live.content, reasoning: live.reasoning }}
              streaming
            />
          )}
          {error && (
            <p className="rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-sm text-bad">{error}</p>
          )}
        </div>

        <div className="border-t border-line p-3">
          <form
            onSubmit={(e) => { e.preventDefault(); send() }}
            className="flex items-end gap-2"
          >
            <Input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }}
              placeholder={model ? 'Mensaje…' : 'Cargá una API key para empezar'}
              disabled={!models.length}
              className="flex-1"
            />
            {busy ? (
              <Button type="button" variant="outline" onClick={() => abortRef.current?.abort()}>Detener</Button>
            ) : (
              <Button type="submit" disabled={!draft.trim() || !model}>Enviar</Button>
            )}
          </form>
        </div>
      </section>
    </div>
  )
}

function Message({ message, streaming }: { message: Display; streaming?: boolean }) {
  const [showReasoning, setShowReasoning] = useState(false)
  const isUser = message.role === 'user'
  const reasoning = message.reasoning?.trim()

  return (
    <div className={cx('flex flex-col gap-1', isUser ? 'items-end' : 'items-start')}>
      {!isUser && Boolean(reasoning) && (
        <button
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
          'max-w-[80ch] whitespace-pre-wrap rounded-xl px-3.5 py-2.5 text-sm leading-relaxed',
          isUser ? 'bg-accent text-accent-ink' : 'border border-line bg-raised text-ink',
        )}
      >
        {message.content || (streaming ? <span className="text-muted">pensando…</span> : '')}
      </div>
    </div>
  )
}
