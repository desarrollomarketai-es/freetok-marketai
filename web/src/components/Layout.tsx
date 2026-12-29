import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { useTheme } from '../lib/theme'
import { cx } from './ui'

const NAV = [
  { to: '/', label: 'Resumen ejecutivo', icon: 'chart', end: true },
  { to: '/executive', label: 'Dirección General', icon: 'spark' },
  { to: '/organization', label: 'Organización', icon: 'org' },
  { to: '/projects', label: 'Proyectos y tareas', icon: 'layers' },
  { to: '/agents', label: 'Agentes', icon: 'cpu' },
  { to: '/tools', label: 'Herramientas', icon: 'wrench' },
  { to: '/memory', label: 'Memoria institucional', icon: 'memory' },
  { to: '/models/chat', label: 'Chat de modelos', icon: 'message' },
]

const SYSTEM_NAV = [
  { to: '/providers', label: 'Proveedores y claves', icon: 'key' },
  { to: '/models', label: 'Modelos', icon: 'cube', end: true },
  { to: '/discovery', label: 'Descubrimiento', icon: 'search' },
  { to: '/tokens', label: 'Tokens de API', icon: 'plug' },
  { to: '/analytics', label: 'Analítica', icon: 'grid' },
]

const TITLES: Record<string, string> = {
  '/': 'Resumen ejecutivo',
  '/executive': 'Dirección General',
  '/organization': 'Organización',
  '/projects': 'Proyectos y tareas',
  '/agents': 'Agentes inteligentes',
  '/tools': 'Herramientas internas',
  '/memory': 'Memoria institucional',
  '/models/chat': 'Chat de modelos',
  '/providers': 'Proveedores y claves',
  '/models': 'Modelos disponibles',
  '/discovery': 'Descubrimiento',
  '/tokens': 'Tokens de API',
  '/analytics': 'Analítica',
}

function Icon({ name, className }: { name: string; className?: string }) {
  const paths: Record<string, string> = {
    grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    layers: 'M12 2 2 7l10 5 10-5zM2 12l10 5 10-5M2 17l10 5 10-5',
    cpu: 'M9 3v2M15 3v2M9 19v2M15 19v2M3 9h2M3 15h2M19 9h2M19 15h2M6 6h12v12H6zM9 9h6v6H9z',
    org: 'M3 21h18M5 21V7l7-4 7 4v14M9 21v-5h6v5M9 9h.01M15 9h.01M9 12h.01M15 12h.01',
    memory: 'M4 6a8 3 0 1 0 16 0a8 3 0 1 0-16 0M4 6v6a8 3 0 0 0 16 0V6M4 12v6a8 3 0 0 0 16 0v-6',
    message: 'M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l1.8-4A8.5 8.5 0 1 1 21 11.5z',
    spark: 'm12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3zM19 14l1 2.5 2 1-2 1L19 21l-1-2.5-2-1 2-1 1-2.5z',
    plug: 'M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4',
    cube: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10',
    chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
    search: 'M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16zM21 21l-4.3-4.3',
    key: 'M15 7a4 4 0 1 1-5.2 3.8L3 17.6V21h3.4l1-1v-2h2l1-1v-2l1.4-1.4A4 4 0 0 1 15 7z',
    wrench: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z',
    sun: 'M12 4V2M12 22v-2M4 12H2M22 12h-2M6 6 4.5 4.5M19.5 19.5 18 18M6 18l-1.5 1.5M19.5 4.5 18 6M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z',
    moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
    monitor: 'M3 5h18v11H3zM8 21h8M12 16v5',
    logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
    menu: 'M4 6h16M4 12h16M4 18h16',
    close: 'm6 6 12 12M18 6 6 18',
  }
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={paths[name] ?? paths.grid} /></svg>
}

function ThemeToggle() {
  const { choice, set } = useTheme()
  const order = ['light', 'system', 'dark'] as const
  const icons = { light: 'sun', system: 'monitor', dark: 'moon' } as const
  const labels = { light: 'Claro', system: 'Sistema', dark: 'Oscuro' } as const
  return (
    <button onClick={() => set(order[(order.indexOf(choice) + 1) % 3])}
      title={`Tema: ${labels[choice]} (clic para cambiar)`}
      aria-label={`Cambiar tema. Actual: ${labels[choice]}`}
      className="flex size-10 items-center justify-center rounded-xl border border-line bg-surface/80 text-muted shadow-sm transition-all hover:border-blue/40 hover:text-blue">
      <Icon name={icons[choice]} className="size-4" />
    </button>
  )
}

