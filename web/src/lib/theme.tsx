import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

type Choice = 'light' | 'dark' | 'system'
type Theme = { choice: Choice; set: (c: Choice) => void; resolved: 'light' | 'dark' }

const ThemeContext = createContext<Theme | null>(null)
const KEY = 'nexora.theme'

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [choice, setChoice] = useState<Choice>(() => ((localStorage.getItem(KEY) ?? localStorage.getItem('freetok.theme')) as Choice) ?? 'system')
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches)

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const resolved = choice === 'system' ? (systemDark ? 'dark' : 'light') : choice

  useEffect(() => {
    document.documentElement.classList.toggle('dark', resolved === 'dark')
    document.documentElement.style.colorScheme = resolved
  }, [resolved])

  const set = useCallback((c: Choice) => {
    setChoice(c)
    localStorage.setItem(KEY, c)
  }, [])

  const value = useMemo(() => ({ choice, set, resolved }), [choice, set, resolved])
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme() {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme fuera de ThemeProvider')
  return ctx
}
