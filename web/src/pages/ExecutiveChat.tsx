import { useState } from 'react'
import { api, ApiError, type ChatMessage } from '../lib/api'
import { Button } from '../components/ui'

type ExecutiveTurn = { conversation_id: string; message: ChatMessage }

export function ExecutiveChat() {
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function send() {
    const message = draft.trim()
    if (!message || busy) return
    setDraft('')
    setError(null)
    setMessages((current) => [...current, { role: 'user', content: message }])
    setBusy(true)
    try {
      const result = await api.post<ExecutiveTurn>('/api/executive/chat', {
        conversation_id: conversationId,
        message,
      })
      setConversationId(result.conversation_id)
      setMessages((current) => [...current, result.message])
    } catch (err) {
      setDraft(message)
      setError(err instanceof ApiError ? err.message : 'No se pudo contactar a Dirección General Operativa')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto flex h-[calc(100vh-7rem)] max-w-5xl flex-col">
      <div className="mb-5 flex items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">NEXORA · Centro de mando</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">Dirección General Operativa</h1>
          <p className="mt-1 text-sm text-muted">Conversación ejecutiva conectada al organigrama vigente de la organización.</p>
        </div>
        <Button variant="secondary" onClick={() => { setConversationId(null); setMessages([]); setError(null) }}>Nueva conversación</Button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto rounded-2xl border border-line bg-surface p-5">
        {messages.length === 0 && (
          <div className="mx-auto mt-16 max-w-xl text-center">
            <div className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-raised text-xl">✦</div>
            <h2 className="mt-4 text-lg font-semibold">La empresa está a tu disposición</h2>
            <p className="mt-2 text-sm leading-6 text-muted">Planteá un objetivo, una decisión o un problema. Dirección General recibe el contexto real de los departamentos y sus responsables para coordinar el trabajo.</p>
          </div>
        )}
        {messages.map((message, index) => (
          <div key={`${index}-${message.role}`} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] rounded-2xl px-4 py-3 ${message.role === 'user' ? 'bg-accent text-white' : 'border border-line bg-raised text-ink'}`}>
              {message.role === 'assistant' && <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-accent">Directora General Operativa</p>}
              <p className="whitespace-pre-wrap text-sm leading-6">{message.content}</p>
            </div>
          </div>
        ))}
        {busy && <p className="text-sm text-muted">Dirección General está analizando el objetivo…</p>}
      </div>

      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <form className="mt-3 flex items-end gap-3 rounded-2xl border border-line bg-surface p-3" onSubmit={(event) => { event.preventDefault(); void send() }}>
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send() } }}
          placeholder="Indicá el objetivo o la decisión que querés poner en marcha…"
          rows={2}
          maxLength={12000}
          className="min-h-12 flex-1 resize-y bg-transparent px-2 py-2 text-sm outline-none placeholder:text-muted"
          disabled={busy}
        />
        <Button type="submit" disabled={!draft.trim() || busy}>Enviar</Button>
      </form>
      <p className="mt-2 text-center text-[11px] text-muted">Las propuestas de delegación todavía no ejecutan tareas automáticamente. La ejecución controlada se incorpora en la siguiente etapa.</p>
    </div>
  )
}
