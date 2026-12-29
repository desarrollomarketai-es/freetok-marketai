import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import type { Agent, OrganizationStructure, Project, ProbeResult, Provider, RoutableModel, UsageSummary } from '../lib/api'
import { Badge, Button, Card, EmptyState, Spinner, Stat } from '../components/ui'
import { QuotaPanel } from '../components/QuotaPanel'

type Health = {
  ok: boolean
  providers: number
  models: number
  cooldowns: {
    providers: Record<string, { retry_in_ms: number }>
    models: Record<string, { retry_in_ms: number }>
  }
}

const STATUS: Record<string, string> = {
  active: 'Activo', running: 'En ejecución', paused: 'Pausado',
  completed: 'Completado', failed: 'Con fallos', archived: 'Archivado',
  pending: 'Pendiente', planned: 'Planificada',
}
const ACTIVE_EXEC = new Set(['queued', 'planning', 'running', 'consolidating'])

function pct(value: number | null | undefined) {
  return value == null ? '—' : `${(value * 100).toFixed(1)}%`
}
function dateTime(value?: number | null) {
  if (!value) return 'Sin actividad registrada'
  return new Intl.DateTimeFormat('es-AR', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}
function relative(value?: number | null) {
  if (!value) return '—'
  const minutes = Math.max(0, Math.floor((Date.now() - value) / 60_000))
  if (minutes < 1) return 'Ahora'
  if (minutes < 60) return `Hace ${minutes} min`
  if (minutes < 1440) return `Hace ${Math.floor(minutes / 60)} h`
  return `Hace ${Math.floor(minutes / 1440)} d`
}

function SectionHeading({ eyebrow, title, action }: { eyebrow: string; title: string; action?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-blue">{eyebrow}</p>
        <h2 className="mt-1 text-lg font-bold tracking-tight text-ink">{title}</h2>
      </div>
      {action}
    </div>
  )
}

export function Overview() {
  const [health, setHealth] = useState<Health | null>(null)
  const [providers, setProviders] = useState<Provider[]>([])
  const [routable, setRoutable] = useState<number | null>(null)
  const [usage, setUsage] = useState<UsageSummary | null>(null)
  const [projects, setProjects] = useState<Project[]>([])
  const [agents, setAgents] = useState<Agent[]>([])
  const [organization, setOrganization] = useState<OrganizationStructure | null>(null)
  const [projectsLoaded, setProjectsLoaded] = useState(false)
  const [agentsLoaded, setAgentsLoaded] = useState(false)
  const [organizationLoaded, setOrganizationLoaded] = useState(false)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [probing, setProbing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [lastUpdated, setLastUpdated] = useState<number | null>(null)

  const load = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true)
    else setLoading(true)
    setError(null)
    try {
      const [h, p, m, u] = await Promise.all([
        api.get<Health>('/api/health'),
        api.get<{ providers: Provider[] }>('/api/providers'),
        api.get<{ object: 'list'; data: RoutableModel[] }>('/v1/models'),
        api.get<UsageSummary>('/api/usage/summary'),
      ])
      setHealth(h)
      setProviders(p.providers)
      setRoutable(m.data.length)
      setUsage(u)
      setLastUpdated(Date.now())

      const optional = await Promise.allSettled([
        api.get<{ projects: Project[] }>('/api/projects'),
        api.get<{ agents: Agent[] }>('/api/agents'),
        api.get<OrganizationStructure>('/api/organization/structure'),
      ])
      if (optional[0].status === 'fulfilled') { setProjects(optional[0].value.projects); setProjectsLoaded(true) }
      if (optional[1].status === 'fulfilled') { setAgents(optional[1].value.agents); setAgentsLoaded(true) }
      if (optional[2].status === 'fulfilled') { setOrganization(optional[2].value); setOrganizationLoaded(true) }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron cargar los datos del centro operativo')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const probeAll = async () => {
    setProbing(true)
    setNotice(null)
    try {
      const { results } = await api.post<{ results: ProbeResult[] }>('/api/discovery/probe')
      const alive = results.filter((result) => result.ok).length
      const added = results.reduce((sum, result) => sum + result.new_models.length, 0)
      setNotice(`Sondeo finalizado: ${alive} de ${results.length} proveedores respondieron; ${added} modelos nuevos registrados.`)
    } catch (err) {
      setNotice(err instanceof Error ? `El sondeo falló: ${err.message}` : 'El sondeo falló')
    }
    await load(true)
    setProbing(false)
  }

  const activeProjects = useMemo(() => projects.filter((project) => ['active', 'running', 'paused'].includes(project.status)), [projects])
  const activeAgents = agents.filter((agent) => agent.enabled)
  const departmentCount = organization?.departments.length ?? 0
  const assignmentCount = organization?.departments.reduce((sum, department) => sum + department.assignments.length, 0) ?? 0
  const cooldowns = health ? Object.entries(health.cooldowns.providers).length + Object.entries(health.cooldowns.models).length : 0
  const topProviders = [...providers].filter((provider) => provider.total_requests > 0)
    .sort((a, b) => b.total_requests - a.total_requests).slice(0, 6)
  const maxRequests = topProviders[0]?.total_requests ?? 1
  const noKeys = providers.length > 0 && providers.every((provider) => !provider.key_stored)
  const keyless = providers.filter((provider) => !provider.needs_key).length

  if (loading) {
    return <div className="flex min-h-[55vh] items-center justify-center"><Spinner className="size-7 text-blue" /></div>
  }

  return (
    <div className="space-y-7">
      <section className="relative isolate overflow-hidden rounded-[28px] border border-blue/20 bg-[#0d1730] px-6 py-7 text-white shadow-[0_24px_70px_-35px_rgba(49,92,245,0.55)] sm:px-8 sm:py-8">
        <div className="pointer-events-none absolute -right-16 -top-32 -z-10 size-96 rounded-full bg-blue/30 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-40 right-1/3 -z-10 size-80 rounded-full bg-turquoise/20 blur-3xl" />
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="max-w-2xl">
            <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.07] px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.17em] text-blue-100">
              <span className={`size-1.5 rounded-full ${health?.ok ? 'bg-[#25c9b4] shadow-[0_0_10px_#25c9b4]' : 'bg-amber-400'}`} />
              Centro de operaciones NEXORA
            </div>
            <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Inteligencia en movimiento<span className="text-[#25c9b4]">.</span></h1>
            <p className="mt-3 max-w-xl text-sm leading-6 text-blue-100/75">
              Vista ejecutiva de la organización, sus agentes, proyectos y la infraestructura de inteligencia artificial.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" className="border-white/20 bg-white/10 text-white hover:bg-white/15 hover:text-white" loading={refreshing} onClick={() => void load(true)}>
              Actualizar datos
            </Button>
            <Button size="sm" className="bg-gradient-to-r from-[#315cf5] to-[#18b6a4] text-white shadow-lg shadow-blue/20 hover:brightness-110" loading={probing} onClick={() => void probeAll()}>
              {probing ? 'Verificando…' : 'Verificar proveedores'}
            </Button>
          </div>
        </div>
        <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-white/10 pt-5 text-xs text-blue-100/70">
          <span className="flex items-center gap-2"><span className="size-2 rounded-full bg-[#25c9b4]" /> {health?.ok ? 'Router operativo' : 'Estado del router no confirmado'}</span>
          <span>{providers.length} proveedores registrados</span>
          <span>{health?.models ?? '—'} modelos en catálogo</span>
          <span>Uso medido: últimos 30 días</span>
        </div>
      </section>

      {error && <div role="alert" className="rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-sm text-bad">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-blue/20 bg-blue/5 px-4 py-3 text-sm text-ink">{notice}</div>}

      <section>
        <SectionHeading eyebrow="Indicadores en tiempo real" title="Panorama ejecutivo" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
          <Stat label="Departamentos" value={organization ? departmentCount : '—'} hint={organization ? `${assignmentCount} asignaciones` : 'No disponible'} />
          <Stat label="Agentes activos" value={agentsLoaded ? activeAgents.length : '—'} hint={agentsLoaded ? `de ${agents.length} configurados` : 'No disponible'} />
          <Stat label="Proyectos activos" value={projectsLoaded ? activeProjects.length : '—'} hint={projectsLoaded ? `${projects.length} en total` : 'No disponible'} />
          <Stat label="Modelos enrutables" value={routable ?? '—'} hint="disponibles para el router" />
          <Stat label="Solicitudes" value={usage?.requests ?? '—'} hint="últimos 30 días" />
          <Stat label="Tasa de éxito" value={pct(usage?.ok_rate)} hint={usage ? `${usage.avg_latency_ms} ms latencia media` : 'Sin mediciones'} />
        </div>
      </section>

      <section className="grid gap-5 xl:grid-cols-[1.15fr_0.85fr]">
        <div>
          <SectionHeading eyebrow="Estructura institucional" title="Organización y departamentos" action={<Link to="/organization" className="text-xs font-semibold text-blue hover:underline">Ver organigrama →</Link>} />
          {!organizationLoaded ? (
            <Card><p className="text-sm text-muted">No se pudo obtener la estructura organizativa.</p></Card>
          ) : organization.departments.length === 0 ? (
            <Card><EmptyState title="La organización todavía no está inicializada" body="Cuando se configure el organigrama, sus departamentos y responsables aparecerán en este espacio." action={<Link to="/organization" className="text-sm font-semibold text-blue">Configurar organización</Link>} /></Card>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {organization.departments.slice(0, 4).map((department, index) => {
                const heads = department.assignments.filter((assignment) => assignment.is_department_head)
                return (
                  <Link key={department.id} to={`/departments/${department.id}`} className="group rounded-2xl border border-line bg-surface/85 p-4 shadow-[0_12px_36px_-28px_rgba(0,0,0,0.5)] transition-all hover:-translate-y-0.5 hover:border-blue/35 hover:shadow-lg">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <span className={`flex size-9 items-center justify-center rounded-xl text-sm font-bold ${index % 3 === 0 ? 'bg-blue/10 text-blue' : index % 3 === 1 ? 'bg-turquoise/10 text-ok' : 'bg-violet/10 text-violet'}`}>{department.name.slice(0, 1).toUpperCase()}</span>
                      <Badge tone={department.status === 'active' ? 'ok' : 'neutral'}>{department.status === 'active' ? 'Activo' : 'Pausado'}</Badge>
                    </div>
                    <h3 className="font-semibold text-ink group-hover:text-blue">{department.name}</h3>
                    <p className="mt-1 line-clamp-2 min-h-9 text-xs leading-5 text-muted">{department.description || 'Departamento de la organización NEXORA.'}</p>
                    <div className="mt-4 flex items-center justify-between border-t border-line pt-3 text-[11px] text-muted">
                      <span>{department.assignments.length} agentes asignados</span>
                      <span className="max-w-[52%] truncate">{heads[0]?.agent_name ?? 'Sin responsable designado'}</span>
                    </div>
                  </Link>
                )
              })}
            </div>
          )}
        </div>

        <div>
          <SectionHeading eyebrow="Fuerza de trabajo digital" title="Agentes inteligentes" action={<Link to="/agents" className="text-xs font-semibold text-blue hover:underline">Administrar →</Link>} />
          <Card className="h-[calc(100%-3.5rem)]">
            {!agentsLoaded ? (
              <p className="text-sm text-muted">No hay agentes disponibles o no se pudo cargar el listado.</p>
            ) : (
              <div className="space-y-1">
                {agents.slice(0, 5).map((agent) => {
                  const success = agent.runs_count ? Math.round((agent.success_count / agent.runs_count) * 100) : null
                  return (
                    <div key={agent.id} className="flex items-center gap-3 rounded-xl px-2 py-3 transition-colors hover:bg-raised/60">
                      <div className="brand-gradient flex size-9 shrink-0 items-center justify-center rounded-xl text-xs font-bold text-white">{agent.name.slice(0, 1).toUpperCase()}</div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-sm font-semibold text-ink">{agent.name}</p>
                          <Badge tone={agent.enabled ? 'ok' : 'neutral'}>{agent.enabled ? 'Habilitado' : 'Pausado'}</Badge>
                        </div>
                        <p className="mt-0.5 truncate text-xs text-muted">{agent.role}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-xs font-semibold tabular-nums text-ink">{agent.runs_count} ejec.</p>
                        <p className="text-[10px] text-muted">{success == null ? 'Sin historial' : `${success}% éxito`}</p>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </Card>
        </div>
      </section>

      <section className="grid gap-5 xl:grid-cols-[1fr_1fr]">
        <div>
          <SectionHeading eyebrow="Trabajo en curso" title="Proyectos recientes" action={<Link to="/projects" className="text-xs font-semibold text-blue hover:underline">Ver proyectos →</Link>} />
          <Card>
            {!projectsLoaded ? (
              <EmptyState title="Todavía no hay proyectos" body="Los proyectos creados por Dirección General y los equipos aparecerán acá." action={<Link to="/projects" className="text-sm font-semibold text-blue">Abrir proyectos</Link>} />
            ) : (
              <div className="space-y-1">
                {[...projects].sort((a, b) => b.updated_at - a.updated_at).slice(0, 5).map((project) => {
                  const progress = project.task_count ? Math.round(((project.completed_tasks ?? 0) / project.task_count) * 100) : 0
                  return (
                    <Link key={project.id} to="/projects" className="block rounded-xl px-2 py-3 transition-colors hover:bg-raised/60">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-ink">{project.name}</p>
                          <p className="mt-1 line-clamp-1 text-xs text-muted">{project.objective}</p>
                        </div>
                        <Badge tone={project.status === 'failed' ? 'bad' : project.status === 'running' ? 'info' : project.status === 'completed' ? 'ok' : 'neutral'}>{STATUS[project.status] ?? project.status}</Badge>
                      </div>
                      <div className="mt-3 flex items-center gap-3">
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-raised"><div className="h-full rounded-full bg-gradient-to-r from-blue to-turquoise" style={{ width: `${progress}%` }} /></div>
                        <span className="text-[10px] tabular-nums text-muted">{project.completed_tasks ?? 0}/{project.task_count ?? 0} tareas</span>
                        <span className="text-[10px] text-muted">{relative(project.updated_at)}</span>
                      </div>
                    </Link>
                  )
                })}
              </div>
            )}
          </Card>
        </div>

        <div>
          <SectionHeading eyebrow="Infraestructura IA" title="Actividad del router" action={<Link to="/analytics" className="text-xs font-semibold text-blue hover:underline">Analítica →</Link>} />
          <Card>
            {topProviders.length === 0 ? (
              <div className="py-5 text-center">
                <p className="text-sm font-semibold text-ink">Todavía no hay tráfico medido</p>
                <p className="mt-1 text-xs text-muted">Cuando se realicen solicitudes, vas a ver la distribución por proveedor.</p>
              </div>
            ) : (
              <div className="space-y-4">
                {topProviders.map((provider) => (
                  <div key={provider.id}>
                    <div className="mb-1.5 flex items-center justify-between gap-3 text-xs">
                      <span className="truncate font-medium text-ink">{provider.name}</span>
                      <span className="shrink-0 tabular-nums text-muted">{provider.total_requests.toLocaleString('es-AR')} solicitudes</span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-raised"><div className="h-full rounded-full bg-gradient-to-r from-blue via-[#18b6a4] to-violet" style={{ width: `${Math.max(2, provider.total_requests / maxRequests * 100)}%` }} /></div>
                  </div>
                ))}
              </div>
            )}
            <div className="mt-5 grid grid-cols-3 gap-2 border-t border-line pt-4">
              <div><p className="text-lg font-bold tabular-nums text-ink">{usage?.tokens?.toLocaleString('es-AR') ?? '—'}</p><p className="text-[10px] text-muted">Tokens usados</p></div>
              <div><p className="text-lg font-bold tabular-nums text-ink">{usage?.avg_latency_ms ?? '—'}<span className="ml-0.5 text-xs font-medium">ms</span></p><p className="text-[10px] text-muted">Latencia media</p></div>
              <div><p className="text-lg font-bold tabular-nums text-ink">{cooldowns}</p><p className="text-[10px] text-muted">En recuperación</p></div>
            </div>
          </Card>
        </div>
      </section>

      {noKeys && (
        <Card className="border-warn/25 bg-warn/5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="font-semibold text-ink">Todavía no hay claves API configuradas</p>
              <p className="mt-1 text-sm text-muted">{keyless} de {providers.length} proveedores no requieren clave. Podés configurar el resto cuando lo necesites.</p>
            </div>
            <Link to="/providers"><Button variant="outline" size="sm">Configurar proveedores</Button></Link>
          </div>
        </Card>
      )}

      <QuotaPanel />

      {health && cooldowns > 0 && (
        <Card>
          <SectionHeading eyebrow="Protección del enrutador" title="Destinos en recuperación" />
          <div className="grid gap-2 sm:grid-cols-2">
            {Object.entries(health.cooldowns.providers).map(([id, cooldown]) => (
              <div key={`provider-${id}`} className="flex items-center justify-between gap-3 rounded-xl bg-raised/60 px-3 py-2.5 text-xs">
                <span className="truncate text-ink">Proveedor: {providers.find((provider) => provider.id === id)?.name ?? id}</span>
                <Badge tone="warn">{Math.max(1, Math.ceil(cooldown.retry_in_ms / 1000))} s</Badge>
              </div>
            ))}
            {Object.entries(health.cooldowns.models).map(([key, cooldown]) => (
              <div key={`model-${key}`} className="flex items-center justify-between gap-3 rounded-xl bg-raised/60 px-3 py-2.5 text-xs">
                <span className="truncate text-ink">Modelo: {key.replace('::', ' / ')}</span>
                <Badge tone="warn">{Math.max(1, Math.ceil(cooldown.retry_in_ms / 1000))} s</Badge>
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-[11px] text-muted">
        <span>Datos obtenidos de los servicios reales de NEXORA. No se generan métricas ficticias.</span>
        <span>Última actualización: {dateTime(lastUpdated)}</span>
      </div>
    </div>
  )
}
