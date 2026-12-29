import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  api,
  ApiError,
  type Agent,
  type ExecutionArtifact,
  type ExecutionDetails,
  type ExecutionStep,
  type ExecutionSummary,
  type Project,
  type ProjectTask,
  type RoutableModel,
  type RoutingProfile,
} from '../lib/api'
import { Button, Card, EmptyState, Field, Input, Spinner, cx } from '../components/ui'

const ACTIVE_EXEC_STATUSES = new Set(['queued', 'planning', 'running', 'consolidating'])

const STATUS_LABELS: Record<string, string> = {
  active: 'Activo',
  running: 'En ejecución',
  waiting_approval: 'Esperando aprobación',
  paused: 'Pausado',
  completed: 'Completado',
  failed: 'Con fallo',
  cancelled: 'Cancelado',
  planned: 'Planificado',
  pending: 'Pendiente',
  skipped: 'Omitido',
  queued: 'En cola',
  planning: 'Planificando',
  consolidating: 'Consolidando',
  archived: 'Archivado',
}

const PLAN_STATUS_LABELS: Record<string, string> = {
  none: 'Sin plan generado',
  planning: 'Generando plan…',
  draft: 'Plan pendiente de aprobación',
  approved: 'Plan aprobado',
  failed: 'Falló la planificación',
}

function statusTextTone(status: string): string {
  switch (status) {
    case 'completed':
    case 'approved':
      return 'text-ok'
    case 'failed':
      return 'text-bad'
    case 'running':
    case 'planning':
    case 'consolidating':
    case 'queued':
      return 'text-ink font-medium'
    case 'waiting_approval':
    case 'paused':
    case 'draft':
    case 'planned':
    case 'cancelled':
    case 'skipped':
      return 'text-warn'
    default:
      return 'text-muted'
  }
}

type WorkspaceSection = 'plan' | 'execute' | 'manual'
type CreateMode = 'auto' | 'manual'

