import { useEffect, useState } from 'react'
import { api, ApiError, type ChatMessage } from '../lib/api'
import { Button } from '../components/ui'

type ExecutiveTurn = { conversation_id: string; message: ChatMessage }
type ExecutivePlan = { project: { id: string; name: string }; plan?: { summary: string; scope?: string }; tasks?: Array<{ id: string; title: string; assigned_agent_id?: string; status: string }> }
type ExecutiveExecution = { execution: { id: string; status: string; total_steps?: number; completed_steps?: number; failed_steps?: number; error?: string | null; final_output?: string | null; steps?: Array<{ id: string; step_index: number; agent_id: string; phase: string; status: string; error: string | null; output_text: string | null }>; artifacts?: Array<{ id: string; title: string; kind: string }> } }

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

  useEffect(() => {
    if (!plan?.project?.id || !execution?.id) return
    const terminal = new Set(['completed', 'failed', 'cancelled'])
    if (terminal.has(execution.status)) return
    let active = true
    const refresh = async () => {
      try {
        const snapshot = await api.get<{
          tasks: ExecutivePlan['tasks']
          execution: ExecutiveExecution['execution'] | null
        }>(`/api/executive/projects/${plan.project.id}/status`)
        if (!active) return
        setPlan((current) => current ? { ...current, tasks: snapshot.tasks || current.tasks } : current)
        if (snapshot.execution) setExecution(snapshot.execution)
      } catch (err) {
        if (active) setError(err instanceof ApiError ? err.message : 'No se pudo actualizar el estado de la ejecución')
      }
    }
    void refresh()
    const timer = window.setInterval(() => { void refresh() }, 4000)
    return () => { active = false; window.clearInterval(timer) }
  }, [plan?.project?.id, execution?.id, execution?.status])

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

  async function retryFailedTasks() {
    if (!plan?.project?.id || !execution || planBusy) return
    if (!window.confirm('¿Reintentar las tareas fallidas o pendientes de este proyecto? Se ejecutarán nuevamente con las instrucciones actuales.')) return
    setPlanBusy(true); setError(null)
    try {
      const result = await api.post<ExecutiveExecution>('/api/projects/' + plan.project.id + '/run', { retry_failed: true })
      setExecution(result.execution)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron reintentar las tareas')
    } finally {
      setPlanBusy(false)
    }
  }

  async function analyzeExecutionFailure() {
    if (!plan || !execution || busy) return
    const failedTasks = (plan.tasks || []).filter((task) => ['failed', 'paused', 'cancelled'].includes(task.status)).map((task) => ({ id: task.id, title: task.title, agent: task.assigned_agent_id, status: task.status }))
    const failedSteps = (execution.steps || []).filter((step) => step.error || step.status === 'failed').map((step) => ({ agent: step.agent_id, phase: step.phase, status: step.status, error: step.error?.slice(0, 1200), output: step.output_text?.slice(0, 1600) }))
    const diagnostic = [
      'Necesito que diagnostiques esta ejecución antes de autorizar cualquier reintento.',
      'Proyecto: ' + plan.project.name + ' (id: ' + plan.project.id + ').',
      'Estado de ejecución: ' + execution.status + '.',
      'Error general: ' + (execution.error || 'Sin error general registrado.').slice(0, 1500),
      'Tareas fallidas o detenidas: ' + JSON.stringify(failedTasks),
      'Pasos de agentes con errores: ' + JSON.stringify(failedSteps),
      'Resultado parcial: ' + (execution.final_output || 'No hay resultado consolidado.').slice(0, 1800),
      'Prepará una propuesta de recuperación estructurada con estas secciones: 1) diagnóstico y evidencia; 2) tarea afectada; 3) corrección concreta de instrucciones o alcance; 4) agente recomendado y motivo, usando solo agentes que ya aparezcan asignados en este proyecto; 5) dependencias y riesgos; 6) criterios verificables para considerar resuelta la tarea. Si falta información, indicá qué falta y no inventes datos. No inicies ejecuciones, no cambies tareas ni asignaciones, no apruebes nada y no afirmes que corregiste nada. La propuesta debe quedar como recomendación para revisión y autorización explícita del usuario.'
    ].join('\n').slice(0, 10500)
    setError(null)
    setMessages((current) => [...current, { role: 'user', content: diagnostic }])
    setBusy(true)
    try {
      const result = await api.post<ExecutiveTurn>('/api/executive/chat', { conversation_id: conversationId, message: diagnostic })
      setConversationId(result.conversation_id)
      setMessages((current) => [...current, result.message])
    } catch (err) {
      setMessages((current) => current.filter((message, index) => !(index === current.length - 1 && message.role === 'user' && message.content === diagnostic)))
      setError(err instanceof ApiError ? err.message : 'No se pudo solicitar el diagnóstico a Dirección General')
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
            {execution && <div className="flex flex-wrap items-center gap-3 text-sm text-muted"><span>Ejecución {execution.id}: <strong className="text-ink">{execution.status}</strong>{typeof execution.total_steps === 'number' && <span> · {execution.completed_steps || 0}/{execution.total_steps} pasos completados</span>}{typeof execution.failed_steps === 'number' && execution.failed_steps > 0 && <span className="text-bad"> · {execution.failed_steps} con error</span>}</span>{typeof execution.failed_steps === 'number' && execution.failed_steps > 0 && ['failed', 'paused', 'cancelled', 'completed'].includes(execution.status) && <><Button variant="outline" disabled={busy || planBusy} onClick={() => void analyzeExecutionFailure()}>Preparar propuesta de recuperación</Button><Button variant="outline" disabled={planBusy} onClick={() => void retryFailedTasks()}>{planBusy ? 'Reintentando…' : 'Reintentar tareas pendientes/fallidas'}</Button></>}</div>}
          </div>
          {execution?.error && <p className="mt-2 text-sm text-bad">{execution.error}</p>}
          {execution?.steps && execution.steps.length > 0 && <div className="mt-3 space-y-2"><p className="text-xs font-semibold uppercase tracking-wide text-muted">Actividad de los agentes</p>{execution.steps.map((step) => <div key={step.id} className="rounded-lg bg-raised p-3"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{step.step_index + 1}. {step.agent_id} · {step.phase}</span><span className="text-xs text-muted">{step.status}</span></div>{step.error && <p className="mt-1 text-xs text-bad">{step.error}</p>}{step.output_text && <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-muted">{step.output_text.slice(0, 1200)}</p>}</div>)}</div>}
          {execution?.artifacts && execution.artifacts.length > 0 && <div className="mt-3"><p className="text-xs font-semibold uppercase tracking-wide text-muted">Entregables registrados</p><ul className="mt-1 list-inside list-disc text-sm">{execution.artifacts.map((artifact) => <li key={artifact.id}>{artifact.title} <span className="text-xs text-muted">({artifact.kind})</span></li>)}</ul></div>}
          {execution?.final_output && <div className="mt-3 rounded-lg border border-line p-3"><p className="text-xs font-semibold uppercase tracking-wide text-muted">Resultado consolidado</p><p className="mt-1 whitespace-pre-wrap text-sm leading-6">{execution.final_output}</p></div>}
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
