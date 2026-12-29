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
    <main className="relative isolate flex min-h-screen items-center justify-center overflow-hidden px-4 py-10">
      <div className="pointer-events-none absolute -left-40 top-0 -z-10 size-[32rem] rounded-full bg-blue/10 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-48 right-0 -z-10 size-[34rem] rounded-full bg-violet/10 blur-3xl" />

      <div className="grid w-full max-w-5xl overflow-hidden rounded-[30px] border border-line bg-surface/80 shadow-[0_32px_100px_-45px_rgba(0,0,0,0.6)] backdrop-blur-xl lg:grid-cols-[1.05fr_0.95fr]">
        <section className="relative isolate hidden min-h-[620px] flex-col justify-between overflow-hidden bg-[#0d1730] p-10 text-white lg:flex">
          <div className="pointer-events-none absolute -right-32 -top-24 -z-10 size-96 rounded-full bg-blue/35 blur-3xl" />
          <div className="pointer-events-none absolute -bottom-28 -left-20 -z-10 size-80 rounded-full bg-violet/25 blur-3xl" />
          <div>
            <div className="flex items-center gap-3">
              <div className="brand-gradient flex size-11 items-center justify-center rounded-2xl text-xl font-black text-white shadow-lg shadow-blue/30">N</div>
              <div>
                <p className="text-lg font-extrabold tracking-tight">NEXORA</p>
                <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-blue-100/60">The intelligence behind MarketAI</p>
              </div>
            </div>
            <div className="mt-24 max-w-md">
              <p className="text-[10px] font-bold uppercase tracking-[0.22em] text-[#25c9b4]">Plataforma operativa inteligente</p>
              <h1 className="mt-4 text-4xl font-bold leading-[1.12] tracking-tight xl:text-5xl">
                La inteligencia que mueve <span className="brand-text">toda la operación.</span>
              </h1>
              <p className="mt-5 text-sm leading-7 text-blue-100/70">
                Dirección, departamentos y agentes especializados trabajando desde un mismo centro de operaciones.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            {[
              ['01', 'Dirección', 'Visión ejecutiva'],
              ['02', 'Equipos', 'Trabajo coordinado'],
              ['03', 'Inteligencia', 'Agentes especializados'],
            ].map(([number, title, description]) => (
              <div key={number} className="rounded-2xl border border-white/10 bg-white/[0.06] p-3 backdrop-blur">
                <p className="text-[10px] font-bold tracking-widest text-[#25c9b4]">{number}</p>
                <p className="mt-2 text-xs font-semibold text-white">{title}</p>
                <p className="mt-1 text-[10px] leading-4 text-blue-100/55">{description}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="flex min-w-0 items-center justify-center p-6 sm:p-10 lg:p-12">
          <div className="w-full max-w-sm">
            <div className="mb-9 flex items-center gap-3 lg:hidden">
              <div className="brand-gradient flex size-10 items-center justify-center rounded-xl text-lg font-black text-white">N</div>
              <div>
                <p className="font-extrabold tracking-tight text-ink">NEXORA</p>
                <p className="text-[9px] font-bold uppercase tracking-[0.16em] text-muted">The intelligence behind MarketAI</p>
              </div>
            </div>

            <div className="mb-8">
              <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-turquoise/20 bg-turquoise/5 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-ok">
                <span className="size-1.5 rounded-full bg-turquoise" />
                Acceso seguro
              </div>
              <h2 className="text-3xl font-bold tracking-tight text-ink">
                {mode === 'login' ? 'Bienvenido de nuevo' : 'Crear cuenta'}
              </h2>
              <p className="mt-2 text-sm leading-6 text-muted">
                {mode === 'login'
                  ? 'Ingresá para continuar en tu centro de operaciones.'
                  : 'Configurá tu acceso a la plataforma NEXORA.'}
              </p>
            </div>

            <form onSubmit={onSubmit} className="space-y-5">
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
                    placeholder="Ingresá tu contraseña"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="pr-12"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((s) => !s)}
                    aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-2 text-muted transition-colors hover:bg-raised hover:text-ink"
                  >
                    <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
                      {showPassword
                        ? <><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8" /><path d="M9.8 5.2A10.8 10.8 0 0 1 12 5c6 0 10 7 10 7a16 16 0 0 1-3.1 3.8M6.2 6.2C3.5 8 2 12 2 12s4 7 10 7c1.2 0 2.3-.3 3.3-.8" /></>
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
                <p className="rounded-xl border border-warn/30 bg-warn/10 px-3 py-2.5 text-xs text-ink">
                  El registro está deshabilitado en esta instancia (modo: {authConfig.registration_mode}).
                </p>
              )}

              {error && <p role="alert" className="rounded-xl border border-bad/30 bg-bad/10 px-3 py-2.5 text-sm text-bad">{error}</p>}

              <Button
                type="submit"
                loading={busy}
                disabled={mode === 'register' && Boolean(authConfig && !authConfig.can_register)}
                className="h-12 w-full bg-gradient-to-r from-blue to-[#18b6a4] text-sm text-white shadow-lg shadow-blue/20 hover:brightness-110"
              >
                {mode === 'login' ? 'Ingresar a NEXORA' : 'Crear cuenta'}
              </Button>
            </form>

            {(mode === 'register' || !authConfig || authConfig.can_register) && (
              <div className="mt-6 border-t border-line pt-5 text-center text-sm">
                <button
                  onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(null) }}
                  className="font-medium text-muted transition-colors hover:text-blue"
                >
                  {mode === 'login' ? '¿No tenés cuenta? Crear una' : '¿Ya tenés cuenta? Iniciar sesión'}
                </button>
              </div>
            )}

            <p className="mt-8 text-center text-[11px] leading-5 text-muted">
              Acceso protegido a la plataforma interna de operaciones de MarketAI.
            </p>
          </div>
        </section>
      </div>
    </main>
  )
}
