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
      <section className="relative overflow-hidden rounded-2xl border border-line bg-gradient-to-br from-[#102344] via-[#101b31] to-[#17152f] p-5 shadow-[0_24px_70px_rgba(3,10,25,0.38)] sm:p-7">
        <div className="pointer-events-none absolute -right-16 -top-24 size-72 rounded-full bg-[#315CF5]/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-28 right-1/3 size-64 rounded-full bg-[#18B6A4]/10 blur-3xl" />
        <div className="relative flex flex-wrap items-end justify-between gap-5">
          <div className="max-w-2xl">
            <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.24em] text-[#78a9ff]">Inteligencia operativa · Observabilidad</p>
            <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">Centro de analítica <span className="bg-gradient-to-r from-[#7eb4ff] via-[#65d8d0] to-[#b39aff] bg-clip-text text-transparent">NEXORA</span></h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-slate-300">Rendimiento real del enrutamiento, consumo de tokens y actividad de los proveedores de IA.</p>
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
        <div className="relative mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-white/10 pt-4 text-xs text-slate-300">
          <span className="inline-flex items-center gap-2"><span className="size-2 rounded-full bg-[#18B6A4] shadow-[0_0_12px_#18B6A4]" /> Datos del sistema</span>
          <span>Ventana activa: <strong className="font-semibold text-white">{WINDOWS.find((w) => w.key === winKey)?.label}</strong></span>
          <span>Actualización bajo demanda</span>
        </div>
      </section>

      {error && <p className="rounded-lg bg-bad/12 px-3 py-2 text-sm text-bad">{error}</p>}

      {!summary ? (
        <EmptyState title="No se pudo cargar el resumen" body="Probá de nuevo con Recargar." />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <div className="glass-panel rounded-xl p-4"><p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">Pedidos enrutados</p><div className="mt-2"><Stat label="" value={summary.requests} hint={WINDOWS.find((w) => w.key === winKey)?.label} /></div><div className="mt-3 h-1 overflow-hidden rounded-full bg-raised"><div className="h-full rounded-full bg-gradient-to-r from-[#315CF5] to-[#18B6A4]" style={{ width: summary.requests > 0 ? '100%' : '0%' }} /></div></div>
            <div className="glass-panel rounded-xl p-4"><p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">Tokens procesados</p><div className="mt-2"><Stat label="" value={summary.tokens} hint="prompt + respuesta" /></div><div className="mt-3 h-1 overflow-hidden rounded-full bg-raised"><div className="h-full w-full rounded-full bg-gradient-to-r from-[#18B6A4] to-[#8B5CF6]" /></div></div>
            <div className="glass-panel rounded-xl p-4"><p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">Tasa de éxito</p><div className="mt-2"><Stat label="" value={pct(summary.ok_rate)} /></div><div className="mt-3 h-1 overflow-hidden rounded-full bg-raised"><div className="h-full rounded-full bg-gradient-to-r from-[#18B6A4] to-[#315CF5]" style={{ width: `${summary.ok_rate == null ? 0 : Math.max(0, Math.min(100, summary.ok_rate * 100))}%` }} /></div></div>
            <div className="glass-panel rounded-xl p-4"><p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">Latencia promedio</p><div className="mt-2"><Stat label="" value={`${summary.avg_latency_ms} ms`} hint="respuesta del sistema" /></div><div className="mt-3 h-1 overflow-hidden rounded-full bg-raised"><div className="h-full w-2/3 rounded-full bg-gradient-to-r from-[#8B5CF6] to-[#315CF5]" /></div></div>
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
              <Card className="glass-panel overflow-hidden">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3"><div><p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#69b8ff]">Distribución del tráfico</p><p className="mt-1 text-base font-semibold text-ink">Rendimiento por proveedor</p></div><span className="rounded-full border border-line bg-raised px-3 py-1 text-xs text-muted">{summary.by_provider.length} proveedores</span></div>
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

              <Card className="glass-panel overflow-hidden">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3"><div><p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#69b8ff]">Telemetría en vivo</p><p className="mt-1 text-base font-semibold text-ink">Actividad reciente</p><p className="mt-1 text-xs text-muted">Últimos 50 pedidos, más nuevos primero.</p></div><span className="rounded-full border border-line bg-raised px-3 py-1 text-xs text-muted">{summary.recent.length} registros</span></div>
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
