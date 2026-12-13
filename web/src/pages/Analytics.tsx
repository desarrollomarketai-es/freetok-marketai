import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import type { Provider, UsageSummary } from '../lib/api'
import { Badge, Button, Card, EmptyState, Spinner, Stat, timeAgo } from '../components/ui'

type WindowKey = '24h' | '7d' | '30d'
type RecentRow = UsageSummary['recent'][number]

const WINDOWS: { key: WindowKey; label: string; ms: number }[] = [
  { key: '24h', label: 'Últimas 24 h', ms: 86_400_000 },
  { key: '7d', label: 'Últimos 7 días', ms: 7 * 86_400_000 },
  { key: '30d', label: 'Últimos 30 días', ms: 30 * 86_400_000 },
]

function pct(x: number | null): string {
  return x == null ? '—' : `${(x * 100).toFixed(1)}%`
}

function RecentStatus({ row }: { row: RecentRow }) {
  if (row.status === 'ok') return <Badge tone="ok">ok</Badge>
  if (row.http_status === 429) return <Badge tone="warn">límite</Badge>
  return <Badge tone="bad">error {row.http_status ?? ''}</Badge>
}

export function Analytics() {
  const [winKey, setWinKey] = useState<WindowKey>('30d')
  const [summary, setSummary] = useState<UsageSummary | null>(null)
  const [providers, setProviders] = useState<Provider[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .get<{ providers: Provider[] }>('/api/providers')
      .then((r) => setProviders(r.providers))
      .catch(() => {
        /* sin lista de proveedores sólo se muestran los ids */
      })
  }, [])

  const loadSummary = useCallback(async (ms: number) => {
    setLoading(true)
    setError(null)
    try {
      setSummary(await api.get<UsageSummary>(`/api/usage/summary?since=${Date.now() - ms}`))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error de red')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const win = WINDOWS.find((w) => w.key === winKey)
    if (win) void loadSummary(win.ms)
  }, [winKey, loadSummary])

  const nameOf = (id: string | null) => (id ? providers.find((p) => p.id === id)?.name ?? id : '—')

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner className="size-6 text-muted" />
      </div>
    )
  }

  const maxProviderRequests = summary?.by_provider.reduce((m, r) => Math.max(m, r.requests), 0) ?? 1

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-ink">Analítica de uso</h1>
          <p className="text-sm text-muted">Pedidos enrutados, tasa de éxito por proveedor y tráfico reciente.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {WINDOWS.map((w) => (
            <Button
              key={w.key}
              variant={w.key === winKey ? 'primary' : 'outline'}
              size="sm"
              onClick={() => setWinKey(w.key)}
            >
              {w.label}
            </Button>
          ))}
          <Button variant="ghost" size="sm" onClick={() => void loadSummary(WINDOWS.find((w) => w.key === winKey)!.ms)}>
            Recargar
          </Button>
        </div>
      </div>

      {error && <p className="rounded-lg bg-bad/12 px-3 py-2 text-sm text-bad">{error}</p>}

      {!summary ? (
        <EmptyState title="No se pudo cargar el resumen" body="Probá de nuevo con Recargar." />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Pedidos" value={summary.requests} hint={WINDOWS.find((w) => w.key === winKey)?.label} />
            <Stat label="Tokens" value={summary.tokens} hint="prompt + respuesta" />
            <Stat label="Éxito" value={pct(summary.ok_rate)} />
            <Stat label="Latencia" value={`${summary.avg_latency_ms} ms`} hint="promedio" />
          </div>

          {summary.requests === 0 ? (
            <EmptyState
              title="Sin pedidos en esta ventana"
              body="Todavía no hay tráfico enrutado. Mandá tu primer mensaje desde el Chat y volvé acá."
              action={
                <Link to="/models/chat">
                  <Button variant="outline" size="sm">
                    Ir al Chat
                  </Button>
                </Link>
              }
            />
          ) : (
            <>
              <Card>
                <p className="text-sm font-semibold text-ink">Por proveedor</p>
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                        <th className="py-2 pr-4 font-medium">Proveedor</th>
                        <th className="py-2 pr-4 text-right font-medium">Pedidos</th>
                        <th className="py-2 pr-4 text-right font-medium">Ok</th>
                        <th className="py-2 pr-4 font-medium">Éxito</th>
                        <th className="py-2 pr-4 text-right font-medium">Tokens</th>
                        <th className="w-32 py-2 font-medium">Tráfico</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.by_provider.map((r) => {
                        const rate = r.requests > 0 ? r.ok / r.requests : null
                        const tone = rate == null ? 'neutral' : rate >= 0.95 ? 'ok' : rate >= 0.7 ? 'warn' : 'bad'
                        return (
                          <tr key={r.provider_id ?? '—'} className="border-b border-line last:border-0">
                            <td className="py-2 pr-4 text-ink">{nameOf(r.provider_id)}</td>
                            <td className="py-2 pr-4 text-right tabular-nums">{r.requests}</td>
                            <td className="py-2 pr-4 text-right tabular-nums text-muted">{r.ok}</td>
                            <td className="py-2 pr-4">
                              <Badge tone={tone}>{pct(rate)}</Badge>
                            </td>
                            <td className="py-2 pr-4 text-right tabular-nums text-muted">{r.tokens}</td>
                            <td className="py-2">
                              <div className="h-2 rounded bg-raised">
                                <div
                                  className="h-2 rounded bg-accent"
                                  style={{
                                    width: `${maxProviderRequests > 0 ? Math.max(2, (r.requests / maxProviderRequests) * 100) : 0}%`,
                                  }}
                                />
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </Card>

              <Card>
                <p className="text-sm font-semibold text-ink">Pedidos recientes</p>
                <p className="mt-1 text-xs text-muted">Últimos 50, más nuevos primero.</p>
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                        <th className="py-2 pr-4 font-medium">Hora</th>
                        <th className="py-2 pr-4 font-medium">Modelo</th>
                        <th className="py-2 pr-4 font-medium">Proveedor</th>
                        <th className="py-2 pr-4 font-medium">Estado</th>
                        <th className="py-2 pr-4 text-right font-medium">Latencia</th>
                        <th className="py-2 pr-4 text-right font-medium">Tokens</th>
                        <th className="py-2 font-medium">Error</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.recent.map((row, i) => (
                        <tr key={`${row.created_at}-${i}`} className="border-b border-line last:border-0">
                          <td className="whitespace-nowrap py-2 pr-4 text-muted">{timeAgo(row.created_at)}</td>
                          <td className="py-2 pr-4 text-ink">{row.model}</td>
                          <td className="py-2 pr-4 text-muted">{nameOf(row.provider_id)}</td>
                          <td className="py-2 pr-4">
                            <RecentStatus row={row} />
                          </td>
                          <td className="py-2 pr-4 text-right tabular-nums text-muted">
                            {row.latency_ms == null ? '—' : `${row.latency_ms} ms`}
                          </td>
                          <td className="py-2 pr-4 text-right tabular-nums text-muted">
                            {(row.prompt_tokens ?? 0) + (row.completion_tokens ?? 0)}
                          </td>
                          <td className="max-w-[240px] py-2">
                            {row.error ? (
                              <span className="block truncate text-bad" title={row.error}>
                                {row.error}
                              </span>
                            ) : (
                              <span className="text-muted">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </>
          )}
        </>
      )}
    </div>
  )
}
