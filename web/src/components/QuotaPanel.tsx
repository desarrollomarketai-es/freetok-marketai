import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api'
import { Badge, Button, Card, EmptyState, Spinner, cx } from './ui'

type Dimension = {
  kind: 'requests' | 'tokens'
  window: 'minute' | 'day'
  limit: number
  used: number
  remaining: number
  resets_at: number
}

type QuotaRow = {
  provider_id: string
  name: string
  needs_key: boolean
  dimensions: Dimension[]
  reported: {
    requests_remaining: number | null
    tokens_remaining: number | null
    resets_at: number | null
    source: string | null
    observed_at: number
  } | null
  parked: { status: 'parked' | 'backoff'; until: number; reason: string | null; strikes: number } | null
  exhausted: boolean | null
  headroom: number | null
  resets_at: number | null
}

function countdown(ms: number | null): string {
  if (!ms) return '—'
  const left = ms - Date.now()
  if (left <= 0) return 'ahora'
  const s = Math.floor(left / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}

function toneFor(used: number, limit: number) {
  const ratio = limit ? used / limit : 0
  if (ratio >= 0.9) return 'bad' as const
  if (ratio >= 0.6) return 'warn' as const
  return 'ok' as const
}

export function QuotaPanel() {
  const [rows, setRows] = useState<QuotaRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [onlyUsed, setOnlyUsed] = useState(false)

  const load = useCallback(async () => {
    setError(null)
    try {
      const r = await api.get<{ providers: QuotaRow[] }>('/api/usage/quota')
      setRows(r.providers)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo leer la cuota')
    }
  }, [])

  useEffect(() => { void load() }, [load])
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1000)
    return () => clearInterval(id)
  }, [])

  const reactivate = async (providerId: string) => {
    await api.post(`/api/providers/${providerId}/resume`)
    await load()
  }

  const visible = (rows ?? []).filter((r) => r.dimensions.length > 0)
  const shown = onlyUsed ? visible.filter((r) => r.dimensions.some((d) => d.used > 0)) : visible

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-ink">Cuota por proveedor</p>
          <p className="mt-0.5 text-xs leading-relaxed text-muted">
            Conteo propio del router contra el límite publicado (ped = pedidos, tok = tokens). Si usás la misma clave fuera de acá, ese gasto no aparece.
            Cuando el proveedor reporta su saldo real, se muestra aparte como <span className="text-ink">reportado</span>.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs text-muted">
            <input type="checkbox" checked={onlyUsed} onChange={(e) => setOnlyUsed(e.target.checked)} className="accent-[var(--color-accent)]" />
            sólo con uso
          </label>
          <Button variant="ghost" size="sm" onClick={() => void load()}>Actualizar</Button>
        </div>
      </div>

      {error && <p className="mt-3 rounded-lg bg-bad/12 px-3 py-2 text-sm text-bad">{error}</p>}
      {!rows && !error && <div className="flex justify-center py-8"><Spinner className="size-5 text-muted" /></div>}
      {rows && shown.length === 0 && (
        <div className="mt-4">
          <EmptyState
            title={onlyUsed ? 'Todavía no gastaste cuota en ningún proveedor' : 'Ningún proveedor tiene límites publicados cargados'}
            body="Mandá un mensaje desde el Chat y este panel empieza a llenarse solo."
          />
        </div>
      )}

      <div className="mt-4 space-y-4">
        {shown.map((row) => (
          <div key={row.provider_id} className="rounded-lg border border-line p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-ink">{row.name}</span>
              <Badge tone={row.needs_key ? 'neutral' : 'ok'}>{row.needs_key ? 'con clave' : 'sin clave'}</Badge>
              {row.parked?.status === 'parked' && (
                <Badge tone="bad">
                  en pausa · reintenta en {countdown(row.parked.until)}
                </Badge>
              )}
              {row.parked?.status === 'backoff' && (
                <Badge tone="warn">rebote · {countdown(row.parked.until)}</Badge>
              )}
              {row.exhausted && !row.parked && <Badge tone="warn">sin saldo restante</Badge>}
              <span className="ml-auto flex items-center gap-2">
                {row.parked && (
                  <span className="text-xs text-muted">
                    {row.parked.reason}{row.parked.strikes > 1 ? ` · intento ${row.parked.strikes}` : ''}
                  </span>
                )}
                {row.resets_at && !row.parked && row.dimensions.some((d) => d.used > 0) && (
                  <span className="text-xs tabular-nums text-muted" key={tick}>
                    reinicia en {countdown(row.resets_at)}
                  </span>
                )}
                {row.parked && (
                  <Button variant="ghost" size="sm" onClick={() => void reactivate(row.provider_id)}>
                    Reactivar
                  </Button>
                )}
              </span>
            </div>

            <div className="mt-2.5 space-y-2.5">
              {row.dimensions.map((d) => {
                const tone = toneFor(d.used, d.limit)
                const width = Math.min(100, d.limit ? (d.used / d.limit) * 100 : 0)
                return (
                  <div key={`${d.kind}-${d.window}`}>
                    <div className="flex items-baseline justify-between gap-2 text-xs">
                      <span className="min-w-0 truncate text-muted">
                        {d.kind === 'tokens' ? 'tok' : 'ped'}/{d.window === 'minute' ? 'min' : 'día'}
                      </span>
                      <span className="shrink-0 whitespace-nowrap tabular-nums text-ink">
                        {d.used.toLocaleString('es')} / {d.limit.toLocaleString('es')}
                        <span className={cx('ml-1.5', d.remaining === 0 ? 'text-bad' : 'text-muted')}>
                          quedan {d.remaining.toLocaleString('es')}
                        </span>
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 rounded bg-raised">
                      <div
                        className={cx('h-1.5 rounded transition-[width]',
                          tone === 'ok' ? 'bg-ok' : tone === 'warn' ? 'bg-warn' : 'bg-bad')}
                        style={{ width: `${Math.max(width, d.used > 0 ? 2 : 0)}%` }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>

            {row.reported && (row.reported.requests_remaining !== null || row.reported.tokens_remaining !== null) && (
              <p className="mt-2 text-xs text-muted">
                <span className="font-medium text-ink">reportado por el proveedor:</span>{' '}
                {row.reported.requests_remaining !== null && `${row.reported.requests_remaining} requests`}
                {row.reported.requests_remaining !== null && row.reported.tokens_remaining !== null && ' · '}
                {row.reported.tokens_remaining !== null && `${row.reported.tokens_remaining} tokens`}
                {row.reported.resets_at && ` · reinicia en ${countdown(row.reported.resets_at)}`}
                {` (vía ${row.reported.source ?? '?'})`}
              </p>
            )}
          </div>
        ))}
      </div>
    </Card>
  )
}
