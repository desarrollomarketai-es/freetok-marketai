import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api'
import type { ProbeResult, Provider } from '../lib/api'
import { Badge, Button, Card, EmptyState, Spinner, timeAgo } from '../components/ui'

type HistoryProbe = {
  id: number
  provider_id: string
  ok: boolean
  http_status: number | null
  latency_ms: number | null
  models_seen: number | null
  new_models: string[]
  error: string | null
  checked_at: number
}

type Source = {
  id: string
  kind: 'github' | 'api'
  url: string
  label: string
  ok: boolean
  http_status: number | null
  latency_ms: number | null
  error: string | null
}

const ms = (x: number | null) => (x == null ? '—' : `${x} ms`)
const http = (x: number | null) => (x == null ? '—' : String(x))

function NewModelsCell({ names, cellKey, open, onToggle }: { names: string[]; cellKey: string; open: boolean; onToggle: (key: string) => void }) {
  if (names.length === 0) return <span className="text-muted">—</span>
  return (
    <div>
      <button
        type="button"
        onClick={() => onToggle(cellKey)}
        className="text-left text-sm font-medium text-accent hover:underline"
      >
        {names.length} {names.length === 1 ? 'nuevo' : 'nuevos'}
      </button>
      {open && (
        <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto rounded bg-raised p-2 text-xs text-muted">
          {names.map((n) => (
            <li key={n} className="truncate font-mono">
              {n}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function Discovery() {
  const [providers, setProviders] = useState<Provider[]>([])
  const [results, setResults] = useState<ProbeResult[] | null>(null)
  const [history, setHistory] = useState<HistoryProbe[]>([])
  const [sources, setSources] = useState<Source[]>([])
  const [sourcesNote, setSourcesNote] = useState<string | null>(null)
  const [probing, setProbing] = useState(false)
  const [busyProvider, setBusyProvider] = useState<string | null>(null)
  const [loadingHistory, setLoadingHistory] = useState(true)
  const [loadingSources, setLoadingSources] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [open, setOpen] = useState<Record<string, boolean>>({})

  const toggle = (key: string) => setOpen((o) => ({ ...o, [key]: !o[key] }))

  useEffect(() => {
    api
      .get<{ providers: Provider[] }>('/api/providers')
      .then((r) => setProviders(r.providers))
      .catch(() => {
        /* los ids alcanzan si falla la lista */
      })
  }, [])

  const loadProviders = useCallback(() => {
    return api
      .get<{ providers: Provider[] }>('/api/providers')
      .then((r) => setProviders(r.providers))
      .catch(() => undefined)
  }, [])

  const loadHistory = useCallback(() => {
    setLoadingHistory(true)
    return api
      .get<{ probes: HistoryProbe[] }>('/api/discovery/history?limit=50')
      .then((r) => setHistory(r.probes))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Error al cargar el historial'))
      .finally(() => setLoadingHistory(false))
  }, [])

  const loadSources = useCallback(() => {
    setLoadingSources(true)
    return api
      .get<{ sources: Source[]; note: string }>('/api/discovery/sources')
      .then((r) => {
        setSources(r.sources)
        setSourcesNote(r.note)
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Error al cargar las fuentes'))
      .finally(() => setLoadingSources(false))
  }, [])

  useEffect(() => {
    void loadHistory()
    void loadSources()
  }, [loadHistory, loadSources])

  const nameOf = (id: string) => providers.find((p) => p.id === id)?.name ?? id

  const probeAll = async () => {
    setProbing(true)
    setError(null)
    setNotice(null)
    try {
      const { results: r } = await api.post<{ results: ProbeResult[] }>('/api/discovery/probe')
      setResults(r)
      const alive = r.filter((x) => x.ok).length
      const added = r.reduce((sum, x) => sum + x.new_models.length, 0)
      setNotice(`Sondeo listo: ${alive}/${r.length} proveedores vivos, ${added} modelos nuevos registrados en el catálogo.`)
      await loadProviders()
      void loadHistory()
    } catch (err) {
      setError(err instanceof Error ? `El sondeo falló: ${err.message}` : 'El sondeo falló')
    } finally {
      setProbing(false)
    }
  }

  const probeOne = async (providerId: string) => {
    setBusyProvider(providerId)
    setError(null)
    try {
      const r = await api.post<ProbeResult>(`/api/discovery/probe/${encodeURIComponent(providerId)}`)
      setResults((prev) => {
        if (!prev) return [r]
        const idx = prev.findIndex((x) => x.provider_id === providerId)
        if (idx < 0) return [...prev, r]
        return prev.map((x, i) => (i === idx ? r : x))
      })
      await loadProviders()
      void loadHistory()
    } catch (err) {
      setError(err instanceof Error ? `No se pudo sondear ${nameOf(providerId)}: ${err.message}` : 'No se pudo sondear el proveedor')
    } finally {
      setBusyProvider(null)
    }
  }

  return (
    <div className="space-y-6">
      <div className="relative overflow-hidden rounded-3xl border border-blue/20 bg-gradient-to-br from-[#10264a] via-[#111b34] to-[#211b42] p-6 shadow-[0_24px_70px_-34px_rgba(49,92,245,0.55)] sm:p-8">
        <div className="pointer-events-none absolute -right-12 -top-24 size-72 rounded-full bg-blue/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-28 right-1/3 size-64 rounded-full bg-violet/20 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-5">
        <div className="max-w-2xl">
          <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.24em] text-turquoise">NEXORA / INTELIGENCIA DE PROVEEDORES</p>
          <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">Centro de descubrimiento</h1>
          <p className="max-w-2xl text-sm text-muted">
            Sondea el endpoint público /models de cada proveedor para ver qué tiers gratuitos siguen vivos y registra
            modelos nuevos automáticamente en el catálogo. No crea cuentas ni consigue API keys por vos: te deja el
            enlace de registro en Proveedores.
          </p>
        </div>
        <Button loading={probing} onClick={() => void probeAll()}>
          {probing ? 'Sondeando todos (secuencial, ~15 s)…' : 'Sondear todos'}
        </Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl border border-blue/20 bg-gradient-to-br from-blue/10 to-surface/80 p-4"><p className="text-[10px] font-bold uppercase tracking-widest text-muted">Proveedores catalogados</p><p className="mt-2 text-3xl font-bold tabular-nums text-ink">{providers.length}</p><p className="mt-1 text-xs text-muted">Inventario cargado desde la API</p></div>
        <div className="rounded-2xl border border-turquoise/20 bg-gradient-to-br from-turquoise/10 to-surface/80 p-4"><p className="text-[10px] font-bold uppercase tracking-widest text-muted">Disponibles en último sondeo</p><p className="mt-2 text-3xl font-bold tabular-nums text-ink">{results ? results.filter((x) => x.ok).length : "—"}</p><p className="mt-1 text-xs text-muted">{results ? "de " + results.length + " evaluados" : "Ejecutá un sondeo para medir"}</p></div>
        <div className="rounded-2xl border border-violet/20 bg-gradient-to-br from-violet/10 to-surface/80 p-4"><p className="text-[10px] font-bold uppercase tracking-widest text-muted">Modelos detectados nuevos</p><p className="mt-2 text-3xl font-bold tabular-nums text-ink">{results ? results.reduce((sum, x) => sum + x.new_models.length, 0) : "—"}</p><p className="mt-1 text-xs text-muted">En el último sondeo de esta sesión</p></div>
        <div className="rounded-2xl border border-line bg-gradient-to-br from-raised to-surface p-4"><p className="text-[10px] font-bold uppercase tracking-widest text-muted">Registros históricos</p><p className="mt-2 text-3xl font-bold tabular-nums text-ink">{history.length}</p><p className="mt-1 text-xs text-muted">Eventos recuperados del historial</p></div>
      </div>

      {probing && (
        <div className="flex items-center gap-2 rounded-lg bg-raised px-3 py-2 text-sm text-muted">
          <Spinner className="size-4" />
          Sondeando uno por uno para no gatillar los límites de abuso. Los resultados aparecen cuando terminan todos.
        </div>
      )}

      {error && <p className="rounded-lg bg-bad/12 px-3 py-2 text-sm text-bad">{error}</p>}
      {notice && !error && <p className="rounded-lg bg-raised px-3 py-2 text-sm text-muted">{notice}</p>}

      <Card className="border-white/[0.08] bg-gradient-to-br from-surface/95 to-raised/70 shadow-[0_18px_50px_-35px_rgba(49,92,245,0.35)]">
        <p className="text-sm font-semibold text-ink">Resultados del último sondeo</p>
        {results === null ? (
          <EmptyState
            title="Todavía no corriste un sondeo en esta sesión"
            body="Usá Sondear todos para revisar todos los proveedores, o mirá el historial más abajo."
          />
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                  <th className="py-2 pr-4 font-medium">Proveedor</th>
                  <th className="py-2 pr-4 font-medium">Estado</th>
                  <th className="py-2 pr-4 font-medium">HTTP</th>
                  <th className="py-2 pr-4 text-right font-medium">Latencia</th>
                  <th className="py-2 pr-4 text-right font-medium">Modelos</th>
                  <th className="py-2 pr-4 font-medium">Nuevos</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {results.map((r) => (
                  <tr key={r.provider_id} className="border-b border-line last:border-0">
                    <td className="py-2 pr-4 text-ink">{nameOf(r.provider_id)}</td>
                    <td className="py-2 pr-4">
                      <Badge tone={r.ok ? 'ok' : 'bad'}>{r.ok ? 'vivo' : 'caído'}</Badge>
                      {!r.ok && r.error && <span className="ml-2 text-xs text-muted">{r.error}</span>}
                    </td>
                    <td className="py-2 pr-4 tabular-nums text-muted">{http(r.http_status)}</td>
                    <td className="py-2 pr-4 text-right tabular-nums text-muted">{ms(r.latency_ms)}</td>
                    <td className="py-2 pr-4 text-right tabular-nums text-muted">{r.models_seen ?? '—'}</td>
                    <td className="py-2 pr-4">
                      <NewModelsCell
                        names={r.new_models}
                        cellKey={`res-${r.provider_id}`}
                        open={Boolean(open[`res-${r.provider_id}`])}
                        onToggle={toggle}
                      />
                    </td>
                    <td className="py-2 text-right">
                      <Button variant="ghost" size="sm" disabled={probing || (busyProvider !== null && busyProvider !== r.provider_id)} loading={busyProvider === r.provider_id} onClick={() => void probeOne(r.provider_id)}>
                        Sondear
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card className="border-white/[0.08] bg-gradient-to-br from-surface/95 to-raised/70 shadow-[0_18px_50px_-35px_rgba(49,92,245,0.35)]">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-semibold text-ink">Historial de sondeos</p>
          <Button variant="outline" size="sm" loading={loadingHistory} onClick={() => void loadHistory()}>
            Actualizar
          </Button>
        </div>
        {loadingHistory ? (
          <div className="flex justify-center py-8">
            <Spinner className="size-5 text-muted" />
          </div>
        ) : history.length === 0 ? (
          <p className="mt-3 text-sm text-muted">Sin sondeos registrados todavía.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                  <th className="py-2 pr-4 font-medium">Cuándo</th>
                  <th className="py-2 pr-4 font-medium">Proveedor</th>
                  <th className="py-2 pr-4 font-medium">Estado</th>
                  <th className="py-2 pr-4 font-medium">HTTP</th>
                  <th className="py-2 pr-4 text-right font-medium">Latencia</th>
                  <th className="py-2 pr-4 text-right font-medium">Modelos</th>
                  <th className="py-2 font-medium">Nuevos</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id} className="border-b border-line last:border-0">
                    <td className="whitespace-nowrap py-2 pr-4 text-muted">{timeAgo(h.checked_at)}</td>
                    <td className="py-2 pr-4 text-ink">{nameOf(h.provider_id)}</td>
                    <td className="py-2 pr-4">
                      <Badge tone={h.ok ? 'ok' : h.http_status === 429 ? 'warn' : 'bad'}>
                        {h.ok ? 'vivo' : h.http_status === 429 ? 'límite' : 'caído'}
                      </Badge>
                      {!h.ok && h.error && <span className="ml-2 text-xs text-muted">{h.error}</span>}
                    </td>
                    <td className="py-2 pr-4 tabular-nums text-muted">{http(h.http_status)}</td>
                    <td className="py-2 pr-4 text-right tabular-nums text-muted">{ms(h.latency_ms)}</td>
                    <td className="py-2 pr-4 text-right tabular-nums text-muted">{h.models_seen ?? '—'}</td>
                    <td className="py-2">
                      <NewModelsCell
                        names={h.new_models}
                        cellKey={`hist-${h.id}`}
                        open={Boolean(open[`hist-${h.id}`])}
                        onToggle={toggle}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card className="border-white/[0.08] bg-gradient-to-br from-surface/95 to-raised/70 shadow-[0_18px_50px_-35px_rgba(49,92,245,0.35)]">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-semibold text-ink">Fuentes de tiers gratuitos</p>
          <Button variant="outline" size="sm" loading={loadingSources} onClick={() => void loadSources()}>
            Actualizar
          </Button>
        </div>
        {sourcesNote && <p className="mt-2 rounded-lg bg-raised px-3 py-2 text-xs text-muted">{sourcesNote}</p>}
        {loadingSources ? (
          <div className="flex justify-center py-8">
            <Spinner className="size-5 text-muted" />
          </div>
        ) : (
          <ul className="mt-3 space-y-2">
            {sources.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 text-sm">
                <a href={s.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                  {s.label}
                </a>
                <Badge tone="neutral">{s.kind}</Badge>
                <Badge tone={s.ok ? 'ok' : 'bad'}>{s.ok ? 'accesible' : s.error ?? `HTTP ${http(s.http_status)}`}</Badge>
                <span className="text-xs tabular-nums text-muted">{ms(s.latency_ms)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}
