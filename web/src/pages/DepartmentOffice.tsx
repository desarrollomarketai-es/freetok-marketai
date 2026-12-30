import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, ApiError, type ChatMessage, type DepartmentOffice as DepartmentOfficeData } from '../lib/api'
import { useAuth } from '../lib/auth'
import { Button, Card, Spinner } from '../components/ui'

type DirectorTurn = { conversation_id: string; message: ChatMessage }
type DepartmentPlan = {
  id: string
  name: string
  objective: string
  plan_status: string
  status: string
  plan_summary?: string | null
  created_at: number
  tasks: Array<{ id: string; title: string; description: string; assigned_agent_id: string | null; status: string; priority: string; seq: number; result_summary?: string | null; error?: string | null }>
  latest_execution?: {
    id: string
    status: string
    started_at: number | null
    finished_at: number | null
    error: string | null
    final_output: string | null
    total_steps: number
    completed_steps: number
    failed_steps: number
    steps: Array<{ id: string; task_id: string | null; step_index: number; phase: string; agent_id: string; status: string; output_text: string | null; error: string | null; provider_id: string | null; model_id: string | null; latency_ms: number | null }>
  } | null
  artifacts: Array<{ id: string; task_id: string | null; agent_id: string | null; kind: string; title: string; mime_type: string; content: string; created_at: number }>
}

