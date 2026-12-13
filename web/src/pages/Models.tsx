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
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-ink">Modelos</h1>
          <p className="text-sm text-muted">
            Catálogo confirmado contra lo que realmente podés enrutar ahora mismo.
            {totalEnrutables !== null && <> {totalEnrutables} de {rows.length} disponibles.</>}
          </p>
        </div>
        <Button variant="outline" size="sm" loading={loading} onClick={() => void load()}>Recargar</Button>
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
        <div className="overflow-x-auto rounded-xl border border-line">
          <table className="w-full min-w-[880px] text-sm">
            <thead>
              <tr className="border-b border-line bg-surface text-left text-xs uppercase tracking-wide text-muted">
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
