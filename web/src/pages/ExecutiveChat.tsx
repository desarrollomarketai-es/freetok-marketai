import { useState } from 'react'
import { api, ApiError, type ChatMessage } from '../lib/api'
import { Button } from '../components/ui'

type ExecutiveTurn = { conversation_id: string; message: ChatMessage }
type ExecutivePlan = { project: { id: string; name: string }; plan?: { summary: string; scope?: string }; tasks?: Array<{ id: string; title: string; assigned_agent_id?: string; status: string }> }
type ExecutiveExecution = { execution: { id: string; status: string } }

export function ExecutiveChat() {
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [plan, setPlan] = useState<ExecutivePlan | null>(null)
  const [planBusy, setPlanBusy] = useState(false)
  const [planApproved, setPlanApproved] = useState(false)
  const [execution, setExecution] = useState<ExecutiveExecution['execution'] | null>(null)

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

  async function preparePlan() {
    const objective = draft.trim()
    if (!objective || planBusy) return
    setPlanBusy(true); setError(null)
    try {
      const result = await api.post<ExecutivePlan>('/api/executive/delegate', { name: objective.slice(0, 120), objective })
      setPlan(result); setPlanApproved(false); setExecution(null); setDraft('')
    } catch (err) { setError(err instanceof ApiError ? err.message : 'No se pudo preparar el plan de trabajo') }
    finally { setPlanBusy(false) }
  }
  async function approvePlan() {
    if (!plan?.project?.id || planBusy) return
    setPlanBusy(true); setError(null)
    try { await api.post('/api/projects/' + plan.project.id + '/approve'); setPlanApproved(true) }
    catch (err) { setError(err instanceof ApiError ? err.message : 'No se pudo aprobar el plan') }
    finally { setPlanBusy(false) }
  }
  async function startPlan() {
    if (!plan?.project?.id || !planApproved || planBusy) return
    setPlanBusy(true); setError(null)
    try { const result = await api.post<ExecutiveExecution>('/api/projects/' + plan.project.id + '/run'); setExecution(result.execution) }
    catch (err) { setError(err instanceof ApiError ? err.message : 'No se pudo iniciar la ejecución') }
    finally { setPlanBusy(false) }
  }
  return (
    <div className="mx-auto flex h-[calc(100vh-7rem)] max-w-5xl flex-col">
      <div className="mb-5 flex items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">NEXORA · Centro de mando</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">Dirección General Operativa</h1>
          <p className="mt-1 text-sm text-muted">Conversación ejecutiva conectada al organigrama vigente de la organización.</p>
        </div>
        <Button variant="outline" onClick={() => { setConversationId(null); setMessages([]); setError(null) }}>Nueva conversación</Button>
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

      {plan && (
        <section className="mt-4 rounded-2xl border border-line bg-surface p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-accent">Plan de trabajo · {plan.project.name}</p>
          <h2 className="mt-1 font-semibold">{plan.plan?.summary || 'Plan preparado'}</h2>
          {plan.plan?.scope && <p className="mt-1 text-sm text-muted">{plan.plan.scope}</p>}
          <ol className="mt-3 space-y-2">{(plan.tasks || []).map((task, index) => <li key={task.id} className="rounded-lg bg-raised p-3"><p className="text-sm font-medium">{index + 1}. {task.title}</p><p className="mt-1 text-xs text-muted">{task.assigned_agent_id || 'Sin asignación'} · {task.status}</p></li>)}</ol>
          <div className="mt-3 flex gap-2">
            {!planApproved && !execution && <Button variant="outline" disabled={planBusy} onClick={() => void approvePlan()}>Aprobar plan</Button>}
            {planApproved && !execution && <Button disabled={planBusy} onClick={() => void startPlan()}>Iniciar ejecución</Button>}
            {execution && <span className="text-sm text-muted">Ejecución {execution.id}: {execution.status}</span>}
          </div>
          <p className="mt-2 text-xs text-muted">La aprobación y el inicio son acciones separadas. Nada se ejecuta automáticamente al generar el plan.</p>
        </section>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-bad">{error}</p>}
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
        <div className="flex flex-col gap-2"><Button type="submit" disabled={!draft.trim() || busy}>Enviar</Button><Button type="button" variant="outline" disabled={!draft.trim() || planBusy} onClick={() => void preparePlan()}>{planBusy ? "Preparando…" : "Preparar plan"}</Button></div>
      </form>
      <p className="mt-2 text-center text-[11px] text-muted">Preparar un plan no lo ejecuta: primero requiere aprobación explícita y después una orden de inicio.</p>
    </div>
  )
}
