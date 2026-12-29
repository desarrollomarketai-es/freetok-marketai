import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  api,
  ApiError,
  type HumanApproval,
  type Project,
  type ToolCatalogItem,
  type ToolExecution,
} from '../lib/api'
import { Badge, Button, Card, EmptyState, Field, Input, Spinner, Stat, cx, timeAgo } from '../components/ui'

type ToolsTab = 'approvals' | 'executions' | 'runner'

const RISK_TONE: Record<string, 'ok' | 'warn' | 'bad' | 'info' | 'neutral'> = {
  safe: 'ok',
  sensitive: 'warn',
  destructive: 'bad',
  external: 'info',
}

const EXEC_STATUS_TONE: Record<string, 'ok' | 'warn' | 'bad' | 'info' | 'neutral'> = {
  completed: 'ok',
  pending_approval: 'warn',
  failed: 'bad',
  blocked: 'bad',
  rejected: 'bad',
  timed_out: 'warn',
}

const DEFAULT_ARGS_BY_TOOL: Record<string, string> = {
  list_files: '{\n  "path": ".",\n  "maxDepth": 2\n}',
  read_file: '{\n  "path": "README.md",\n  "startLine": 1,\n  "endLine": 80\n}',
  search_files: '{\n  "query": "TODO",\n  "path": "."\n}',
  write_file: '{\n  "path": "notes.md",\n  "content": "# Nota\\nCreada desde NEXORA."\n}',
  patch_file: '{\n  "path": "notes.md",\n  "search": "Nota",\n  "replace": "Nota actualizada"\n}',
  delete_file: '{\n  "path": "notes.md"\n}',
  git_status: '{}',
  git_diff: '{\n  "staged": false\n}',
  git_log: '{\n  "limit": 5\n}',
  git_branches: '{}',
  git_stage: '{\n  "paths": ["."]\n}',
  git_commit: '{\n  "message": "chore: update workspace"\n}',
  run_command: '{\n  "command": "node --version"\n}',
  test_runner: '{\n  "runner": "auto"\n}',
  web_search: '{\n  "query": "nodejs test runner tap documentation",\n  "maxResults": 5\n}',
  web_fetch: '{\n  "url": "https://example.com"\n}',
}

