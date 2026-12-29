import { useCallback, useEffect, useState } from 'react'
import { api, ApiError, type Agent, type MemoryScope, type RoutableModel, type RoutingProfile } from '../lib/api'
import { useAuth } from '../lib/auth'
import { Badge, Button, Card, Field, Input, Spinner, cx } from '../components/ui'

const ALL_MEMORY_SCOPES: MemoryScope[] = ['global', 'project', 'agent', 'task']

export function Agents() {
  const { user } = useAuth()
  const isViewer = user?.role === 'viewer'
  const [agents, setAgents] = useState<Agent[]>([])
  const [profiles, setProfiles] = useState<RoutingProfile[]>([])
  const [models, setModels] = useState<RoutableModel[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string>('coordinator')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const [showCreate, setShowCreate] = useState(false)
  const [newName, setNewName] = useState('')
  const [newRole, setNewRole] = useState('')
  const [newProfile, setNewProfile] = useState('balanced')
  const [newPrompt, setNewPrompt] = useState('')

  // Editable form state for active agent
  const [role, setRole] = useState('')
  const [description, setDescription] = useState('')
  const [routeProfile, setRouteProfile] = useState('balanced')
  const [preferredModel, setPreferredModel] = useState('auto')
  const [maxTokens, setMaxTokens] = useState(2048)
  const [temperature, setTemperature] = useState(0.3)
  const [maxRetries, setMaxRetries] = useState(2)
  const [enabled, setEnabled] = useState(true)
  const [toolsEnabled, setToolsEnabled] = useState(true)
  const [maxMemoryItems, setMaxMemoryItems] = useState(6)
  const [readScopes, setReadScopes] = useState<MemoryScope[]>(['global', 'project', 'agent', 'task'])
  const [writeScopes, setWriteScopes] = useState<MemoryScope[]>(['project', 'agent', 'task'])
  const [readOtherAgents, setReadOtherAgents] = useState(false)
  const [systemPrompt, setSystemPrompt] = useState('')

  const loadAll = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [agRes, profRes, modRes] = await Promise.all([
        api.get<{ agents: Agent[] }>('/api/agents'),
        api.get<{ profiles: RoutingProfile[] }>('/api/router/profiles'),
        api.get<{ data: RoutableModel[] }>('/v1/models'),
      ])
      setAgents(agRes.agents)
      setProfiles(profRes.profiles)
      setModels(modRes.data)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los agentes')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  const active = agents.find((a) => a.id === selectedId) ?? agents[0] ?? null

  useEffect(() => {
    if (!active) return
    setRole(active.role)
    setDescription(active.description)
    setRouteProfile(active.route_profile)
    setPreferredModel(active.preferred_model)
    setMaxTokens(active.max_tokens)
    setTemperature(active.temperature)
    setMaxRetries(active.max_retries)
    setEnabled(active.enabled)
    setToolsEnabled(active.tools_enabled !== false)
    setMaxMemoryItems(active.max_memory_items ?? 6)
    setReadScopes(active.memory_scope?.read_scopes ?? ['global', 'project', 'agent', 'task'])
    setWriteScopes(active.memory_scope?.write_scopes ?? ['project', 'agent', 'task'])
    setReadOtherAgents(Boolean(active.memory_scope?.read_other_agents))
    setSystemPrompt(active.system_prompt)
  }, [active])

  function toggleScope(list: MemoryScope[], setList: (next: MemoryScope[]) => void, target: MemoryScope) {
    setList(list.includes(target) ? list.filter((s) => s !== target) : [...list, target])
  }

  async function saveAgent(e: React.FormEvent) {
    e.preventDefault()
    if (!active || saving || isViewer) return
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.patch<{ agent: Agent }>(`/api/agents/${active.id}`, {
        role,
        description,
        route_profile: routeProfile,
        preferred_model: preferredModel,
        max_tokens: maxTokens,
        temperature,
        max_retries: maxRetries,
        enabled,
        tools_enabled: toolsEnabled,
        max_memory_items: maxMemoryItems,
        memory_scope: {
          read_scopes: readScopes.length ? readScopes : ['project', 'agent', 'task'],
          write_scopes: writeScopes,
          read_other_agents: readOtherAgents,
        },
        system_prompt: systemPrompt,
      })
      setAgents((prev) => prev.map((a) => (a.id === active.id ? { ...a, ...res.agent } : a)))
      setNotice(`Agente ${res.agent.name} guardado.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el agente')
    } finally {
      setSaving(false)
    }
  }

  async function resetBuiltin() {
    if (!active || active.source !== 'builtin') return
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.post<{ agent: Agent }>(`/api/agents/${active.id}/reset`)
      setAgents((prev) => prev.map((a) => (a.id === active.id ? { ...a, ...res.agent } : a)))
      setNotice(`Agente ${res.agent.name} restaurado a valores predeterminados.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo restaurar el agente')
    } finally {
      setSaving(false)
    }
  }

  async function createCustom(e: React.FormEvent) {
    e.preventDefault()
    if (!newName.trim() || !newRole.trim() || !newPrompt.trim()) return
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.post<{ agent: Agent }>('/api/agents', {
        name: newName.trim(),
        role: newRole.trim(),
        route_profile: newProfile,
        system_prompt: newPrompt.trim(),
      })
      setAgents((prev) => [...prev, res.agent])
      setSelectedId(res.agent.id)
      setShowCreate(false)
      setNewName('')
      setNewRole('')
      setNewPrompt('')
      setNotice(`Agente personalizado ${res.agent.name} creado.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo crear el agente')
    } finally {
      setSaving(false)
    }
  }

  async function deleteCustom(id: string) {
    setError(null)
    try {
      await api.del(`/api/agents/${id}`)
      const next = agents.filter((a) => a.id !== id)
      setAgents(next)
      if (selectedId === id && next[0]) setSelectedId(next[0].id)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo eliminar el agente')
    }
  }

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner className="size-6 text-muted" />
      </div>
    )
  }

  return (
    <div className="space-y-7 pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-turquoise/25 bg-turquoise/10 px-3 py-1 text-[10px] font-bold uppercase tracking-[.2em] text-turquoise">Fuerza laboral digital · IA</div>
          <h1 className="text-3xl font-black tracking-tight text-ink md:text-4xl">Agentes <span className="brand-text">especialistas</span></h1>
          <p className="text-sm text-muted">
            Cada agente usa el router inteligente y las claves de tu bóveda. Al cargar claves reales en el VPS operarán sin cambios.
          </p>
        </div>
        {!isViewer && (
          <Button size="sm" variant={showCreate ? 'outline' : 'primary'} onClick={() => setShowCreate((s) => !s)}>
            {showCreate ? 'Cancelar' : 'Nuevo agente personalizado'}
          </Button>
        )}
      </div>

      {isViewer && (
        <div className="rounded-lg border border-line bg-raised/40 px-4 py-2.5 text-xs text-muted">
          Tu rol actual es <span className="font-mono font-medium text-ink">viewer</span> (solo lectura). Podés inspeccionar los especialistas, pero no modificar su configuración.
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-bad/40 bg-bad/10 px-4 py-2.5 text-sm text-bad">{error}</div>
      )}
      {notice && (
        <div className="rounded-lg border border-ok/40 bg-ok/10 px-4 py-2.5 text-sm text-ok">{notice}</div>
      )}

      {showCreate && (
        <Card>
          <form onSubmit={createCustom} className="space-y-4">
            <h2 className="text-sm font-semibold text-ink">Crear agente personalizado</h2>
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Nombre">
                <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Ej.: Copywriter" required />
              </Field>
              <Field label="Rol">
                <Input value={newRole} onChange={(e) => setNewRole(e.target.value)} placeholder="Redacción técnica y documentación" required />
              </Field>
              <Field label="Perfil de enrutamiento">
                <select
                  value={newProfile}
                  onChange={(e) => setNewProfile(e.target.value)}
                  className="h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink focus:border-accent focus:outline-none"
                >
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
              </Field>
            </div>
            <Field label="Prompt de sistema">
              <textarea
                rows={4}
                value={newPrompt}
                onChange={(e) => setNewPrompt(e.target.value)}
                required
                placeholder="Definí responsabilidades, tono y formato de salida esperado..."
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
              />
            </Field>
            <div className="flex justify-end">
              <Button type="submit" loading={saving}>Crear agente</Button>
            </div>
          </form>
        </Card>
      )}

      <div className="grid min-w-0 gap-5 2xl:grid-cols-[360px_minmax(0,1fr)]">
        <div className="space-y-3 rounded-2xl border border-line/80 bg-surface/60 p-3 shadow-[0_22px_65px_-48px_rgba(49,92,245,.5)]">
          <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-1"><p className="text-[10px] font-bold uppercase tracking-[.18em] text-muted">Directorio de agentes</p><span className="rounded-full border border-turquoise/25 bg-turquoise/10 px-2 py-1 text-[10px] font-bold text-turquoise">{agents.length} registrados</span></div>
          {agents.map((a) => {
            const isSelected = active?.id === a.id
            return (
              <button
                key={a.id}
                type="button"
                onClick={() => { setSelectedId(a.id); setNotice(null) }}
                className={cx(
                  'w-full rounded-xl border p-3.5 text-left transition-all duration-200',
                  isSelected
                    ? 'border-blue/50 bg-gradient-to-r from-blue/15 to-turquoise/[0.06] shadow-[0_10px_30px_-18px_rgba(49,92,245,.65)]'
                    : 'border-line/80 bg-surface/65 hover:border-blue/30 hover:bg-raised/60',
                )}
              >
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 break-words font-medium text-ink">{a.name}</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={a.enabled ? 'ok' : 'neutral'}>{a.enabled ? 'activo' : 'pausado'}</Badge>
                    <Badge tone="info">{a.route_profile}</Badge>
                  </div>
                </div>
                <p className="mt-1 line-clamp-2 text-xs text-muted">{a.role}</p>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted">
                  <span className="font-mono">{a.preferred_model}</span>
                  <span>{a.runs_count} pasos ({a.success_count} ok)</span>
                </div>
              </button>
            )
          })}
        </div>

        {active && (
          <Card>
            <form onSubmit={saveAgent} className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-semibold text-ink">{active.name}</h2>
                    <Badge tone={active.source === 'builtin' ? 'info' : 'neutral'}>
                      {active.source === 'builtin' ? 'integrado' : 'personalizado'}
                    </Badge>
                    {active.customized && active.source === 'builtin' && (
                      <Badge tone="warn">editado</Badge>
                    )}
                  </div>
                  <p className="mt-0.5 font-mono text-xs text-muted">id: {active.id}</p>
                </div>
                {!isViewer && (
                  <div className="flex items-center gap-2">
                    {active.source === 'builtin' && active.customized && (
                      <Button type="button" size="sm" variant="outline" onClick={() => void resetBuiltin()}>
                        Restaurar predeterminado
                      </Button>
                    )}
                    {active.source === 'custom' && (
                      <Button type="button" size="sm" variant="danger" onClick={() => void deleteCustom(active.id)}>
                        Eliminar
                      </Button>
                    )}
                  </div>
                )}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Rol">
                  <Input value={role} onChange={(e) => setRole(e.target.value)} required />
                </Field>
                <Field label="Perfil del router">
                  <select
                    value={routeProfile}
                    onChange={(e) => setRouteProfile(e.target.value)}
                    className="h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink focus:border-accent focus:outline-none"
                  >
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>{p.label} ({p.id})</option>
                    ))}
                  </select>
                </Field>
              </div>

              <div className="grid gap-4 sm:grid-cols-4">
                <Field label="Modelo preferido">
                  <select
                    value={preferredModel}
                    onChange={(e) => setPreferredModel(e.target.value)}
                    className="h-10 w-full rounded-lg border border-line bg-surface px-2.5 text-sm text-ink focus:border-accent focus:outline-none"
                  >
                    <option value="auto">auto (según perfil)</option>
                    {models.filter((m) => m.id !== 'auto').map((m) => (
                      <option key={`${m.owned_by}/${m.id}`} value={m.id}>
                        {m.owned_by}: {m.id}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Max tokens">
                  <Input
                    type="number"
                    min={128}
                    max={32768}
                    value={maxTokens}
                    onChange={(e) => setMaxTokens(Number(e.target.value))}
                  />
                </Field>
                <Field label="Temperatura">
                  <Input
                    type="number"
                    step="0.05"
                    min={0}
                    max={1.5}
                    value={temperature}
                    onChange={(e) => setTemperature(Number(e.target.value))}
                  />
                </Field>
                <Field label="Reintentos máx.">
                  <Input
                    type="number"
                    min={0}
                    max={5}
                    value={maxRetries}
                    onChange={(e) => setMaxRetries(Number(e.target.value))}
                  />
                </Field>
              </div>

              <Field label="Descripción operativa">
                <Input value={description} onChange={(e) => setDescription(e.target.value)} />
              </Field>

              <Field label="Prompt de sistema">
                <textarea
                  rows={6}
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                  className="scrollbar-thin w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-xs leading-relaxed text-ink focus:border-accent focus:outline-none"
                  required
                />
              </Field>

              <div className="rounded-lg border border-line bg-raised/30 px-3 py-2 text-xs text-muted">
                <span className="font-medium text-ink">Herramientas autorizadas: </span>
                {active.allowed_tools && active.allowed_tools.length > 0 ? (
                  <span className="font-mono">{active.allowed_tools.join(', ')}</span>
                ) : (
                  <span>Ninguna herramienta autorizada (acceso bloqueado).</span>
                )}
              </div>

              <div className="space-y-3 rounded-lg border border-line bg-raised/20 p-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="font-medium text-ink">Política de memoria del agente</span>
                  <label className="flex items-center gap-2 text-muted">
                    <span>Máx. memorias inyectadas:</span>
                    <input
                      type="number"
                      min={0}
                      max={20}
                      value={maxMemoryItems}
                      disabled={isViewer}
                      onChange={(e) => setMaxMemoryItems(Number(e.target.value))}
                      className="h-8 w-16 rounded-md border border-line bg-surface px-2 text-center font-mono text-xs text-ink tabular-nums"
                    />
                  </label>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <p className="mb-1.5 text-muted">Scopes de lectura</p>
                    <div className="flex flex-wrap gap-3">
                      {ALL_MEMORY_SCOPES.map((s) => (
                        <label key={`r-${s}`} className="flex items-center gap-1.5 text-ink">
                          <input
                            type="checkbox"
                            disabled={isViewer}
                            checked={readScopes.includes(s)}
                            onChange={() => toggleScope(readScopes, setReadScopes, s)}
                            className="size-3.5 rounded border-line"
                          />
                          <span className="font-mono">{s}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                  <div>
                    <p className="mb-1.5 text-muted">Scopes de escritura</p>
                    <div className="flex flex-wrap gap-3">
                      {ALL_MEMORY_SCOPES.map((s) => (
                        <label key={`w-${s}`} className="flex items-center gap-1.5 text-ink">
                          <input
                            type="checkbox"
                            disabled={isViewer}
                            checked={writeScopes.includes(s)}
                            onChange={() => toggleScope(writeScopes, setWriteScopes, s)}
                            className="size-3.5 rounded border-line"
                          />
                          <span className="font-mono">{s}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
                <label className="flex items-center gap-2 text-muted">
                  <input
                    type="checkbox"
                    disabled={isViewer}
                    checked={readOtherAgents}
                    onChange={(e) => setReadOtherAgents(e.target.checked)}
                    className="size-3.5 rounded border-line"
                  />
                  Permitir leer memorias privadas (scope <span className="font-mono">agent</span>) de otros especialistas
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="checkbox"
                      checked={enabled}
                      disabled={isViewer || active.id === 'coordinator'}
                      onChange={(e) => setEnabled(e.target.checked)}
                      className="size-4 rounded border-line"
                    />
                    Agente habilitado para delegación
                  </label>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="checkbox"
                      checked={toolsEnabled}
                      disabled={isViewer}
                      onChange={(e) => setToolsEnabled(e.target.checked)}
                      className="size-4 rounded border-line"
                    />
                    Permitir uso de herramientas
                  </label>
                </div>
                {!isViewer && <Button type="submit" loading={saving}>Guardar configuración</Button>}
              </div>
            </form>
          </Card>
        )}
      </div>
    </div>
  )
}
