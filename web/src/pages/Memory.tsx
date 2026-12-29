import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  api,
  ApiError,
  type Agent,
  type MemoryEntry,
  type MemoryHistoryEntry,
  type MemoryLifecycle,
  type MemoryRetentionPolicy,
  type MemoryScope,
  type MemoryStats,
  type Project,
} from '../lib/api'
import { useAuth } from '../lib/auth'
import { Button, Card, EmptyState, Field, Input, Spinner, Stat, cx, timeAgo } from '../components/ui'

const LIFECYCLE_LABELS: Record<MemoryLifecycle, string> = {
  approved_decision: 'Decisión aprobada',
  permanent: 'Permanente',
  operational: 'Operativa',
  working: 'De trabajo',
  ephemeral: 'Efímera',
  obsolete: 'Obsoleta',
}

const SCOPE_LABELS: Record<MemoryScope, string> = {
  global: 'Global',
  project: 'Proyecto',
  agent: 'Agente',
  task: 'Tarea',
}

const RETENTION_LABELS: Record<MemoryRetentionPolicy, string> = {
  session: 'Sesión (24 h)',
  days_7: '7 días',
  days_30: '30 días',
  days_90: '90 días',
  indefinite: 'Indefinida',
}

const LIFECYCLE_FILTERS: { id: '' | MemoryLifecycle; label: string }[] = [
  { id: '', label: 'Activas' },
  { id: 'approved_decision', label: 'Decisiones aprobadas' },
  { id: 'permanent', label: 'Permanentes' },
  { id: 'operational', label: 'Operativas' },
  { id: 'working', label: 'De trabajo' },
  { id: 'ephemeral', label: 'Efímeras' },
  { id: 'obsolete', label: 'Obsoletas' },
]

function formatShortDate(ts: number | null | undefined) {
  if (!ts) return 'Sin vencimiento'
  return new Date(ts).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })
}

