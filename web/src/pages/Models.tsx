import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import type { ModelRow, RoutableModel } from '../lib/api'
import { Badge, Button, EmptyState, Input, Spinner, cx, timeAgo } from '../components/ui'

function errorMessage(e: unknown) {
  return e instanceof Error ? e.message : 'Error inesperado'
}

const rk = (providerId: string, modelId: string) => `${providerId}|${modelId}`

function fmtCompact(n: number | null): string {
  if (!n) return '—'
  if (n >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`
  if (n >= 1000) {
    const k = n / 1000
    return `${k >= 10 ? Math.round(k) : Math.round(k * 10) / 10}k`
  }
  return String(n)
}

function fmtNum(n: number | null): string {
  return n === null ? '—' : n.toLocaleString('es-AR')
}

export function Models() {
  const [rows, setRows] = useState<ModelRow[]>([])
  const [routable, setRoutable] = useState<Set<string> | null>(null)
  const [routableError, setRoutableError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [query, setQuery] = useState('')
  const [soloEnrutables, setSoloEnrutables] = useState(false)
  const [soloSinClave, setSoloSinClave] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    // El catálogo puede vivir sin la vista enrutable: si /v1/models falla,
    // mostramos el catálogo igual y marcamos el estado como desconocido.
    const [catalogo, v1] = await Promise.allSettled([
      api.get<{ models: ModelRow[] }>('/api/providers/models'),
      api.get<{ data: RoutableModel[] }>('/v1/models'),
    ])

    if (catalogo.status === 'fulfilled') setRows(catalogo.value.models ?? [])
    else setError(errorMessage(catalogo.reason))

    if (v1.status === 'fulfilled') {
      setRoutable(new Set((v1.value.data ?? []).map((m) => rk(m.owned_by, m.id))))
      setRoutableError(null)
    } else {
      setRoutable(null)
      setRoutableError(errorMessage(v1.reason))
    }
    setLoading(false)
  }, [])

  useEffect(() => { void load() }, [load])

  const esEnrutable = useCallback((r: ModelRow) => routable?.has(rk(r.provider_id, r.model_id)) ?? false, [routable])

  const visibles = useMemo(() => {
    const q = query.trim().toLowerCase()
    return rows.filter((r) => {
      if (q) {
        const buscable = `${r.model_id} ${r.label ?? ''} ${r.provider_name} ${r.provider_id}`.toLowerCase()
        if (!buscable.includes(q)) return false
      }
      if (soloEnrutables && !esEnrutable(r)) return false
      if (soloSinClave && r.needs_key !== 0) return false
      return true
    })
  }, [rows, query, soloEnrutables, soloSinClave, esEnrutable])

  const totalEnrutables = routable ? rows.filter(esEnrutable).length : null
  const totalNeedsKey = rows.filter((r) => r.needs_key === 1).length
  const totalVerified = rows.filter((r) => Boolean(r.verified_at)).length

  if (loading && rows.length === 0) {
    return (
      <div className="flex justify-center py-20">
        <Spinner className="size-6 text-muted" />
      </div>
    )
  }

  if (error && rows.length === 0) {
    return (
      <EmptyState
        title="No pudimos cargar el catálogo"
        body={error}
        action={<Button variant="outline" size="sm" onClick={() => void load()}>Reintentar</Button>}
      />
    )
  }

  const chip = (activo: boolean) => cx(
    'h-8 rounded-full border px-3 text-xs font-medium transition-colors',
    activo ? 'border-accent bg-accent text-accent-ink' : 'border-line bg-surface text-muted hover:bg-raised',
  )

  return (
    <div className="space-y-5">
      <section className="relative overflow-hidden rounded-2xl border border-line bg-gradient-to-br from-[#102344] via-[#101b31] to-[#17152f] p-5 shadow-[0_24px_70px_rgba(3,10,25,0.38)] sm:p-7">
        <div className="pointer-events-none absolute -right-16 -top-24 size-72 rounded-full bg-[#315CF5]/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-28 right-1/3 size-64 rounded-full bg-[#8B5CF6]/10 blur-3xl" />
        <div className="relative flex flex-wrap items-end justify-between gap-5">
          <div className="max-w-2xl">
            <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.24em] text-[#78a9ff]">Infraestructura inteligente · Catálogo</p>
            <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">Ecosistema de <span className="bg-gradient-to-r from-[#7eb4ff] via-[#65d8d0] to-[#b39aff] bg-clip-text text-transparent">modelos IA</span></h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-slate-300">Inventario de modelos detectados y disponibilidad contrastada con el endpoint real de enrutamiento.</p>
          </div>
          <Button variant="outline" size="sm" loading={loading} onClick={() => void load()}>Actualizar catálogo</Button>
        </div>
        <div className="relative mt-6 grid grid-cols-1 gap-3 border-t border-white/10 pt-4 sm:grid-cols-3">
          <div><p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">Modelos catalogados</p><p className="mt-1 text-2xl font-semibold text-white tabular-nums">{rows.length.toLocaleString('es-AR')}</p></div>
          <div><p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">Disponibilidad confirmada</p><p className="mt-1 text-2xl font-semibold text-white tabular-nums">{totalEnrutables === null ? '—' : totalEnrutables.toLocaleString('es-AR')}</p></div>
          <div><p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">Requieren credenciales</p><p className="mt-1 text-2xl font-semibold text-white tabular-nums">{totalNeedsKey.toLocaleString('es-AR')}</p></div>
        </div>
      </section>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface/70 px-4 py-3">
        <div><p className="text-sm font-semibold text-ink">Catálogo operativo</p><p className="text-xs text-muted">{totalVerified.toLocaleString('es-AR')} modelos con verificación registrada · disponibilidad basada en consulta real</p></div>
        <span className="rounded-full border border-line bg-raised px-3 py-1 text-xs text-muted">{visibles.length} visibles</span>
      </div>

      {routableError && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-warn/12 px-3 py-2">
          <p className="text-xs text-warn">
            No se pudo leer la lista enrutable ({routableError}); el estado de disponibilidad sale como desconocido.
          </p>
          <Button variant="outline" size="sm" onClick={() => void load()}>Reintentar</Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-64 flex-1">
          <Input placeholder="Buscar por modelo o proveedor…" aria-label="Buscar modelos" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <button type="button" className={chip(soloEnrutables)} onClick={() => setSoloEnrutables((v) => !v)}>
          Sólo enrutables
        </button>
        <button type="button" className={chip(soloSinClave)} onClick={() => setSoloSinClave((v) => !v)}>
          Sin clave
        </button>
        {(query || soloEnrutables || soloSinClave) && (
          <Button variant="ghost" size="sm" onClick={() => { setQuery(''); setSoloEnrutables(false); setSoloSinClave(false) }}>
            Limpiar
          </Button>
        )}
      </div>

      {rows.length === 0 ? (
        <EmptyState title="Catálogo vacío" body="Corré la descarga de catálogo o el seed de proveedores." />
      ) : visibles.length === 0 ? (
        <EmptyState
          title="Sin coincidencias"
          body="Ningún modelo pasa los filtros actuales."
          action={<Button variant="outline" size="sm" onClick={() => { setQuery(''); setSoloEnrutables(false); setSoloSinClave(false) }}>Quitar filtros</Button>}
        />
      ) : (
        <div className="glass-panel rounded-xl">
          <div className="overflow-x-auto rounded-xl">
          <table className="w-full min-w-[880px] text-sm">
            <thead>
              <tr className="border-b border-line bg-raised/70 text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-4 py-2.5 font-medium">Modelo</th>
                <th className="px-4 py-2.5 font-medium">Proveedor</th>
                <th className="px-4 py-2.5 text-right font-medium">Contexto</th>
                <th className="px-4 py-2.5 text-right font-medium">RPM</th>
                <th className="px-4 py-2.5 text-right font-medium">Requests/día</th>
                <th className="px-4 py-2.5 text-right font-medium">Tokens/día</th>
                <th className="px-4 py-2.5 font-medium">Verificación</th>
                <th className="px-4 py-2.5 font-medium">Estado</th>
              </tr>
            </thead>
            <tbody>
              {visibles.map((r) => {
                const disponible = esEnrutable(r)
                return (
                  <tr key={`${r.provider_id}|${r.model_id}`} className="border-b border-line last:border-0 hover:bg-raised/60">
                    <td className="px-4 py-2.5">
                      <p className="font-mono text-xs text-ink">{r.model_id}</p>
                      {r.label && r.label !== r.model_id && <p className="text-xs text-muted">{r.label}</p>}
                    </td>
                    <td className="px-4 py-2.5">
                      <p className="text-ink">{r.provider_name}</p>
                      <p className="font-mono text-xs text-muted">{r.provider_id}</p>
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-muted">{fmtCompact(r.context_length)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-muted">{fmtNum(r.rpm)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-muted">{fmtNum(r.requests_per_day)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-muted">{fmtCompact(r.tokens_per_day)}</td>
                    <td className="px-4 py-2.5">
                      {r.verified_at
                        ? <span className="text-xs text-ok">verificado {timeAgo(r.verified_at)}</span>
                        : <Badge tone="warn">sin verificar</Badge>}
                    </td>
                    <td className="px-4 py-2.5">
                      {routable === null ? (
                        <Badge tone="neutral">desconocido</Badge>
                      ) : disponible ? (
                        <Badge tone="ok">enrutable</Badge>
                      ) : r.needs_key === 1 ? (
                        <span className="flex flex-wrap items-center gap-1.5">
                          <Badge tone="bad">sin clave</Badge>
                          <Link to="/providers" className="text-xs text-accent underline underline-offset-2">
                            configurá la clave
                          </Link>
                        </span>
                      ) : (
                        <Badge tone="neutral">no disponible</Badge>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          </div>
        </div>
      )}

      {error && rows.length > 0 && (
        <p className="flex items-center gap-2 text-xs text-bad">
          Recargar falló: {error}
          <Button variant="outline" size="sm" onClick={() => void load()}>Reintentar</Button>
        </p>
      )}
    </div>
  )
}