export function Tools() {
  const [tab, setTab] = useState<ToolsTab>('approvals')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [catalog, setCatalog] = useState<ToolCatalogItem[]>([])
  const [allowedRoots, setAllowedRoots] = useState<string[]>([])
  const [approvals, setApprovals] = useState<HumanApproval[]>([])
  const [executions, setExecutions] = useState<ToolExecution[]>([])
  const [projects, setProjects] = useState<Project[]>([])

  const [approvalFilter, setApprovalFilter] = useState<'pending' | 'all'>('pending')
  const [execStatusFilter, setExecStatusFilter] = useState<string>('all')
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({})
  const [busyKey, setBusyKey] = useState<string | null>(null)

  // Workspace tool runner state
  const [runnerProjectId, setRunnerProjectId] = useState<string>('')
  const [runnerTool, setRunnerTool] = useState<string>('list_files')
  const [runnerArgsText, setRunnerArgsText] = useState<string>(DEFAULT_ARGS_BY_TOOL.list_files)
  const [runnerOutput, setRunnerOutput] = useState<Record<string, unknown> | null>(null)

  const loadAll = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [catRes, appRes, execRes, projRes] = await Promise.all([
        api.get<{ tools: ToolCatalogItem[]; allowed_roots: string[] }>('/api/tools/catalog'),
        api.get<{ approvals: HumanApproval[] }>('/api/approvals'),
        api.get<{ executions: ToolExecution[] }>('/api/tools/executions'),
        api.get<{ projects: Project[] }>('/api/projects'),
      ])
      setCatalog(catRes.tools)
      setAllowedRoots(catRes.allowed_roots)
      setApprovals(appRes.approvals)
      setExecutions(execRes.executions)
      setProjects(projRes.projects)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron cargar las herramientas y aprobaciones')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  const pendingApprovals = useMemo(
    () => approvals.filter((a) => a.status === 'pending'),
    [approvals],
  )

  const filteredApprovals = useMemo(
    () => (approvalFilter === 'pending' ? pendingApprovals : approvals),
    [approvals, pendingApprovals, approvalFilter],
  )

  const filteredExecutions = useMemo(
    () => (execStatusFilter === 'all' ? executions : executions.filter((e) => e.status === execStatusFilter)),
    [executions, execStatusFilter],
  )

  async function decideApproval(approvalId: string, decision: 'approved' | 'rejected') {
    setBusyKey(`decide:${approvalId}`)
    setError(null)
    setNotice(null)
    try {
      const note = decisionNotes[approvalId]?.trim() || undefined
      const res = await api.post<{
        approval: HumanApproval
        tool_execution: ToolExecution | null
        resumed_execution?: { id: string; status: string } | null
      }>(`/api/approvals/${approvalId}/decide`, {
        decision,
        note,
        auto_resume: true,
      })
      setNotice(
        decision === 'approved'
          ? `Operación aprobada${res.resumed_execution ? ` · Ejecución reanudada (${res.resumed_execution.status})` : ''}.`
          : 'Operación rechazada.',
      )
      await loadAll()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo procesar la decisión')
    } finally {
      setBusyKey(null)
    }
  }

  function selectRunnerTool(nextTool: string) {
    setRunnerTool(nextTool)
    setRunnerArgsText(DEFAULT_ARGS_BY_TOOL[nextTool] ?? '{}')
    setRunnerOutput(null)
  }

  async function handleRunTool(e: React.FormEvent) {
    e.preventDefault()
    setBusyKey('run_tool')
    setError(null)
    setNotice(null)
    setRunnerOutput(null)
    let parsedArgs: Record<string, unknown> = {}
    try {
      parsedArgs = runnerArgsText.trim() ? JSON.parse(runnerArgsText) : {}
    } catch {
      setError('Los argumentos deben ser un objeto JSON válido.')
      setBusyKey(null)
      return
    }
    try {
      const res = await fetch('/api/tools/execute', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tool_name: runnerTool,
          project_id: runnerProjectId || undefined,
          args: parsedArgs,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (res.status === 202 && body.pending_approval) {
        setNotice(`La operación requiere aprobación humana (${body.approval?.title ?? runnerTool}). Revisala en la pestaña Aprobaciones.`)
        setRunnerOutput(body)
        await loadAll()
        return
      }
      if (!res.ok) {
        throw new ApiError(body?.error?.message ?? `Error ${res.status}`, res.status)
      }
      setRunnerOutput(body)
      await loadAll()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Falló la ejecución de la herramienta')
    } finally {
      setBusyKey(null)
    }
  }

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner className="size-6 text-muted" />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <section className="relative overflow-hidden rounded-2xl border border-line bg-gradient-to-br from-[#102344] via-[#101b31] to-[#17152f] p-5 shadow-[0_24px_70px_rgba(3,10,25,0.38)] sm:p-7">
        <div className="pointer-events-none absolute -right-16 -top-24 size-72 rounded-full bg-[#315CF5]/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-28 right-1/3 size-64 rounded-full bg-[#8B5CF6]/10 blur-3xl" />
        <div className="relative flex flex-wrap items-end justify-between gap-5">
          <div className="max-w-2xl">
            <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.24em] text-[#78a9ff]">Control de ejecución · Seguridad</p>
            <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">Centro de herramientas <span className="bg-gradient-to-r from-[#7eb4ff] via-[#65d8d0] to-[#b39aff] bg-clip-text text-transparent">NEXORA</span></h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-slate-300">Gobernanza de operaciones, aprobación humana y trazabilidad de cada ejecución en los workspaces.</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => void loadAll()}>Actualizar consola</Button>
        </div>
        <div className="relative mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-white/10 pt-4 text-xs text-slate-300">
          <span className="inline-flex items-center gap-2"><span className="size-2 rounded-full bg-[#18B6A4] shadow-[0_0_12px_#18B6A4]" /> Consola de control</span>
          <span>Herramientas registradas: <strong className="font-semibold text-white">{catalog.length}</strong></span>
          <span>Proyectos con workspace: <strong className="font-semibold text-white">{projects.filter((project) => Boolean(project.workspace_path)).length}</strong></span>
        </div>
      </section>

      {error && (
        <div className="rounded-xl border border-bad/40 bg-bad/10 px-4 py-2.5 text-sm text-bad">{error}</div>
      )}
      {notice && (
        <div className="rounded-xl border border-ok/40 bg-ok/10 px-4 py-2.5 text-sm text-ok">{notice}</div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="glass-panel rounded-xl p-3"><Stat label="Aprobaciones pendientes" value={pendingApprovals.length} hint={pendingApprovals.length > 0 ? 'Requieren revisión humana' : 'Sin bloqueos pendientes'} /></div>
        <div className="glass-panel rounded-xl p-3"><Stat label="Ejecuciones registradas" value={executions.length} hint={`${executions.filter((e) => e.status === 'blocked').length} bloqueadas por seguridad`} /></div>
        <div className="glass-panel rounded-xl p-3"><Stat label="Herramientas disponibles" value={catalog.length} hint="Catálogo registrado en el sistema" /></div>
        <div className="glass-panel rounded-xl p-3"><Stat label="Workspaces de proyecto" value={projects.length} hint="Espacios de trabajo conocidos" /></div>
      </div>

      <div className="flex flex-wrap items-center gap-1 rounded-xl border border-line bg-surface/80 p-1.5 shadow-inner">
        {([
          ['approvals', `Aprobaciones humanas (${pendingApprovals.length})`],
          ['executions', `Registro de herramientas (${executions.length})`],
          ['runner', 'Probar workspace y Git'],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={cx(
              'rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors',
              tab === key ? 'bg-surface text-ink shadow-xs' : 'text-muted hover:text-ink',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'approvals' && (
        <Card className="glass-panel space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
            <div>
              <h2 className="text-sm font-semibold text-ink">Cola de aprobaciones humanas</h2>
              <p className="text-xs text-muted">
                Operaciones destructivas, comandos mutantes y commits Git quedan pausados hasta aprobación explícita.
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-line bg-raised p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setApprovalFilter('pending')}
                className={cx('rounded-md px-2.5 py-1 font-medium', approvalFilter === 'pending' ? 'bg-surface text-ink' : 'text-muted')}
              >
                Pendientes ({pendingApprovals.length})
              </button>
              <button
                type="button"
                onClick={() => setApprovalFilter('all')}
                className={cx('rounded-md px-2.5 py-1 font-medium', approvalFilter === 'all' ? 'bg-surface text-ink' : 'text-muted')}
              >
                Historial ({approvals.length})
              </button>
            </div>
          </div>

          {filteredApprovals.length === 0 ? (
            <EmptyState
              title={approvalFilter === 'pending' ? 'No hay aprobaciones pendientes' : 'Todavía no hay historial de aprobaciones'}
              body="Cuando un agente o usuario solicite una operación sensible, destructiva o externa aparecerá aquí para autorizar o rechazar."
            />
          ) : (
            <div className="space-y-3">
              {filteredApprovals.map((app) => (
                <div key={app.id} className="space-y-3 rounded-xl border border-line bg-gradient-to-br from-surface to-raised/40 p-4 text-xs shadow-[0_10px_30px_rgba(0,0,0,0.12)]">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-ink">{app.title}</span>
                        <Badge tone={RISK_TONE[app.risk_level] ?? 'neutral'}>{app.risk_level}</Badge>
                        <Badge tone={app.status === 'pending' ? 'warn' : (app.status === 'approved' || app.status === 'consumed') ? 'ok' : 'bad'}>
                          {app.status === 'pending'
                            ? 'pendiente'
                            : app.status === 'consumed'
                              ? 'aprobada y ejecutada'
                              : app.status === 'approved'
                                ? 'aprobada'
                                : app.status === 'cancelled'
                                  ? 'cancelada'
                                  : 'rechazada'}
                        </Badge>
                      </div>
                      <p className="text-muted">{app.summary}</p>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
                        <span className="font-mono text-ink">{app.tool_name}</span>
                        <span>·</span>
                        <span>{app.category}</span>
                        {app.agent_id && (
                          <>
                            <span>·</span>
                            <span>agente: {app.agent_id}</span>
                          </>
                        )}
                        <span>·</span>
                        <span>{timeAgo(app.created_at)}</span>
                      </div>
                    </div>
                  </div>

                  <details className="rounded-lg border border-line bg-surface p-2.5">
                    <summary className="cursor-pointer font-medium text-muted">Ver detalles exactos de la operación</summary>
                    <pre className="scrollbar-thin mt-2 max-h-48 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-ink">
                      {JSON.stringify(app.payload, null, 2)}
                    </pre>
                  </details>

                  {app.status === 'pending' ? (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Input
                        value={decisionNotes[app.id] ?? ''}
                        onChange={(e) => setDecisionNotes((prev) => ({ ...prev, [app.id]: e.target.value }))}
                        placeholder="Nota opcional de auditoría…"
                        className="h-9 max-w-sm text-xs"
                      />
                      <Button
                        size="sm"
                        loading={busyKey === `decide:${app.id}`}
                        onClick={() => void decideApproval(app.id, 'approved')}
                      >
                        Aprobar y ejecutar
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        loading={busyKey === `decide:${app.id}`}
                        onClick={() => void decideApproval(app.id, 'rejected')}
                      >
                        Rechazar
                      </Button>
                    </div>
                  ) : (
                    app.decision_note && (
                      <p className="text-[11px] text-muted">Nota de decisión: {app.decision_note}</p>
                    )
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {tab === 'executions' && (
        <Card className="glass-panel space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
            <div>
              <h2 className="text-sm font-semibold text-ink">Bitácora auditable de herramientas</h2>
              <p className="text-xs text-muted">
                Cada lectura, edición, operación Git, comando de terminal y bloqueo de seguridad queda registrado con stdout, stderr y duración.
              </p>
            </div>
            <select
              value={execStatusFilter}
              onChange={(e) => setExecStatusFilter(e.target.value)}
              className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
            >
              <option value="all">Todos los estados</option>
              <option value="completed">Completados</option>
              <option value="pending_approval">Esperando aprobación</option>
              <option value="failed">Con fallo</option>
              <option value="blocked">Bloqueados</option>
              <option value="rejected">Rechazados</option>
              <option value="timed_out">Tiempo agotado</option>
            </select>
          </div>

          {filteredExecutions.length === 0 ? (
            <EmptyState
              title="Sin ejecuciones registradas"
              body="Las llamadas a archivos, Git y terminal ejecutadas por agentes o desde el probador aparecerán aquí."
            />
          ) : (
            <div className="space-y-2.5">
              {filteredExecutions.map((ex) => (
                <details key={ex.id} className="rounded-xl border border-line bg-gradient-to-br from-surface to-raised/40 px-3.5 py-2.5 text-xs shadow-[0_8px_24px_rgba(0,0,0,0.10)]">
                  <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-medium text-ink">{ex.tool_name}</span>
                      <Badge tone={EXEC_STATUS_TONE[ex.status] ?? 'neutral'}>{ex.status}</Badge>
                      <Badge tone={RISK_TONE[ex.risk_level] ?? 'neutral'}>{ex.risk_level}</Badge>
                      {ex.agent_id && <span className="text-muted">agente: {ex.agent_id}</span>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted tabular-nums">
                      {ex.exit_code != null && <span>exit {ex.exit_code}</span>}
                      {ex.duration_ms != null && <span>{ex.duration_ms} ms</span>}
                      <span>{timeAgo(ex.created_at)}</span>
                    </div>
                  </summary>

                  <div className="mt-2.5 space-y-2 border-t border-line pt-2.5">
                    <p className="font-mono text-[11px] text-muted">workspace: {ex.workspace_path}</p>
                    <div>
                      <p className="text-[11px] font-medium text-muted">Argumentos</p>
                      <pre className="scrollbar-thin mt-1 max-h-36 overflow-auto rounded border border-line bg-surface p-2 font-mono text-[11px] text-ink">
                        {JSON.stringify(ex.args, null, 2)}
                      </pre>
                    </div>
                    {ex.error && (
                      <div className="rounded border border-bad/40 bg-bad/10 px-2.5 py-1.5 text-bad">{ex.error}</div>
                    )}
                    {ex.stdout && (
                      <div>
                        <p className="text-[11px] font-medium text-muted">stdout</p>
                        <pre className="scrollbar-thin mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded border border-line bg-surface p-2 font-mono text-[11px] text-ink">
                          {ex.stdout}
                        </pre>
                      </div>
                    )}
                    {ex.stderr && (
                      <div>
                        <p className="text-[11px] font-medium text-warn">stderr</p>
                        <pre className="scrollbar-thin mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded border border-line bg-surface p-2 font-mono text-[11px] text-warn">
                          {ex.stderr}
                        </pre>
                      </div>
                    )}
                    {ex.output != null && (
                      <div>
                        <p className="text-[11px] font-medium text-muted">Resultado estructurado</p>
                        <pre className="scrollbar-thin mt-1 max-h-48 overflow-auto rounded border border-line bg-surface p-2 font-mono text-[11px] text-ink">
                          {JSON.stringify(ex.output, null, 2)}
                        </pre>
                      </div>
                    )}
                  </div>
                </details>
              ))}
            </div>
          )}
        </Card>
      )}

      {tab === 'runner' && (
        <div className="grid min-w-0 gap-5 xl:grid-cols-2">
          <Card className="glass-panel space-y-4">
            <div className="border-b border-line pb-3">
              <h2 className="text-sm font-semibold text-ink">Ejecutor controlado de workspace, Git y terminal</h2>
              <p className="text-xs text-muted">
                Ejecución sin shell, confinada al workspace autorizado. Operaciones sensibles o destructivas pasan por aprobación humana.
              </p>
            </div>

            <form onSubmit={handleRunTool} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Workspace de proyecto">
                  <select
                    value={runnerProjectId}
                    onChange={(e) => setRunnerProjectId(e.target.value)}
                    className="h-10 w-full rounded-lg border border-line bg-surface px-2.5 text-sm text-ink"
                  >
                    <option value="">Sandbox aislado del usuario</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}{p.workspace_path ? ` (${p.workspace_path})` : ''}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Herramienta">
                  <select
                    value={runnerTool}
                    onChange={(e) => selectRunnerTool(e.target.value)}
                    className="h-10 w-full rounded-lg border border-line bg-surface px-2.5 text-sm text-ink"
                  >
                    {catalog.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.name} ({t.category} · {t.default_risk})
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => selectRunnerTool('list_files')}>
                  Listar archivos
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => selectRunnerTool('git_status')}>
                  Git status
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => selectRunnerTool('run_command')}>
                  Comando seguro (node --version)
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => selectRunnerTool('test_runner')}>
                  Ejecutar pruebas
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => selectRunnerTool('web_search')}>
                  Búsqueda web
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => selectRunnerTool('memory_search')}>
                  Consultar ECC
                </Button>
              </div>

              <Field label="Argumentos JSON">
                <textarea
                  rows={6}
                  value={runnerArgsText}
                  onChange={(e) => setRunnerArgsText(e.target.value)}
                  className="scrollbar-thin w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                />
              </Field>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="min-w-0 break-all text-[11px] text-muted">
                  Rutas permitidas: {allowedRoots.join(', ') || 'data/workspaces'}
                </span>
                <Button type="submit" loading={busyKey === 'run_tool'}>
                  Ejecutar herramienta
                </Button>
              </div>
            </form>
          </Card>

          <Card className="glass-panel space-y-3">
            <h2 className="text-sm font-semibold text-ink">Resultado / Salida</h2>
            {!runnerOutput ? (
              <p className="text-xs text-muted">
                Ejecutá una herramienta para inspeccionar su salida estructurada, stdout/stderr o la solicitud de aprobación generada.
              </p>
            ) : (
              <pre className="scrollbar-thin max-h-[420px] overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-raised/30 p-3 font-mono text-[11px] text-ink">
                {JSON.stringify(runnerOutput, null, 2)}
              </pre>
            )}
          </Card>
        </div>
      )}


    </div>
  )
}
