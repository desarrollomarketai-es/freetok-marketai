import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { api } from '../lib/api'
import { Badge, Button, Card, EmptyState, Field, Input, Spinner, timeAgo } from '../components/ui'

type TokenRow = {
  id: number
  prefix: string
  name: string | null
  created_at: number
  last_used_at: number | null
}

type Revealed = { token: string; prefix: string; name: string | null }

const BASE_URL = typeof window !== 'undefined' ? `${window.location.origin}/v1` : 'http://localhost:3000/v1'

function errorMessage(e: unknown) {
  return e instanceof Error ? e.message : 'Error inesperado'
}

function curlCon(token: string) {
  return [
    `curl ${BASE_URL}/chat/completions \\`,
    `  -H "Authorization: Bearer ${token}" \\`,
    '  -H "content-type: application/json" \\',
    `  -d '{"model":"<model_id>","messages":[{"role":"user","content":"pong"}]}'`,
  ].join('\n')
}

const PY_SNIPPET = [
  'from openai import OpenAI',
  '',
  'client = OpenAI(',
  `    base_url="${BASE_URL}",`,
  '    api_key="nxr_TU_TOKEN",',
  ')',
  'client.chat.completions.create(model="<model_id>", messages=[{"role": "user", "content": "pong"}])',
].join('\n')

