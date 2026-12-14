import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  api,
  ApiError,
  type EccItem,
  type HumanApproval,
  type OpenCodeEccResponse,
  type Project,
  type ToolCatalogItem,
  type ToolExecution,
} from '../lib/api'
import { Badge, Button, Card, EmptyState, Field, Input, Spinner, Stat, cx, timeAgo } from '../components/ui'

type ToolsTab = 'approvals' | 'executions' | 'runner' | 'opencode'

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
  write_file: '{\n  "path": "notes.md",\n  "content": "# Nota\\nCreada desde FreeTok."\n}',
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
  ecc_catalog: '{}',
  opencode_run: '{\n  "prompt": "Revisa el estado del repositorio"\n}',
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
  const [opencodeEcc, setOpencodeEcc] = useState<OpenCodeEccResponse | null>(null)

  const [approvalFilter, setApprovalFilter] = useState<'pending' | 'all'>('pending')
  const [execStatusFilter, setExecStatusFilter] = useState<string>('all')
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({})
  const [busyKey, setBusyKey] = useState<string | null>(null)

  // Workspace tool runner state
  const [runnerProjectId, setRunnerProjectId] = useState<string>('')
  const [runnerTool, setRunnerTool] = useState<string>('list_files')
  const [runnerArgsText, setRunnerArgsText] = useState<string>(DEFAULT_ARGS_BY_TOOL.list_files)
  const [runnerOutput, setRunnerOutput] = useState<Record<string, unknown> | null>(null)

  // ECC manual import form
  const [eccKind, setEccKind] = useState<'ecc_agent' | 'ecc_command' | 'ecc_skill'>('ecc_agent')
  const [eccName, setEccName] = useState('')
  const [eccDesc, setEccDesc] = useState('')
  const [eccContent, setEccContent] = useState('')

  const loadAll = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [catRes, appRes, execRes, projRes, oeRes] = await Promise.all([
        api.get<{ tools: ToolCatalogItem[]; allowed_roots: string[] }>('/api/tools/catalog'),
        api.get<{ approvals: HumanApproval[] }>('/api/approvals'),
        api.get<{ executions: ToolExecution[] }>('/api/tools/executions'),
        api.get<{ projects: Project[] }>('/api/projects'),
        api.get<OpenCodeEccResponse>('/api/integrations/opencode-ecc'),
      ])
      setCatalog(catRes.tools)
      setAllowedRoots(catRes.allowed_roots)
      setApprovals(appRes.approvals)
      setExecutions(execRes.executions)
      setProjects(projRes.projects)
      setOpencodeEcc(oeRes)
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

  async function handleSyncHost() {
    setBusyKey('sync_host')
    setError(null)
    setNotice(null)
    try {
      const res = await api.post<{ synced: number }>('/api/integrations/opencode-ecc/sync', {})
      setNotice(`Sincronización completada: ${res.synced} elemento(s) detectado(s) desde el entorno.`)
      await loadAll()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo sincronizar desde el sistema de archivos')
    } finally {
      setBusyKey(null)
    }
  }

  async function handleAddEccItem(e: React.FormEvent) {
    e.preventDefault()
    if (!eccName.trim()) return
    setBusyKey('add_ecc')
    setError(null)
    setNotice(null)
    try {
      await api.post('/api/integrations/opencode-ecc/items', {
        kind: eccKind,
        name: eccName.trim(),
        description: eccDesc.trim(),
        content: eccContent,
        enabled: true,
      })
      setEccName('')
      setEccDesc('')
      setEccContent('')
      setNotice('Elemento ECC guardado en la base de datos.')
      await loadAll()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el elemento ECC')
    } finally {
      setBusyKey(null)
    }
  }

  async function toggleEccItem(item: EccItem) {
    setBusyKey(`ecc_toggle:${item.id}`)
    setError(null)
    try {
      await api.patch(`/api/integrations/opencode-ecc/items/${item.id}`, { enabled: !item.enabled })
      await loadAll()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo actualizar el elemento ECC')
    } finally {
      setBusyKey(null)
    }
  }

  async function deleteEccItem(item: EccItem) {
    setBusyKey(`ecc_del:${item.id}`)
    setError(null)
    try {
      await api.del(`/api/integrations/opencode-ecc/items/${item.id}`)
      await loadAll()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo eliminar el elemento ECC')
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
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Herramientas, terminal y OpenCode / ECC</h1>
          <p className="text-sm text-muted">
            Supervisá aprobaciones humanas, auditoría de archivos/Git/terminal aislada e integración con OpenCode y ECC.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => void loadAll()}>
          Actualizar
        </Button>
      </div>

      {error && (
        <div className="rounded-xl border border-bad/40 bg-bad/10 px-4 py-2.5 text-sm text-bad">{error}</div>
      )}
      {notice && (
        <div className="rounded-xl border border-ok/40 bg-ok/10 px-4 py-2.5 text-sm text-ok">{notice}</div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Aprobaciones pendientes"
          value={pendingApprovals.length}
          hint={pendingApprovals.length > 0 ? 'Requieren revisión humana' : 'Sin bloqueos pendientes'}
        />
        <Stat
          label="Ejecuciones registradas"
          value={executions.length}
          hint={`${executions.filter((e) => e.status === 'blocked').length} bloqueadas por seguridad`}
        />
        <Stat
          label="OpenCode CLI"
          value={opencodeEcc?.host.opencode.cli_installed ? 'Detectado' : 'No instalado'}
          hint={opencodeEcc?.host.opencode.config_found ? 'Con opencode.json en host' : 'Listo para conectar vía /v1'}
        />
        <Stat
          label="Catálogo ECC"
          value={opencodeEcc?.items.filter((i) => i.enabled).length ?? 0}
          hint={opencodeEcc?.host.ecc.configured ? `${opencodeEcc.host.ecc.discovered_count} detectados en disco` : 'Importable o editable en BD'}
        />
      </div>

      <div className="flex flex-wrap items-center gap-1 rounded-lg border border-line bg-raised p-1">
        {([
          ['approvals', `Aprobaciones humanas (${pendingApprovals.length})`],
          ['executions', `Registro de herramientas (${executions.length})`],
          ['runner', 'Probar workspace y Git'],
          ['opencode', 'OpenCode y ECC'],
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
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
            <div>
              <h2 className="text-sm font-semibold text-ink">Cola de aprobaciones humanas</h2>
              <p className="text-xs text-muted">
                Operaciones destructivas, comandos mutantes, commits Git o ejecuciones OpenCode quedan pausadas hasta aprobación explícita.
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
                <div key={app.id} className="space-y-3 rounded-xl border border-line bg-raised/25 p-4 text-xs">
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
        <Card className="space-y-4">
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
              body="Las llamadas a archivos, Git, terminal y OpenCode ejecutadas por agentes o desde el probador aparecerán aquí."
            />
          ) : (
            <div className="space-y-2.5">
              {filteredExecutions.map((ex) => (
                <details key={ex.id} className="rounded-xl border border-line bg-raised/20 px-3.5 py-2.5 text-xs">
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
        <div className="grid gap-5 lg:grid-cols-[1.15fr_0.85fr]">
          <Card className="space-y-4">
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
                <Button type="button" size="sm" variant="outline" onClick={() => selectRunnerTool('ecc_catalog')}>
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

              <div className="flex items-center justify-between gap-3">
                <span className="text-[11px] text-muted">
                  Rutas permitidas: {allowedRoots.join(', ') || 'data/workspaces'}
                </span>
                <Button type="submit" loading={busyKey === 'run_tool'}>
                  Ejecutar herramienta
                </Button>
              </div>
            </form>
          </Card>

          <Card className="space-y-3">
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

      {tab === 'opencode' && opencodeEcc && (
        <div className="space-y-5">
          <div className="grid gap-5 lg:grid-cols-2">
            <Card className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
                <div>
                  <h2 className="text-sm font-semibold text-ink">Diagnóstico real de OpenCode y ECC en el entorno</h2>
                  <p className="text-xs text-muted">
                    FreeTok detecta binarios y directorios reales sin simular instalaciones ausentes.
                  </p>
                </div>
                <Button size="sm" variant="outline" loading={busyKey === 'sync_host'} onClick={() => void handleSyncHost()}>
                  Sincronizar desde disco
                </Button>
              </div>

              <dl className="grid gap-3 text-xs sm:grid-cols-2">
                <div className="rounded-lg border border-line bg-raised/25 p-3">
                  <dt className="text-muted">Binario opencode</dt>
                  <dd className="mt-1 font-mono text-ink">
                    {opencodeEcc.host.opencode.cli_installed ? opencodeEcc.host.opencode.binary_path : 'No instalado en este entorno'}
                  </dd>
                </div>
                <div className="rounded-lg border border-line bg-raised/25 p-3">
                  <dt className="text-muted">Archivo opencode.json</dt>
                  <dd className="mt-1 font-mono text-ink">
                    {opencodeEcc.host.opencode.config_found ? opencodeEcc.host.opencode.config_file : 'No encontrado'}
                  </dd>
                </div>
                <div className="rounded-lg border border-line bg-raised/25 p-3">
                  <dt className="text-muted">Directorios ECC (~/.claude / .ecc)</dt>
                  <dd className="mt-1 font-mono text-ink">
                    {opencodeEcc.host.ecc.detected_dirs.length > 0
                      ? opencodeEcc.host.ecc.detected_dirs.join(', ')
                      : 'Sin directorios ECC montados'}
                  </dd>
                </div>
                <div className="rounded-lg border border-line bg-raised/25 p-3">
                  <dt className="text-muted">Convenciones DSH / arrancar.sh</dt>
                  <dd className="mt-1 text-ink">
                    arrancar.sh: {opencodeEcc.host.dsh.arrancar_script ? 'presente' : 'ausente'} · dsh: {opencodeEcc.host.dsh.configured ? 'detectado' : 'no configurado'}
                  </dd>
                </div>
              </dl>

              {opencodeEcc.host.vps_requirements.notes.length > 0 && (
                <div className="space-y-1.5 rounded-lg border border-warn/40 bg-warn/10 p-3 text-xs text-ink">
                  <p className="font-semibold">Pendiente para completar en VPS:</p>
                  <ul className="list-disc space-y-1 pl-4 text-muted">
                    {opencodeEcc.host.vps_requirements.notes.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                </div>
              )}
            </Card>

            <Card className="space-y-3">
              <div className="flex items-center justify-between border-b border-line pb-3">
                <div>
                  <h2 className="text-sm font-semibold text-ink">Configuración OpenCode para FreeTok (/v1)</h2>
                  <p className="text-xs text-muted">
                    Usá este bloque en <code className="font-mono">opencode.json</code> para enrutar OpenCode a través del router inteligente de FreeTok.
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard?.writeText(JSON.stringify(opencodeEcc.opencode_snippet, null, 2))
                    setNotice('Snippet opencode.json copiado al portapapeles.')
                  }}
                >
                  Copiar JSON
                </Button>
              </div>
              <pre className="scrollbar-thin max-h-64 overflow-auto rounded-lg border border-line bg-raised/30 p-3 font-mono text-[11px] text-ink">
                {JSON.stringify(opencodeEcc.opencode_snippet, null, 2)}
              </pre>
            </Card>
          </div>

          <div className="grid gap-5 lg:grid-cols-[1.2fr_0.8fr]">
            <Card className="space-y-3">
              <h2 className="text-sm font-semibold text-ink">Catálogo ECC / OpenCode persistido ({opencodeEcc.items.length})</h2>
              {opencodeEcc.items.length === 0 ? (
                <EmptyState
                  title="Sin elementos ECC registrados todavía"
                  body="Sincronizá desde disco cuando montes ~/.claude o .opencode, o importá manualmente agentes, comandos y skills ECC."
                />
              ) : (
                <div className="divide-y divide-line rounded-xl border border-line">
                  {opencodeEcc.items.map((item) => (
                    <div key={item.id} className="space-y-2 p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-ink">{item.name}</span>
                          <Badge tone="info">{item.kind}</Badge>
                          <Badge tone={item.enabled ? 'ok' : 'neutral'}>{item.enabled ? 'activo' : 'desactivado'}</Badge>
                        </div>
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            loading={busyKey === `ecc_toggle:${item.id}`}
                            onClick={() => void toggleEccItem(item)}
                          >
                            {item.enabled ? 'Desactivar' : 'Activar'}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={busyKey === `ecc_del:${item.id}`}
                            onClick={() => void deleteEccItem(item)}
                          >
                            Eliminar
                          </Button>
                        </div>
                      </div>
                      {item.description && <p className="text-muted">{item.description}</p>}
                      {item.source_path && <p className="font-mono text-[11px] text-muted">{item.source_path}</p>}
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card className="space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-ink">Importar definición ECC</h2>
                <p className="text-xs text-muted">
                  Guardá agentes, comandos o skills de ECC en SQLite para que el Coordinator y los agentes puedan consultarlos con <code className="font-mono">ecc_catalog</code>.
                </p>
              </div>
              <form onSubmit={handleAddEccItem} className="space-y-3">
                <Field label="Tipo">
                  <select
                    value={eccKind}
                    onChange={(e) => setEccKind(e.target.value as 'ecc_agent' | 'ecc_command' | 'ecc_skill')}
                    className="h-10 w-full rounded-lg border border-line bg-surface px-2.5 text-sm text-ink"
                  >
                    <option value="ecc_agent">ecc_agent (Agente ECC)</option>
                    <option value="ecc_command">ecc_command (Comando ECC)</option>
                    <option value="ecc_skill">ecc_skill (Skill ECC)</option>
                  </select>
                </Field>
                <Field label="Nombre">
                  <Input value={eccName} onChange={(e) => setEccName(e.target.value)} placeholder="Ej.: code-reviewer o /verify" required />
                </Field>
                <Field label="Descripción corta">
                  <Input value={eccDesc} onChange={(e) => setEccDesc(e.target.value)} placeholder="Cuándo debe aplicarse…" />
                </Field>
                <Field label="Contenido / Instrucciones (Markdown)">
                  <textarea
                    rows={5}
                    value={eccContent}
                    onChange={(e) => setEccContent(e.target.value)}
                    placeholder="Reglas o prompt del agente/comando/skill ECC…"
                    className="scrollbar-thin w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </Field>
                <Button type="submit" loading={busyKey === 'add_ecc'}>
                  Guardar definición ECC
                </Button>
              </form>
            </Card>
          </div>
        </div>
      )}
    </div>
  )
}
