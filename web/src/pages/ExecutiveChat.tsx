import { useEffect, useState } from 'react'
import { api, ApiError, type ChatMessage } from '../lib/api'
import { Button } from '../components/ui'

type ExecutiveTurn = { conversation_id: string; message: ChatMessage }
type ExecutivePlan = { project: { id: string; name: string }; plan?: { summary: string; scope?: string }; tasks?: Array<{ id: string; title: string; assigned_agent_id?: string; status: string }> }
type ExecutiveExecution = { execution: { id: string; status: string; total_steps?: number; completed_steps?: number; failed_steps?: number; error?: string | null; final_output?: string | null; steps?: Array<{ id: string; step_index: number; agent_id: string; phase: string; status: string; error: string | null; output_text: string | null }>; artifacts?: Array<{ id: string; title: string; kind: string }> } }
type RecoveryProposal = { id: string; status: 'pending_approval' | 'applied' | 'rejected'; diagnosis: string; acceptance_criteria: string; proposed: { title: string; description: string; assigned_agent_id?: string | null }; decision_reason?: string | null }
type ExecutiveDepartmentReport = { id: string; department_name: string; category: string; priority: string; title: string; summary: string; details: string; published_at: number }
type ExecutiveJointProject = { id: string; project_id: string; project_name: string; status: string; plan_version: number; task_count: number; latest_execution_id: string | null; execution: { id: string; status: string; error?: string | null; steps?: Array<{ step_index: number; status: string; output_text: string | null }>; artifacts?: Array<{ id: string; title: string; kind: string }> } | null }
type ExecutiveCollaborationRequest = {
  id: string
  source_department_name: string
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
  reviewed_at: number | null
}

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
  const [recoveryProposals, setRecoveryProposals] = useState<RecoveryProposal[]>([])
  const [recoveryTaskId, setRecoveryTaskId] = useState('')
  const [recoveryDiagnosis, setRecoveryDiagnosis] = useState('')
  const [recoveryTitle, setRecoveryTitle] = useState('')
  const [recoveryDescription, setRecoveryDescription] = useState('')
  const [recoveryCriteria, setRecoveryCriteria] = useState('')
  const [recoveryAgentId, setRecoveryAgentId] = useState('')
  const [recoveryBusy, setRecoveryBusy] = useState(false)
  const [departmentReports, setDepartmentReports] = useState<ExecutiveDepartmentReport[]>([])
  const [collaborationRequests, setCollaborationRequests] = useState<ExecutiveCollaborationRequest[]>([])
  const [jointProjects, setJointProjects] = useState<ExecutiveJointProject[]>([])
  const [jointActionId, setJointActionId] = useState<string | null>(null)
  const [decidingCollaborationId, setDecidingCollaborationId] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    Promise.all([
      api.get<{ reports: ExecutiveDepartmentReport[] }>('/api/executive/reports'),
      api.get<{ requests: ExecutiveCollaborationRequest[] }>('/api/executive/collaboration-requests'),
      api.get<{ projects: ExecutiveJointProject[] }>('/api/executive/collaboration-projects'),
    ]).then(([reportResult, requestResult, jointResult]) => {
      if (!active) return
      setDepartmentReports(reportResult.reports || [])
      setCollaborationRequests(requestResult.requests || [])
      setJointProjects(jointResult.projects || [])
    }).catch(() => { /* Executive chat remains available if an inbox cannot load. */ })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!jointProjects.some((project) => ['queued', 'planning', 'running', 'consolidating'].includes(project.execution?.status || ''))) return
    let active = true
    const refresh = async () => {
      try {
        const result = await api.get<{ projects: ExecutiveJointProject[] }>('/api/executive/collaboration-projects')
        if (active) setJointProjects(result.projects || [])
      } catch { /* Keep the last known execution snapshot visible. */ }
    }
    const timer = window.setInterval(() => { void refresh() }, 4000)
    return () => { active = false; window.clearInterval(timer) }
  }, [jointProjects])

  useEffect(() => {
    if (!plan?.project?.id) return
    let active = true
    api.get<{ proposals: RecoveryProposal[] }>(`/api/executive/projects/${plan.project.id}/recovery-proposals`)
      .then((result) => { if (active) setRecoveryProposals(result.proposals || []) })
      .catch(() => { /* proposal history is optional until first opened */ })
    return () => { active = false }
  }, [plan?.project?.id])

  useEffect(() => {
    if (!recoveryTaskId) {
      const firstRecoverable = (plan?.tasks || []).find((task) => ['failed', 'paused', 'cancelled', 'pending', 'planned', 'waiting_approval'].includes(task.status))
      if (firstRecoverable) setRecoveryTaskId(firstRecoverable.id)
    }
  }, [plan?.tasks, recoveryTaskId])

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


  async function refreshJointProjects() {
    const result = await api.get<{ projects: ExecutiveJointProject[] }>('/api/executive/collaboration-projects')
    setJointProjects(result.projects || [])
  }

  async function actOnJointProject(project: ExecutiveJointProject, action: 'run' | 'pause' | 'resume') {
    if (jointActionId) return
    setJointActionId(project.id); setError(null)
    try {
      const url = action === 'run'
        ? '/api/executive/collaboration-projects/' + project.id + '/run'
        : '/api/executive/collaboration-projects/' + project.id + '/executions/' + project.execution?.id + '/' + action
      await api.post(url)
      await refreshJointProjects()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo actualizar la ejecución del proyecto conjunto')
    } finally {
      setJointActionId(null)
    }
  }
  async function decideCollaborationRequest(requestId: string, decision: 'approve' | 'reject') {
    if (decidingCollaborationId) return
    const decisionNote = window.prompt(decision === 'approve'
      ? 'Condiciones o límites de la autorización (opcional):'
      : 'Motivo del rechazo (opcional):')
    if (decisionNote === null) return
    setDecidingCollaborationId(requestId)
    setError(null)
    try {
      const result = await api.post<{ request: ExecutiveCollaborationRequest }>(
        `/api/executive/collaboration-requests/${requestId}/decision`,
        { decision, decision_note: decisionNote },
      )
      setCollaborationRequests((current) => current.map((item) => item.id === requestId ? result.request : item))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo registrar la decisión sobre la colaboración')
    } finally {
      setDecidingCollaborationId(null)
    }
  }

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
  async function submitRecoveryProposal() {
    if (!plan?.project?.id || !recoveryTaskId || recoveryBusy) return
    setRecoveryBusy(true); setError(null)
    try {
      const result = await api.post<{ proposal: RecoveryProposal }>(`/api/executive/projects/${plan.project.id}/recovery-proposals`, {
        task_id: recoveryTaskId,
        diagnosis: recoveryDiagnosis,
        proposed_title: recoveryTitle,
        proposed_description: recoveryDescription,
        proposed_agent_id: recoveryAgentId || undefined,
        acceptance_criteria: recoveryCriteria,
      })
      setRecoveryProposals((current) => [result.proposal, ...current])
      setRecoveryDiagnosis(''); setRecoveryTitle(''); setRecoveryDescription(''); setRecoveryCriteria(''); setRecoveryAgentId('')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo registrar la propuesta de recuperación')
    } finally { setRecoveryBusy(false) }
  }

  async function decideRecoveryProposal(proposalId: string, decision: 'approve' | 'reject') {
    if (recoveryBusy) return
    const prompt = decision === 'approve'
      ? '¿Aprobar esta propuesta y aplicar los cambios a la tarea? La tarea volverá a estado pendiente, pero no se ejecutará automáticamente.'
      : '¿Rechazar esta propuesta? La tarea no se modificará.'
    if (!window.confirm(prompt)) return
    setRecoveryBusy(true); setError(null)
    try {
      await api.post(`/api/executive/recovery-proposals/${proposalId}/decision`, { decision })
      setRecoveryProposals((current) => current.map((proposal) => proposal.id === proposalId
        ? { ...proposal, status: decision === 'approve' ? 'applied' : 'rejected' }
        : proposal))
      if (decision === 'approve' && plan?.project?.id) {
        const snapshot = await api.get<{ tasks: ExecutivePlan['tasks'] }>(`/api/executive/projects/${plan.project.id}/status`)
        setPlan((current) => current ? { ...current, tasks: snapshot.tasks || current.tasks } : current)
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo resolver la propuesta')
    } finally { setRecoveryBusy(false) }
  }

  return (
    <div className="mx-auto flex h-[calc(100vh-7rem)] max-w-6xl flex-col gap-1">
      <div className="relative mb-4 overflow-hidden rounded-3xl border border-blue/20 bg-gradient-to-br from-[#10264a] via-[#111b34] to-[#211b42] p-5 shadow-[0_24px_70px_-34px_rgba(49,92,245,0.5)] sm:p-6">
        <div className="pointer-events-none absolute -right-10 -top-24 size-72 rounded-full bg-blue/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-28 right-1/3 size-64 rounded-full bg-violet/20 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.22em] text-turquoise">NEXORA · CENTRO DE MANDO</p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-white sm:text-3xl">Dirección General Operativa</h1>
          <p className="mt-1 text-sm text-blue-100/75">Conversación ejecutiva conectada al organigrama vigente de la organización.</p>
        </div>
        <Button variant="outline" className="relative border-white/20 bg-white/10 text-white hover:bg-white/15" onClick={() => { setConversationId(null); setMessages([]); setError(null) }}>＋ Nueva conversación</Button>
        </div>
      </div>

      {departmentReports.length > 0 && (
        <section className="mb-3 rounded-2xl border border-white/[0.08] bg-gradient-to-br from-surface/95 to-raised/70 p-4 shadow-[0_18px_50px_-35px_rgba(49,92,245,0.3)] backdrop-blur-xl">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-ink">Informes de los departamentos</h2>
              <p className="mt-1 text-xs text-muted">Comunicaciones publicadas por los directores vigentes.</p>
            </div>
            <span className="rounded-full border border-line px-2 py-1 text-[10px] text-muted">{departmentReports.length}</span>
          </div>
          <div className="mt-3 max-h-48 space-y-2 overflow-y-auto">
            {departmentReports.slice(0, 12).map((report) => (
              <details key={report.id} className="rounded-xl border border-white/[0.07] bg-surface/65 p-3 transition-colors hover:border-blue/25">
                <summary className="cursor-pointer text-xs font-medium text-ink">
                  {report.department_name} · {report.title}
                  <span className="ml-2 text-[10px] text-muted">{report.priority}</span>
                </summary>
                <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-muted">{report.summary}</p>
                {report.details && <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-muted">{report.details}</p>}
                <p className="mt-2 text-[10px] text-muted">Publicado: {new Date(report.published_at).toLocaleString()}</p>
              </details>
            ))}
          </div>
        </section>
      )}


      {collaborationRequests.length > 0 && (
        <section className="mb-3 rounded-2xl border border-white/[0.08] bg-gradient-to-br from-surface/95 to-raised/70 p-4 shadow-[0_18px_50px_-35px_rgba(49,92,245,0.3)] backdrop-blur-xl">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-ink">Solicitudes de colaboración interdepartamental</h2>
              <p className="mt-1 text-xs text-muted">La Dirección General autoriza o rechaza cada colaboración antes de que se asigne trabajo.</p>
            </div>
            <span className="rounded-full border border-line px-2 py-1 text-[10px] text-muted">{collaborationRequests.filter((item) => item.status === 'pending').length} pendientes</span>
          </div>
          <div className="mt-3 max-h-72 space-y-2 overflow-y-auto">
            {collaborationRequests.map((request) => (
              <div key={request.id} className="rounded-xl border border-white/[0.07] bg-surface/65 p-3 transition-colors hover:border-blue/25">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-ink">{request.source_department_name} → {request.target_department_name}</p>
                  <span className="rounded-full border border-line px-2 py-1 text-[10px] text-muted">{request.status === 'pending' ? 'Pendiente' : request.status === 'approved' ? 'Autorizada' : request.status === 'rejected' ? 'Rechazada' : 'Cancelada'}</span>
                </div>
                <p className="mt-2 text-xs font-medium text-ink">{request.title}</p>
                <p className="mt-1 whitespace-pre-wrap text-xs leading-5 text-muted">{request.justification}</p>
                <p className="mt-1 whitespace-pre-wrap text-xs leading-5 text-muted">Apoyo solicitado: {request.requested_scope}</p>
                {request.decision_note && <p className="mt-2 text-xs text-muted">Condiciones/decisión: {request.decision_note}</p>}
                {request.status === 'approved' && (
                  <p className="mt-2 text-xs text-muted">
                    Respuesta del área receptora: {request.receiver_decision === 'accepted' ? 'Aceptó la colaboración' : request.receiver_decision === 'rejected' ? 'No aceptó la colaboración' : 'Pendiente de aceptación'}.
                    {request.receiver_note ? ` Nota: ${request.receiver_note}` : ''}
                  </p>
                )}
                {request.status === 'pending' && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button type="button" size="sm" loading={decidingCollaborationId === request.id} disabled={Boolean(decidingCollaborationId)} onClick={() => decideCollaborationRequest(request.id, 'approve')}>Autorizar colaboración</Button>
                    <Button type="button" size="sm" variant="outline" disabled={Boolean(decidingCollaborationId)} onClick={() => decideCollaborationRequest(request.id, 'reject')}>Rechazar</Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {jointProjects.length > 0 && (
        <section className="mb-3 rounded-2xl border border-white/[0.08] bg-gradient-to-br from-surface/95 to-raised/70 p-4 shadow-[0_18px_50px_-35px_rgba(49,92,245,0.3)] backdrop-blur-xl">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-ink">Proyectos conjuntos interdepartamentales</h2>
              <p className="mt-1 text-xs text-muted">La Dirección General supervisa el inicio, pausa y reanudación después de las aprobaciones de ambos departamentos.</p>
            </div>
            <span className="rounded-full border border-line px-2 py-1 text-[10px] text-muted">{jointProjects.length} proyectos</span>
          </div>
          <div className="mt-3 max-h-96 space-y-2 overflow-y-auto">
            {jointProjects.map((project) => {
              const executionStatus = project.execution?.status
              const canRun = project.status === 'ready' && !project.execution
              const canPause = Boolean(project.execution?.id && ['queued', 'planning', 'running', 'consolidating'].includes(executionStatus || ''))
              const canResume = Boolean(project.execution?.id && ['paused', 'waiting_approval', 'failed', 'cancelled'].includes(executionStatus || ''))
              return (
                <div key={project.id} className="rounded-xl border border-white/[0.07] bg-surface/65 p-3 transition-colors hover:border-blue/25">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-ink">{project.project_name}</p>
                    <span className="rounded-full border border-line px-2 py-1 text-[10px] text-muted">{project.status === 'ready' ? 'Aprobado para ejecución' : project.status}</span>
                  </div>
                  <p className="mt-1 text-xs text-muted">Versión del plan {project.plan_version} · {project.task_count} tareas · Ejecución: {executionStatus || 'Sin iniciar'}</p>
                  {project.execution?.error && <p className="mt-2 text-xs text-bad">{project.execution.error}</p>}
                  {project.execution?.steps?.some((step) => step.output_text) && <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-muted">{[...(project.execution.steps || [])].reverse().find((step) => step.output_text)?.output_text?.slice(0, 1200)}</p>}
                  {Boolean(project.execution?.artifacts?.length) && <p className="mt-2 text-[11px] text-muted">Entregables: {project.execution?.artifacts?.map((artifact) => artifact.title).join(' · ')}</p>}
                  <div className="mt-3 flex flex-wrap gap-2">
                    {canRun && <Button size="sm" loading={jointActionId === project.id} disabled={Boolean(jointActionId)} onClick={() => void actOnJointProject(project, 'run')}>Iniciar proyecto</Button>}
                    {canPause && <Button size="sm" variant="outline" loading={jointActionId === project.id} disabled={Boolean(jointActionId)} onClick={() => void actOnJointProject(project, 'pause')}>Pausar</Button>}
                    {canResume && <Button size="sm" variant="outline" loading={jointActionId === project.id} disabled={Boolean(jointActionId)} onClick={() => void actOnJointProject(project, 'resume')}>Reanudar</Button>}
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      )}
      <div className="flex-1 space-y-4 overflow-y-auto rounded-2xl border border-white/[0.08] bg-gradient-to-b from-surface/95 via-surface/90 to-raised/60 p-5 shadow-[0_22px_60px_-38px_rgba(49,92,245,0.4)] backdrop-blur-xl">
        {messages.length === 0 && (
          <div className="mx-auto mt-16 max-w-xl text-center">
            <div className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-raised text-xl">✦</div>
            <h2 className="mt-4 text-lg font-semibold">La empresa está a tu disposición</h2>
            <p className="mt-2 text-sm leading-6 text-muted">Planteá un objetivo, una decisión o un problema. Dirección General recibe el contexto real de los departamentos y sus responsables para coordinar el trabajo.</p>
          </div>
        )}
        {messages.map((message, index) => (
          <div key={`${index}-${message.role}`} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] min-w-0 break-words rounded-2xl px-4 py-3 ${message.role === 'user' ? 'bg-gradient-to-br from-blue to-[#18b6a4] text-white shadow-lg shadow-blue/15' : 'border border-line bg-raised text-ink'}`}>
              {message.role === 'assistant' && <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-blue">Directora General Operativa</p>}
              <p className="break-words whitespace-pre-wrap text-sm leading-6">{message.content}</p>
            </div>
          </div>
        ))}
        {busy && <p className="text-sm text-muted">Dirección General está analizando el objetivo…</p>}
      </div>

      {plan && execution && typeof execution.failed_steps === 'number' && execution.failed_steps > 0 && ['failed', 'paused', 'cancelled', 'completed'].includes(execution.status) && (
        <section className="mt-4 rounded-2xl border border-white/[0.08] bg-gradient-to-br from-surface/95 to-raised/70 p-4 shadow-[0_18px_50px_-35px_rgba(49,92,245,0.3)] backdrop-blur-xl">
          <p className="text-xs font-semibold uppercase tracking-wide text-blue">Recuperación supervisada</p>
          <p className="mt-1 text-sm text-muted">Convertí el diagnóstico de Dirección en una propuesta registrada. La aprobación aplica los cambios, pero nunca inicia la ejecución.</p>
          <form className="mt-3 grid gap-3" onSubmit={(event) => { event.preventDefault(); void submitRecoveryProposal() }}>
            <label className="grid gap-1 text-xs font-medium text-muted">Tarea afectada
              <select value={recoveryTaskId} onChange={(event) => setRecoveryTaskId(event.target.value)} required className="rounded-xl border border-line bg-raised/65 px-3 py-2 text-sm text-ink">
                <option value="">Seleccionar tarea</option>
                {(plan.tasks || []).filter((task) => ['failed', 'paused', 'cancelled', 'pending', 'planned', 'waiting_approval'].includes(task.status)).map((task) => <option key={task.id} value={task.id}>{task.title} · {task.status}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-xs font-medium text-muted">Diagnóstico y evidencia
              <textarea value={recoveryDiagnosis} onChange={(event) => setRecoveryDiagnosis(event.target.value)} required rows={2} maxLength={10000} className="rounded-xl border border-line bg-raised/65 px-3 py-2 text-sm text-ink" placeholder="Qué falló y qué evidencia lo demuestra…" />
            </label>
            <label className="grid gap-1 text-xs font-medium text-muted">Nuevo título
              <input value={recoveryTitle} onChange={(event) => setRecoveryTitle(event.target.value)} required maxLength={140} className="rounded-xl border border-line bg-raised/65 px-3 py-2 text-sm text-ink" />
            </label>
            <label className="grid gap-1 text-xs font-medium text-muted">Instrucciones corregidas
              <textarea value={recoveryDescription} onChange={(event) => setRecoveryDescription(event.target.value)} required rows={3} maxLength={20000} className="rounded-xl border border-line bg-raised/65 px-3 py-2 text-sm text-ink" placeholder="Qué debe hacer el agente y qué debe entregar…" />
            </label>
            <label className="grid gap-1 text-xs font-medium text-muted">Agente recomendado (opcional)
              <select value={recoveryAgentId} onChange={(event) => setRecoveryAgentId(event.target.value)} className="rounded-xl border border-line bg-raised/65 px-3 py-2 text-sm text-ink">
                <option value="">Mantener el agente actual de la tarea</option>
                {[...new Set((plan.tasks || []).map((task) => task.assigned_agent_id).filter((id): id is string => Boolean(id) && id !== 'coordinator' && id !== 'general_director_operativo'))].map((agentId) => <option key={agentId} value={agentId}>{agentId}</option>)}
              </select>
              <span className="text-[11px] font-normal">Solo aparecen agentes ya asignados a tareas del proyecto; el servidor vuelve a validar su asignación vigente.</span>
            </label>
            <label className="grid gap-1 text-xs font-medium text-muted">Criterios verificables de aceptación
              <textarea value={recoveryCriteria} onChange={(event) => setRecoveryCriteria(event.target.value)} required rows={2} maxLength={5000} className="rounded-xl border border-line bg-raised/65 px-3 py-2 text-sm text-ink" placeholder="Cómo vamos a comprobar que quedó resuelto…" />
            </label>
            <div><Button type="submit" disabled={recoveryBusy || !recoveryTaskId || !recoveryDiagnosis.trim() || !recoveryTitle.trim() || !recoveryDescription.trim() || !recoveryCriteria.trim()}>{recoveryBusy ? 'Registrando…' : 'Registrar propuesta para aprobación'}</Button></div>
          </form>
          {recoveryProposals.length > 0 && <div className="mt-4 space-y-2"><p className="text-xs font-semibold uppercase tracking-wide text-muted">Propuestas registradas</p>{recoveryProposals.map((proposal) => <div key={proposal.id} className="rounded-xl border border-line bg-raised p-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-semibold">{proposal.proposed.title}</p><span className="text-xs text-muted">{proposal.status === 'pending_approval' ? 'Pendiente de aprobación' : proposal.status === 'applied' ? 'Aplicada' : 'Rechazada'}</span></div><p className="mt-1 whitespace-pre-wrap text-xs text-muted">{proposal.diagnosis}</p><p className="mt-2 whitespace-pre-wrap text-sm">{proposal.proposed.description}</p><p className="mt-2 text-xs text-muted">Criterios: {proposal.acceptance_criteria}</p>{proposal.status === 'pending_approval' && <div className="mt-3 flex gap-2"><Button disabled={recoveryBusy} onClick={() => void decideRecoveryProposal(proposal.id, 'approve')}>Aprobar y aplicar</Button><Button variant="outline" disabled={recoveryBusy} onClick={() => void decideRecoveryProposal(proposal.id, 'reject')}>Rechazar</Button></div>}</div>)}</div>}
        </section>
      )}
      {plan && (
        <section className="mt-4 rounded-2xl border border-white/[0.08] bg-gradient-to-br from-surface/95 to-raised/70 p-4 shadow-[0_18px_50px_-35px_rgba(49,92,245,0.3)] backdrop-blur-xl">
          <p className="text-xs font-semibold uppercase tracking-wide text-blue">Plan de trabajo · {plan.project.name}</p>
          <h2 className="mt-1 font-semibold">{plan.plan?.summary || 'Plan preparado'}</h2>
          {plan.plan?.scope && <p className="mt-1 text-sm text-muted">{plan.plan.scope}</p>}
          <ol className="mt-3 space-y-2">{(plan.tasks || []).map((task, index) => <li key={task.id} className="rounded-xl bg-raised/65 p-3"><p className="text-sm font-medium">{index + 1}. {task.title}</p><p className="mt-1 text-xs text-muted">{task.assigned_agent_id || 'Sin asignación'} · {task.status}</p></li>)}</ol>
          <div className="mt-3 flex gap-2">
            {!planApproved && !execution && <Button variant="outline" disabled={planBusy} onClick={() => void approvePlan()}>Aprobar plan</Button>}
            {planApproved && !execution && <Button disabled={planBusy} onClick={() => void startPlan()}>Iniciar ejecución</Button>}
            {execution && <div className="flex flex-wrap items-center gap-3 text-sm text-muted"><span>Ejecución {execution.id}: <strong className="text-ink">{execution.status}</strong>{typeof execution.total_steps === 'number' && <span> · {execution.completed_steps || 0}/{execution.total_steps} pasos completados</span>}{typeof execution.failed_steps === 'number' && execution.failed_steps > 0 && <span className="text-bad"> · {execution.failed_steps} con error</span>}</span>{typeof execution.failed_steps === 'number' && execution.failed_steps > 0 && ['failed', 'paused', 'cancelled', 'completed'].includes(execution.status) && <><Button variant="outline" disabled={busy || planBusy} onClick={() => void analyzeExecutionFailure()}>Preparar propuesta de recuperación</Button><Button variant="outline" disabled={planBusy} onClick={() => void retryFailedTasks()}>{planBusy ? 'Reintentando…' : 'Reintentar tareas pendientes/fallidas'}</Button></>}</div>}
          </div>
          {execution?.error && <p className="mt-2 text-sm text-bad">{execution.error}</p>}
          {execution?.steps && execution.steps.length > 0 && <div className="mt-3 space-y-2"><p className="text-xs font-semibold uppercase tracking-wide text-muted">Actividad de los agentes</p>{execution.steps.map((step) => <div key={step.id} className="rounded-xl bg-raised/65 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{step.step_index + 1}. {step.agent_id} · {step.phase}</span><span className="text-xs text-muted">{step.status}</span></div>{step.error && <p className="mt-1 text-xs text-bad">{step.error}</p>}{step.output_text && <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-muted">{step.output_text.slice(0, 1200)}</p>}</div>)}</div>}
          {execution?.artifacts && execution.artifacts.length > 0 && <div className="mt-3"><p className="text-xs font-semibold uppercase tracking-wide text-muted">Entregables registrados</p><ul className="mt-1 list-inside list-disc text-sm">{execution.artifacts.map((artifact) => <li key={artifact.id}>{artifact.title} <span className="text-xs text-muted">({artifact.kind})</span></li>)}</ul></div>}
          {execution?.final_output && <div className="mt-3 rounded-lg border border-line p-3"><p className="text-xs font-semibold uppercase tracking-wide text-muted">Resultado consolidado</p><p className="mt-1 whitespace-pre-wrap text-sm leading-6">{execution.final_output}</p></div>}
          <p className="mt-2 text-xs text-muted">La aprobación y el inicio son acciones separadas. Nada se ejecuta automáticamente al generar el plan.</p>
        </section>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-bad">{error}</p>}
      <form className="mt-3 flex flex-wrap items-end gap-3 rounded-2xl border border-line/90 bg-surface/85 p-3 shadow-[0_14px_40px_-30px_rgba(0,0,0,0.55)] backdrop-blur-sm" onSubmit={(event) => { event.preventDefault(); void send() }}>
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send() } }}
          placeholder="Indicá el objetivo o la decisión que querés poner en marcha…"
          rows={2}
          maxLength={12000}
          className="min-h-12 min-w-0 flex-1 resize-y bg-transparent px-2 py-2 text-sm outline-none placeholder:text-muted"
          disabled={busy}
        />
        <div className="flex flex-col gap-2"><Button type="submit" disabled={!draft.trim() || busy}>Enviar</Button><Button type="button" variant="outline" disabled={!draft.trim() || planBusy} onClick={() => void preparePlan()}>{planBusy ? "Preparando…" : "Preparar plan"}</Button></div>
      </form>
      <p className="mt-2 text-center text-[11px] text-muted">Preparar un plan no lo ejecuta: primero requiere aprobación explícita y después una orden de inicio.</p>
    </div>
  )
}
