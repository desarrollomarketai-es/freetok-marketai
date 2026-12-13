import { useRef, useState } from 'react'
import { api } from '../lib/api'
import { Badge, Button, Card } from './ui'

type Match = { provider_id: string; provider_name: string; hint: string; label: string | null; preview: string }
type Unmatched = { hint: string; preview: string }
type Preview = { dry_run: boolean; matched: Match[]; unmatched: Unmatched[]; written?: number }

/**
 * Importa un backup JSON con las claves que ya tenías en otra herramienta.
 * Nunca se escribe sin pasar por la vista previa, y el texto pegado se borra de
 * la pantalla en cuanto las claves quedaron cifradas en la bóveda.
 */
export function ImportBackup({ onImported }: { onImported: () => Promise<void> }) {
  const [raw, setRaw] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  function reset() {
    setPreview(null)
    setError(null)
    setNotice(null)
  }

  async function analyze() {
    setBusy(true)
    reset()
    try {
      setPreview(await api.post<Preview>('/api/providers/import', { raw }))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo leer el backup')
    } finally {
      setBusy(false)
    }
  }

  async function apply() {
    setBusy(true)
    reset()
    try {
      const r = await api.post<Preview>('/api/providers/import', { raw, apply: true })
      setRaw('')
      setNotice(`Se guardaron ${r.written} ${r.written === 1 ? 'clave' : 'claves'} cifradas.${r.unmatched.length ? ` Quedaron ${r.unmatched.length} sin reconocer.` : ''}`)
      await onImported()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'La importación falló')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="space-y-3">
      <div>
        <p className="text-sm font-semibold text-ink">Importar un backup de claves</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted">
          Pegá el JSON que exportaste de otra herramienta. Acepta mapas <code className="text-ink">{'{"groq": "gsk_…"}'}</code>,
          listas de cuentas y objetos anidados. Primero muestra qué reconoce; nada se guarda hasta que lo confirmes.
        </p>
      </div>

      <textarea
        value={raw}
        onChange={(e) => { setRaw(e.target.value); reset() }}
        spellCheck={false}
        aria-label="Contenido del backup JSON"
        placeholder='{ "groq": "gsk_…", "openrouter": "sk-or-…" }'
        className="h-32 w-full resize-y rounded-lg border border-line bg-canvas p-3 font-mono text-xs text-ink placeholder:text-muted focus:border-accent focus:outline-none"
      />

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json,.txt"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (!file) return
            void file.text().then((text) => { setRaw(text); reset() })
            e.target.value = ''
          }}
        />
        <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>Cargar archivo</Button>
        <Button size="sm" loading={busy} disabled={!raw.trim()} onClick={() => void analyze()}>Ver qué reconoce</Button>
        {preview && preview.matched.length > 0 && (
          <Button size="sm" loading={busy} onClick={() => void apply()}>
            Importar {preview.matched.length} {preview.matched.length === 1 ? 'clave' : 'claves'}
          </Button>
        )}
      </div>

      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {notice && <p className="text-sm text-ok">{notice}</p>}

      {preview && (
        <div className="space-y-3 border-t border-line pt-3">
          {preview.matched.length === 0 ? (
            <p className="text-sm text-muted">No reconocí ningún proveedor de este JSON.</p>
          ) : (
            <ul className="space-y-1.5">
              {preview.matched.map((m) => (
                <li key={m.provider_id} className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge tone="ok">{m.provider_name}</Badge>
                  <span className="font-mono text-xs text-muted">{m.preview}</span>
                  <span className="text-xs text-muted">← {m.hint}</span>
                  {m.label && <span className="text-xs text-muted">· {m.label}</span>}
                </li>
              ))}
            </ul>
          )}
          {preview.unmatched.length > 0 && (
            <div>
              <p className="text-xs font-medium text-warn">Sin reconocer ({preview.unmatched.length})</p>
              <ul className="mt-1 space-y-1">
                {preview.unmatched.map((u, i) => (
                  <li key={`${u.hint}-${i}`} className="flex items-center gap-2 text-xs text-muted">
                    <span className="font-mono">{u.preview}</span>
                    <span>← {u.hint}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-1.5 text-xs text-muted">
                Esas claves no corresponden a ningún proveedor del catálogo. Cargalas a mano desde las tarjetas de abajo si querés usarlas.
              </p>
            </div>
          )}
        </div>
      )}
    </Card>
  )
}
