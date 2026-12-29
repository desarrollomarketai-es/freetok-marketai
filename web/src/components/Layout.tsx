import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { useTheme } from '../lib/theme'
import { cx } from './ui'

const NAV = [
  { to: '/', label: 'Uso y cuotas', icon: 'chart' },
  { to: '/projects', label: 'Proyectos y tareas', icon: 'layers' },
  { to: '/tools', label: 'Herramientas internas', icon: 'wrench' },
  { to: '/agents', label: 'Agentes', icon: 'cpu' },
  { to: '/organization', label: 'Organización', icon: 'org' },
  { to: '/executive', label: 'Dirección General', icon: 'chat' },
  { to: '/memory', label: 'Memoria', icon: 'memory' },
  { to: '/models/chat', label: 'Chat', icon: 'chat' },
  { to: '/providers', label: 'Proveedores y claves', icon: 'key' },
  { to: '/models', label: 'Modelos', icon: 'cube' },
]

// Páginas de soporte: útiles pero no forman el flujo diario (claves → chat → cuotas).
const SECONDARY = [
  { to: '/discovery', label: 'Descubrimiento', icon: 'search' },
  { to: '/tokens', label: 'Tokens de API', icon: 'plug' },
  { to: '/analytics', label: 'Analítica', icon: 'grid' },
]

function Icon({ name, className }: { name: string; className?: string }) {
  const paths: Record<string, string> = {
    grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    layers: 'M12 2 2 7l10 5 10-5zM2 12l10 5 10-5M2 17l10 5 10-5',
    cpu: 'M9 3v2M15 3v2M9 19v2M15 19v2M3 9h2M3 15h2M19 9h2M19 15h2M6 6h12v12H6zM9 9h6v6H9z',
    org: 'M3 21h18M5 21V7l7-4 7 4v14M9 21v-5h6v5M9 9h.01M15 9h.01M9 12h.01M15 12h.01',
    memory: 'M4 6a8 3 0 1 0 16 0a8 3 0 1 0-16 0M4 6v6a8 3 0 0 0 16 0V6M4 12v6a8 3 0 0 0 16 0v-6',
    chat: 'M21 12a8 8 0 0 1-8 8H7l-4 3V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z',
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
  }
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={paths[name] ?? paths.grid} />
    </svg>
  )
}

function ThemeToggle() {
  const { choice, set } = useTheme()
  const order = ['light', 'system', 'dark'] as const
  const icons = { light: 'sun', system: 'monitor', dark: 'moon' } as const
  return (
    <button
      onClick={() => set(order[(order.indexOf(choice) + 1) % 3])}
      title={`Tema: ${choice} (clic para cambiar)`}
      className="flex size-9 items-center justify-center rounded-lg text-muted transition-colors hover:bg-raised hover:text-ink"
    >
      <Icon name={icons[choice]} className="size-4" />
    </button>
  )
}

export function Layout() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col border-r border-line bg-surface">
        <div className="flex items-center gap-2 px-5 py-5">
          <span className="size-2 rounded-full bg-ok" />
          <span className="text-sm font-semibold tracking-tight">NEXORA</span>
        </div>
        <div className="flex-1 overflow-y-auto px-3 pb-2">
          <nav className="space-y-0.5">
            {NAV.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/' || item.to === '/models'}
                className={({ isActive }) => cx(
                  'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors',
                  isActive ? 'bg-raised font-medium text-ink' : 'text-muted hover:bg-raised/60 hover:text-ink',
                )}
              >
                <Icon name={item.icon} className="size-4 shrink-0" />
                {item.label}
              </NavLink>
            ))}
          </nav>
          <p className="mt-5 px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
            Avanzado
          </p>
          <nav className="space-y-0.5">
            {SECONDARY.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) => cx(
                  'flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs transition-colors',
                  isActive ? 'bg-raised font-medium text-ink' : 'text-muted hover:bg-raised/60 hover:text-ink',
                )}
              >
                <Icon name={item.icon} className="size-3.5 shrink-0" />
                {item.label}
              </NavLink>
            ))}
          </nav>
        </div>
        <div className="border-t border-line p-3">
          <p className="truncate px-2 pb-2 text-xs text-muted" title={user?.email}>
            {user?.email}{user?.role ? ` · ${user.role}` : ''}
          </p>
          <button
            onClick={async () => { await logout(); navigate('/login') }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-muted transition-colors hover:bg-raised hover:text-ink"
          >
            <Icon name="logout" className="size-4" />
            Cerrar sesión
          </button>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-end border-b border-line px-6">
          <ThemeToggle />
        </header>
        <main className="min-w-0 flex-1 p-6">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
