import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { api } from '../lib/api'
import type { Provider } from '../lib/api'
import { Badge, Button, Card, EmptyState, Field, Input, Spinner, Stat, timeAgo } from '../components/ui'
import { ImportBackup } from '../components/ImportBackup'

function errorMessage(e: unknown) {
  return e instanceof Error ? e.message : 'Error inesperado'
}

function ProviderCard({ provider, onChanged }: { provider: Provider; onChanged: () => Promise<void> }) {
  const [secret, setSecret] = useState('')
  const [label, setLabel] = useState('')
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const value = secret.trim()
    setNotice(null)
    if (!value) {
      setError('Pegá la clave antes de guardar.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      // PUT responde { ok: true }; el secreto nunca vuelve del backend, y lo
      // borramos del estado local para no re-renderizarlo jamás.
      await api.put(`/api/providers/${encodeURIComponent(provider.id)}/key`, {
        secret: value,
        label: label.trim() || undefined,
      })
      setSecret('')
      setLabel('')
      setNotice('Clave guardada.')
      await onChanged()
    } catch (e2) {
      setError(errorMessage(e2))
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    setRemoving(true)
    setError(null)
    setNotice(null)
    try {
      await api.del(`/api/providers/${encodeURIComponent(provider.id)}/key`)
      setNotice('Clave eliminada.')
      await onChanged()
    } catch (e2) {
      setError(errorMessage(e2))
    } finally {
      setRemoving(false)
    }
  }

  // Un proveedor sin credenciales reporta has_key true siempre; key_added_at es
  // el único indicio real de que el usuario guardó una clave.
  const claveGuardada = provider.key_added_at !== null

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-ink">{provider.name}</p>
          <p className="truncate text-xs text-muted" title={provider.base_url}>{provider.base_url}</p>
        </div>
        {provider.needs_key
          ? <Badge tone="neutral">requiere clave</Badge>
          : <Badge tone="ok">sin clave</Badge>}
      </div>

      <div className="flex gap-6 text-xs text-muted">
        <span><span className="font-semibold tabular-nums text-ink">{provider.model_count}</span> modelos</span>
        <span><span className="font-semibold tabular-nums text-ink">{provider.total_requests}</span> requests</span>
      </div>

      {provider.notes && <p className="text-xs leading-relaxed text-muted">{provider.notes}</p>}

      {(provider.signup_url || provider.docs_url) && (
        <div className="flex flex-wrap gap-2">
          {provider.signup_url && (
            <a href={provider.signup_url} target="_blank" rel="noreferrer"
              className="text-xs font-medium text-accent underline underline-offset-2">
              Obtener clave
            </a>
          )}
          {provider.docs_url && (
            <a href={provider.docs_url} target="_blank" rel="noreferrer"
              className="text-xs text-muted underline underline-offset-2 hover:text-ink">
              Docs
            </a>
          )}
        </div>
      )}

      {claveGuardada ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-raised px-3 py-2">
          <div className="min-w-0">
            <p className="truncate font-mono text-sm text-ink">{provider.key_label ?? 'clave guardada'}</p>
            <p className="text-xs text-muted">agregada {timeAgo(provider.key_added_at)}</p>
          </div>
          <Button variant="danger" size="sm" loading={removing} onClick={remove}>Borrar clave</Button>
        </div>
      ) : provider.needs_key || formOpen ? (
        <form onSubmit={submit} className="space-y-2">
          <Field
            label={provider.needs_key ? 'Clave de API' : 'Clave de API (opcional)'}
            hint={provider.needs_key
              ? 'Se guarda cifrada en el backend y se usa sólo para este proveedor.'
              : 'Sin clave igual funciona; con clave obtenés más límites.'}
          >
            <Input
              type="password"
              name="provider-key"
              autoComplete="off"
              spellCheck={false}
              placeholder="sk-…"
              value={secret}
              onChange={(e) => { setSecret(e.target.value); setError(null) }}
            />
          </Field>
          <Input
            placeholder="Etiqueta (opcional), ej. personal"
            aria-label="Etiqueta de la clave"
            autoComplete="off"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          <div className="flex gap-2">
            <Button type="submit" size="sm" loading={saving}>Guardar clave</Button>
            {!provider.needs_key && (
              <Button type="button" variant="ghost" size="sm" onClick={() => { setFormOpen(false); setSecret(''); setLabel(''); setError(null) }}>
                Cancelar
              </Button>
            )}
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-raised px-3 py-2">
          <p className="text-xs text-muted">No requiere credenciales: sus modelos ya son enrutables.</p>
          <Button variant="outline" size="sm" onClick={() => setFormOpen(true)}>Agregar clave opcional</Button>
        </div>
      )}

      {error && <p role="alert" className="text-xs text-bad">{error}</p>}
      {notice && !error && <p className="text-xs text-ok">{notice}</p>}
    </Card>
  )
}

export function Providers() {
  const [providers, setProviders] = useState<Provider[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await api.get<{ providers: Provider[] }>('/api/providers')
      setProviders(data.providers ?? [])
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  // has_key viene forzado a true para los proveedores sin credencial, así que
  // contamos claves reales por key_added_at.
  const pendientes = providers.filter((p) => p.needs_key && p.key_added_at === null).length
  const conClave = providers.filter((p) => p.key_added_at !== null).length
  const keyless = providers.filter((p) => !p.needs_key).length

  if (loading && providers.length === 0) {
    return (
      <div className="flex justify-center py-20">
        <Spinner className="size-6 text-muted" />
      </div>
    )
  }

  return (
    <div className="space-y-7 pb-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-turquoise/25 bg-turquoise/10 px-3 py-1 text-[10px] font-bold uppercase tracking-[.2em] text-turquoise">Infraestructura inteligente · IA</div>\n          <h1 className="text-3xl font-black tracking-tight text-ink md:text-4xl">Proveedores <span className="brand-text">de IA</span></h1>
          <p className="text-sm text-muted">
            Configurá las claves para habilitar el enrutado. Sin clave, un proveedor sólo funciona si es 100% gratuito.
          </p>
        </div>
        <Button variant="outline" size="sm" loading={loading} onClick={() => void load()}>Recargar</Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Proveedores" value={providers.length} />
        <Stat label="Sin clave" value={keyless} hint="enrutables ya" />
        <Stat label="Con clave" value={conClave} hint="credenciales guardadas" />
        <Stat label="Pendientes" value={pendientes} hint="bloquean modelos" />
      </div>

      <ImportBackup onImported={load} />

      {error ? (
        <EmptyState
          title="No pudimos cargar los proveedores"
          body={error}
          action={<Button variant="outline" size="sm" onClick={() => void load()}>Reintentar</Button>}
        />
      ) : providers.length === 0 ? (
        <EmptyState title="Ningún proveedor cargado" body="La base se creó sin catálogo. Reiniciá el servidor para regenerar el seed." />
      ) : (
        <div className="grid gap-5 xl:grid-cols-2">
          {providers.map((p) => <ProviderCard key={p.id} provider={p} onChanged={load} />)}
        </div>
      )}
    </div>
  )
}