export function Projects() {
  const [projects, setProjects] = useState<Project[]>([])
  const [agents, setAgents] = useState<Agent[]>([])
  const [profiles, setProfiles] = useState<RoutingProfile[]>([])
  const [models, setModels] = useState<RoutableModel[]>([])

  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null)
  const [activeProject, setActiveProject] = useState<Project | null>(null)
  const [tasks, setTasks] = useState<ProjectTask[]>([])
  const [executions, setExecutions] = useState<ExecutionSummary[]>([])
  const [artifacts, setArtifacts] = useState<ExecutionArtifact[]>([])
  const [selectedExecId, setSelectedExecId] = useState<string | null>(null)
  const [execDetail, setExecDetail] = useState<ExecutionDetails | null>(null)

  const [section, setSection] = useState<WorkspaceSection>('plan')
  const [selectedTaskIds, setSelectedTaskIds] = useState<Set<string>>(new Set())

  const [loading, setLoading] = useState(true)
  const [detailLoading, setDetailLoading] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Creation panel (prioritizes automatic mode by default)
  const [showNewProject, setShowNewProject] = useState(false)
  const [createMode, setCreateMode] = useState<CreateMode>('auto')
  const [projName, setProjName] = useState('')
  const [projObjective, setProjObjective] = useState('')
  const [projContext, setProjContext] = useState('')
  const [projProfile, setProjProfile] = useState('')
  const [projModel, setProjModel] = useState('')
  const [projWorkspacePath, setProjWorkspacePath] = useState('')
  const [projApprovalMode, setProjApprovalMode] = useState<'balanced' | 'strict'>('balanced')

  // Add/edit task forms
  const [showAddTask, setShowAddTask] = useState(false)
  const [taskTitle, setTaskTitle] = useState('')
  const [taskDesc, setTaskDesc] = useState('')
  const [taskAgent, setTaskAgent] = useState('analyst')
  const [taskPriority, setTaskPriority] = useState<'low' | 'normal' | 'high' | 'critical'>('normal')
  const [taskProfile, setTaskProfile] = useState('')
  const [taskModel, setTaskModel] = useState('')
  const [taskDeps, setTaskDeps] = useState<string[]>([])

  const [editingTaskId, setEditingTaskId] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editDesc, setEditDesc] = useState('')
  const [editAgent, setEditAgent] = useState('analyst')
  const [editPriority, setEditPriority] = useState<'low' | 'normal' | 'high' | 'critical'>('normal')
  const [editProfile, setEditProfile] = useState('')
  const [editModel, setEditModel] = useState('')
  const [editDeps, setEditDeps] = useState<string[]>([])

  const loadBootstrap = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [pRes, aRes, profRes, modRes] = await Promise.all([
        api.get<{ projects: Project[] }>('/api/projects'),
        api.get<{ agents: Agent[] }>('/api/agents'),
        api.get<{ profiles: RoutingProfile[] }>('/api/router/profiles'),
        api.get<{ data: RoutableModel[] }>('/v1/models'),
      ])
      setProjects(pRes.projects)
      setAgents(aRes.agents)
      setProfiles(profRes.profiles)
      setModels(modRes.data)
      setSelectedProjectId((curr) => curr ?? pRes.projects[0]?.id ?? null)
      if (pRes.projects.length === 0) setShowNewProject(true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los proyectos')
    } finally {
      setLoading(false)
    }
  }, [])

  const loadProjectDetail = useCallback(async (projectId: string, keepExecSelection = true) => {
    setDetailLoading(true)
    try {
      const res = await api.get<{
        project: Project
        tasks: ProjectTask[]
        executions: ExecutionSummary[]
        artifacts: ExecutionArtifact[]
      }>(`/api/projects/${projectId}`)
      setActiveProject(res.project)
      setTasks(res.tasks)
      setExecutions(res.executions)
      setArtifacts(res.artifacts)
      setSelectedExecId((curr) => (keepExecSelection && curr && res.executions.some((e) => e.id === curr))
        ? curr
        : (res.executions[0]?.id ?? null))
      if (!keepExecSelection) {
        if (res.project.mode === 'manual') {
          setSection('manual')
        } else if (res.project.plan_status === 'approved' || res.executions.some((e) => e.mode !== 'project_plan')) {
          setSection('execute')
        } else {
          setSection('plan')
        }
        setSelectedTaskIds(new Set())
        setEditingTaskId(null)
        setShowAddTask(false)
      }
      setProjects((prev) => prev.map((p) => (p.id === res.project.id ? { ...p, ...res.project } : p)))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo cargar el proyecto')
    } finally {
      setDetailLoading(false)
    }
  }, [])

  const loadExecutionDetail = useCallback(async (execId: string) => {
    try {
      const res = await api.get<{ execution: ExecutionDetails }>(`/api/executions/${execId}`)
      setExecDetail(res.execution)
    } catch {
      /* ignore transient fetch error during polling */
    }
  }, [])

  useEffect(() => {
    void loadBootstrap()
  }, [loadBootstrap])

  useEffect(() => {
    if (!selectedProjectId) {
      setActiveProject(null)
      setTasks([])
      setExecutions([])
      setArtifacts([])
      setSelectedExecId(null)
      setExecDetail(null)
      return
    }
    void loadProjectDetail(selectedProjectId, false)
  }, [selectedProjectId, loadProjectDetail])

  useEffect(() => {
    if (!selectedExecId) {
      setExecDetail(null)
      return
    }
    void loadExecutionDetail(selectedExecId)
  }, [selectedExecId, loadExecutionDetail])

  // Poll active execution trace cleanly until terminal/paused state
  useEffect(() => {
    if (!execDetail || !ACTIVE_EXEC_STATUSES.has(execDetail.status)) return
    const timer = setInterval(() => {
      void loadExecutionDetail(execDetail.id)
      if (selectedProjectId) void loadProjectDetail(selectedProjectId, true)
    }, 1200)
    return () => clearInterval(timer)
  }, [execDetail, selectedProjectId, loadExecutionDetail, loadProjectDetail])

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault()
    if (!projName.trim() || !projObjective.trim()) return
    setBusyAction('create_project')
    setError(null)
    try {
      const basePayload = {
        name: projName.trim(),
        objective: projObjective.trim(),
        context_text: projContext.trim() || null,
        workspace_path: projWorkspacePath.trim() || null,
        workspace_policy: { approval_mode: projApprovalMode },
      }
      const payload = createMode === 'auto'
        ? {
            ...basePayload,
            mode: 'auto',
            auto_plan: true,
          }
        : {
            ...basePayload,
            mode: 'manual',
            auto_plan: false,
            default_profile: projProfile || null,
            default_model: projModel || null,
          }
      const res = await api.post<{
        project: Project
        execution?: ExecutionDetails | null
        plan_error?: string
      }>('/api/projects', payload)

      setProjects((prev) => [res.project, ...prev])
      setSelectedProjectId(res.project.id)
      setShowNewProject(false)
      setProjName('')
      setProjObjective('')
      setProjContext('')
      setProjProfile('')
      setProjModel('')
      setProjWorkspacePath('')
      setProjApprovalMode('balanced')
      if (res.plan_error) {
        setError(`El proyecto se creó, pero falló la generación automática del plan: ${res.plan_error}`)
      }
      await loadProjectDetail(res.project.id, false)
      setSection(res.project.mode === 'manual' ? 'manual' : 'plan')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo crear el proyecto')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleDeleteProject(projectId: string) {
    setBusyAction('delete_project')
    setError(null)
    try {
      await api.del(`/api/projects/${projectId}`)
      const remaining = projects.filter((p) => p.id !== projectId)
      setProjects(remaining)
      setSelectedProjectId(remaining[0]?.id ?? null)
      if (remaining.length === 0) setShowNewProject(true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo eliminar el proyecto')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleGenerateProjectPlan() {
    if (!activeProject) return
    setBusyAction('plan_project')
    setError(null)
    try {
      const res = await api.post<{ project: Project; execution: ExecutionDetails }>(`/api/projects/${activeProject.id}/plan`, {})
      await loadProjectDetail(activeProject.id, false)
      if (res.execution) {
        setSelectedExecId(res.execution.id)
        setExecDetail(res.execution)
      }
      setSection('plan')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo generar el plan del proyecto')
      await loadProjectDetail(activeProject.id, true)
    } finally {
      setBusyAction(null)
    }
  }

  async function handleApprovePlan() {
    if (!activeProject) return
    setBusyAction('approve_plan')
    setError(null)
    try {
      await api.post(`/api/projects/${activeProject.id}/approve`, {})
      await loadProjectDetail(activeProject.id, true)
      setSection('execute')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo aprobar el plan')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleRunProject(opts: { taskIds?: string[]; retryFailed?: boolean }) {
    if (!activeProject) return
    setBusyAction(opts.taskIds?.length ? 'run_selected' : (opts.retryFailed ? 'resume_project' : 'run_all'))
    setError(null)
    try {
      const res = await api.post<{ execution: ExecutionDetails }>(`/api/projects/${activeProject.id}/run`, {
        task_ids: opts.taskIds,
        retry_failed: opts.retryFailed,
      })
      setSelectedTaskIds(new Set())
      await loadProjectDetail(activeProject.id, false)
      setSelectedExecId(res.execution.id)
      setExecDetail(res.execution)
      setSection('execute')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo iniciar la ejecución')
    } finally {
      setBusyAction(null)
    }
  }

  async function handlePauseExecution(execId: string) {
    setBusyAction(`pause:${execId}`)
    setError(null)
    try {
      const res = await api.post<{ execution: ExecutionDetails }>(`/api/executions/${execId}/pause`, {})
      setExecDetail(res.execution)
      if (activeProject) await loadProjectDetail(activeProject.id, true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo pausar la ejecución')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleResumeExecution(execId: string) {
    setBusyAction(`resume:${execId}`)
    setError(null)
    try {
      const res = await api.post<{ execution: ExecutionDetails }>(`/api/executions/${execId}/resume`, {})
      if (activeProject) await loadProjectDetail(activeProject.id, false)
      setSelectedExecId(res.execution.id)
      setExecDetail(res.execution)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo reanudar la ejecución')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleCancelExecution(execId: string) {
    setBusyAction(`cancel:${execId}`)
    setError(null)
    try {
      const res = await api.post<{ execution: ExecutionDetails }>(`/api/executions/${execId}/cancel`, {})
      setExecDetail(res.execution)
      if (activeProject) await loadProjectDetail(activeProject.id, true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo cancelar la ejecución')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleDecideApproval(approvalId: string, decision: 'approved' | 'rejected') {
    setBusyAction(`approval:${approvalId}`)
    setError(null)
    try {
      const res = await api.post<{
        resumed_execution?: ExecutionDetails | null
        execution?: ExecutionDetails | null
      }>(`/api/approvals/${approvalId}/decide`, {
        decision,
        auto_resume: true,
      })
      const nextExec = res.resumed_execution ?? res.execution
      if (nextExec) {
        setSelectedExecId(nextExec.id)
        setExecDetail(nextExec)
      } else if (selectedExecId) {
        await loadExecutionDetail(selectedExecId)
      }
      if (activeProject) await loadProjectDetail(activeProject.id, true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo procesar la aprobación')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleCreateTask(e: React.FormEvent) {
    e.preventDefault()
    if (!activeProject || !taskTitle.trim() || !taskDesc.trim()) return
    setBusyAction('create_task')
    setError(null)
    try {
      await api.post(`/api/projects/${activeProject.id}/tasks`, {
        title: taskTitle.trim(),
        description: taskDesc.trim(),
        assigned_agent_id: taskAgent,
        priority: taskPriority,
        route_profile: taskProfile || null,
        model: taskModel || null,
        depends_on: taskDeps,
      })
      setShowAddTask(false)
      setTaskTitle('')
      setTaskDesc('')
      setTaskProfile('')
      setTaskModel('')
      setTaskDeps([])
      await loadProjectDetail(activeProject.id, true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo crear la tarea')
    } finally {
      setBusyAction(null)
    }
  }

  function startEditTask(task: ProjectTask) {
    setEditingTaskId(task.id)
    setEditTitle(task.title)
    setEditDesc(task.description)
    setEditAgent(task.assigned_agent_id || 'analyst')
    setEditPriority(task.priority)
    setEditProfile(task.route_profile || '')
    setEditModel(task.model || '')
    setEditDeps(task.depends_on ?? [])
  }

  async function handleSaveEditTask(e: React.FormEvent) {
    e.preventDefault()
    if (!activeProject || !editingTaskId || !editTitle.trim() || !editDesc.trim()) return
    setBusyAction(`edit:${editingTaskId}`)
    setError(null)
    try {
      await api.patch(`/api/tasks/${editingTaskId}`, {
        title: editTitle.trim(),
        description: editDesc.trim(),
        assigned_agent_id: editAgent,
        priority: editPriority,
        route_profile: editProfile || null,
        model: editModel || null,
        depends_on: editDeps,
      })
      setEditingTaskId(null)
      await loadProjectDetail(activeProject.id, true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo actualizar la tarea')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleDeleteTask(taskId: string) {
    if (!activeProject) return
    setError(null)
    try {
      await api.del(`/api/tasks/${taskId}`)
      setSelectedTaskIds((prev) => {
        const next = new Set(prev)
        next.delete(taskId)
        return next
      })
      await loadProjectDetail(activeProject.id, true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo eliminar la tarea')
    }
  }

  async function handleManualPlanTask(taskId: string) {
    if (!activeProject) return
    setBusyAction(`plan:${taskId}`)
    setError(null)
    try {
      const res = await api.post<{ execution: ExecutionDetails }>(`/api/tasks/${taskId}/plan`, {})
      await loadProjectDetail(activeProject.id, false)
      setSelectedExecId(res.execution.id)
      setExecDetail(res.execution)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Falló la planificación de la tarea')
      await loadProjectDetail(activeProject.id, true)
    } finally {
      setBusyAction(null)
    }
  }

  async function handleManualRunTask(taskId: string, mode: 'orchestrated' | 'direct') {
    if (!activeProject) return
    setBusyAction(`run:${taskId}`)
    setError(null)
    try {
      const res = await api.post<{ execution: ExecutionDetails }>(`/api/tasks/${taskId}/run`, {
        mode,
        reuse_plan: true,
      })
      await loadProjectDetail(activeProject.id, false)
      setSelectedExecId(res.execution.id)
      setExecDetail(res.execution)
      setSection('execute')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo iniciar la tarea')
    } finally {
      setBusyAction(null)
    }
  }

  const rootTasks = useMemo(() => tasks.filter((t) => !t.parent_task_id), [tasks])
  const taskById = useMemo(() => new Map(rootTasks.map((t) => [t.id, t])), [rootTasks])
  const subtasksByParent = useMemo(() => {
    const map = new Map<string, ProjectTask[]>()
    for (const t of tasks) {
      if (!t.parent_task_id) continue
      const list = map.get(t.parent_task_id) ?? []
      list.push(t)
      map.set(t.parent_task_id, list)
    }
    return map
  }, [tasks])

  const activeExecution = useMemo(
    () => executions.find((e) => ACTIVE_EXEC_STATUSES.has(e.status)) ?? null,
    [executions],
  )
  const latestRunExecution = useMemo(
    () => executions.find((e) => e.mode !== 'project_plan') ?? executions[0] ?? null,
    [executions],
  )

  const progress = useMemo(() => {
    const total = rootTasks.length
    const completed = rootTasks.filter((t) => t.status === 'completed').length
    const failed = rootTasks.filter((t) => t.status === 'failed').length
    const paused = rootTasks.filter((t) => t.status === 'paused').length
    const running = rootTasks.filter((t) => t.status === 'running').length
    const runnable = rootTasks.filter((t) => t.status !== 'completed').length
    const pct = total > 0 ? Math.round((completed / total) * 100) : 0
    return { total, completed, failed, paused, running, runnable, pct }
  }, [rootTasks])

  function toggleTaskSelected(taskId: string) {
    setSelectedTaskIds((prev) => {
      const next = new Set(prev)
      if (next.has(taskId)) next.delete(taskId)
      else next.add(taskId)
      return next
    })
  }

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner className="size-6 text-muted" />
      </div>
    )
  }

  const needsApproval = activeProject?.mode === 'auto' && activeProject.plan_status !== 'approved'

  return (
    <div className="space-y-7 pb-8">
      <div className="relative overflow-hidden rounded-3xl border border-blue/20 bg-gradient-to-br from-[#10264a] via-[#111b34] to-[#211b42] p-6 shadow-[0_24px_70px_-34px_rgba(49,92,245,0.48)] sm:p-8">
        <div className="pointer-events-none absolute -right-12 -top-24 size-72 rounded-full bg-blue/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-28 right-1/3 size-64 rounded-full bg-violet/20 blur-3xl" />
        <div className="relative flex flex-wrap items-center justify-between gap-5">
        <div>
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-turquoise/25 bg-turquoise/10 px-3 py-1 text-[10px] font-bold uppercase tracking-[.2em] text-turquoise">NEXORA · ORQUESTACIÓN INTELIGENTE</div>
          <h1 className="text-3xl font-black tracking-tight text-white md:text-4xl">Proyectos <span className="brand-text">& orquestación</span></h1>
          <p className="text-sm text-muted">
            Describí un objetivo para que el Coordinator planifique y asigne modelos, revisá el plan y aprobá antes de ejecutar.
          </p>
        </div>
        <Button
          size="sm"
          variant={showNewProject ? 'outline' : 'primary'}
          className="whitespace-nowrap shrink-0"
          onClick={() => setShowNewProject((s) => !s)}
        >
          {showNewProject ? 'Cerrar formulario' : 'Nuevo proyecto'}
        </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-bad/40 bg-bad/10 px-4 py-2.5 text-sm text-bad">{error}</div>
      )}

      {showNewProject && (
        <Card className="space-y-5 border-white/[0.09] bg-gradient-to-br from-surface/95 to-raised/70 shadow-[0_20px_55px_-38px_rgba(49,92,245,0.38)]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
            <div>
              <h2 className="text-base font-semibold text-ink">Crear proyecto</h2>
              <p className="text-xs text-muted">
                {createMode === 'auto'
                  ? 'Modalidad predeterminada: ingresá el objetivo y el Coordinator preparará las tareas para tu aprobación.'
                  : 'Modalidad avanzada: control manual completo sobre tareas, agentes, perfiles, modelos y dependencias.'}
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-line bg-raised p-1">
              <button
                type="button"
                onClick={() => setCreateMode('auto')}
                className={cx(
                  'rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors',
                  createMode === 'auto' ? 'bg-surface text-ink shadow-xs' : 'text-muted hover:text-ink',
                )}
              >
                Proyecto automático
              </button>
              <button
                type="button"
                onClick={() => setCreateMode('manual')}
                className={cx(
                  'rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors',
                  createMode === 'manual' ? 'bg-surface text-ink shadow-xs' : 'text-muted hover:text-ink',
                )}
              >
                Proyecto manual / avanzado
              </button>
            </div>
          </div>

          <form onSubmit={handleCreateProject} className="space-y-4">
            <Field label="Nombre del proyecto">
              <Input
                value={projName}
                onChange={(e) => setProjName(e.target.value)}
                placeholder={createMode === 'auto' ? 'Ej.: Auditoría y mejoras del módulo de facturación' : 'Ej.: Pipeline personalizado de QA'}
                required
              />
            </Field>

            <Field label="Objetivo general">
              <textarea
                rows={3}
                value={projObjective}
                onChange={(e) => setProjObjective(e.target.value)}
                required
                placeholder="Qué querés lograr, qué resultado final esperás y qué problema resuelve…"
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted/70 focus:border-accent focus:outline-none"
              />
            </Field>

            <Field label="Restricciones o contexto adicional (opcional)">
              <textarea
                rows={2}
                value={projContext}
                onChange={(e) => setProjContext(e.target.value)}
                placeholder="Requisitos técnicos, criterios de seguridad, stack o límites del alcance…"
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted/70 focus:border-accent focus:outline-none"
              />
            </Field>

            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Directorio workspace del proyecto (opcional)" hint="Vacío = sandbox aislado automático bajo data/workspaces">
                <Input
                  value={projWorkspacePath}
                  onChange={(e) => setProjWorkspacePath(e.target.value)}
                  placeholder="Ej.: /ruta/autorizada/mi-repo"
                />
              </Field>
              <Field label="Política de aprobación de herramientas">
                <select
                  value={projApprovalMode}
                  onChange={(e) => setProjApprovalMode(e.target.value as 'balanced' | 'strict')}
                  className="h-10 w-full rounded-lg border border-line bg-surface px-2.5 text-sm text-ink focus:border-accent focus:outline-none"
                >
                  <option value="balanced">Equilibrada (lectura/pruebas directas; destructivos con aprobación)</option>
                  <option value="strict">Estricta (también pide aprobación al escribir o parchear archivos)</option>
                </select>
              </Field>
            </div>

            {createMode === 'manual' && (
              <div className="grid gap-4 border-t border-line pt-4 md:grid-cols-2">
                <Field label="Perfil de router por defecto (opcional)">
                  <select
                    value={projProfile}
                    onChange={(e) => setProjProfile(e.target.value)}
                    className="h-10 w-full rounded-lg border border-line bg-surface px-2.5 text-sm text-ink focus:border-accent focus:outline-none"
                  >
                    <option value="">Usar perfil de cada agente</option>
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Modelo por defecto (opcional)">
                  <select
                    value={projModel}
                    onChange={(e) => setProjModel(e.target.value)}
                    className="h-10 w-full rounded-lg border border-line bg-surface px-2.5 text-sm text-ink focus:border-accent focus:outline-none"
                  >
                    <option value="">Usar preferencia de cada agente</option>
                    <option value="auto">auto (router inteligente)</option>
                    {models.filter((m) => m.id !== 'auto').map((m) => (
                      <option key={`${m.owned_by}/${m.id}`} value={m.id}>{m.id}</option>
                    ))}
                  </select>
                </Field>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <p className="text-xs text-muted">
                {createMode === 'auto'
                  ? 'Se generará un borrador de plan completo. Nada se ejecutará hasta tu aprobación explícita.'
                  : 'Se creará el espacio manual para que agregues y configures cada tarea individualmente.'}
              </p>
              <Button type="submit" loading={busyAction === 'create_project'} className="whitespace-nowrap shrink-0">
                {createMode === 'auto' ? 'Crear y generar plan' : 'Crear proyecto manual'}
              </Button>
            </div>
          </form>
        </Card>
      )}

      <div className="grid min-w-0 gap-5 xl:grid-cols-[265px_minmax(0,1fr)]">
        <aside className="grid min-w-0 gap-2 sm:grid-cols-2 xl:grid-cols-1">
          {projects.length === 0 ? (
            <EmptyState
              title="Sin proyectos"
              body="Creá un proyecto automático desde un objetivo o uno manual para empezar."
            />
          ) : (
            projects.map((p) => {
              const active = p.id === selectedProjectId
              const totalT = p.task_count ?? 0
              const doneT = p.completed_tasks ?? 0
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedProjectId(p.id)}
                  className={cx(
                    'w-full rounded-xl border p-3.5 text-left transition-all duration-200',
                    active ? 'border-blue/50 bg-gradient-to-r from-blue/15 to-turquoise/[0.06] shadow-[0_10px_30px_-18px_rgba(49,92,245,.65)]' : 'border-line/80 bg-surface/65 hover:border-blue/30 hover:bg-raised/60',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-ink">{p.name}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted tabular-nums">
                    <span>{p.mode === 'manual' ? 'Manual' : 'Automático'}</span>
                    <span aria-hidden="true">·</span>
                    <span className={statusTextTone(p.status)}>{STATUS_LABELS[p.status] ?? p.status}</span>
                    {totalT > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{doneT}/{totalT} tareas</span>
                      </>
                    )}
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-xs text-muted">{p.objective}</p>
                </button>
              )
            })
          )}
        </aside>

        {activeProject ? (
          <div className="min-w-0 space-y-5">
            <Card className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-semibold text-ink">{activeProject.name}</h2>
                    {detailLoading && <Spinner className="size-4 text-muted" />}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted tabular-nums">
                    <span>{activeProject.mode === 'manual' ? 'Modalidad manual' : 'Modalidad automática'}</span>
                    <span aria-hidden="true">·</span>
                    <span className={statusTextTone(activeProject.status)}>
                      Estado: {STATUS_LABELS[activeProject.status] ?? activeProject.status}
                    </span>
                    {activeProject.mode === 'auto' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className={statusTextTone(activeProject.plan_status)}>
                          {PLAN_STATUS_LABELS[activeProject.plan_status] ?? activeProject.plan_status}
                        </span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>{progress.completed}/{progress.total} completadas</span>
                  </div>
                  <p className="pt-1 text-sm text-ink">{activeProject.objective}</p>
                  {activeProject.context_text && (
                    <p className="whitespace-pre-wrap text-xs text-muted">{activeProject.context_text}</p>
                  )}
                  <p className="pt-0.5 font-mono text-[11px] text-muted">
                    Workspace: {activeProject.workspace_path || 'sandbox aislado'} · Política: {activeProject.workspace_policy?.approval_mode === 'strict' ? 'estricta' : 'equilibrada'}
                  </p>
                </div>

                <Button
                  size="sm"
                  variant="danger"
                  className="whitespace-nowrap shrink-0"
                  disabled={busyAction === 'delete_project' || Boolean(activeExecution)}
                  onClick={() => void handleDeleteProject(activeProject.id)}
                >
                  Eliminar proyecto
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-1 rounded-lg border border-line bg-raised p-1">
                <button
                  type="button"
                  onClick={() => setSection('plan')}
                  className={cx(
                    'rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors',
                    section === 'plan' ? 'bg-surface text-ink shadow-xs' : 'text-muted hover:text-ink',
                  )}
                >
                  Revisar y aprobar plan
                </button>
                <button
                  type="button"
                  onClick={() => setSection('execute')}
                  className={cx(
                    'rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors',
                    section === 'execute' ? 'bg-surface text-ink shadow-xs' : 'text-muted hover:text-ink',
                  )}
                >
                  Supervisar ejecución
                </button>
                <button
                  type="button"
                  onClick={() => setSection('manual')}
                  className={cx(
                    'rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors',
                    section === 'manual' ? 'bg-surface text-ink shadow-xs' : 'text-muted hover:text-ink',
                  )}
                >
                  Modo manual / avanzado
                </button>
              </div>
            </Card>

            {section === 'plan' && (
              <Card className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-ink">Plan del Coordinator</h3>
                    <p className="text-xs text-muted">
                      Revisá las tareas propuestas, dependencias, agentes y modelos resueltos antes de aprobar la ejecución.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="whitespace-nowrap shrink-0"
                      onClick={() => setShowAddTask((s) => !s)}
                    >
                      {showAddTask ? 'Cerrar nueva tarea' : 'Agregar tarea'}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="whitespace-nowrap shrink-0"
                      loading={busyAction === 'plan_project'}
                      disabled={Boolean(activeExecution)}
                      onClick={() => void handleGenerateProjectPlan()}
                    >
                      {rootTasks.length > 0 ? 'Regenerar plan' : 'Generar plan con Coordinator'}
                    </Button>
                    {activeProject.mode === 'auto' && activeProject.plan_status !== 'approved' && rootTasks.length > 0 && (
                      <Button
                        size="sm"
                        className="whitespace-nowrap shrink-0"
                        loading={busyAction === 'approve_plan'}
                        onClick={() => void handleApprovePlan()}
                      >
                        Aprobar plan
                      </Button>
                    )}
                  </div>
                </div>

                {activeProject.plan_status === 'draft' && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warn/40 bg-warn/10 px-4 py-3 text-xs">
                    <span className="text-ink">
                      <strong>Pendiente de aprobación:</strong> ninguna tarea se ejecutará hasta que apruebes este plan. Podés editar, borrar o agregar tareas primero.
                    </span>
                    <Button
                      size="sm"
                      className="whitespace-nowrap shrink-0"
                      loading={busyAction === 'approve_plan'}
                      onClick={() => void handleApprovePlan()}
                    >
                      Aprobar plan ahora
                    </Button>
                  </div>
                )}

                {activeProject.plan_status === 'approved' && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ok/30 bg-ok/5 px-4 py-2.5 text-xs">
                    <span className="text-ok font-medium">
                      Plan aprobado{activeProject.approved_at ? ` · ${new Date(activeProject.approved_at).toLocaleString()}` : ''}
                    </span>
                    <Button size="sm" variant="outline" className="whitespace-nowrap shrink-0" onClick={() => setSection('execute')}>
                      Ir a ejecución
                    </Button>
                  </div>
                )}

                {(activeProject.plan_summary || activeProject.plan_scope) && (
                  <div className="grid gap-4 rounded-lg border border-line bg-raised/30 p-4 md:grid-cols-2">
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-muted">Estrategia definida</p>
                      <p className="text-sm text-ink">{activeProject.plan_summary}</p>
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-muted">Alcance</p>
                      <p className="text-sm text-ink">{activeProject.plan_scope}</p>
                    </div>
                  </div>
                )}

                {activeProject.plan_decisions?.task_decisions?.length ? (
                  <details className="rounded-lg border border-line bg-surface px-4 py-3 text-xs">
                    <summary className="cursor-pointer font-medium text-ink">
                      Registro auditable de decisiones del Coordinator ({activeProject.plan_decisions.task_decisions.length} tareas)
                    </summary>
                    <div className="mt-3 space-y-2 border-t border-line pt-3">
                      {activeProject.plan_decisions.coordinator_provider_id && (
                        <p className="text-muted">
                          Planificado por Coordinator vía{' '}
                          <span className="font-mono text-ink">
                            {activeProject.plan_decisions.coordinator_provider_id}/{activeProject.plan_decisions.coordinator_model_id}
                          </span>{' '}
                          (perfil {activeProject.plan_decisions.coordinator_profile}).
                        </p>
                      )}
                      {activeProject.plan_decisions.task_decisions.map((td) => (
                        <div key={td.task_id} className="border-b border-line/60 pb-2 last:border-none last:pb-0">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium text-ink">{td.title}</span>
                            <span className="font-mono text-muted">
                              {td.agent_id} · perfil {td.routing.effective_profile} ·{' '}
                              {td.routing.available
                                ? `${td.routing.resolved_provider_id}/${td.routing.resolved_model_id} (${td.routing.cost_tier})`
                                : 'sin modelo disponible'}
                            </span>
                          </div>
                          {td.rationale && <p className="mt-0.5 text-muted">Motivo de delegación: {td.rationale}</p>}
                          <p className="mt-0.5 text-muted">Router: {td.routing.reason}</p>
                        </div>
                      ))}
                    </div>
                  </details>
                ) : null}

                {showAddTask && (
                  <TaskForm
                    modeLabel="Agregar tarea al plan"
                    submitLabel="Agregar tarea"
                    agents={agents}
                    profiles={profiles}
                    models={models}
                    existingTasks={rootTasks}
                    title={taskTitle}
                    description={taskDesc}
                    agentId={taskAgent}
                    priority={taskPriority}
                    profile={taskProfile}
                    model={taskModel}
                    deps={taskDeps}
                    loading={busyAction === 'create_task'}
                    onChangeTitle={setTaskTitle}
                    onChangeDesc={setTaskDesc}
                    onChangeAgent={setTaskAgent}
                    onChangePriority={setTaskPriority}
                    onChangeProfile={setTaskProfile}
                    onChangeModel={setTaskModel}
                    onChangeDeps={setTaskDeps}
                    onSubmit={handleCreateTask}
                    onCancel={() => setShowAddTask(false)}
                  />
                )}

                {rootTasks.length === 0 ? (
                  <EmptyState
                    title="Sin tareas planificadas todavía"
                    body="Hacé clic en Generar plan con Coordinator o agregá una tarea manualmente."
                    action={(
                      <Button size="sm" loading={busyAction === 'plan_project'} onClick={() => void handleGenerateProjectPlan()}>
                        Generar plan con Coordinator
                      </Button>
                    )}
                  />
                ) : (
                  <div className="divide-y divide-line rounded-xl border border-line">
                    {rootTasks.map((t) => {
                      const isEditing = editingTaskId === t.id
                      const depNames = t.depends_on
                        .map((id) => taskById.get(id))
                        .filter(Boolean)
                        .map((d) => `#${d!.seq}`)
                      const rd = t.routing_decision
                      const modelSummary = rd?.available
                        ? `${rd.resolved_provider_id}/${rd.resolved_model_id}`
                        : (t.model || 'sin modelo disponible')

                      return (
                        <div key={t.id} className="p-4">
                          {isEditing ? (
                            <TaskForm
                              modeLabel={`Editar tarea #${t.seq}`}
                              submitLabel="Guardar cambios"
                              agents={agents}
                              profiles={profiles}
                              models={models}
                              existingTasks={rootTasks.filter((other) => other.id !== t.id)}
                              title={editTitle}
                              description={editDesc}
                              agentId={editAgent}
                              priority={editPriority}
                              profile={editProfile}
                              model={editModel}
                              deps={editDeps}
                              loading={busyAction === `edit:${t.id}`}
                              onChangeTitle={setEditTitle}
                              onChangeDesc={setEditDesc}
                              onChangeAgent={setEditAgent}
                              onChangePriority={setEditPriority}
                              onChangeProfile={setEditProfile}
                              onChangeModel={setEditModel}
                              onChangeDeps={setEditDeps}
                              onSubmit={handleSaveEditTask}
                              onCancel={() => setEditingTaskId(null)}
                            />
                          ) : (
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-2 text-sm">
                                  <span className="font-mono text-xs text-muted tabular-nums">#{t.seq}</span>
                                  <span className="font-medium text-ink">{t.title}</span>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted tabular-nums">
                                  <span>Agente: {t.assigned_agent_id || 'analyst'}</span>
                                  <span aria-hidden="true">·</span>
                                  <span>Prioridad: {t.priority}</span>
                                  <span aria-hidden="true">·</span>
                                  <span>Perfil: {t.route_profile || rd?.effective_profile || 'según agente'}</span>
                                  <span aria-hidden="true">·</span>
                                  <span className={rd && !rd.available ? 'text-warn' : ''}>
                                    Modelo: {t.model === 'auto' ? `auto (${modelSummary})` : modelSummary}
                                  </span>
                                  {depNames.length > 0 && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span>Depende de {depNames.join(', ')}</span>
                                    </>
                                  )}
                                  <span aria-hidden="true">·</span>
                                  <span className={statusTextTone(t.status)}>{STATUS_LABELS[t.status] ?? t.status}</span>
                                </div>
                                <p className="pt-1 whitespace-pre-wrap text-xs text-muted">{t.description}</p>
                              </div>
                              <div className="flex shrink-0 items-center gap-2">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="whitespace-nowrap shrink-0"
                                  disabled={t.status === 'running'}
                                  onClick={() => startEditTask(t)}
                                >
                                  Editar
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="whitespace-nowrap shrink-0 text-muted hover:text-bad"
                                  disabled={t.status === 'running'}
                                  onClick={() => void handleDeleteTask(t.id)}
                                >
                                  Borrar
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </Card>
            )}

            {section === 'execute' && (
              <div className="space-y-5">
                <Card className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold text-ink">Control de ejecución del proyecto</h3>
                      <p className="text-xs text-muted tabular-nums">
                        {progress.completed} de {progress.total} tareas completadas ({progress.pct}%)
                        {progress.failed > 0 ? ` · ${progress.failed} con fallo` : ''}
                        {progress.paused > 0 ? ` · ${progress.paused} pausadas` : ''}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {needsApproval ? (
                        <Button size="sm" className="whitespace-nowrap shrink-0" onClick={() => setSection('plan')}>
                          Revisar y aprobar plan
                        </Button>
                      ) : activeExecution ? (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            className="whitespace-nowrap shrink-0"
                            loading={busyAction === `pause:${activeExecution.id}`}
                            onClick={() => void handlePauseExecution(activeExecution.id)}
                          >
                            Pausar
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            className="whitespace-nowrap shrink-0"
                            loading={busyAction === `cancel:${activeExecution.id}`}
                            onClick={() => void handleCancelExecution(activeExecution.id)}
                          >
                            Cancelar
                          </Button>
                        </>
                      ) : (
                        <>
                          {progress.runnable > 0 && (
                            <Button
                              size="sm"
                              className="whitespace-nowrap shrink-0"
                              loading={busyAction === 'run_all'}
                              onClick={() => void handleRunProject({})}
                            >
                              Ejecutar proyecto completo
                            </Button>
                          )}
                          {selectedTaskIds.size > 0 && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="whitespace-nowrap shrink-0"
                              loading={busyAction === 'run_selected'}
                              onClick={() => void handleRunProject({ taskIds: [...selectedTaskIds] })}
                            >
                              Ejecutar seleccionadas ({selectedTaskIds.size})
                            </Button>
                          )}
                          {(latestRunExecution?.status === 'paused' || latestRunExecution?.status === 'failed' || progress.failed > 0 || progress.paused > 0) && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="whitespace-nowrap shrink-0"
                              loading={busyAction === 'resume_project' || busyAction === `resume:${latestRunExecution?.id}`}
                              onClick={() => latestRunExecution
                                ? void handleResumeExecution(latestRunExecution.id)
                                : void handleRunProject({ retryFailed: true })}
                            >
                              {progress.failed > 0 ? 'Reanudar tareas fallidas' : 'Reanudar ejecución'}
                            </Button>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  {needsApproval && (
                    <div className="rounded-lg border border-warn/40 bg-warn/10 px-4 py-2.5 text-xs text-ink">
                      Este proyecto está en modo automático y su plan aún no fue aprobado. Aprobá el plan antes de iniciar tareas.
                    </div>
                  )}

                  <div className="h-2 w-full overflow-hidden rounded-full bg-raised">
                    <div
                      className="h-full bg-ok transition-all"
                      style={{ width: `${progress.pct}%` }}
                    />
                  </div>

                  {rootTasks.length > 0 && (
                    <div className="divide-y divide-line rounded-xl border border-line">
                      {rootTasks.map((t) => {
                        const depNames = t.depends_on
                          .map((id) => taskById.get(id))
                          .filter(Boolean)
                          .map((d) => `#${d!.seq}`)
                        return (
                          <label
                            key={t.id}
                            className="flex cursor-pointer flex-wrap items-start justify-between gap-3 px-4 py-3 hover:bg-raised/40"
                          >
                            <div className="flex min-w-0 flex-1 items-start gap-3">
                              <input
                                type="checkbox"
                                checked={selectedTaskIds.has(t.id)}
                                disabled={Boolean(activeExecution) || needsApproval}
                                onChange={() => toggleTaskSelected(t.id)}
                                className="mt-1 size-4 accent-accent"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2 text-sm">
                                  <span className="font-mono text-xs text-muted tabular-nums">#{t.seq}</span>
                                  <span className="font-medium text-ink">{t.title}</span>
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted tabular-nums">
                                  <span>{t.assigned_agent_id || 'analyst'}</span>
                                  <span aria-hidden="true">·</span>
                                  <span>{t.priority}</span>
                                  {depNames.length > 0 && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span>depende de {depNames.join(', ')}</span>
                                    </>
                                  )}
                                  <span aria-hidden="true">·</span>
                                  <span className={statusTextTone(t.status)}>{STATUS_LABELS[t.status] ?? t.status}</span>
                                </div>
                                {t.error && <p className="mt-1 text-xs text-bad">{t.error}</p>}
                                {t.result_summary && !t.error && (
                                  <p className="mt-1 line-clamp-2 text-xs text-muted">{t.result_summary}</p>
                                )}
                              </div>
                            </div>
                          </label>
                        )
                      })}
                    </div>
                  )}
                </Card>

                <div className="grid min-w-0 gap-5 2xl:grid-cols-[270px_minmax(0,1fr)]">
                  <Card className="space-y-3">
                    <h3 className="text-sm font-semibold text-ink tabular-nums">Ejecuciones ({executions.length})</h3>
                    {executions.length === 0 ? (
                      <p className="text-xs text-muted">Todavía no hay ejecuciones registradas.</p>
                    ) : (
                      <div className="space-y-2">
                        {executions.map((ex) => (
                          <button
                            key={ex.id}
                            type="button"
                            onClick={() => setSelectedExecId(ex.id)}
                            className={cx(
                              'w-full rounded-lg border p-2.5 text-left text-xs transition-colors',
                              selectedExecId === ex.id ? 'border-accent bg-raised/60' : 'border-line hover:bg-raised/40',
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-ink">{ex.mode}</span>
                              <span className={cx('font-medium', statusTextTone(ex.status))}>
                                {STATUS_LABELS[ex.status] ?? ex.status}
                              </span>
                            </div>
                            <div className="mt-1 flex items-center justify-between text-[11px] text-muted tabular-nums">
                              <span>pasos: {ex.completed_steps}/{ex.total_steps}</span>
                              <span>{new Date(ex.created_at).toLocaleTimeString()}</span>
                            </div>
                            {ex.failed_steps > 0 && (
                              <p className="mt-1 text-[11px] text-bad tabular-nums">{ex.failed_steps} paso(s) con fallo</p>
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </Card>

                  <Card className="min-w-0 space-y-4">
                    {!execDetail ? (
                      <p className="text-xs text-muted">Seleccioná una ejecución para consultar pasos, modelos utilizados y entregables.</p>
                    ) : (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                          <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                            <h3 className="text-sm font-semibold text-ink">
                              Traza de ejecución ({execDetail.mode})
                            </h3>
                            <span aria-hidden="true">·</span>
                            <span className={cx('font-medium', statusTextTone(execDetail.status))}>
                              {STATUS_LABELS[execDetail.status] ?? execDetail.status}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="text-muted">
                              {execDetail.completed_steps}/{execDetail.total_steps} pasos · {execDetail.attempts} intento(s)
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            {ACTIVE_EXEC_STATUSES.has(execDetail.status) && (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="whitespace-nowrap shrink-0"
                                  loading={busyAction === `pause:${execDetail.id}`}
                                  onClick={() => void handlePauseExecution(execDetail.id)}
                                >
                                  Pausar
                                </Button>
                                <Button
                                  size="sm"
                                  variant="danger"
                                  className="whitespace-nowrap shrink-0"
                                  loading={busyAction === `cancel:${execDetail.id}`}
                                  onClick={() => void handleCancelExecution(execDetail.id)}
                                >
                                  Cancelar
                                </Button>
                              </>
                            )}
                            {(execDetail.status === 'paused' || execDetail.status === 'failed') && !activeExecution && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="whitespace-nowrap shrink-0"
                                loading={busyAction === `resume:${execDetail.id}`}
                                onClick={() => void handleResumeExecution(execDetail.id)}
                              >
                                Reanudar
                              </Button>
                            )}
                          </div>
                        </div>

                        {execDetail.error && (
                          <div className="rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-xs text-bad">
                            {execDetail.error}
                          </div>
                        )}

                        {execDetail.approvals?.some((a) => a.status === 'pending') && (
                          <div className="space-y-2.5 rounded-xl border border-warn/50 bg-warn/10 p-3.5 text-xs">
                            <p className="font-semibold text-ink">
                              Aprobación humana requerida para continuar la ejecución
                            </p>
                            {execDetail.approvals.filter((a) => a.status === 'pending').map((app) => (
                              <div key={app.id} className="space-y-2 rounded-lg border border-line bg-surface p-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-medium text-ink">{app.title}</span>
                                  <span className="font-mono text-[11px] text-warn">
                                    {app.tool_name} · riesgo {app.risk_level}
                                  </span>
                                </div>
                                <p className="text-muted">{app.summary}</p>
                                <pre className="scrollbar-thin max-h-28 overflow-auto rounded border border-line bg-raised/40 p-2 font-mono text-[11px] text-ink">
                                  {JSON.stringify(app.payload, null, 2)}
                                </pre>
                                <div className="flex flex-wrap gap-2">
                                  <Button
                                    size="sm"
                                    loading={busyAction === `approval:${app.id}`}
                                    onClick={() => void handleDecideApproval(app.id, 'approved')}
                                  >
                                    Aprobar y reanudar
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="danger"
                                    loading={busyAction === `approval:${app.id}`}
                                    onClick={() => void handleDecideApproval(app.id, 'rejected')}
                                  >
                                    Rechazar
                                  </Button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="space-y-2.5">
                          {execDetail.steps.map((step) => (
                            <StepCard key={step.id} step={step} />
                          ))}
                        </div>

                        {execDetail.tool_executions && execDetail.tool_executions.length > 0 && (
                          <details className="rounded-xl border border-line bg-raised/20 px-3 py-2.5 text-xs">
                            <summary className="cursor-pointer font-medium text-ink">
                              Herramientas ejecutadas en esta corrida ({execDetail.tool_executions.length})
                            </summary>
                            <div className="mt-2.5 space-y-2 border-t border-line pt-2.5">
                              {execDetail.tool_executions.map((te) => (
                                <div key={te.id} className="rounded border border-line bg-surface p-2 text-[11px]">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="font-mono font-medium text-ink">{te.tool_name}</span>
                                    <span className="text-muted tabular-nums">
                                      {te.status} · {te.risk_level}{te.exit_code != null ? ` · exit ${te.exit_code}` : ''}{te.duration_ms != null ? ` · ${te.duration_ms} ms` : ''}
                                    </span>
                                  </div>
                                  {te.error && <p className="mt-1 text-bad">{te.error}</p>}
                                  {te.stdout && (
                                    <pre className="scrollbar-thin mt-1 max-h-32 overflow-auto whitespace-pre-wrap rounded bg-raised/40 p-1.5 font-mono text-ink">
                                      {te.stdout}
                                    </pre>
                                  )}
                                  {te.stderr && (
                                    <pre className="scrollbar-thin mt-1 max-h-24 overflow-auto whitespace-pre-wrap rounded bg-bad/5 p-1.5 font-mono text-bad">
                                      {te.stderr}
                                    </pre>
                                  )}
                                </div>
                              ))}
                            </div>
                          </details>
                        )}

                        {execDetail.final_output && (
                          <div className="space-y-2 rounded-xl border border-ok/30 bg-ok/5 p-4">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-semibold text-ok">
                                Resultado consolidado final
                              </span>
                              <button
                                type="button"
                                onClick={() => void navigator.clipboard?.writeText(execDetail.final_output ?? '')}
                                className="text-xs text-muted hover:text-ink whitespace-nowrap shrink-0"
                              >
                                Copiar
                              </button>
                            </div>
                            <pre className="scrollbar-thin max-h-96 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-ink">
                              {execDetail.final_output}
                            </pre>
                          </div>
                        )}

                        {artifacts.length > 0 && (
                          <div className="space-y-2 border-t border-line pt-3">
                            <h4 className="text-xs font-semibold text-muted tabular-nums">
                              Artefactos del proyecto ({artifacts.length})
                            </h4>
                            <div className="divide-y divide-line rounded-lg border border-line">
                              {artifacts.slice(0, 12).map((art) => (
                                <details key={art.id} className="px-3 py-2 text-xs">
                                  <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 font-medium text-ink">
                                    <span>{art.title}</span>
                                    <span className="text-muted">
                                      {art.kind}{art.agent_id ? ` · ${art.agent_id}` : ''}
                                    </span>
                                  </summary>
                                  <pre className="scrollbar-thin mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap rounded border border-line bg-raised/40 p-2.5 font-mono text-[11px] text-ink">
                                    {art.content}
                                  </pre>
                                </details>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </Card>
                </div>
              </div>
            )}

            {section === 'manual' && (
              <Card className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-ink">Orquestación manual / avanzada</h3>
                    <p className="text-xs text-muted">
                      Creá tareas individuales, sobrescribí perfil/modelo por tarea, definí dependencias o ejecutá tareas en modo directo u orquestado.
                    </p>
                  </div>
                  <Button size="sm" className="whitespace-nowrap shrink-0" onClick={() => setShowAddTask((s) => !s)}>
                    {showAddTask ? 'Cerrar formulario' : 'Nueva tarea manual'}
                  </Button>
                </div>

                {showAddTask && (
                  <TaskForm
                    modeLabel="Nueva tarea manual"
                    submitLabel="Crear tarea"
                    agents={agents}
                    profiles={profiles}
                    models={models}
                    existingTasks={rootTasks}
                    title={taskTitle}
                    description={taskDesc}
                    agentId={taskAgent}
                    priority={taskPriority}
                    profile={taskProfile}
                    model={taskModel}
                    deps={taskDeps}
                    loading={busyAction === 'create_task'}
                    onChangeTitle={setTaskTitle}
                    onChangeDesc={setTaskDesc}
                    onChangeAgent={setTaskAgent}
                    onChangePriority={setTaskPriority}
                    onChangeProfile={setTaskProfile}
                    onChangeModel={setTaskModel}
                    onChangeDeps={setTaskDeps}
                    onSubmit={handleCreateTask}
                    onCancel={() => setShowAddTask(false)}
                  />
                )}

                {rootTasks.length === 0 ? (
                  <p className="text-xs text-muted">Todavía no hay tareas creadas en este proyecto.</p>
                ) : (
                  <div className="divide-y divide-line rounded-xl border border-line">
                    {rootTasks.map((t) => {
                      const children = subtasksByParent.get(t.id) ?? []
                      const isPlanning = busyAction === `plan:${t.id}`
                      const isRunning = busyAction === `run:${t.id}` || t.status === 'running'
                      const depNames = t.depends_on
                        .map((id) => taskById.get(id))
                        .filter(Boolean)
                        .map((d) => `#${d!.seq}`)

                      return (
                        <div key={t.id} className="p-4 space-y-2.5">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-2 text-sm">
                                <span className="font-mono text-xs text-muted tabular-nums">#{t.seq}</span>
                                <span className="font-medium text-ink">{t.title}</span>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted tabular-nums">
                                <span>Agente: {t.assigned_agent_id || 'coordinator'}</span>
                                <span aria-hidden="true">·</span>
                                <span>Prioridad: {t.priority}</span>
                                {t.route_profile && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>Perfil: {t.route_profile}</span>
                                  </>
                                )}
                                {t.model && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>Modelo: {t.model}</span>
                                  </>
                                )}
                                {depNames.length > 0 && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>Depende de {depNames.join(', ')}</span>
                                  </>
                                )}
                                <span aria-hidden="true">·</span>
                                <span className={statusTextTone(t.status)}>{STATUS_LABELS[t.status] ?? t.status}</span>
                              </div>
                              <p className="whitespace-pre-wrap text-xs text-muted">{t.description}</p>
                              {t.error && <p className="rounded bg-bad/10 px-2 py-1 text-xs text-bad">{t.error}</p>}
                            </div>

                            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                              <Button
                                size="sm"
                                variant="outline"
                                className="whitespace-nowrap shrink-0"
                                loading={isPlanning}
                                disabled={isRunning}
                                onClick={() => void handleManualPlanTask(t.id)}
                              >
                                Planificar
                              </Button>
                              <Button
                                size="sm"
                                className="whitespace-nowrap shrink-0"
                                loading={isRunning}
                                disabled={needsApproval}
                                onClick={() => void handleManualRunTask(t.id, 'orchestrated')}
                              >
                                Orquestar
                              </Button>
                              {t.assigned_agent_id && t.assigned_agent_id !== 'coordinator' && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="whitespace-nowrap shrink-0"
                                  disabled={isRunning || needsApproval}
                                  onClick={() => void handleManualRunTask(t.id, 'direct')}
                                >
                                  Directo
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="ghost"
                                className="whitespace-nowrap shrink-0 text-muted hover:text-bad"
                                onClick={() => void handleDeleteTask(t.id)}
                              >
                                Borrar
                              </Button>
                            </div>
                          </div>

                          {children.length > 0 && (
                            <div className="space-y-1.5 border-t border-line pt-2.5 text-xs">
                              {children.map((sub) => (
                                <div key={sub.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-raised/40 px-3 py-2">
                                  <div className="min-w-0 flex-1">
                                    <span className="font-mono text-muted tabular-nums">#{sub.seq} </span>
                                    <span className="font-medium text-ink">{sub.title}</span>
                                    <span className="text-muted"> · {sub.assigned_agent_id || 'analyst'}</span>
                                    <p className="mt-0.5 text-muted">{sub.description}</p>
                                  </div>
                                  <span className={statusTextTone(sub.status)}>{STATUS_LABELS[sub.status] ?? sub.status}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </Card>
            )}
          </div>
        ) : (
          <Card>
            <EmptyState
              title="Seleccioná o creá un proyecto"
              body="Podés iniciar en modo automático describiendo un objetivo, o usar la modalidad manual para configurar cada tarea."
            />
          </Card>
        )}
      </div>
    </div>
  )
}

function TaskForm({
  modeLabel,
  submitLabel,
  agents,
  profiles,
  models,
  existingTasks,
  title,
  description,
  agentId,
  priority,
  profile,
  model,
  deps,
  loading,
  onChangeTitle,
  onChangeDesc,
  onChangeAgent,
  onChangePriority,
  onChangeProfile,
  onChangeModel,
  onChangeDeps,
  onSubmit,
  onCancel,
}: {
  modeLabel: string
  submitLabel: string
  agents: Agent[]
  profiles: RoutingProfile[]
  models: RoutableModel[]
  existingTasks: ProjectTask[]
  title: string
  description: string
  agentId: string
  priority: 'low' | 'normal' | 'high' | 'critical'
  profile: string
  model: string
  deps: string[]
  loading: boolean
  onChangeTitle: (v: string) => void
  onChangeDesc: (v: string) => void
  onChangeAgent: (v: string) => void
  onChangePriority: (v: 'low' | 'normal' | 'high' | 'critical') => void
  onChangeProfile: (v: string) => void
  onChangeModel: (v: string) => void
  onChangeDeps: (v: string[]) => void
  onSubmit: (e: React.FormEvent) => void
  onCancel: () => void
}) {
  function toggleDep(id: string) {
    if (deps.includes(id)) onChangeDeps(deps.filter((d) => d !== id))
    else onChangeDeps([...deps, id])
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3 rounded-xl border border-line bg-raised/30 p-4">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-ink">{modeLabel}</span>
        <button type="button" onClick={onCancel} className="text-xs text-muted hover:text-ink">
          Cancelar
        </button>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Título">
          <Input value={title} onChange={(e) => onChangeTitle(e.target.value)} placeholder="Ej.: Diseñar contrato de API" required />
        </Field>
        <Field label="Agente asignado">
          <select
            value={agentId}
            onChange={(e) => onChangeAgent(e.target.value)}
            className="h-10 w-full rounded-lg border border-line bg-surface px-2.5 text-sm text-ink focus:border-accent focus:outline-none"
          >
            {agents.filter((a) => a.enabled).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}{a.id === 'coordinator' ? ' (Orquestador)' : ` — perfil ${a.route_profile}`}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Prioridad">
          <select
            value={priority}
            onChange={(e) => onChangePriority(e.target.value as 'low' | 'normal' | 'high' | 'critical')}
            className="h-10 w-full rounded-lg border border-line bg-surface px-2.5 text-sm text-ink focus:border-accent focus:outline-none"
          >
            <option value="low">Baja</option>
            <option value="normal">Normal</option>
            <option value="high">Alta</option>
            <option value="critical">Crítica</option>
          </select>
        </Field>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Sobrescribir perfil (opcional)">
          <select
            value={profile}
            onChange={(e) => onChangeProfile(e.target.value)}
            className="h-10 w-full rounded-lg border border-line bg-surface px-2.5 text-sm text-ink focus:border-accent focus:outline-none"
          >
            <option value="">Usar perfil del agente</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </Field>
        <Field label="Sobrescribir modelo (opcional)">
          <select
            value={model}
            onChange={(e) => onChangeModel(e.target.value)}
            className="h-10 w-full rounded-lg border border-line bg-surface px-2.5 text-sm text-ink focus:border-accent focus:outline-none"
          >
            <option value="">Usar preferencia del agente</option>
            <option value="auto">auto (router inteligente)</option>
            {models.filter((m) => m.id !== 'auto').map((m) => (
              <option key={`${m.owned_by}/${m.id}`} value={m.id}>{m.id}</option>
            ))}
          </select>
        </Field>
      </div>
      {existingTasks.length > 0 && (
        <div className="space-y-1.5">
          <span className="text-xs font-medium text-ink">Depende de</span>
          <div className="flex flex-wrap gap-3">
            {existingTasks.map((et) => (
              <label key={et.id} className="inline-flex items-center gap-1.5 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={deps.includes(et.id)}
                  onChange={() => toggleDep(et.id)}
                  className="size-3.5 accent-accent"
                />
                <span>#{et.seq} {et.title}</span>
              </label>
            ))}
          </div>
        </div>
      )}
      <Field label="Instrucciones">
        <textarea
          rows={3}
          value={description}
          onChange={(e) => onChangeDesc(e.target.value)}
          required
          placeholder="Alcance, criterios de éxito y entregable esperado…"
          className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
        />
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>Cancelar</Button>
        <Button type="submit" size="sm" loading={loading}>{submitLabel}</Button>
      </div>
    </form>
  )
}

function StepCard({ step }: { step: ExecutionStep }) {
  return (
    <details open={step.status === 'failed' || step.phase === 'consolidate'} className="rounded-xl border border-line bg-raised/25 px-3 py-2.5 text-xs">
      <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 tabular-nums">
          <span className="font-mono text-muted">#{step.step_index}</span>
          <span className="text-muted">{step.phase}</span>
          <span aria-hidden="true">·</span>
          <span className="font-medium text-ink">{step.agent_id}</span>
          <span aria-hidden="true">·</span>
          <span className={statusTextTone(step.status)}>{STATUS_LABELS[step.status] ?? step.status}</span>
          <span className="text-[11px] text-muted">
            intento {step.attempt}/{step.max_attempts}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted tabular-nums">
          {step.provider_id && (
            <span className="font-mono text-ink">{step.provider_id}/{step.model_id}</span>
          )}
          {step.route_profile && <span>perfil {step.route_profile}</span>}
          {step.latency_ms != null && <span>{step.latency_ms} ms</span>}
          {(step.prompt_tokens != null || step.completion_tokens != null) && (
            <span>{(step.prompt_tokens ?? 0) + (step.completion_tokens ?? 0)} tok</span>
          )}
        </div>
      </summary>

      <div className="mt-2.5 space-y-2 border-t border-line pt-2.5">
        {step.route_reason && (
          <p className="text-[11px] text-muted">Router: {step.route_reason}</p>
        )}
        {step.error && (
          <p className="rounded bg-bad/10 px-2.5 py-1.5 text-bad">{step.error}</p>
        )}
        {step.attempts_log?.length > 1 && (
          <div className="space-y-1 rounded border border-line bg-surface p-2 text-[11px] tabular-nums">
            <p className="font-medium text-ink">Historial de reintentos:</p>
            {step.attempts_log.map((att) => (
              <div key={att.attempt} className="flex flex-wrap items-center justify-between gap-2 text-muted">
                <span>
                  Intento {att.attempt}: <strong className={att.status === 'completed' ? 'text-ok' : 'text-bad'}>{att.status}</strong>
                  {att.error ? ` — ${att.error}` : ''}
                </span>
                {att.latency_ms != null && <span>{att.latency_ms} ms</span>}
              </div>
            ))}
          </div>
        )}
        {step.tool_calls && step.tool_calls.length > 0 && (
          <details className="rounded border border-line bg-surface p-2">
            <summary className="cursor-pointer text-[11px] font-medium text-ink">
              Uso de herramientas ({step.tool_calls.length})
            </summary>
            <div className="mt-1.5 space-y-1.5 text-[11px]">
              {step.tool_calls.map((tc, idx) => (
                <div key={`${tc.tool_name}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 rounded bg-raised/35 px-2 py-1">
                  <span className="font-mono text-ink">{tc.tool_name}</span>
                  <span className={tc.ok ? 'text-ok' : 'text-bad'}>
                    {tc.status ?? (tc.ok ? 'ok' : 'error')}{tc.exit_code != null ? ` (exit ${tc.exit_code})` : ''}{tc.duration_ms != null ? ` · ${tc.duration_ms} ms` : ''}
                  </span>
                </div>
              ))}
            </div>
          </details>
        )}
        {step.reasoning && (
          <details className="rounded border border-line bg-surface p-2">
            <summary className="cursor-pointer text-[11px] font-medium text-muted">Ver razonamiento</summary>
            <pre className="mt-1.5 whitespace-pre-wrap text-[11px] text-muted">{step.reasoning}</pre>
          </details>
        )}
        {step.output_text && (
          <pre className="scrollbar-thin max-h-64 overflow-y-auto whitespace-pre-wrap rounded border border-line bg-surface p-2.5 font-sans text-xs leading-relaxed text-ink">
            {step.output_text}
          </pre>
        )}
      </div>
    </details>
  )
}
