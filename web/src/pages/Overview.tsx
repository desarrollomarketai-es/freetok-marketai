import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import type { ProbeResult, Provider, RoutableModel, UsageSummary } from '../lib/api'
import { Button, Card, EmptyState, Spinner, Stat, Badge } from '../components/ui'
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

function pct(x: number | null): string {
  return x == null ? '—' : `${(x * 100).toFixed(1)}%`
}

export function Overview() {
  const [health, setHealth] = useState<Health | null>(null)
  const [providers, setProviders] = useState<Provider[]>([])
  const [routable, setRoutable] = useState<number | null>(null)
  const [usage, setUsage] = useState<UsageSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [probing, setProbing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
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
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error de red')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const probeAll = async () => {
    setProbing(true)
    setNotice(null)
    try {
      const { results } = await api.post<{ results: ProbeResult[] }>('/api/discovery/probe')
      const alive = results.filter((r) => r.ok).length
      const added = results.reduce((sum, r) => sum + r.new_models.length, 0)
      setNotice(`Sondeo completo: ${alive}/${results.length} proveedores respondieron, ${added} modelos nuevos registrados.`)
    } catch (err) {
      setNotice(err instanceof Error ? `El sondeo falló: ${err.message}` : 'El sondeo falló')
    }
    await load()
    setProbing(false)
  }

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner className="size-6 text-muted" />
      </div>
    )
  }

  const nameOf = (id: string) => providers.find((p) => p.id === id)?.name ?? id

  const providerCooldowns = health ? Object.entries(health.cooldowns.providers) : []
  const modelCooldowns = health ? Object.entries(health.cooldowns.models) : []

  const topProviders = [...providers]
    .filter((p) => p.total_requests > 0)
    .sort((a, b) => b.total_requests - a.total_requests)
    .slice(0, 8)
  const maxRequests = topProviders[0]?.total_requests ?? 1

  const noKeys = providers.length > 0 && providers.every((p) => !p.key_stored)
  const keyless = providers.filter((p) => !p.needs_key).length

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-ink">Panel</h1>
          <p className="text-sm text-muted">Salud del router, catálogo y uso reciente.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()}>
            Actualizar
          </Button>
          <Button size="sm" loading={probing} onClick={() => void probeAll()}>
            {probing ? 'Sondeando (secuencial, ~15 s)…' : 'Sondear ahora'}
          </Button>
        </div>
      </div>

      {error && <p className="rounded-lg bg-bad/12 px-3 py-2 text-sm text-bad">{error}</p>}
      {notice && <p className="rounded-lg bg-raised px-3 py-2 text-sm text-muted">{notice}</p>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Proveedores" value={health?.providers ?? '—'} hint="en el catálogo" />
        <Stat label="Modelos" value={health?.models ?? '—'} hint="registrados" />
        <Stat label="Enrutables hoy" value={routable ?? '—'} hint="responden sin clave" />
        <Stat label="Pedidos" value={usage?.requests ?? '—'} hint="últimos 30 días" />
        <Stat label="Éxito" value={pct(usage?.ok_rate ?? null)} />
        <Stat label="Latencia" value={usage ? `${usage.avg_latency_ms} ms` : '—'} hint="promedio" />
      </div>

      {noKeys && (
        <EmptyState
          title="Todavía no guardaste ninguna API key"
          body={`${keyless} de ${providers.length} proveedores funcionan sin llave: ya podés chatear con sus modelos. Para el resto, agregá tus claves en Proveedores. Si querés saber qué tiers gratuitos siguen vivos, corré un sondeo en Descubrimiento.`}
          action={
            <div className="mt-2 flex gap-2">
              <Link to="/providers">
                <Button variant="outline" size="sm">
                  Ir a Proveedores
                </Button>
              </Link>
              <Link to="/discovery">
                <Button variant="outline" size="sm">
                  Ir a Descubrimiento
                </Button>
              </Link>
            </div>
          }
        />
      )}

      <QuotaPanel />

      {providerCooldowns.length + modelCooldowns.length > 0 && (
        <Card>
          <p className="text-sm font-semibold text-ink">Destinos en cuarentena</p>
          <p className="mt-1 text-xs text-muted">
            El router está saltando estos destinos tras errores recientes (429/5xx del proveedor, 400/404 del modelo). Se reactivan solos.
          </p>
          <ul className="mt-3 space-y-2">
            {providerCooldowns.map(([id, c]) => (
              <li key={`p-${id}`} className="flex items-center justify-between gap-3 text-sm">
                <span className="text-ink">
                  Proveedor <span className="font-medium">{nameOf(id)}</span> en recuperación
                </span>
                <Badge tone="warn">reintenta en {Math.max(1, Math.ceil(c.retry_in_ms / 1000))} s</Badge>
              </li>
            ))}
            {modelCooldowns.map(([key, c]) => {
              const sep = key.indexOf('::')
              const providerId = sep >= 0 ? key.slice(0, sep) : key
              const modelId = sep >= 0 ? key.slice(sep + 2) : key
              return (
                <li key={`m-${key}`} className="flex items-center justify-between gap-3 text-sm">
                  <span className="text-ink">
                    Modelo <span className="font-medium">{modelId}</span> ({nameOf(providerId)}) en recuperación
                  </span>
                  <Badge tone="warn">reintenta en {Math.max(1, Math.ceil(c.retry_in_ms / 1000))} s</Badge>
                </li>
              )
            })}
          </ul>
        </Card>
      )}

      <Card>
        <p className="text-sm font-semibold text-ink">Proveedores por pedidos</p>
        {topProviders.length === 0 ? (
          <p className="mt-3 text-sm text-muted">Todavía no hay pedidos registrados. Mandá un mensaje desde el Chat para ver tráfico acá.</p>
        ) : (
          <div className="mt-3 space-y-3">
            {topProviders.map((p) => (
              <div key={p.id} className="flex items-center gap-3">
                <span className="w-40 truncate text-sm text-ink">{p.name}</span>
                <div className="h-2 flex-1 rounded bg-raised">
                  <div
                    className="h-2 rounded bg-accent"
                    style={{ width: `${Math.max(2, (p.total_requests / maxRequests) * 100)}%` }}
                  />
                </div>
                <span className="w-16 text-right text-sm tabular-nums text-muted">{p.total_requests}</span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  )
}