export function Memory() {
  const { user } = useAuth()
  const isViewer = user?.role === 'viewer'

  const [entries, setEntries] = useState<MemoryEntry[]>([])
  const [stats, setStats] = useState<MemoryStats>({ rows: [], expired_pending_sweep: 0 })
  const [projects, setProjects] = useState<Project[]>([])
  const [agents, setAgents] = useState<Agent[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [query, setQuery] = useState('')
  const [lifecycleFilter, setLifecycleFilter] = useState<'' | MemoryLifecycle>('')
  const [scopeFilter, setScopeFilter] = useState<'' | MemoryScope>('')
  const [includeExpired, setIncludeExpired] = useState(false)

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<{ memory: MemoryEntry; history: MemoryHistoryEntry[] } | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  const [formMode, setFormMode] = useState<'closed' | 'create' | 'edit'>('closed')
  const [saving, setSaving] = useState(false)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [scope, setScope] = useState<MemoryScope>('global')
  const [lifecycle, setLifecycle] = useState<MemoryLifecycle>('operational')
  const [projectId, setProjectId] = useState('')
  const [agentId, setAgentId] = useState('')
  const [retentionPolicy, setRetentionPolicy] = useState<MemoryRetentionPolicy>('days_90')
  const [confidence, setConfidence] = useState(0.9)
  const [tagsInput, setTagsInput] = useState('')
  const [sourceRef, setSourceRef] = useState('')
  const [reason, setReason] = useState('')

  const loadList = useCallback(async (opts?: { q?: string }) => {
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams()
      const searchQ = (opts?.q ?? query).trim()
      if (searchQ) params.set('q', searchQ)
      if (lifecycleFilter) params.set('lifecycle', lifecycleFilter)
      if (scopeFilter) params.set('scope', scopeFilter)
      if (includeExpired) params.set('include_expired', '1')
      params.set('limit', '80')

      const res = await api.get<{ entries: MemoryEntry[]; stats: MemoryStats }>(`/api/memory?${params.toString()}`)
      setEntries(res.entries)
      setStats(res.stats)
      setSelectedId((curr) => {
        if (curr && res.entries.some((e) => e.id === curr)) return curr
        return res.entries[0]?.id ?? null
      })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo cargar la memoria')
    } finally {
      setLoading(false)
    }
  }, [query, lifecycleFilter, scopeFilter, includeExpired])

  useEffect(() => {
    void loadList()
  }, [loadList])

  useEffect(() => {
    Promise.all([
      api.get<{ projects: Project[] }>('/api/projects').catch(() => ({ projects: [] })),
      api.get<{ agents: Agent[] }>('/api/agents').catch(() => ({ agents: [] })),
    ]).then(([pRes, aRes]) => {
      setProjects(pRes.projects)
      setAgents(aRes.agents)
    })
  }, [])

  const loadDetail = useCallback(async (id: string | null) => {
    if (!id) {
      setDetail(null)
      return
    }
    setDetailLoading(true)
    try {
      const res = await api.get<{ memory: MemoryEntry; history: MemoryHistoryEntry[] }>(`/api/memory/${id}`)
      setDetail(res)
    } catch {
      setDetail(null)
    } finally {
      setDetailLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadDetail(selectedId)
  }, [selectedId, loadDetail])

  const counts = useMemo(() => {
    let active = 0
    let approved = 0
    let durable = 0
    for (const row of stats.rows) {
      if (row.lifecycle === 'obsolete') continue
      active += row.count
      if (row.lifecycle === 'approved_decision') approved += row.count
      if (row.lifecycle === 'permanent' || row.lifecycle === 'operational') durable += row.count
    }
    return { active, approved, durable, expired: stats.expired_pending_sweep }
  }, [stats])

  function openCreate() {
    setFormMode('create')
    setTitle('')
    setContent('')
    setScope('global')
    setLifecycle('operational')
    setProjectId(projects[0]?.id ?? '')
    setAgentId(agents[0]?.id ?? '')
    setRetentionPolicy('days_90')
    setConfidence(0.9)
    setTagsInput('')
    setSourceRef('')
    setReason('')
    setNotice(null)
    setError(null)
  }

  function openEdit(mem: MemoryEntry) {
    setFormMode('edit')
    setTitle(mem.title)
    setContent(mem.content)
    setScope(mem.scope)
    setLifecycle(mem.lifecycle === 'obsolete' ? 'working' : mem.lifecycle)
    setProjectId(mem.project_id ?? '')
    setAgentId(mem.agent_id ?? '')
    setRetentionPolicy(mem.retention_policy)
    setConfidence(mem.confidence)
    setTagsInput(mem.tags.join(', '))
    setSourceRef(mem.source_ref ?? '')
    setReason('')
    setNotice(null)
    setError(null)
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (isViewer || saving) return
    if (!title.trim() || !content.trim()) return

    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const tags = tagsInput.split(',').map((t) => t.trim()).filter(Boolean)
      if (formMode === 'create') {
        const res = await api.post<{ entry: MemoryEntry }>('/api/memory', {
          title: title.trim(),
          content: content.trim(),
          scope,
          lifecycle,
          project_id: scope === 'project' ? projectId : null,
          agent_id: scope === 'agent' ? agentId : null,
          retention_policy: retentionPolicy,
          confidence,
          tags,
          source_type: 'user',
          source_ref: sourceRef.trim() || null,
          reason: reason.trim() || null,
        })
        setFormMode('closed')
        setSelectedId(res.entry.id)
        setNotice(`Memoria "${res.entry.title}" registrada.`)
      } else if (formMode === 'edit' && detail) {
        const res = await api.patch<{ entry: MemoryEntry }>(`/api/memory/${detail.memory.id}`, {
          title: title.trim(),
          content: content.trim(),
          scope,
          lifecycle,
          retention_policy: retentionPolicy,
          confidence,
          tags,
          source_ref: sourceRef.trim() || null,
          reason: reason.trim() || 'Actualizada desde consola',
        })
        setFormMode('closed')
        setNotice(`Memoria "${res.entry.title}" actualizada con trazabilidad.`)
      }
      await loadList()
      if (selectedId) await loadDetail(selectedId)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar la memoria')
    } finally {
      setSaving(false)
    }
  }

  async function handleMarkObsolete(id: string) {
    if (isViewer) return
    setError(null)
    setNotice(null)
    try {
      await api.post(`/api/memory/${id}/obsolete`, {
        reason: 'Marcada como obsoleta desde la consola de memoria',
      })
      setNotice('Memoria marcada como obsoleta; ya no se inyectará en nuevos prompts.')
      await loadList()
      await loadDetail(id)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo marcar como obsoleta')
    }
  }

  async function handleDelete(id: string) {
    if (isViewer) return
    setError(null)
    setNotice(null)
    try {
      await api.del(`/api/memory/${id}`)
      setNotice('Memoria eliminada definitivamente.')
      setSelectedId(null)
      await loadList()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo eliminar la memoria')
    }
  }

  async function handleSweepExpired() {
    if (isViewer) return
    setError(null)
    setNotice(null)
    try {
      const res = await api.post<{ swept: number }>('/api/memory/sweep-expired')
      setNotice(
        res.swept > 0
          ? `Barrido completado: ${res.swept} memorias expiradas pasaron a estado obsoleto.`
          : 'No había memorias vencidas pendientes de barrido.',
      )
      await loadList()
      if (selectedId) await loadDetail(selectedId)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo ejecutar el barrido')
    }
  }

  return (
    <div className="space-y-6">
      <section className="relative overflow-hidden rounded-2xl border border-line bg-gradient-to-br from-[#102344] via-[#101b31] to-[#17152f] p-5 shadow-[0_24px_70px_rgba(3,10,25,0.38)] sm:p-7">
        <div className="pointer-events-none absolute -right-16 -top-24 size-72 rounded-full bg-[#315CF5]/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-28 right-1/3 size-64 rounded-full bg-[#18B6A4]/10 blur-3xl" />
        <div className="relative flex flex-wrap items-end justify-between gap-5">
          <div className="max-w-2xl">
            <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.24em] text-[#78a9ff]">Conocimiento corporativo · Trazabilidad</p>
            <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">Centro de memoria <span className="bg-gradient-to-r from-[#7eb4ff] via-[#65d8d0] to-[#b39aff] bg-clip-text text-transparent">NEXORA</span></h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-slate-300">Conocimiento operativo con procedencia, confianza, retención y evolución histórica de cada decisión.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
          {!isViewer && (
            <>
              <Button size="sm" variant="outline" onClick={() => void handleSweepExpired()}>
                Barrer expiradas{counts.expired > 0 ? ` (${counts.expired})` : ''}
              </Button>
              <Button
                size="sm"
                variant={formMode !== 'closed' ? 'outline' : 'primary'}
                onClick={() => (formMode !== 'closed' ? setFormMode('closed') : openCreate())}
              >
                {formMode !== 'closed' ? 'Cerrar formulario' : 'Nueva memoria'}
              </Button>
            </>
          )}
        </div>
      </div>
      </section>

      {isViewer && (
        <div className="rounded-lg border border-line bg-raised/40 px-4 py-2.5 text-xs text-muted">
          Tu rol actual es <span className="font-mono font-medium text-ink">viewer</span> (solo lectura). Podés inspeccionar memorias y su historial, pero no modificarlas.
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-bad/40 bg-bad/10 px-4 py-2.5 text-sm text-bad">{error}</div>
      )}
      {notice && (
        <div className="rounded-lg border border-ok/40 bg-ok/10 px-4 py-2.5 text-sm text-ok">{notice}</div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="glass-panel rounded-xl p-3"><Stat label="Memorias activas" value={counts.active} hint="Excluye obsoletas" /></div>
        <div className="glass-panel rounded-xl p-3"><Stat label="Decisiones aprobadas" value={counts.approved} hint="Prioridad máxima en contexto" /></div>
        <div className="glass-panel rounded-xl p-3"><Stat label="Permanentes y operativas" value={counts.durable} hint="Conocimiento consolidado" /></div>
        <div className="glass-panel rounded-xl p-3"><Stat label="Expiradas por barrer" value={counts.expired} hint="Pendientes de limpieza TTL" /></div>
      </div>

      {formMode !== 'closed' && !isViewer && (
        <Card className="glass-panel">
          <form onSubmit={handleSubmit} className="space-y-4">
            <h2 className="text-sm font-semibold text-ink">
              {formMode === 'create' ? 'Registrar nueva memoria' : 'Editar memoria existente'}
            </h2>
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Título">
                <Input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Ej.: Regla de separación entre MarketAI y NEXORA"
                  required
                />
              </Field>
              <Field label="Etiquetas (separadas por coma)">
                <Input
                  value={tagsInput}
                  onChange={(e) => setTagsInput(e.target.value)}
                  placeholder="arquitectura, seguridad, c1"
                />
              </Field>
            </div>

            <Field label="Contenido">
              <textarea
                rows={4}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                required
                placeholder="Hecho verificado, decisión aprobada o restricción operativa..."
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
              />
            </Field>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Scope">
                <select
                  value={scope}
                  disabled={formMode === 'edit'}
                  onChange={(e) => setScope(e.target.value as MemoryScope)}
                  className="h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink focus:border-accent focus:outline-none disabled:opacity-60"
                >
                  {Object.entries(SCOPE_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>{label}</option>
                  ))}
                </select>
              </Field>
              <Field label="Ciclo de vida">
                <select
                  value={lifecycle}
                  onChange={(e) => setLifecycle(e.target.value as MemoryLifecycle)}
                  className="h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink focus:border-accent focus:outline-none"
                >
                  <option value="approved_decision">Decisión aprobada</option>
                  <option value="permanent">Permanente</option>
                  <option value="operational">Operativa</option>
                  <option value="working">De trabajo</option>
                  <option value="ephemeral">Efímera</option>
                </select>
              </Field>
              <Field label="Política de retención">
                <select
                  value={retentionPolicy}
                  onChange={(e) => setRetentionPolicy(e.target.value as MemoryRetentionPolicy)}
                  className="h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink focus:border-accent focus:outline-none"
                >
                  {Object.entries(RETENTION_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>{label}</option>
                  ))}
                </select>
              </Field>
              <Field label="Confianza (0 a 1)">
                <Input
                  type="number"
                  step="0.05"
                  min={0}
                  max={1}
                  value={confidence}
                  onChange={(e) => setConfidence(Number(e.target.value))}
                />
              </Field>
            </div>

            {formMode === 'create' && scope === 'project' && (
              <Field label="Proyecto asociado">
                <select
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  required
                  className="h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink focus:border-accent focus:outline-none"
                >
                  <option value="">Seleccioná un proyecto...</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </Field>
            )}

            {formMode === 'create' && scope === 'agent' && (
              <Field label="Agente asociado">
                <select
                  value={agentId}
                  onChange={(e) => setAgentId(e.target.value)}
                  required
                  className="h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink focus:border-accent focus:outline-none"
                >
                  <option value="">Seleccioná un agente...</option>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>{a.name} ({a.id})</option>
                  ))}
                </select>
              </Field>
            )}

            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Referencia de origen (opcional)">
                <Input
                  value={sourceRef}
                  onChange={(e) => setSourceRef(e.target.value)}
                  placeholder="Ej.: Documento Maestro v1.2 §10"
                />
              </Field>
              <Field label="Motivo del registro o cambio (trazabilidad)">
                <Input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Ej.: Aprobación de arquitectura C1"
                />
              </Field>
            </div>

            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setFormMode('closed')}>Cancelar</Button>
              <Button type="submit" loading={saving}>
                {formMode === 'create' ? 'Guardar memoria' : 'Aplicar cambios'}
              </Button>
            </div>
          </form>
        </Card>
      )}

      <Card className="glass-panel space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <form
            onSubmit={(e) => { e.preventDefault(); void loadList({ q: query }) }}
            className="flex w-full min-w-0 flex-1 items-center gap-2 sm:min-w-[240px]"
          >
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar en título, contenido o etiquetas (FTS5)..."
            />
            <Button type="submit" size="sm" variant="outline">Buscar</Button>
          </form>
          <select
            value={scopeFilter}
            onChange={(e) => setScopeFilter(e.target.value as '' | MemoryScope)}
            aria-label="Filtrar por scope"
            className="h-10 rounded-lg border border-line bg-surface px-3 text-sm text-ink focus:border-accent focus:outline-none"
          >
            <option value="">Todos los scopes</option>
            {Object.entries(SCOPE_LABELS).map(([k, label]) => (
              <option key={k} value={k}>{label}</option>
            ))}
          </select>
          <label className="flex items-center gap-2 text-xs text-muted">
            <input
              type="checkbox"
              checked={includeExpired}
              onChange={(e) => setIncludeExpired(e.target.checked)}
              className="size-4 rounded border-line"
            />
            Incluir expiradas
          </label>
        </div>

        <div className="flex flex-wrap gap-1 border-t border-line pt-3">
          {LIFECYCLE_FILTERS.map((f) => {
            const activeTab = lifecycleFilter === f.id
            return (
              <button
                key={f.id || 'all'}
                type="button"
                onClick={() => setLifecycleFilter(f.id)}
                className={cx(
                  'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  activeTab ? 'bg-accent text-accent-ink' : 'text-muted hover:bg-raised hover:text-ink',
                )}
              >
                {f.label}
              </button>
            )
          })}
        </div>
      </Card>

      {loading ? (
        <div className="flex justify-center py-12">
          <Spinner className="size-6 text-muted" />
        </div>
      ) : entries.length === 0 ? (
        <EmptyState
          title="Sin memorias que coincidan con el filtro"
          body="Creá memorias operativas o decisiones aprobadas, o ajustá los filtros de búsqueda."
          action={!isViewer ? <Button size="sm" onClick={openCreate}>Nueva memoria</Button> : undefined}
        />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(340px,440px)]">
          <div className="space-y-2">
            {entries.map((entry) => {
              const selected = entry.id === selectedId
              const isObs = entry.lifecycle === 'obsolete'
              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => setSelectedId(entry.id)}
                  className={cx(
                    'w-full rounded-xl border p-4 text-left transition-colors',
                    selected ? 'border-accent bg-surface' : 'border-line bg-surface/70 hover:bg-raised/60',
                    isObs && 'opacity-70',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm font-medium text-ink">{entry.title}</p>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted">
                      {Math.round(entry.confidence * 100)}%
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted">{entry.content}</p>
                  <p className="mt-2 text-[11px] text-muted">
                    <span className={cx(
                      'font-medium',
                      entry.lifecycle === 'approved_decision' ? 'text-ok' : entry.lifecycle === 'obsolete' ? 'text-bad' : 'text-ink',
                    )}>
                      {LIFECYCLE_LABELS[entry.lifecycle]}
                    </span>
                    {' · '}
                    {SCOPE_LABELS[entry.scope]}
                    {' · '}
                    {RETENTION_LABELS[entry.retention_policy]}
                    {' · '}
                    {timeAgo(entry.updated_at)}
                  </p>
                </button>
              )
            })}
          </div>

          <div>
            {detailLoading ? (
              <Card className="flex justify-center py-12">
                <Spinner className="size-5 text-muted" />
              </Card>
            ) : detail ? (
              <Card className="space-y-5">
                <div className="space-y-1 border-b border-line pb-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <h2 className="text-base font-semibold text-ink">{detail.memory.title}</h2>
                    {!isViewer && (
                      <div className="flex flex-wrap gap-1.5">
                        <Button size="sm" variant="outline" onClick={() => openEdit(detail.memory)}>Editar</Button>
                        {detail.memory.lifecycle !== 'obsolete' && (
                          <Button size="sm" variant="outline" onClick={() => void handleMarkObsolete(detail.memory.id)}>
                            Marcar obsoleta
                          </Button>
                        )}
                        <Button size="sm" variant="danger" onClick={() => void handleDelete(detail.memory.id)}>
                          Eliminar
                        </Button>
                      </div>
                    )}
                  </div>
                  <p className="font-mono text-[11px] text-muted">id: {detail.memory.id}</p>
                </div>

                <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink">{detail.memory.content}</p>

                {detail.memory.tags.length > 0 && (
                  <p className="font-mono text-xs text-muted">
                    Etiquetas: {detail.memory.tags.join(' · ')}
                  </p>
                )}

                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line pt-4 text-xs">
                  <DetailRow label="Ciclo de vida" value={LIFECYCLE_LABELS[detail.memory.lifecycle]} />
                  <DetailRow label="Scope" value={SCOPE_LABELS[detail.memory.scope]} />
                  <DetailRow label="Confianza" value={`${Math.round(detail.memory.confidence * 100)}%`} />
                  <DetailRow label="Retención" value={RETENTION_LABELS[detail.memory.retention_policy]} />
                  <DetailRow label="Origen" value={`${detail.memory.source_type}${detail.memory.source_ref ? ` · ${detail.memory.source_ref}` : ''}`} />
                  <DetailRow label="Accesos" value={String(detail.memory.access_count)} />
                  <DetailRow label="Creada por" value={detail.memory.created_by_agent_id ? `agente:${detail.memory.created_by_agent_id}` : `usuario:${detail.memory.created_by_user_id ?? '—'}`} />
                  <DetailRow label="Vencimiento" value={formatShortDate(detail.memory.expires_at)} />
                </dl>

                <div className="space-y-2.5 border-t border-line pt-4">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                    Historial de trazabilidad ({detail.history.length})
                  </h3>
                  <div className="max-h-72 space-y-2 overflow-y-auto scrollbar-thin pr-1">
                    {detail.history.map((h) => (
                      <div key={h.id} className="rounded-lg border border-line bg-raised/30 p-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-ink">
                            {h.action} · {h.actor_type}{h.actor_id ? `:${h.actor_id}` : ''}
                          </span>
                          <span className="text-[11px] text-muted">{timeAgo(h.created_at)}</span>
                        </div>
                        {h.reason && <p className="mt-1 text-muted">{h.reason}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              </Card>
            ) : (
              <Card>
                <p className="text-sm text-muted">Seleccioná una memoria para ver su procedencia e historial.</p>
              </Card>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function DetailRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-muted">{label}</dt>
      <dd className="font-medium text-ink tabular-nums">{value}</dd>
    </div>
  )
}
