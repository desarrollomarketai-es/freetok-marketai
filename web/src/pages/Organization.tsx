import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, ApiError, type Agent, type OrganizationStructure } from '../lib/api'
import { useAuth } from '../lib/auth'
import { Badge, Button, Card, Field, Input, Spinner } from '../components/ui'

function slugify(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64)
}

export function Organization() {
  const { user } = useAuth()
  const isViewer = user?.role === 'viewer'
  const [structure, setStructure] = useState<OrganizationStructure | null>(null)
  const [agents, setAgents] = useState<Agent[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [departmentName, setDepartmentName] = useState('')
  const [departmentDescription, setDepartmentDescription] = useState('')
  const [parentDepartmentId, setParentDepartmentId] = useState('')
  const [assignmentDepartmentId, setAssignmentDepartmentId] = useState('')
  const [assignmentAgentId, setAssignmentAgentId] = useState('')
  const [assignmentTitle, setAssignmentTitle] = useState('')
  const [reportsToId, setReportsToId] = useState('')
  const [assignmentIsHead, setAssignmentIsHead] = useState(false)
  const [profileDrafts, setProfileDrafts] = useState<Record<string, { mission: string; instructions: string; responsibilities: string }>>({})

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [org, agentResult] = await Promise.all([
        api.get<OrganizationStructure>('/api/organization/structure'),
        api.get<{ agents: Agent[] }>('/api/agents'),
      ])
      setStructure(org)
      setAgents(agentResult.agents.filter((agent) => agent.source === 'builtin' && agent.enabled))
      setAssignmentDepartmentId((current) => current || org.departments[0]?.id || '')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo cargar el organigrama')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  async function initialize() {
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const result = await api.post<OrganizationStructure>('/api/organization/initialize')
      setStructure(result)
      setNotice('Estructura inicial creada. Podés ajustar departamentos y asignaciones.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo inicializar la organización')
    } finally {
      setSaving(false)
    }
  }

  async function createDepartment(event: React.FormEvent) {
    event.preventDefault()
    if (!departmentName.trim()) return
    const code = slugify(departmentName)
    if (code.length < 2) {
      setError('El nombre debe generar un código de al menos dos caracteres. Agregá alguna letra o número más.')
      setNotice(null)
      return
    }
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const result = await api.post<OrganizationStructure>('/api/organization/departments', {
        name: departmentName.trim(),
        code,
        description: departmentDescription.trim(),
        parent_department_id: parentDepartmentId || null,
      })
      setStructure(result)
      setDepartmentName('')
      setDepartmentDescription('')
      setNotice('Departamento creado.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo crear el departamento')
    } finally {
      setSaving(false)
    }
  }

  async function createAssignment(event: React.FormEvent) {
    event.preventDefault()
    if (!assignmentDepartmentId || !assignmentAgentId || !assignmentTitle.trim()) return
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const result = await api.post<OrganizationStructure>('/api/organization/assignments', {
        department_id: assignmentDepartmentId,
        agent_id: assignmentAgentId,
        assignment_title: assignmentTitle.trim(),
        reports_to_assignment_id: reportsToId || null,
        is_department_head: assignmentIsHead,
      })
      setStructure(result)
      setAssignmentTitle('')
      setAssignmentAgentId('')
      setReportsToId('')
      setAssignmentIsHead(false)
      setNotice('Agente asignado al departamento.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo asignar el agente')
    } finally {
      setSaving(false)
    }
  }

  async function saveDirectorProfile(event: React.FormEvent, assignment: OrganizationStructure['departments'][number]['assignments'][number]) {
    event.preventDefault()
    const draft = profileDrafts[assignment.id] ?? {
      mission: assignment.mission ?? '',
      instructions: assignment.instructions ?? '',
      responsibilities: (assignment.responsibilities ?? []).join('\n'),
    }
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const result = await api.patch<OrganizationStructure>(`/api/organization/assignments/${assignment.id}/director-profile`, {
        mission: draft.mission,
        instructions: draft.instructions,
        responsibilities: draft.responsibilities.split('\n').map((item) => item.trim()).filter(Boolean),
        delegation_policy: assignment.delegation_policy,
      })
      setStructure(result)
      setProfileDrafts((current) => {
        const next = { ...current }
        delete next[assignment.id]
        return next
      })
      setNotice(`Perfil de dirección actualizado: ${assignment.assignment_title}.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el perfil del director')
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return <div className="flex justify-center py-16"><Spinner className="size-6 text-muted" /></div>
  }

  const departments = structure?.departments ?? []
  const assignments = departments.flatMap((department) => department.assignments)
  const generalDirectorAssignment = assignments.find((assignment) =>
    assignment.agent_id === 'general_director_operativo' && assignment.enabled
  )
  const selectedDepartment = departments.find((department) => department.id === assignmentDepartmentId)
  const hasLocalHead = Boolean(selectedDepartment?.assignments.some((assignment) =>
    assignment.is_department_head && assignment.enabled
  ))
  const localManagerOptions = assignments.filter((assignment) =>
    assignment.enabled && assignment.department_id === assignmentDepartmentId
  )
  const assignmentOptions = assignmentIsHead
    ? (generalDirectorAssignment ? [generalDirectorAssignment] : [])
    : [
        ...localManagerOptions,
        ...(!hasLocalHead && generalDirectorAssignment &&
          generalDirectorAssignment.department_id !== assignmentDepartmentId
          ? [generalDirectorAssignment]
          : []),
      ]

  return (
    <div className="relative space-y-7 pb-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-turquoise/25 bg-turquoise/10 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.2em] text-turquoise"><span className="size-1.5 rounded-full bg-turquoise shadow-[0_0_12px_2px_rgba(37,201,180,.55)]" /> Arquitectura corporativa</div>
          <h1 className="text-3xl font-black tracking-tight text-ink md:text-4xl">Organización <span className="brand-text">& departamentos</span></h1>
          <p className="mt-1 text-sm text-muted">
            {structure?.organization?.name ?? 'Organización'} · Centro de arquitectura empresarial: estructura, liderazgo, especialidades y líneas de responsabilidad.
          </p>
        </div>
      </div>

      {error && <div className="rounded-lg border border-bad/40 bg-bad/10 px-4 py-2.5 text-sm text-bad">{error}</div>}
      {notice && <div className="rounded-lg border border-ok/40 bg-ok/10 px-4 py-2.5 text-sm text-ok">{notice}</div>}
      {isViewer && <div className="rounded-lg border border-line bg-raised/40 px-4 py-2.5 text-xs text-muted">Tu rol es viewer: podés consultar el organigrama, pero no modificarlo.</div>}

      {departments.length === 0 ? (
        <Card>
          <div className="py-8 text-center">
            <h2 className="text-base font-semibold text-ink">Todavía no hay un organigrama</h2>
            <p className="mx-auto mt-2 max-w-lg text-sm text-muted">
              La organización aún no tiene departamentos. La estructura inicial crea Dirección General, Tecnología y Producto, Comercial, Marketing y AdFlow, Atención al Cliente, Administración y Finanzas e Investigación e Innovación.
            </p>
            {!isViewer && <div className="mt-5"><Button onClick={initialize} loading={saving}>Inicializar organigrama</Button></div>}
          </div>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
            {departments.map((department) => (
              <Card key={department.id} className="group relative isolate space-y-4 overflow-hidden border-line/80 bg-gradient-to-br from-surface via-surface to-blue/[0.055] p-5 shadow-[0_20px_55px_-38px_rgba(0,0,0,.9)] transition-all duration-300 hover:-translate-y-1 hover:border-blue/40 hover:shadow-[0_24px_65px_-34px_rgba(49,92,245,.28)]">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold tracking-tight text-ink">{department.name}</h2>
                    <p className="mt-1 text-xs text-muted">{department.description || 'Sin descripción'}</p>
                  </div>
                  <Badge tone={department.status === 'active' ? 'ok' : 'neutral'}>{department.status === 'active' ? 'Activo' : 'Inactivo'}</Badge>
                </div>
                <p className="text-[11px] text-muted">
                  {department.parent_name ? `Reporta a: ${department.parent_name}` : 'Área raíz'}
                </p>
                {department.assignments.some((assignment) => assignment.is_department_head && assignment.agent_id !== 'general_director_operativo' && assignment.enabled) && (
                  <Link
                    to={`/departments/${department.id}`}
                    className="inline-flex items-center gap-2 rounded-xl border border-blue/30 bg-blue/10 px-3.5 py-2.5 text-xs font-bold text-blue shadow-[0_0_24px_-12px_rgba(71,114,255,.8)] transition-all hover:border-turquoise/40 hover:bg-turquoise/10 hover:text-turquoise"
                  >
                    Abrir oficina del director <span aria-hidden>→</span>
                  </Link>
                )}
                <div className="space-y-3 border-t border-line/80 pt-4">
                  {department.assignments.length === 0 ? (
                    <p className="text-xs text-muted">Sin agentes asignados.</p>
                  ) : department.assignments.map((assignment) => (
                    <div key={assignment.id} className="flex items-start justify-between gap-3 rounded-xl border border-line/70 bg-raised/35 p-3 transition-colors hover:border-blue/25 hover:bg-raised/60">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-bold text-ink">{assignment.assignment_title}</p>
                        <p className="text-[11px] text-muted">{assignment.agent_name} · {assignment.agent_id}</p>
                        {assignment.reports_to_title && <p className="text-[10px] text-muted">Reporta a: {assignment.reports_to_title}</p>}
                        {assignment.is_department_head && assignment.mission && <p className="mt-1 text-[11px] text-muted">Misión: {assignment.mission}</p>}
                        {assignment.is_department_head && !isViewer && (
                          <details className="mt-2 rounded-lg border border-line bg-raised/30 p-2">
                            <summary className="cursor-pointer text-[11px] font-medium text-accent">Configurar perfil de dirección</summary>
                            <form onSubmit={(event) => saveDirectorProfile(event, assignment)} className="mt-3 space-y-2">
                              <Field label="Misión del departamento">
                                <textarea value={profileDrafts[assignment.id]?.mission ?? assignment.mission ?? ''} onChange={(event) => setProfileDrafts((current) => ({ ...current, [assignment.id]: { mission: event.target.value, instructions: current[assignment.id]?.instructions ?? assignment.instructions ?? '', responsibilities: current[assignment.id]?.responsibilities ?? (assignment.responsibilities ?? []).join('\n') } }))} rows={2} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink" required />
                              </Field>
                              <Field label="Instrucciones y autoridad del director">
                                <textarea value={profileDrafts[assignment.id]?.instructions ?? assignment.instructions ?? ''} onChange={(event) => setProfileDrafts((current) => ({ ...current, [assignment.id]: { mission: current[assignment.id]?.mission ?? assignment.mission ?? '', instructions: event.target.value, responsibilities: current[assignment.id]?.responsibilities ?? (assignment.responsibilities ?? []).join('\n') } }))} rows={5} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink" required />
                              </Field>
                              <Field label="Responsabilidades (una por línea)">
                                <textarea value={profileDrafts[assignment.id]?.responsibilities ?? (assignment.responsibilities ?? []).join('\n')} onChange={(event) => setProfileDrafts((current) => ({ ...current, [assignment.id]: { mission: current[assignment.id]?.mission ?? assignment.mission ?? '', instructions: current[assignment.id]?.instructions ?? assignment.instructions ?? '', responsibilities: event.target.value } }))} rows={3} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink" required />
                              </Field>
                              <div className="flex justify-end"><Button type="submit" loading={saving}>Guardar perfil</Button></div>
                            </form>
                          </details>
                        )}
                      </div>
                      {assignment.is_department_head ? <Badge tone="info">Responsable</Badge> : null}
                    </div>
                  ))}
                </div>
              </Card>
            ))}
          </div>

          {!isViewer && (
            <div className="grid gap-4 xl:grid-cols-2">
              <Card>
                <form onSubmit={createDepartment} className="space-y-3">
                  <h2 className="text-base font-bold text-ink">Crear unidad organizativa</h2>
                  <Field label="Nombre">
                    <Input value={departmentName} onChange={(event) => setDepartmentName(event.target.value)} placeholder="Ej.: Alianzas estratégicas" required />
                  </Field>
                  <Field label="Descripción">
                    <Input value={departmentDescription} onChange={(event) => setDepartmentDescription(event.target.value)} placeholder="Responsabilidades del departamento" />
                  </Field>
                  <Field label="Depende de">
                    <select value={parentDepartmentId} onChange={(event) => setParentDepartmentId(event.target.value)} className="h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink">
                      <option value="">Sin superior (área raíz)</option>
                      {departments.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}
                    </select>
                  </Field>
                  <div className="flex justify-end"><Button type="submit" loading={saving}>Crear departamento</Button></div>
                </form>
              </Card>

              <Card>
                <form onSubmit={createAssignment} className="space-y-3">
                  <h2 className="text-base font-bold text-ink">Incorporar especialista</h2>
                  <Field label="Departamento">
                    <select value={assignmentDepartmentId} onChange={(event) => { setAssignmentDepartmentId(event.target.value); setReportsToId('') }} className="h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink" required>
                      <option value="">Seleccionar departamento</option>
                      {departments.filter((department) => department.status === 'active').map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Agente especialista">
                    <select value={assignmentAgentId} onChange={(event) => setAssignmentAgentId(event.target.value)} className="h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink" required>
                      <option value="">Seleccionar agente</option>
                      {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name} · {agent.id}</option>)}
                    </select>
                  </Field>
                  <Field label="Responsabilidad">
                    <Input value={assignmentTitle} onChange={(event) => setAssignmentTitle(event.target.value)} placeholder="Ej.: Analista de campañas" required />
                  </Field>
                  <label className="flex items-center gap-2 text-xs text-muted">
                    <input type="checkbox" checked={assignmentIsHead} onChange={(event) => setAssignmentIsHead(event.target.checked)} className="size-4 rounded border-line" />
                    Responsable del departamento
                  </label>
                  <Field label="Reporta a">
                    <select value={reportsToId} onChange={(event) => setReportsToId(event.target.value)} className="h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink">
                      <option value="">{assignmentIsHead ? 'Seleccionar Dirección General' : 'Sin responsable asignado'}</option>
                      {assignmentOptions.map((assignment) => <option key={assignment.id} value={assignment.id}>{assignment.assignment_title} · {assignment.agent_name}</option>)}
                    </select>
                    <p className="mt-1 text-[10px] text-muted">{assignmentIsHead ? 'Los responsables departamentales reportan directamente a Dirección General Operativa.' : hasLocalHead ? 'Los especialistas reportan dentro de su propio departamento.' : 'Si el departamento todavía no tiene responsable, puede reportar directamente a Dirección General Operativa.'}</p>
                  </Field>
                  <div className="flex justify-end"><Button type="submit" loading={saving}>Asignar agente</Button></div>
                </form>
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  )
}