export function DepartmentOffice() {
  const { departmentId = '' } = useParams()
  const { user } = useAuth()
  const [office, setOffice] = useState<DepartmentOfficeData | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [plans, setPlans] = useState<DepartmentPlan[]>([])
  const [planObjective, setPlanObjective] = useState('')
  const [planning, setPlanning] = useState(false)
  const [approvingPlanId, setApprovingPlanId] = useState<string | null>(null)
  const [runningPlanId, setRunningPlanId] = useState<string | null>(null)
  const [memoryTitle, setMemoryTitle] = useState('')
  const [memoryContent, setMemoryContent] = useState('')
  const [memoryVisibility, setMemoryVisibility] = useState<'private' | 'shared_dgo'>('private')
  const [memoryCategory, setMemoryCategory] = useState<'decision' | 'strategy' | 'project' | 'lesson' | 'context' | 'pending'>('context')
  const [savingMemory, setSavingMemory] = useState(false)
  const [extractingMemories, setExtractingMemories] = useState(false)
  const [reviewingProposalId, setReviewingProposalId] = useState<string | null>(null)
  const [generatingReport, setGeneratingReport] = useState(false)
  const [publishingReportId, setPublishingReportId] = useState<string | null>(null)
  const [collaborationTargetId, setCollaborationTargetId] = useState('')
  const [collaborationTitle, setCollaborationTitle] = useState('')
  const [collaborationJustification, setCollaborationJustification] = useState('')
  const [collaborationScope, setCollaborationScope] = useState('')
  const [submittingCollaboration, setSubmittingCollaboration] = useState(false)
  const [respondingCollaborationId, setRespondingCollaborationId] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    api.get<DepartmentOfficeData>(`/api/organization/departments/${departmentId}/office`)
      .then((result) => {
        if (!active) return
        setOffice(result)
        setMessages(result.messages.map((message) => ({ id: message.id, role: message.role, content: message.content, created_at: message.created_at })))
        api.get<{ plans: DepartmentPlan[] }>(`/api/organization/departments/${departmentId}/plans`)
          .then((data) => { if (active) setPlans(data.plans) })
          .catch((err) => { if (active) setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los planes departamentales') })
      })
      .catch((err) => {
        if (active) setError(err instanceof ApiError ? err.message : 'No se pudo abrir la oficina departamental')
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [departmentId])

  useEffect(() => {
    const hasActiveExecution = plans.some((plan) => ['queued', 'planning', 'running', 'consolidating'].includes(plan.latest_execution?.status || ''))
    if (!hasActiveExecution) return
    const timer = window.setInterval(() => {
      api.get<{ plans: DepartmentPlan[] }>(`/api/organization/departments/${departmentId}/plans`)
        .then((result) => setPlans(result.plans))
        .catch(() => { /* Keep the last known execution state; the next poll can recover. */ })
    }, 4000)
    return () => window.clearInterval(timer)
  }, [departmentId, plans])

  async function send(event: React.FormEvent) {
    event.preventDefault()
    const message = draft.trim()
    if (!message || busy || !office) return
    setDraft('')
    setError(null)
    setMessages((current) => [...current, { role: 'user', content: message }])
    setBusy(true)
    try {
      const result = await api.post<DirectorTurn>(`/api/organization/departments/${departmentId}/chat`, { message })
      setOffice((current) => current ? { ...current, conversation_id: result.conversation_id } : current)
      setMessages((current) => [...current, result.message])
    } catch (err) {
      setDraft(message)
      setMessages((current) => current.filter((item, index) => !(index === current.length - 1 && item.role === 'user' && item.content === message)))
      setError(err instanceof ApiError ? err.message : 'No se pudo contactar al director departamental')
    } finally {
      setBusy(false)
    }
  }

  async function saveMemory(event: React.FormEvent) {
    event.preventDefault()
    if (!memoryTitle.trim() || !memoryContent.trim() || savingMemory || !office) return
    setSavingMemory(true)
    setError(null)
    try {
      const result = await api.post<{ memory: DepartmentOfficeData['memories'][number] }>(
        `/api/organization/departments/${departmentId}/memories`,
        { title: memoryTitle, content: memoryContent, category: memoryCategory, visibility: memoryVisibility, confidence: 0.9 },
      )
      setOffice((current) => current ? { ...current, memories: [result.memory, ...current.memories] } : current)
      setMemoryTitle('')
      setMemoryContent('')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar la memoria')
    } finally {
      setSavingMemory(false)
    }
  }


  async function extractMemoryProposals() {
    if (extractingMemories || !office?.conversation_id) return
    setExtractingMemories(true)
    setError(null)
    try {
      const result = await api.post<{ proposals: DepartmentOfficeData['memory_proposals']; discarded: number }>(
        `/api/organization/departments/${departmentId}/memory-proposals/extract`,
      )
      setOffice((current) => current ? { ...current, memory_proposals: [...result.proposals, ...current.memory_proposals] } : current)
      if (!result.proposals.length) setError('No se encontraron nuevos elementos suficientemente sólidos para proponer como memoria.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron analizar las conversaciones')
    } finally {
      setExtractingMemories(false)
    }
  }

  async function reviewMemoryProposal(proposalId: string, decision: 'approve' | 'reject') {
    if (reviewingProposalId) return
    setReviewingProposalId(proposalId)
    setError(null)
    try {
      const result = await api.post<{ proposal: DepartmentOfficeData['memory_proposals'][number] }>(
        `/api/organization/departments/${departmentId}/memory-proposals/${proposalId}/review`,
        { decision },
      )
      setOffice((current) => current ? {
        ...current,
        memory_proposals: current.memory_proposals.map((item) => item.id === proposalId ? result.proposal : item),
      } : current)
      if (decision === 'approve') {
        const refreshed = await api.get<DepartmentOfficeData>(`/api/organization/departments/${departmentId}/office`)
        setOffice(refreshed)
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo revisar la propuesta')
    } finally {
      setReviewingProposalId(null)
    }
  }


  async function generateDepartmentReport() {
    if (generatingReport) return
    setGeneratingReport(true)
    setError(null)
    try {
      const result = await api.post<{ report: DepartmentOfficeData['reports'][number] }>(
        `/api/organization/departments/${departmentId}/reports/generate`,
      )
      setOffice((current) => current ? { ...current, reports: [result.report, ...current.reports] } : current)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo generar el informe departamental')
    } finally {
      setGeneratingReport(false)
    }
  }

  async function publishDepartmentReport(reportId: string) {
    if (publishingReportId) return
    setPublishingReportId(reportId)
    setError(null)
    try {
      const result = await api.post<{ report: DepartmentOfficeData['reports'][number] }>(
        `/api/organization/departments/${departmentId}/reports/${reportId}/publish`,
      )
      setOffice((current) => current ? {
        ...current,
        reports: current.reports.map((item) => item.id === reportId ? result.report : item),
      } : current)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo publicar el informe')
    } finally {
      setPublishingReportId(null)
    }
  }


  async function submitCollaborationRequest(event: React.FormEvent) {
    event.preventDefault()
    if (!office || submittingCollaboration) return
    const targetId = collaborationTargetId || office.collaboration_targets[0]?.id || ''
    if (!targetId || !collaborationTitle.trim() || !collaborationJustification.trim() || !collaborationScope.trim()) return
    setSubmittingCollaboration(true)
    setError(null)
    try {
      const result = await api.post<{ request: DepartmentOfficeData['collaboration_requests'][number] }>(
        `/api/organization/departments/${departmentId}/collaboration-requests`,
        {
          target_department_id: targetId,
          title: collaborationTitle,
          justification: collaborationJustification,
          requested_scope: collaborationScope,
        },
      )
      const target = office.collaboration_targets.find((item) => item.id === targetId)
      setOffice((current) => current ? {
        ...current,
        collaboration_requests: [{
          ...result.request,
          source_department_name: current.department.name,
          target_department_name: target?.name || 'Departamento de destino',
          receiver_decision: null,
          receiver_note: null,
          receiver_responded_at: null,
        }, ...current.collaboration_requests],
      } : current)
      setCollaborationTitle('')
      setCollaborationJustification('')
      setCollaborationScope('')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo enviar la solicitud de colaboración')
    } finally {
      setSubmittingCollaboration(false)
    }
  }


  async function respondToCollaborationRequest(requestId: string, decision: 'accept' | 'reject') {
    if (respondingCollaborationId) return
    const note = window.prompt(decision === 'accept'
      ? 'Condiciones o aclaraciones para aceptar (opcional):'
      : 'Motivo para no aceptar la colaboración (opcional):')
    if (note === null) return
    setRespondingCollaborationId(requestId)
    setError(null)
    try {
      const result = await api.post<{ response: { decision: 'accepted' | 'rejected'; note: string; created_at: number } }>(
        `/api/organization/departments/${departmentId}/received-collaboration-requests/${requestId}/response`,
        { decision, note },
      )
      setOffice((current) => current ? {
        ...current,
        received_collaboration_requests: current.received_collaboration_requests.map((item) => item.id === requestId ? {
          ...item,
          receiver_decision: result.response.decision,
          receiver_note: result.response.note,
          receiver_responded_at: result.response.created_at,
        } : item),
      } : current)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo responder la solicitud de colaboración')
    } finally {
      setRespondingCollaborationId(null)
    }
  }

  async function archiveMemory(memoryId: string) {
    try {
      await api.post(`/api/organization/departments/${departmentId}/memories/${memoryId}/archive`)
      setOffice((current) => current ? { ...current, memories: current.memories.filter((item) => item.id !== memoryId) } : current)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo archivar la memoria')
    }
  }

  async function preparePlan(event: React.FormEvent) {
    event.preventDefault()
    const objective = planObjective.trim()
    if (!objective || planning) return
    setPlanning(true)
    setError(null)
    try {
      const result = await api.post<{ project?: DepartmentPlan; tasks?: DepartmentPlan['tasks']; plan_error?: string }>(
        `/api/organization/departments/${departmentId}/plans`,
        { objective },
      )
      if (result.project) {
        setPlans((current) => [{
          ...result.project!,
          tasks: result.tasks ?? [],
          artifacts: [],
        }, ...current.filter((item) => item.id !== result.project!.id)])
      }
      if (result.plan_error) setError(`El plan quedó registrado, pero no pudo generarse: ${result.plan_error}`)
      else setPlanObjective('')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo preparar el plan departamental')
    } finally {
      setPlanning(false)
    }
  }

  async function approvePlan(planId: string) {
    if (approvingPlanId || runningPlanId) return
    setApprovingPlanId(planId)
    setError(null)
    try {
      await api.post(`/api/organization/departments/${departmentId}/plans/${planId}/approve`)
      setPlans((current) => current.map((plan) => plan.id === planId ? { ...plan, plan_status: 'approved' } : plan))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo aprobar el plan')
    } finally {
      setApprovingPlanId(null)
    }
  }

  async function runPlan(planId: string) {
    if (runningPlanId || approvingPlanId) return
    setRunningPlanId(planId)
    setError(null)
    try {
      await api.post(`/api/organization/departments/${departmentId}/plans/${planId}/run`, { retry_failed: true })
      const refreshed = await api.get<{ plans: DepartmentPlan[] }>(`/api/organization/departments/${departmentId}/plans`)
      setPlans(refreshed.plans)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo iniciar la ejecución')
    } finally {
      setRunningPlanId(null)
    }
  }

  if (loading) return <div className="flex justify-center py-16"><Spinner className="size-6 text-muted" /></div>
  if (!office) {
    return <div className="mx-auto max-w-3xl space-y-4">
      <Link to="/organization" className="text-xs text-accent hover:underline">← Volver a Organización</Link>
      <Card><p className="text-sm text-bad">{error || 'No se encontró una dirección departamental activa.'}</p></Card>
    </div>
  }

  const isViewer = user?.role === 'viewer'
  return (
    <div className="mx-auto max-w-[1440px] space-y-6 pb-10">
      <div className="relative overflow-hidden rounded-3xl border border-blue/25 bg-gradient-to-br from-[#101d35] via-[#0c1729] to-[#10152a] p-6 shadow-[0_25px_80px_-40px_rgba(49,92,245,.45)] md:p-8">
        <div className="pointer-events-none absolute -right-20 -top-28 size-80 rounded-full bg-blue/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-28 right-1/3 size-64 rounded-full bg-turquoise/10 blur-3xl" />
        <div className="relative flex flex-wrap items-end justify-between gap-5">
        <div>
          <Link to="/organization" className="text-xs font-semibold text-turquoise hover:underline">← Centro de organización</Link>
          <div className="mb-2 mt-3 text-[10px] font-bold uppercase tracking-[.22em] text-turquoise">NEXORA · Unidad operativa</div>
          <h1 className="text-3xl font-black tracking-tight text-white md:text-4xl">{office.department.name}</h1>
          <p className="mt-2 text-sm text-slate-300">Oficina de {office.director.assignment_title} · {office.director.agent_name}</p>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full border border-turquoise/30 bg-turquoise/10 px-3 py-2 text-xs font-bold text-turquoise"><span className="size-2 rounded-full bg-turquoise shadow-[0_0_12px_2px_rgba(37,201,180,.6)]" /> Director activo</span>
        </div>
        <div className="relative mt-7 grid grid-cols-2 gap-3 border-t border-white/10 pt-5 sm:grid-cols-4">
          <div><p className="text-2xl font-black text-white">{office.team.length}</p><p className="mt-1 text-[10px] uppercase tracking-wider text-slate-400">Especialistas</p></div>
          <div><p className="text-2xl font-black text-white">{plans.length}</p><p className="mt-1 text-[10px] uppercase tracking-wider text-slate-400">Planes registrados</p></div>
          <div><p className="text-2xl font-black text-white">{office.memories.length}</p><p className="mt-1 text-[10px] uppercase tracking-wider text-slate-400">Memorias validadas</p></div>
          <div><p className="text-2xl font-black text-white">{office.reports.length}</p><p className="mt-1 text-[10px] uppercase tracking-wider text-slate-400">Informes</p></div>
        </div>
      </div>

      {!isViewer && (
        <Card className="space-y-4 border-line/80 bg-gradient-to-br from-surface to-blue/[0.045] shadow-[0_20px_55px_-38px_rgba(0,0,0,.9)]">
          <div>
            <h2 className="text-sm font-semibold text-ink">Delegación departamental</h2>
            <p className="mt-1 text-xs text-muted">El director preparará un plan usando únicamente los especialistas habilitados de este equipo.</p>
          </div>
          <form onSubmit={preparePlan} className="flex flex-col gap-2 sm:flex-row">
            <textarea
              value={planObjective}
              onChange={(event) => setPlanObjective(event.target.value)}
              placeholder="Describí el objetivo o trabajo que debe realizar el departamento…"
              rows={2}
              maxLength={8000}
              className="min-w-0 flex-1 resize-y rounded-lg border border-line bg-surface px-3 py-2.5 text-sm text-ink outline-none placeholder:text-muted focus:border-accent"
            />
            <Button type="submit" loading={planning} disabled={!planObjective.trim()}>Preparar plan</Button>
          </form>
        </Card>
      )}


      <Card className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-ink">Informes a Dirección General</h2>
            <p className="mt-1 text-xs text-muted">El director analiza la actividad real del departamento y prepara un borrador. Solo se comparte cuando un responsable lo publica.</p>
          </div>
          {!isViewer && (
            <Button type="button" size="sm" loading={generatingReport} onClick={generateDepartmentReport}>
              Generar informe con IA
            </Button>
          )}
        </div>
        {office.reports.length === 0 ? (
          <p className="border-t border-line pt-3 text-xs text-muted">Todavía no hay informes departamentales.</p>
        ) : office.reports.map((report) => (
          <div key={report.id} className="space-y-2 border-t border-line pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium text-ink">{report.title}</p>
              <div className="flex items-center gap-2">
                <span className="rounded-full border border-line px-2 py-1 text-[10px] text-muted">{report.priority}</span>
                <span className="rounded-full border border-line px-2 py-1 text-[10px] text-muted">{report.status === 'draft' ? 'Borrador' : report.status === 'published' ? 'Publicado' : 'Archivado'}</span>
              </div>
            </div>
            <p className="text-xs leading-5 text-muted">{report.summary}</p>
            {report.details && <details className="text-xs text-muted"><summary className="cursor-pointer">Ver detalles y evidencia</summary><p className="mt-2 whitespace-pre-wrap leading-5">{report.details}</p></details>}
            <p className="text-[10px] text-muted">Tipo: {report.category} · {report.source_project_id ? 'Vinculado a un proyecto departamental' : 'Informe general del área'}</p>
            {!isViewer && report.status === 'draft' && (
              <Button type="button" size="sm" loading={publishingReportId === report.id} disabled={Boolean(publishingReportId)} onClick={() => publishDepartmentReport(report.id)}>
                Publicar para Dirección General
              </Button>
            )}
            {report.status === 'published' && report.published_at && <p className="text-[10px] text-ok">Publicado el {new Date(report.published_at).toLocaleString()}</p>}
          </div>
        ))}
      </Card>


      <Card className="space-y-3">
        <div>
          <h2 className="text-sm font-semibold text-ink">Colaboración con otros departamentos</h2>
          <p className="mt-1 text-xs text-muted">Podés solicitar apoyo a otra área. Dirección General debe autorizar la colaboración antes de que se asigne cualquier trabajo.</p>
        </div>
        {!isViewer && office.collaboration_targets.length > 0 && (
          <form onSubmit={submitCollaborationRequest} className="space-y-3 border-t border-line pt-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink">Departamento al que solicitás apoyo</span>
              <select value={collaborationTargetId || office.collaboration_targets[0]?.id || ''} onChange={(event) => setCollaborationTargetId(event.target.value)} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink">
                {office.collaboration_targets.map((target) => <option key={target.id} value={target.id}>{target.name}</option>)}
              </select>
            </label>
            <input value={collaborationTitle} onChange={(event) => setCollaborationTitle(event.target.value)} maxLength={180} placeholder="Título de la solicitud" className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted" />
            <textarea value={collaborationJustification} onChange={(event) => setCollaborationJustification(event.target.value)} maxLength={3000} rows={2} placeholder="¿Por qué necesitás colaboración?" className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted" />
            <textarea value={collaborationScope} onChange={(event) => setCollaborationScope(event.target.value)} maxLength={5000} rows={3} placeholder="¿Qué apoyo concreto solicitás? Indicá entregables y límites." className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted" />
            <Button type="submit" size="sm" loading={submittingCollaboration} disabled={!collaborationTitle.trim() || !collaborationJustification.trim() || !collaborationScope.trim()}>Enviar a Dirección General</Button>
          </form>
        )}
        {office.collaboration_targets.length === 0 && <p className="text-xs text-muted">No hay otros departamentos activos disponibles.</p>}
        <div className="space-y-2 border-t border-line pt-3">
          <h3 className="text-xs font-semibold text-ink">Solicitudes de esta área</h3>
          {office.collaboration_requests.length === 0 ? <p className="text-xs text-muted">Todavía no hay solicitudes de colaboración.</p> : office.collaboration_requests.map((request) => (
            <div key={request.id} className="rounded-lg border border-line p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-ink">{request.title}</p>
                <span className="rounded-full border border-line px-2 py-1 text-[10px] text-muted">{request.status === 'pending' ? 'Pendiente de Dirección' : request.status === 'approved' ? 'Autorizada' : request.status === 'rejected' ? 'Rechazada' : 'Cancelada'}</span>
              </div>
              <p className="mt-1 text-xs text-muted">Destino: {request.target_department_name}</p>
              <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-muted">{request.justification}</p>
              <p className="mt-1 whitespace-pre-wrap text-xs leading-5 text-muted">{request.requested_scope}</p>
              {request.decision_note && <p className="mt-2 text-xs text-muted">Decisión: {request.decision_note}</p>}
            </div>
          ))}
        </div>
      </Card>


      {office.received_collaboration_requests.length > 0 && (
        <Card className="space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-ink">Solicitudes recibidas</h2>
            <p className="mt-1 text-xs text-muted">Son solicitudes previamente autorizadas por Dirección General. El director de esta área debe aceptar o rechazar el apoyo antes de preparar un trabajo conjunto.</p>
          </div>
          {office.received_collaboration_requests.map((request) => (
            <div key={request.id} className="space-y-2 rounded-lg border border-line p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-ink">{request.source_department_name}: {request.title}</p>
                <span className="rounded-full border border-line px-2 py-1 text-[10px] text-muted">{request.receiver_decision === 'accepted' ? 'Aceptada por el área' : request.receiver_decision === 'rejected' ? 'No aceptada' : 'Esperando respuesta del área'}</span>
              </div>
              <p className="text-xs text-muted">Justificación: {request.justification}</p>
              <p className="whitespace-pre-wrap text-xs leading-5 text-muted">Alcance solicitado: {request.requested_scope}</p>
              {request.receiver_note && <p className="text-xs text-muted">Respuesta: {request.receiver_note}</p>}
              {!request.receiver_decision && !isViewer && (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" loading={respondingCollaborationId === request.id} disabled={Boolean(respondingCollaborationId)} onClick={() => respondToCollaborationRequest(request.id, 'accept')}>Aceptar colaboración</Button>
                  <Button type="button" size="sm" variant="outline" disabled={Boolean(respondingCollaborationId)} onClick={() => respondToCollaborationRequest(request.id, 'reject')}>No aceptar</Button>
                </div>
              )}
            </div>
          ))}
        </Card>
      )}

      {plans.length > 0 && (
        <Card className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-ink">Planes del departamento</h2>
            <span className="text-[10px] text-muted">{plans.length} registrados</span>
          </div>
          {plans.map((plan) => (
            <div key={plan.id} className="space-y-2 border-t border-line pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-ink">{plan.name}</p>
                <span className="rounded-full border border-line px-2 py-1 text-[10px] text-muted">{plan.plan_status === 'draft' ? 'Borrador' : plan.plan_status}</span>
              </div>
              <p className="text-xs text-muted">{plan.objective}</p>
              {plan.plan_summary && <p className="text-xs leading-5 text-muted">{plan.plan_summary}</p>}
              {plan.tasks?.length > 0 ? (
                <div className="space-y-1.5">
                  {plan.tasks.map((task) => (
                    <div key={task.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-raised/40 px-3 py-2">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-ink">{task.title}</p>
                        <p className="text-[10px] text-muted">Especialista: {task.assigned_agent_id || 'Sin asignar'}</p>
                        {task.result_summary && <p className="mt-1 text-[11px] text-muted">{task.result_summary}</p>}
                        {task.error && <p className="mt-1 text-[11px] text-bad">{task.error}</p>}
                      </div>
                      <span className="text-[10px] text-muted">{task.status}</span>
                    </div>
                  ))}
                </div>
              ) : plan.plan_status === 'failed' ? (
                <p className="text-xs text-bad">No se pudo generar el plan. Revisá el chat del director y volvé a intentarlo con un objetivo más preciso.</p>
              ) : <p className="text-xs text-muted">Plan todavía sin tareas.</p>}
              {plan.latest_execution && (
                <div className="rounded-lg border border-line px-3 py-2 text-[11px] text-muted">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>Ejecución: <span className="font-medium text-ink">{plan.latest_execution.status}</span></span>
                    <span>{plan.latest_execution.completed_steps}/{plan.latest_execution.total_steps} pasos · {plan.latest_execution.failed_steps} fallidos</span>
                  </div>
                  {plan.latest_execution.error && <p className="mt-1 text-bad">{plan.latest_execution.error}</p>}
                  {plan.latest_execution.final_output && (
                    <details className="mt-2">
                      <summary className="cursor-pointer font-medium text-ink">Resultado general</summary>
                      <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-[11px] leading-5">{plan.latest_execution.final_output}</pre>
                    </details>
                  )}
                  {plan.latest_execution.steps.length > 0 && (
                    <details className="mt-2">
                      <summary className="cursor-pointer font-medium text-ink">Actividad de agentes ({plan.latest_execution.steps.length})</summary>
                      <div className="mt-2 space-y-2">
                        {plan.latest_execution.steps.map((step) => (
                          <div key={step.id} className="rounded-md bg-raised/50 p-2">
                            <div className="flex flex-wrap justify-between gap-2 text-[10px]">
                              <span className="font-medium text-ink">{step.agent_id} · {step.phase}</span>
                              <span className="text-muted">{step.status}{step.latency_ms ? ` · ${step.latency_ms} ms` : ''}</span>
                            </div>
                            {step.error && <p className="mt-1 text-[11px] text-bad">{step.error}</p>}
                            {step.output_text && <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-[10px] leading-4 text-muted">{step.output_text}</pre>}
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              )}
              {plan.artifacts.length > 0 && (
                <details className="rounded-lg border border-line px-3 py-2">
                  <summary className="cursor-pointer text-xs font-medium text-ink">Entregables ({plan.artifacts.length})</summary>
                  <div className="mt-2 space-y-2">
                    {plan.artifacts.map((artifact) => (
                      <details key={artifact.id} className="rounded-md bg-raised/50 p-2">
                        <summary className="cursor-pointer text-[11px] font-medium text-ink">{artifact.title} · {artifact.kind} · {artifact.agent_id || 'Agente'}</summary>
                        <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap text-[10px] leading-4 text-muted">{artifact.content}</pre>
                      </details>
                    ))}
                  </div>
                </details>
              )}
              {!isViewer && (
                <div className="flex flex-wrap gap-2">
                  {plan.plan_status !== 'approved' && plan.tasks.length > 0 && (
                    <Button size="sm" variant="outline" loading={approvingPlanId === plan.id} disabled={Boolean(approvingPlanId || runningPlanId)} onClick={() => approvePlan(plan.id)}>Aprobar plan</Button>
                  )}
                  {plan.plan_status === 'approved' && (
                    <Button size="sm" loading={runningPlanId === plan.id} disabled={Boolean(approvingPlanId || runningPlanId) || plan.latest_execution?.status === 'running' || plan.latest_execution?.status === 'queued' || plan.latest_execution?.status === 'planning'} onClick={() => runPlan(plan.id)}>
                      {plan.latest_execution ? 'Reanudar tareas pendientes' : 'Iniciar ejecución'}
                    </Button>
                  )}
                </div>
              )}
            </div>
          ))}
        </Card>
      )}

      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_280px]">
        <Card className="flex min-h-[520px] min-w-0 flex-col border-blue/20 bg-gradient-to-br from-surface via-surface to-blue/[0.06] shadow-[0_24px_70px_-42px_rgba(49,92,245,.35)]">
          <div className="border-b border-line pb-3">
            <h2 className="text-sm font-semibold text-ink">Chat operativo departamental</h2>
            <p className="mt-1 text-xs text-muted">Conversación persistente con el director y limitada a las responsabilidades de esta área.</p>
          </div>
          <div className="min-w-0 flex-1 space-y-3 overflow-y-auto py-4">
            {messages.length === 0 && (
              <div className="rounded-xl border border-dashed border-line bg-raised/30 p-5">
                <p className="text-sm font-medium text-ink">Oficina lista para trabajar</p>
                <p className="mt-1 text-xs leading-5 text-muted">Podés plantearle objetivos, problemas, prioridades o pedirle análisis y recomendaciones para su departamento.</p>
              </div>
            )}
            {messages.map((message, index) => (
              <div key={message.id ?? `${message.role}-${index}`} className={`max-w-[92%] rounded-2xl px-4 py-3 text-sm leading-6 shadow-lg ${message.role === 'user' ? 'ml-auto border border-blue/20 bg-gradient-to-br from-blue/20 to-violet/10 text-ink' : 'mr-auto border border-line/80 bg-raised/60 text-ink'}`}>
                <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">{message.role === 'user' ? 'Dirección' : office.director.assignment_title}</p>
                <p className="break-words whitespace-pre-wrap">{message.content}</p>
              </div>
            ))}
            {busy && <div className="mr-auto rounded-xl border border-line bg-raised/50 px-4 py-3 text-xs text-muted">El director está analizando tu solicitud…</div>}
          </div>
          {error && <p className="mb-3 rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">{error}</p>}
          {isViewer ? (
            <p className="border-t border-line pt-3 text-xs text-muted">Tu rol es viewer: podés consultar la conversación, pero no enviar mensajes.</p>
          ) : (
            <form onSubmit={send} className="border-t border-line pt-3">
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={`Escribile a ${office.director.assignment_title}…`}
                rows={3}
                maxLength={12000}
                className="w-full resize-y rounded-lg border border-line bg-surface px-3 py-2.5 text-sm text-ink outline-none placeholder:text-muted focus:border-accent"
              />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                <span className="text-[10px] text-muted">El chat no ejecuta ni aprueba acciones.</span>
                <Button type="submit" loading={busy} disabled={!draft.trim()}>Enviar mensaje</Button>
              </div>
            </form>
          )}
        </Card>

        <div className="space-y-4">
          <Card className="space-y-3">
            <div>
              <h2 className="text-xs font-semibold text-ink">Memoria del director</h2>
              <p className="mt-1 text-[10px] leading-4 text-muted">Contexto persistente de esta instancia. Lo compartido queda visible para Dirección General.</p>
            </div>
            {!isViewer && (
              <form onSubmit={saveMemory} className="space-y-2">
                <input value={memoryTitle} onChange={(event) => setMemoryTitle(event.target.value)} placeholder="Título / decisión / aprendizaje" maxLength={180} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink" />
                <textarea value={memoryContent} onChange={(event) => setMemoryContent(event.target.value)} placeholder="Información que el director debe conservar…" rows={3} maxLength={8000} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink" />
                <select value={memoryCategory} onChange={(event) => setMemoryCategory(event.target.value as typeof memoryCategory)} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink">
                  <option value="decision">Decisión</option>
                  <option value="strategy">Estrategia</option>
                  <option value="project">Proyecto</option>
                  <option value="lesson">Aprendizaje</option>
                  <option value="context">Contexto</option>
                  <option value="pending">Pendiente</option>
                </select>
                <select value={memoryVisibility} onChange={(event) => setMemoryVisibility(event.target.value as 'private' | 'shared_dgo')} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink">
                  <option value="private">Privada del departamento</option>
                  <option value="shared_dgo">Compartir con Dirección General</option>
                </select>
                <Button type="submit" size="sm" loading={savingMemory} disabled={!memoryTitle.trim() || !memoryContent.trim()}>Guardar memoria</Button>
              </form>
            )}

            {!isViewer && (
              <div className="space-y-2 border-t border-line pt-3">
                <Button type="button" size="sm" variant="outline" loading={extractingMemories} disabled={!office.conversation_id} onClick={extractMemoryProposals}>
                  Analizar conversación y proponer memorias
                </Button>
                <p className="text-[10px] leading-4 text-muted">La IA solo prepara borradores privados. Nada se guarda en la memoria definitiva sin aprobación.</p>
              </div>
            )}
            {office.memory_proposals?.length > 0 && (
              <div className="space-y-2 border-t border-line pt-3">
                <h3 className="text-xs font-semibold text-ink">Propuestas de memoria</h3>
                {office.memory_proposals.map((proposal) => (
                  <div key={proposal.id} className="rounded-lg border border-line p-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-medium text-ink">{proposal.title}</p>
                      <span className="text-[9px] text-muted">{proposal.status === 'pending' ? 'Pendiente de revisión' : proposal.status === 'approved' ? 'Aprobada' : 'Rechazada'}</span>
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-[11px] leading-4 text-muted">{proposal.content}</p>
                    <p className="mt-1 text-[9px] text-muted">Categoría: {proposal.category} · Confianza estimada: {Math.round(proposal.confidence * 100)}%</p>
                    {!isViewer && proposal.status === 'pending' && (
                      <div className="mt-2 flex gap-2">
                        <Button type="button" size="sm" loading={reviewingProposalId === proposal.id} disabled={Boolean(reviewingProposalId)} onClick={() => reviewMemoryProposal(proposal.id, 'approve')}>Aprobar</Button>
                        <Button type="button" size="sm" variant="outline" disabled={Boolean(reviewingProposalId)} onClick={() => reviewMemoryProposal(proposal.id, 'reject')}>Rechazar</Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
            <div className="space-y-2">
              {office.memories.length === 0 ? <p className="text-xs text-muted">Todavía no hay memorias validadas.</p> : office.memories.map((memory) => (
                <div key={memory.id} className="rounded-lg border border-line p-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-xs font-medium text-ink">{memory.title}</p>
                    <span className="shrink-0 text-[9px] text-muted">{memory.visibility === 'shared_dgo' ? 'Compartida' : 'Privada'}</span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-[11px] leading-4 text-muted">{memory.content}</p>
                  {!isViewer && <button type="button" onClick={() => archiveMemory(memory.id)} className="mt-2 text-[10px] text-bad hover:underline">Archivar</button>}
                </div>
              ))}
            </div>
          </Card>
          <Card className="space-y-3">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">Misión</p>
              <p className="mt-1 text-sm leading-5 text-ink">{office.director.mission}</p>
            </div>
            <div className="border-t border-line pt-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">Responsabilidades</p>
              <ul className="mt-2 space-y-2">
                {office.director.responsibilities.map((item, index) => <li key={index} className="text-xs leading-5 text-muted">• {item}</li>)}
              </ul>
            </div>
          </Card>
          <Card className="space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-ink">Equipo asignado</h2>
              <span className="text-[10px] text-muted">{office.team.length} especialistas</span>
            </div>
            {office.team.length === 0 ? <p className="text-xs text-muted">Todavía no hay especialistas habilitados asignados.</p> : office.team.map((member) => (
              <div key={member.id} className="border-t border-line pt-2">
                <p className="text-xs font-medium text-ink">{member.assignment_title}</p>
                <p className="text-[10px] text-muted">{member.agent_name} · {member.agent_role}</p>
              </div>
            ))}
          </Card>
          <p className="px-1 text-[10px] leading-4 text-muted">El director solo recibe el contexto y el equipo de su propio departamento. Las propuestas de trabajo y su ejecución tendrán un circuito de autorización independiente.</p>
        </div>
      </div>
    </div>
  )
}
