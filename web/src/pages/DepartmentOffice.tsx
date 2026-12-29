import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, ApiError, type ChatMessage, type DepartmentOffice as DepartmentOfficeData } from '../lib/api'
import { useAuth } from '../lib/auth'
import { Button, Card, Spinner } from '../components/ui'

type DirectorTurn = { conversation_id: string; message: ChatMessage }

export function DepartmentOffice() {
  const { departmentId = '' } = useParams()
  const { user } = useAuth()
  const [office, setOffice] = useState<DepartmentOfficeData | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    api.get<DepartmentOfficeData>(`/api/organization/departments/${departmentId}/office`)
      .then((result) => {
        if (!active) return
        setOffice(result)
        setMessages(result.messages.map((message) => ({ id: message.id, role: message.role, content: message.content, created_at: message.created_at })))
      })
      .catch((err) => {
        if (active) setError(err instanceof ApiError ? err.message : 'No se pudo abrir la oficina departamental')
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [departmentId])

  async function send(event: React.FormEvent) {
    event.preventDefault()
    const message = draft.trim()
    if (!message || busy || !office) return
    setDraft('')
    setError(null)
    setMessages((current) => [...current, { role: 'user', content: message }])
    setBusy(true)
    try {
      const result = await api.post<DirectorTurn>(`/api/organization/departments/${departmentId}/chat`, { message })
      setOffice((current) => current ? { ...current, conversation_id: result.conversation_id } : current)
      setMessages((current) => [...current, result.message])
    } catch (err) {
      setDraft(message)
      setMessages((current) => current.filter((item, index) => !(index === current.length - 1 && item.role === 'user' && item.content === message)))
      setError(err instanceof ApiError ? err.message : 'No se pudo contactar al director departamental')
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <div className="flex justify-center py-16"><Spinner className="size-6 text-muted" /></div>
  if (!office) {
    return <div className="mx-auto max-w-3xl space-y-4">
      <Link to="/organization" className="text-xs text-accent hover:underline">← Volver a Organización</Link>
      <Card><p className="text-sm text-bad">{error || 'No se encontró una dirección departamental activa.'}</p></Card>
    </div>
  }

  const isViewer = user?.role === 'viewer'
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link to="/organization" className="text-xs text-accent hover:underline">← Organización</Link>
          <h1 className="mt-2 text-xl font-semibold tracking-tight text-ink">{office.department.name}</h1>
          <p className="mt-1 text-sm text-muted">Oficina de {office.director.assignment_title} · {office.director.agent_name}</p>
        </div>
        <span className="rounded-full border border-ok/30 bg-ok/10 px-3 py-1 text-xs font-medium text-ok">Director activo</span>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <Card className="flex min-h-[560px] flex-col">
          <div className="border-b border-line pb-3">
            <h2 className="text-sm font-semibold text-ink">Chat operativo departamental</h2>
            <p className="mt-1 text-xs text-muted">Conversación persistente con el director y limitada a las responsabilidades de esta área.</p>
          </div>
          <div className="flex-1 space-y-3 overflow-y-auto py-4">
            {messages.length === 0 && (
              <div className="rounded-xl border border-dashed border-line bg-raised/30 p-5">
                <p className="text-sm font-medium text-ink">Oficina lista para trabajar</p>
                <p className="mt-1 text-xs leading-5 text-muted">Podés plantearle objetivos, problemas, prioridades o pedirle análisis y recomendaciones para su departamento.</p>
              </div>
            )}
            {messages.map((message, index) => (
              <div key={message.id ?? `${message.role}-${index}`} className={`max-w-[92%] rounded-xl px-4 py-3 text-sm leading-6 ${message.role === 'user' ? 'ml-auto bg-accent/10 text-ink' : 'mr-auto border border-line bg-raised/50 text-ink'}`}>
                <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">{message.role === 'user' ? 'Dirección' : office.director.assignment_title}</p>
                <p className="whitespace-pre-wrap">{message.content}</p>
              </div>
            ))}
            {busy && <div className="mr-auto rounded-xl border border-line bg-raised/50 px-4 py-3 text-xs text-muted">El director está analizando tu solicitud…</div>}
          </div>
          {error && <p className="mb-3 rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">{error}</p>}
          {isViewer ? (
            <p className="border-t border-line pt-3 text-xs text-muted">Tu rol es viewer: podés consultar la conversación, pero no enviar mensajes.</p>
          ) : (
            <form onSubmit={send} className="border-t border-line pt-3">
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={`Escribile a ${office.director.assignment_title}…`}
                rows={3}
                maxLength={12000}
                className="w-full resize-y rounded-lg border border-line bg-surface px-3 py-2.5 text-sm text-ink outline-none placeholder:text-muted focus:border-accent"
              />
              <div className="mt-2 flex items-center justify-between gap-3">
                <span className="text-[10px] text-muted">El chat no ejecuta ni aprueba acciones.</span>
                <Button type="submit" loading={busy} disabled={!draft.trim()}>Enviar mensaje</Button>
              </div>
            </form>
          )}
        </Card>

        <div className="space-y-4">
          <Card className="space-y-3">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">Misión</p>
              <p className="mt-1 text-sm leading-5 text-ink">{office.director.mission}</p>
            </div>
            <div className="border-t border-line pt-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">Responsabilidades</p>
              <ul className="mt-2 space-y-2">
                {office.director.responsibilities.map((item, index) => <li key={index} className="text-xs leading-5 text-muted">• {item}</li>)}
              </ul>
            </div>
          </Card>
          <Card className="space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-ink">Equipo asignado</h2>
              <span className="text-[10px] text-muted">{office.team.length} especialistas</span>
            </div>
            {office.team.length === 0 ? <p className="text-xs text-muted">Todavía no hay especialistas habilitados asignados.</p> : office.team.map((member) => (
              <div key={member.id} className="border-t border-line pt-2">
                <p className="text-xs font-medium text-ink">{member.assignment_title}</p>
                <p className="text-[10px] text-muted">{member.agent_name} · {member.agent_role}</p>
              </div>
            ))}
          </Card>
          <p className="px-1 text-[10px] leading-4 text-muted">El director solo recibe el contexto y el equipo de su propio departamento. Las propuestas de trabajo y su ejecución tendrán un circuito de autorización independiente.</p>
        </div>
      </div>
    </div>
  )
}