export function Layout() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    if (!mobileOpen) return
    const previousOverflow = document.body.style.overflow
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false)
    }
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [mobileOpen])

  useEffect(() => {
    setMobileOpen(false)
  }, [location.pathname])

  const title = TITLES[location.pathname] ?? (location.pathname.startsWith('/departments/') ? 'Oficina departamental' : 'NEXORA')

  const navItems = (items: { to: string; label: string; icon: string; end?: boolean }[]) => items.map((item) => (
    <NavLink key={item.to} to={item.to} end={item.end}
      onClick={() => setMobileOpen(false)}
      className={({ isActive }) => cx(
        'group flex min-h-10 items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] font-medium transition-all duration-200',
        isActive
          ? 'border border-blue/30 bg-gradient-to-r from-blue/15 to-turquoise/10 text-ink shadow-[0_0_24px_-12px_rgba(49,92,245,.65)]'
          : 'border border-transparent text-muted hover:bg-raised/80 hover:text-ink',
      )}>
      <Icon name={item.icon} className="size-[17px] shrink-0 opacity-90" />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
    </NavLink>
  ))

  const sidebar = (
    <>
      <div className="relative flex h-[82px] shrink-0 items-center gap-3 overflow-hidden border-b border-line/80 bg-gradient-to-r from-blue/[0.09] via-transparent to-violet/[0.08] px-5">
        <div className="brand-gradient flex size-11 items-center justify-center rounded-2xl text-lg font-black text-white shadow-[0_0_30px_rgba(49,92,245,.35)] ring-1 ring-white/20">N</div>
        <div className="min-w-0">
          <div className="brand-text text-[18px] font-black tracking-[0.04em]">NEXORA</div>
          <div className="text-[9px] font-bold uppercase tracking-[0.2em] text-muted">Intelligence platform</div>
        </div>
        {mobileOpen && (
          <button type="button" onClick={() => setMobileOpen(false)} aria-label="Cerrar navegación"
            className="ml-auto flex size-9 shrink-0 items-center justify-center rounded-xl border border-line bg-surface/80 text-muted transition-colors hover:border-blue/40 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue/70">
            <Icon name="close" className="size-4" />
          </button>
        )}
      </div>
      <div className="scrollbar-thin flex-1 overflow-y-auto px-3 py-5">
        <p className="mb-2 px-3 text-[10px] font-bold uppercase tracking-[0.17em] text-muted/75">Centro operativo</p>
        <nav className="space-y-1">{navItems(NAV)}</nav>
        <p className="mb-2 mt-7 px-3 text-[10px] font-bold uppercase tracking-[0.17em] text-muted/75">Configuración y sistema</p>
        <nav className="space-y-1">{navItems(SYSTEM_NAV)}</nav>
      </div>
      <div className="shrink-0 border-t border-line/80 p-3">
        <div className="mb-2 flex items-center gap-3 rounded-xl bg-raised/70 px-3 py-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-blue/15 text-xs font-bold text-blue">{(user?.email?.[0] ?? 'U').toUpperCase()}</div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-ink">{user?.email ?? 'Usuario'}</p>
            <p className="mt-0.5 text-[10px] capitalize text-muted">{user?.role ?? 'Sesión activa'}</p>
          </div>
          <span className="size-2 rounded-full bg-turquoise shadow-[0_0_10px_2px_rgba(24,182,164,0.3)]" title="Sesión activa" />
        </div>
        <button onClick={async () => { await logout(); navigate('/login') }}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-xs font-semibold text-muted transition-colors hover:bg-bad/10 hover:text-bad">
          <Icon name="logout" className="size-4" /> Cerrar sesión
        </button>
      </div>
    </>
  )

  return (
    <div className="relative flex min-h-screen">
      <aside className="glass-panel sticky top-0 hidden h-screen w-[272px] shrink-0 flex-col border-y-0 border-l-0 lg:flex">
        {sidebar}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button aria-label="Cerrar menú" tabIndex={-1} className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm" onClick={() => setMobileOpen(false)} />
          <aside id="nexora-mobile-navigation" role="dialog" aria-modal="true" aria-label="Navegación principal"
            className="glass-panel relative flex h-full w-[min(86vw,320px)] max-w-full flex-col border-y-0 border-l-0 shadow-2xl">
            {sidebar}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="glass-panel sticky top-0 z-30 flex h-[82px] shrink-0 items-center justify-between border-x-0 border-t-0 px-4 shadow-[0_12px_45px_-35px_rgba(49,92,245,.5)] sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button onClick={() => setMobileOpen(true)} aria-label="Abrir menú" aria-expanded={mobileOpen} aria-controls="nexora-mobile-navigation"
              className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-line bg-surface text-muted transition-colors hover:border-blue/40 hover:text-blue focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue/70 lg:hidden">
              <Icon name="menu" className="size-5" />
            </button>
            <div className="min-w-0">
              <p className="truncate text-sm font-bold tracking-tight text-ink sm:text-base">{title}</p>
              <p className="hidden text-[10px] font-medium tracking-wide text-muted sm:block">NEXORA <span className="mx-1 text-blue">/</span> THE INTELLIGENCE BEHIND MARKETAI</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="hidden items-center gap-2 rounded-full border border-turquoise/20 bg-turquoise/5 px-3 py-1.5 sm:flex">
              <span className="size-1.5 rounded-full bg-turquoise shadow-[0_0_8px_2px_rgba(24,182,164,0.35)]" />
              <span className="text-[10px] font-bold uppercase tracking-wider text-ok">Entorno operativo</span>
            </div>
            <ThemeToggle />
          </div>
        </header>
        <main className="relative min-w-0 flex-1 p-4 sm:p-6 lg:p-8">
          <div className="mx-auto w-full max-w-[1600px]"><Outlet /></div>
        </main>
      </div>
    </div>
  )
}