export function Tokens() {
  const [tokens, setTokens] = useState<TokenRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  const [revealed, setRevealed] = useState<Revealed | null>(null)
  const [copiado, setCopiado] = useState<'ok' | 'fail' | null>(null)
  const [borrando, setBorrando] = useState<number | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await api.get<{ tokens: TokenRow[] }>('/api/tokens')
      setTokens(data.tokens ?? [])
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  async function crear(e: FormEvent) {
    e.preventDefault()
    const nombre = name.trim()
    if (!nombre) {
      setFormError('Poné un nombre para identificar el token.')
      return
    }
    setCreating(true)
    setFormError(null)
    try {
      const nuevo = await api.post<{ id: number; token: string; prefix: string }>('/api/tokens', { name: nombre })
      // El backend guarda solo el hash: este valor único no vuelve a salir nunca.
      setRevealed({ token: nuevo.token, prefix: nuevo.prefix, name: nombre })
      setCopiado(null)
      setName('')
      await load()
    } catch (e2) {
      setFormError(errorMessage(e2))
    } finally {
      setCreating(false)
    }
  }

  async function copiar() {
    if (!revealed) return
    try {
      await navigator.clipboard.writeText(revealed.token)
      setCopiado('ok')
    } catch {
      setCopiado('fail')
    }
  }

  async function borrar(id: number) {
    const prefijoBorrado = tokens.find((t) => t.id === id)?.prefix
    setBorrando(id)
    setError(null)
    try {
      await api.del(`/api/tokens/${id}`)
      // Si el panel de revelado corresponde al token borrado, ya no tiene sentido.
      if (revealed && prefijoBorrado === revealed.prefix) {
        setRevealed(null)
        setCopiado(null)
      }
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBorrando(null)
    }
  }

  if (loading && tokens.length === 0) {
    return (
      <div className="flex justify-center py-20">
        <Spinner className="size-6 text-muted" />
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <section className="relative overflow-hidden rounded-2xl border border-line bg-gradient-to-br from-[#102344] via-[#101b31] to-[#17152f] p-5 shadow-[0_24px_70px_rgba(3,10,25,0.38)] sm:p-7">
        <div className="pointer-events-none absolute -right-16 -top-24 size-72 rounded-full bg-[#315CF5]/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-28 right-1/3 size-64 rounded-full bg-[#18B6A4]/10 blur-3xl" />
        <div className="relative flex flex-wrap items-end justify-between gap-5">
          <div className="max-w-2xl">
            <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.24em] text-[#78a9ff]">Acceso programático · Seguridad</p>
            <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">Credenciales de <span className="bg-gradient-to-r from-[#7eb4ff] via-[#65d8d0] to-[#b39aff] bg-clip-text text-transparent">API NEXORA</span></h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-slate-300">Administración de tokens para clientes externos y herramientas compatibles con la API de NEXORA.</p>
          </div>
          <Button variant="outline" size="sm" loading={loading} onClick={() => void load()}>Actualizar credenciales</Button>
        </div>
        <div className="relative mt-6 grid grid-cols-1 gap-3 border-t border-white/10 pt-4 sm:grid-cols-3">
          <div><p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">Tokens registrados</p><p className="mt-1 text-2xl font-semibold text-white tabular-nums">{tokens.length.toLocaleString('es-AR')}</p></div>
          <div><p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">Con uso registrado</p><p className="mt-1 text-2xl font-semibold text-white tabular-nums">{tokens.filter((token) => token.last_used_at !== null).length.toLocaleString('es-AR')}</p></div>
          <div><p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">Sin uso registrado</p><p className="mt-1 text-2xl font-semibold text-white tabular-nums">{tokens.filter((token) => token.last_used_at === null).length.toLocaleString('es-AR')}</p></div>
        </div>
      </section>

      {revealed && (
        <Card className="border-warn/40 bg-warn/12 shadow-[0_16px_48px_rgba(245,158,11,0.08)]">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-ink">Token creado: copiá ahora</p>
              <Badge tone="warn">se muestra una sola vez</Badge>
            </div>
            <p className="text-xs text-warn">
              NEXORA guarda sólo el hash, así que no lo podemos volver a mostrar. Si lo perdés, borrá este token y creá otro.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 py-2 font-mono text-sm break-all text-ink">
                {revealed.token}
              </code>
              <Button size="sm" variant="outline" onClick={() => void copiar()}>
                {copiado === 'ok' ? 'Copiado' : 'Copiar'}
              </Button>
            </div>
            {copiado === 'fail' && (
              <p className="text-xs text-bad">El navegador bloqueó el portapapeles; seleccioná y copiá a mano.</p>
            )}
            <pre className="scrollbar-thin overflow-x-auto rounded-lg border border-line bg-surface p-3 font-mono text-xs leading-relaxed text-muted">
              {curlCon(revealed.token)}
            </pre>
            <div className="flex justify-end">
              <Button variant="ghost" size="sm" onClick={() => { setRevealed(null); setCopiado(null) }}>Listo, ya lo guardé</Button>
            </div>
          </div>
        </Card>
      )}

      <Card className="glass-panel">
        <form onSubmit={crear} className="flex flex-wrap items-end gap-3">
          <div className="min-w-64 flex-1">
            <Field label="Nombre del token" hint="Etiqueta para reconocerlo y revocarlo después.">
              <Input
                placeholder="ej. cursor-local"
                autoComplete="off"
                value={name}
                onChange={(e) => { setName(e.target.value); setFormError(null) }}
              />
            </Field>
          </div>
          <Button type="submit" loading={creating}>Crear token</Button>
        </form>
        {formError && <p role="alert" className="mt-2 text-xs text-bad">{formError}</p>}
      </Card>

      {error ? (
        <EmptyState
          title="No pudimos cargar los tokens"
          body={error}
          action={<Button variant="outline" size="sm" onClick={() => void load()}>Reintentar</Button>}
        />
      ) : tokens.length === 0 ? (
        <EmptyState title="Todavía no hay tokens" body="Creá uno para apuntar cualquier cliente OpenAI compatible al router." />
      ) : (
        <div className="glass-panel rounded-xl">
          <div className="overflow-x-auto rounded-xl">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-line bg-raised/70 text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-4 py-2.5 font-medium">Token</th>
                <th className="px-4 py-2.5 font-medium">Nombre</th>
                <th className="px-4 py-2.5 font-medium">Creado</th>
                <th className="px-4 py-2.5 font-medium">Último uso</th>
                <th className="px-4 py-2.5 text-right font-medium">Acción</th>
              </tr>
            </thead>
            <tbody>
              {tokens.map((t) => (
                <tr key={t.id} className="border-b border-line last:border-0 hover:bg-raised/60">
                  <td className="px-4 py-2.5 font-mono text-xs text-ink">{t.prefix}…</td>
                  <td className="px-4 py-2.5 text-ink">{t.name ?? '—'}</td>
                  <td className="px-4 py-2.5 text-xs text-muted">{timeAgo(t.created_at)}</td>
                  <td className="px-4 py-2.5 text-xs text-muted">
                    {t.last_used_at ? timeAgo(t.last_used_at) : <Badge tone="neutral">sin uso</Badge>}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <Button
                      variant="danger"
                      size="sm"
                      loading={borrando === t.id}
                      disabled={borrando !== null && borrando !== t.id}
                      onClick={() => void borrar(t.id)}
                    >
                      Borrar
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}

      <Card className="glass-panel">
        <div className="space-y-3">
          <p className="text-sm font-semibold text-ink">Cómo usarlo</p>
          <p className="text-xs text-muted">
            El token va en <span className="font-mono">Authorization: Bearer</span>. La ruta base es la de arriba; el modelo
            lo resuelve el router según disponibilidad y límites.
          </p>
          <pre className="scrollbar-thin overflow-x-auto rounded-lg border border-line bg-raised p-3 font-mono text-xs leading-relaxed text-ink">
            {curlCon('nxr_TU_TOKEN')}
          </pre>
          <pre className="scrollbar-thin overflow-x-auto rounded-lg border border-line bg-raised p-3 font-mono text-xs leading-relaxed text-ink">
            {PY_SNIPPET}
          </pre>
        </div>
      </Card>
    </div>
  )
}
