import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react'

export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ')
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'ghost' | 'outline' | 'danger'
  size?: 'sm' | 'md'
  loading?: boolean
}

export function Button({ variant = 'primary', size = 'md', loading, className, children, disabled, ...rest }: ButtonProps) {
  const base = 'inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue'
  const sizes = { sm: 'h-9 px-3.5 text-xs', md: 'h-11 px-5 text-sm' }
  const variants = {
    primary: 'bg-blue text-white shadow-lg shadow-blue/20 hover:-translate-y-0.5 hover:bg-blue/90 hover:shadow-blue/30',
    outline: 'border border-line bg-surface/80 text-ink hover:border-blue/50 hover:bg-raised',
    ghost: 'text-muted hover:bg-raised hover:text-ink',
    danger: 'border border-bad/30 bg-bad/5 text-bad hover:bg-bad/10',
  }
  return (
    <button className={cx(base, sizes[size], variants[variant], className)} disabled={disabled || loading} {...rest}>
      {loading && <Spinner className="size-3.5" />}
      {children}
    </button>
  )
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cx(
        'h-11 w-full rounded-xl border border-line bg-surface/80 px-3.5 text-sm text-ink shadow-sm transition-colors',
        'placeholder:text-muted/70 focus:border-blue focus:outline-none focus:ring-2 focus:ring-blue/15',
        className,
      )}
      {...rest}
    />
  )
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-2">
      <span className="text-sm font-semibold text-ink">{label}</span>
      {children}
      {hint && <span className="block text-xs leading-relaxed text-muted">{hint}</span>}
    </label>
  )
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx('rounded-2xl border border-line/90 bg-surface/85 p-5 shadow-[0_12px_36px_-28px_rgba(0,0,0,0.5)] backdrop-blur-sm', className)}>{children}</div>
}

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'ok' | 'warn' | 'bad' | 'info'; children: ReactNode }) {
  const tones = {
    neutral: 'border-line bg-raised text-muted',
    ok: 'border-turquoise/20 bg-turquoise/10 text-ok',
    warn: 'border-warn/20 bg-warn/10 text-warn',
    bad: 'border-bad/20 bg-bad/10 text-bad',
    info: 'border-blue/20 bg-blue/10 text-blue',
  }
  return <span className={cx('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold tracking-wide', tones[tone])}>{children}</span>
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg className={cx('size-4 animate-spin', className)} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" opacity="0.25" />
      <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-line bg-surface/45 px-6 py-14 text-center">
      <span className="brand-gradient size-10 rounded-2xl opacity-80 shadow-lg shadow-blue/20" />
      <p className="text-sm font-semibold text-ink">{title}</p>
      {body && <p className="max-w-md text-sm leading-relaxed text-muted">{body}</p>}
      {action}
    </div>
  )
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="rounded-2xl border border-line bg-surface/85 p-5 shadow-[0_12px_36px_-28px_rgba(0,0,0,0.5)]">
      <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-muted">{label}</p>
      <p className="mt-2 text-3xl font-bold tracking-tight tabular-nums text-ink">{value}</p>
      {hint && <p className="mt-1.5 text-xs text-muted">{hint}</p>}
    </div>
  )
}

export function timeAgo(ts: number | null | undefined) {
  if (!ts) return '—'
  const diff = Date.now() - ts
  const mins = Math.round(diff / 60_000)
  if (mins < 1) return 'recién'
  if (mins < 60) return `hace ${mins} min`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `hace ${hours} h`
  return `hace ${Math.round(hours / 24)} d`
}
