import { useEffect, useState, type FormEvent } from 'react'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { Button, Field, Input } from '../components/ui'

type AuthConfig = {
  registration_mode: 'open' | 'first_user' | 'invite' | 'closed'
  can_register: boolean
  invite_required: boolean
}

export function Login() {
  const { login, register } = useAuth()
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [inviteCode, setInviteCode] = useState('')
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null)
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api.get<AuthConfig>('/api/auth/config')
      .then(setAuthConfig)
      .catch(() => null)
  }, [])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      if (mode === 'login') await login(email, password)
      else await register(email, password, inviteCode.trim() || undefined)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo completar la acción')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center gap-2 px-1">
          <span className="size-2 rounded-full bg-ok" />
          <span className="text-sm font-semibold tracking-tight">FreeTok</span>
        </div>
        <div className="rounded-2xl border border-line bg-surface p-7">
          <h1 className="text-2xl font-semibold tracking-tight">
            {mode === 'login' ? 'Iniciar sesión' : 'Crear cuenta'}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            Inicia sesión para gestionar tus claves, el enrutamiento y las analíticas.
          </p>

          <form onSubmit={onSubmit} className="mt-6 space-y-4">
            <Field label="Correo electrónico">
              <Input
                type="email"
                autoComplete="email"
                required
                placeholder="tu@ejemplo.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </Field>

            <Field label="Contraseña" hint={mode === 'register' ? 'Mínimo 8 caracteres.' : undefined}>
              <div className="relative">
                <Input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  required
                  minLength={mode === 'register' ? 8 : undefined}
                  placeholder="tu contraseña"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((s) => !s)}
                  aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-muted transition-colors hover:text-ink"
                >
                  <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                    {showPassword
                      ? <path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.4 5.2A9 9 0 0 1 12 5c6 0-9 10-3.5 14.8" />
                      : <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>}
                  </svg>
                </button>
              </div>
            </Field>

            {mode === 'register' && authConfig?.invite_required && (
              <Field label="Código de invitación">
                <Input
                  type="text"
                  required
                  placeholder="Ingresá el código de invitación"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                />
              </Field>
            )}

            {mode === 'register' && authConfig && !authConfig.can_register && (
              <p className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-ink">
                El registro está deshabilitado en esta instancia (modo: {authConfig.registration_mode}).
              </p>
            )}

            {error && (
              <p className="rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-sm text-bad">{error}</p>
            )}

            <Button
              type="submit"
              loading={busy}
              disabled={mode === 'register' && Boolean(authConfig && !authConfig.can_register)}
              className="w-full"
            >
              {mode === 'login' ? 'Iniciar sesión' : 'Crear cuenta'}
            </Button>
          </form>

          {(mode === 'register' || !authConfig || authConfig.can_register) && (
            <div className="mt-5 text-center text-sm">
              <button
                onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(null) }}
                className="text-muted transition-colors hover:text-ink"
              >
                {mode === 'login' ? '¿No tenés cuenta? Creala' : '¿Ya tenés cuenta? Inicia sesión'}
              </button>
            </div>
          )}
        </div>

        <p className="mt-6 px-1 text-center text-xs leading-relaxed text-muted">
          Las claves de proveedor se guardan cifradas AES-256-GCM en SQLite.
          Esta instancia es local: no hay telemetría ni servicio externo.
        </p>
      </div>
    </div>
  )
}
